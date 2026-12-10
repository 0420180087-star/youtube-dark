-- =============================================================================
-- Vigia da automação — dispara os workflows do GitHub por cron do Postgres.
--
-- Por que existe: o `schedule` do GitHub Actions não é confiável (neste repo
-- disparava poucas vezes por dia em vez de a cada 15 min). O pg_cron do
-- Supabase é pontual, então ele chama `dispatch_autopost()` a cada 10 min.
--
-- A função NÃO dispara às cegas: só faz `workflow_dispatch` quando existe
-- trabalho de verdade:
--   • auto-post.yml      → projeto com Auto-Pilot ligado e execução vencida
--                          (agendamento passou ou vídeo em retry vencido);
--   • agent-publish.yml  → job de agente concluído (full/render) esperando
--                          publicação no YouTube.
-- Se o runner anterior ainda estiver vivo (heartbeat recente), também pula.
--
-- O token do GitHub NÃO fica neste arquivo: ele é gravado em
-- `user_settings.github_token` pelo painel (Configurações → "Vigia
-- automático"), através da Edge Function `user-data` (service_role).
--
-- Idempotente: pode rodar em todo deploy. Se o projeto não permitir habilitar
-- pg_cron/pg_net, o script apenas emite NOTICE e não quebra o deploy.
-- =============================================================================

-- Colunas do vigia (o painel grava aqui pelo user-data).
alter table public.user_settings
  add column if not exists github_token text,
  add column if not exists github_repo  text;

-- -----------------------------------------------------------------------------
-- dispatch_autopost(): dispara no máximo uma vez cada workflow, e só com
-- trabalho pendente. Retorna um resumo do que foi decidido.
-- -----------------------------------------------------------------------------
create or replace function public.dispatch_autopost()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token        text;
  v_repo         text;
  v_last         timestamptz;
  v_due_autopost boolean := false;
  v_agent_ready  boolean := false;
  v_autopost     text := 'skipped';
  v_publish      text := 'skipped';
begin
  select github_token,
         coalesce(nullif(github_repo, ''), '0420180087-star/youtube-dark')
    into v_token, v_repo
    from public.user_settings
   where github_token is not null
     and length(github_token) > 10
   order by updated_at desc nulls last
   limit 1;

  if v_token is null then
    return jsonb_build_object('skipped', 'sem token do GitHub');
  end if;

  -- ── auto-post.yml ─────────────────────────────────────────────────────────
  select last_seen_at
    into v_last
    from public.automation_heartbeat
   where runner = 'github-actions';

  if v_last is not null and v_last > now() - interval '7 minutes' then
    v_autopost := 'skipped: runner ativo';
  else
    select exists (
      select 1
        from public.projects p
       where coalesce(p.data->'scheduleSettings'->>'autoGenerate', 'false') = 'true'
         and (p.autopilot_locked_until is null or p.autopilot_locked_until < now())
         and (
           -- Sem nextScheduledRun = nunca agendado = devido (mesma regra do runner).
           coalesce(p.data->'scheduleSettings'->>'nextScheduledRun', '') = ''
           or (case
                 when p.data->'scheduleSettings'->>'nextScheduledRun' ~ '^\d{4}-\d{2}-\d{2}'
                   then (p.data->'scheduleSettings'->>'nextScheduledRun')::timestamptz
                 else now() - interval '1 second'
               end) <= now()
           -- Vídeo esperando upload/retry também torna o projeto devido.
           or exists (
             select 1
               from jsonb_array_elements(
                 case when jsonb_typeof(p.data->'videos') = 'array'
                      then p.data->'videos' else '[]'::jsonb end
               ) as v
              where (
                v->>'status' = 'SCHEDULED'
                and coalesce(v->>'lastError', '') like 'Upload pendente%'
              ) or (
                v->>'status' = 'STANDBY'
                and coalesce(
                  case when (v->>'retryCount') ~ '^\d+$' then (v->>'retryCount')::int else 0 end, 0
                ) < 4
                and (
                  (v->>'nextRetryAt') is null
                  or (case
                        when (v->>'nextRetryAt') ~ '^\d{4}-\d{2}-\d{2}'
                          then (v->>'nextRetryAt')::timestamptz
                        else now()
                      end) <= now()
                )
              )
           )
         )
    ) into v_due_autopost;

    if v_due_autopost then
      perform net.http_post(
        url := 'https://api.github.com/repos/' || v_repo || '/actions/workflows/auto-post.yml/dispatches',
        headers := jsonb_build_object(
          'Authorization', 'Bearer ' || v_token,
          'Accept', 'application/vnd.github+json',
          'Content-Type', 'application/json',
          'User-Agent', 'darkstream-watchdog'
        ),
        body := jsonb_build_object('ref', 'main'),
        timeout_milliseconds := 10000
      );
      v_autopost := 'dispatched';
    else
      v_autopost := 'skipped: sem trabalho vencido';
    end if;
  end if;

  -- ── agent-publish.yml ─────────────────────────────────────────────────────
  -- Só há o que publicar quando um job de agente terminou (full/render) e
  -- ainda não foi publicado nem esgotou as tentativas.
  select last_seen_at
    into v_last
    from public.automation_heartbeat
   where runner = 'agent-publish';

  if v_last is not null and v_last > now() - interval '7 minutes' then
    v_publish := 'skipped: runner ativo';
  else
    select exists (
      select 1
        from public.agent_jobs j
       where j.status = 'succeeded'
         and j.published_at is null
         and j.stage in ('full', 'render')
         and nullif(j.result->>'video_path', '') is not null
         and coalesce(
           case when (j.result->>'publish_attempts') ~ '^\d+$'
                then (j.result->>'publish_attempts')::int else 0 end, 0
         ) < 3
    ) into v_agent_ready;

    if v_agent_ready then
      perform net.http_post(
        url := 'https://api.github.com/repos/' || v_repo || '/actions/workflows/agent-publish.yml/dispatches',
        headers := jsonb_build_object(
          'Authorization', 'Bearer ' || v_token,
          'Accept', 'application/vnd.github+json',
          'Content-Type', 'application/json',
          'User-Agent', 'darkstream-watchdog'
        ),
        body := jsonb_build_object('ref', 'main'),
        timeout_milliseconds := 10000
      );
      v_publish := 'dispatched';
    else
      v_publish := 'skipped: sem vídeo pronto';
    end if;
  end if;

  return jsonb_build_object(
    'repo', v_repo,
    'auto_post', v_autopost,
    'agent_publish', v_publish,
    'at', now()
  );
end;
$$;

revoke all on function public.dispatch_autopost() from public;
grant execute on function public.dispatch_autopost() to service_role;

-- -----------------------------------------------------------------------------
-- Extensões (tolerantes: sem elas o vigia automático fica inativo, mas o
-- painel continua funcionando e o botão "Disparar agora" usa a Edge Function).
-- -----------------------------------------------------------------------------
do $$
begin
  create extension if not exists pg_net;
exception when others then
  raise notice 'pg_net indisponível neste projeto: %', sqlerrm;
end $$;

do $$
begin
  create extension if not exists pg_cron;
exception when others then
  raise notice 'pg_cron indisponível neste projeto: %', sqlerrm;
end $$;

-- -----------------------------------------------------------------------------
-- Agendamento a cada 10 minutos.
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    begin
      perform cron.unschedule('darkstream-autopost');
    exception when others then
      null; -- não existia ainda
    end;
    perform cron.schedule(
      'darkstream-autopost',
      '*/10 * * * *',
      $cron$select public.dispatch_autopost();$cron$
    );
    raise notice 'Vigia agendado: darkstream-autopost a cada 10 minutos';
  else
    raise notice 'pg_cron não habilitado — vigia automático inativo (use "Disparar agora" no painel)';
  end if;
end $$;
