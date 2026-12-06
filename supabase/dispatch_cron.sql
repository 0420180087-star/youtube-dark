-- =============================================================================
-- Vigia da automação — dispara o workflow do GitHub por cron do Postgres.
--
-- Por que existe: o `schedule` do GitHub Actions não é confiável (neste repo
-- disparava poucas vezes por dia em vez de a cada 15 min). O pg_cron do
-- Supabase é pontual, então ele chama `dispatch_autopost()` a cada 10 min e a
-- função faz o `workflow_dispatch` via API do GitHub.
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
-- dispatch_autopost(): faz o workflow_dispatch do auto-post.yml.
-- -----------------------------------------------------------------------------
create or replace function public.dispatch_autopost()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text;
  v_repo  text;
  v_last  timestamptz;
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

  -- Evita empilhar execuções: se o runner deu sinal de vida nos últimos
  -- 7 minutos, o ciclo anterior ainda está vivo (ou acabou de terminar).
  select last_seen_at
    into v_last
    from public.automation_heartbeat
   where runner = 'github-actions';

  if v_last is not null and v_last > now() - interval '7 minutes' then
    return jsonb_build_object('skipped', 'runner ativo', 'last_seen_at', v_last);
  end if;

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

  return jsonb_build_object('dispatched', v_repo, 'at', now());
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
