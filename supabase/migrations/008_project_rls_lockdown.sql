-- =============================================================================
-- 008 — Lockdown de projects / user_profiles / autopilot_logs
--       (+ automation_heartbeat / automation_quota_events)
-- SECURITY (2026-12-09, PENDENTE 1 da revisão de 2026-12-08)
--
-- O app não usa Supabase Auth (auth.uid() é sempre NULL), então RLS por
-- usuário no PostgREST nunca foi possível: as policies "app managed rows"
-- (using (true)) + grants para anon deixavam qualquer pessoa com a chave
-- anon (pública, vai no bundle) ler/alterar/apagar projetos, perfis e logs
-- de qualquer usuário chamando a API direto.
--
-- Correção: o navegador não acessa mais essas tabelas. Todo acesso do
-- frontend passa pela Edge Function project-data, que valida o token do
-- Google do login (audiência + userinfo) e filtra tudo pelo e-mail
-- verificado, usando service_role só no servidor. Scripts do runner e
-- Edge Functions já usam service_role e não mudam.
--
-- Idempotente: pode rodar mais de uma vez (db push + reaplicação manual).
-- ATENÇÃO à ordem do deploy: a Edge Function project-data precisa estar
-- publicada e o frontend novo no ar; entre esta migration e o frontend
-- novo, abas abertas com o bundle antigo param de sincronizar (os dados
-- locais no IndexedDB não são perdidos e voltam a sincronizar no reload).
-- =============================================================================

alter table public.projects       enable row level security;
alter table public.user_profiles  enable row level security;
alter table public.autopilot_logs enable row level security;
-- automation_heartbeat / automation_quota_events nascem no bootstrap.sql;
-- em bancos sem bootstrap elas podem não existir ainda, então o lockdown
-- delas é condicional (não pode derrubar o db push inteiro).
do $$
begin
  if to_regclass('public.automation_heartbeat') is not null then
    execute 'alter table public.automation_heartbeat enable row level security';
  end if;
  if to_regclass('public.automation_quota_events') is not null then
    execute 'alter table public.automation_quota_events enable row level security';
  end if;
end;
$$;

-- Remove TODAS as policies conhecidas dessas tabelas (permissivas e as
-- antigas por e-mail, que dependiam de set_session_email sem prova de
-- identidade). Sem policy + REVOKE abaixo, anon/authenticated não leem nada.
drop policy if exists "projects: app managed rows"       on public.projects;
drop policy if exists "projects: own rows"               on public.projects;
drop policy if exists "projects: own rows only"          on public.projects;
drop policy if exists "projects: acesso por email"       on public.projects;

drop policy if exists "user_profiles: app managed rows"  on public.user_profiles;
drop policy if exists "user_profiles: own row"           on public.user_profiles;
drop policy if exists "user_profiles: own row only"      on public.user_profiles;
drop policy if exists "user_profiles: acesso proprio"    on public.user_profiles;

drop policy if exists "autopilot_logs: app managed rows"      on public.autopilot_logs;
drop policy if exists "autopilot_logs: own project logs"      on public.autopilot_logs;
drop policy if exists "autopilot_logs: own projects only"     on public.autopilot_logs;
drop policy if exists "autopilot_logs: acesso por email"      on public.autopilot_logs;

-- Heartbeat expunha a chave pública do runner (ok) mas também linhas
-- keys:<email> com status por usuário; cota expunha e-mail/chave mascarada
-- de todos. As leituras/escritas do painel passam pela project-data.
revoke all on public.projects       from anon, authenticated;
revoke all on public.user_profiles  from anon, authenticated;
revoke all on public.autopilot_logs from anon, authenticated;

grant all on public.projects       to service_role;
grant all on public.user_profiles  to service_role;
grant all on public.autopilot_logs to service_role;

do $$
begin
  if to_regclass('public.automation_heartbeat') is not null then
    execute 'drop policy if exists "automation_heartbeat: app managed rows" on public.automation_heartbeat';
    execute 'revoke all on public.automation_heartbeat from anon, authenticated';
    execute 'grant all on public.automation_heartbeat to service_role';
  end if;
  if to_regclass('public.automation_quota_events') is not null then
    execute 'drop policy if exists "automation_quota_events: app managed rows" on public.automation_quota_events';
    execute 'revoke all on public.automation_quota_events from anon, authenticated';
    execute 'grant all on public.automation_quota_events to service_role';
  end if;
  if to_regclass('public.automation_quota_events_id_seq') is not null then
    execute 'revoke all on sequence public.automation_quota_events_id_seq from anon, authenticated';
    execute 'grant usage, select on sequence public.automation_quota_events_id_seq to service_role';
  end if;
end;
$$;

-- Lock distribuído: só service_role (Edge Function project-data confere o
-- dono antes de chamar; runner usa service_role). Antes qualquer pessoa com
-- a chave anon podia travar/destravar o autopilot de qualquer projeto.
revoke all on function public.acquire_autopilot_lock(text, text, int) from public, anon, authenticated;
revoke all on function public.release_autopilot_lock(text)            from public, anon, authenticated;
grant execute on function public.acquire_autopilot_lock(text, text, int) to service_role;
grant execute on function public.release_autopilot_lock(text)            to service_role;

-- set_session_email não provava identidade (aceitava qualquer e-mail) e o
-- frontend não chama mais. Revoga o execute público; a função continua
-- existindo para não quebrar reaplicações antigas de bootstrap/migrations.
do $$
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'set_session_email'
  ) then
    execute 'revoke all on function public.set_session_email(text) from public, anon, authenticated';
    execute 'grant execute on function public.set_session_email(text) to service_role';
  end if;
end;
$$;
