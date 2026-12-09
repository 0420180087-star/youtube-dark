-- =============================================================================
-- Migration 005: Automation pipeline hardening
--
-- Fixes the issues that stopped both browser Auto-Pilot and GitHub Actions:
--   1. user_settings RLS was still reading app.user_email while the current
--      helper writes request.user_email. In practice, saved Gemini/Pexels keys
--      could not be read/written by the app, so the runner saw no user keys.
--   2. lock RPCs accepted uuid while projects.id is text. This can fail at
--      runtime with text = uuid and prevents the pipeline from starting.
--   3. automation-runner inserts video_title and elapsed_ms into autopilot_logs;
--      older databases did not have those columns.
-- =============================================================================

-- Logs used by scripts/automation-runner.js
alter table autopilot_logs
  add column if not exists video_title text,
  add column if not exists elapsed_ms integer;

-- Robust lock RPCs: project IDs are stored as text in the projects table.
create or replace function acquire_autopilot_lock(
    p_project_id  text,
    p_locked_by   text,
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
    update projects
    set
        autopilot_locked_until = now() + (p_lock_minutes || ' minutes')::interval,
        autopilot_locked_by    = p_locked_by,
        updated_at             = now()
    where
        id = p_project_id
        and (
            autopilot_locked_until is null
            or autopilot_locked_until < now()
        );

    get diagnostics v_updated = row_count;
    return v_updated > 0;
end;
$$;

create or replace function release_autopilot_lock(p_project_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    update projects
    set
        autopilot_locked_until = null,
        autopilot_locked_by    = null,
        updated_at             = now()
    where id = p_project_id;
end;
$$;


-- Browser persistence tables need to be writable from the public anon client.
-- The app does Google OAuth locally and scopes every request with explicit
-- user_email/project_id filters; Supabase Auth JWT claims are not available here.
--
-- SECURITY (revisão 2026-12-08): as tabelas project_auth (refresh tokens do
-- YouTube) e user_settings (chaves Gemini/Pexels e token do GitHub) NÃO podem
-- ter policy permissiva: a chave anon é pública (vai no bundle do frontend) e
-- qualquer pessoa com ela poderia ler/escrever os tokens e as chaves de TODOS
-- os usuários. O navegador NÃO lê essas tabelas diretamente — todo acesso
-- passa pela Edge Function user-data (service_role) ou pelo runner
-- (service_role). Por isso aqui elas ficam SEM policy (RLS nega anon) e com
-- REVOKE explícito. projects/user_profiles/autopilot_logs continuam
-- permissivos por limitação arquitetural (sem Supabase Auth não há como
-- filtrar por usuário no PostgREST) — ver SECURITY-REVIEW.md.
drop policy if exists "user_profiles: own row" on user_profiles;
drop policy if exists "user_profiles: own row only" on user_profiles;
drop policy if exists "user_profiles: app managed rows" on user_profiles;
create policy "user_profiles: app managed rows"
  on user_profiles
  for all
  using (true)
  with check (true);

drop policy if exists "projects: own rows" on projects;
drop policy if exists "projects: own row only" on projects;
drop policy if exists "projects: app managed rows" on projects;
create policy "projects: app managed rows"
  on projects
  for all
  using (true)
  with check (true);

-- project_auth: NUNCA acessível com a chave anon. Acesso só via service_role
-- (Edge Functions exchange-code / refresh-token / user-data e runner).
drop policy if exists "project_auth: own rows" on project_auth;
drop policy if exists "project_auth: own rows only" on project_auth;
drop policy if exists "project_auth: app managed rows" on project_auth;
revoke all on public.project_auth from anon, authenticated;
grant all on public.project_auth to service_role;

drop policy if exists "autopilot_logs: own project logs" on autopilot_logs;
drop policy if exists "autopilot_logs: own projects only" on autopilot_logs;
drop policy if exists "autopilot_logs: app managed rows" on autopilot_logs;
create policy "autopilot_logs: app managed rows"
  on autopilot_logs
  for all
  using (true)
  with check (true);

-- user_settings: NUNCA acessível com a chave anon. Acesso só via service_role
-- (Edge Function user-data e runner do GitHub Actions).
drop policy if exists "user_settings: own row only" on user_settings;
drop policy if exists "user_settings: own row" on user_settings;
drop policy if exists "user_settings: app managed rows" on user_settings;
revoke all on public.user_settings from anon, authenticated;
grant all on public.user_settings to service_role;

-- Backfill updated_at behaviour for settings rows.
create or replace function touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists user_settings_touch_updated_at on user_settings;
create trigger user_settings_touch_updated_at
  before update on user_settings
  for each row
  execute function touch_updated_at();
