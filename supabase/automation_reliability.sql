-- =============================================================================
-- Automation reliability SQL
-- Apply this SQL to the connected database if the managed migration tool is not
-- available for this project.
-- =============================================================================

alter table public.project_auth
  add column if not exists youtube_channel_id text,
  add column if not exists youtube_channel_title text,
  add column if not exists oauth_client_id text;

alter table public.projects
  add column if not exists autopilot_locked_until timestamptz default null,
  add column if not exists autopilot_locked_by text default null;

alter table public.project_auth
  alter column youtube_refresh_token drop not null;

alter table public.autopilot_logs
  add column if not exists video_title text,
  add column if not exists elapsed_ms integer,
  add column if not exists runner text;

-- SECURITY (2026-12-09, PENDENTE 1): este arquivo roda DEPOIS do db push em
-- todo deploy — ele NÃO pode reabrir o que a migration 008 fechou.
-- projects/user_profiles/autopilot_logs só via service_role (Edge Function
-- project-data valida o token do Google e filtra pelo dono).
revoke all on public.user_profiles from anon, authenticated;
grant all on public.user_profiles to service_role;
revoke all on public.projects from anon, authenticated;
grant all on public.projects to service_role;
-- SECURITY (revisão 2026-12-08): project_auth (refresh tokens do YouTube) e
-- user_settings (chaves Gemini/Pexels, token do GitHub) NUNCA podem ser
-- acessíveis com a chave anon (pública). Acesso só via service_role
-- (Edge Functions e runner). O arquivo antigo concedia CRUD total ao anon.
revoke all on public.project_auth from anon, authenticated;
grant all on public.project_auth to service_role;
revoke all on public.autopilot_logs from anon, authenticated;
grant all on public.autopilot_logs to service_role;
-- Heartbeat/cota idem (guardado: em banco novo as tabelas podem não existir
-- ainda neste arquivo; o bootstrap.sql as cria já com revoke).
do $$
begin
  if to_regclass('public.automation_heartbeat') is not null then
    execute 'alter table public.automation_heartbeat enable row level security';
    execute 'drop policy if exists "automation_heartbeat: app managed rows" on public.automation_heartbeat';
    execute 'revoke all on public.automation_heartbeat from anon, authenticated';
    execute 'grant all on public.automation_heartbeat to service_role';
  end if;
  if to_regclass('public.automation_quota_events') is not null then
    execute 'alter table public.automation_quota_events enable row level security';
    execute 'drop policy if exists "automation_quota_events: app managed rows" on public.automation_quota_events';
    execute 'revoke all on public.automation_quota_events from anon, authenticated';
    execute 'grant all on public.automation_quota_events to service_role';
  end if;
end;
$$;
revoke all on public.user_settings from anon, authenticated;
grant all on public.user_settings to service_role;

drop policy if exists "projects: app managed rows" on public.projects;
drop policy if exists "user_profiles: app managed rows" on public.user_profiles;
drop policy if exists "autopilot_logs: app managed rows" on public.autopilot_logs;
alter table public.projects enable row level security;
alter table public.user_profiles enable row level security;
alter table public.autopilot_logs enable row level security;

create index if not exists idx_projects_user_email on public.projects(user_email);
create index if not exists idx_projects_updated_at on public.projects(updated_at desc);
create index if not exists idx_project_auth_project_user on public.project_auth(project_id, user_email);
create index if not exists idx_project_auth_user_updated on public.project_auth(user_email, updated_at desc);
create index if not exists idx_autopilot_logs_project_created on public.autopilot_logs(project_id, created_at desc);
create index if not exists idx_user_settings_email on public.user_settings(user_email);
create index if not exists idx_projects_autopilot_lock on public.projects(autopilot_locked_until) where autopilot_locked_until is not null;

create or replace function public.acquire_autopilot_lock(
    p_project_id text,
    p_locked_by text,
    p_lock_minutes int default 90
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
    v_updated int;
begin
    update public.projects
    set autopilot_locked_until = now() + (p_lock_minutes || ' minutes')::interval,
        autopilot_locked_by = p_locked_by,
        updated_at = now()
    where id = p_project_id
      and (autopilot_locked_until is null or autopilot_locked_until < now());

    get diagnostics v_updated = row_count;
    return v_updated > 0;
end;
$$;

create or replace function public.release_autopilot_lock(p_project_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.projects
    set autopilot_locked_until = null,
        autopilot_locked_by = null,
        updated_at = now()
    where id = p_project_id;
end;
$$;

revoke all on function public.acquire_autopilot_lock(text, text, int) from public, anon, authenticated;
revoke all on function public.release_autopilot_lock(text) from public, anon, authenticated;
grant execute on function public.acquire_autopilot_lock(text, text, int) to service_role;
grant execute on function public.release_autopilot_lock(text) to service_role;