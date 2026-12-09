-- =============================================================================
-- Migration 007: Correções de segurança — revisão 2026-12-08
--
-- Por que existe uma migration nova em vez de editar a 005: o Supabase
-- registra as migrations já aplicadas e NÃO as roda de novo. Editar a 005
-- não mudaria nada no banco de produção. Esta migration aplica as mesmas
-- correções de forma idempotente no próximo `supabase db push` (deploy).
--
-- 1. RLS de project_auth e user_settings: a 005 tinha criado policies
--    permissivas ("app managed rows", using(true)) nessas tabelas. A chave
--    anon é PÚBLICA (vai no bundle do frontend), então qualquer pessoa com
--    ela podia ler e sobrescrever os refresh tokens do YouTube e as chaves
--    Gemini/Pexels/GitHub de TODOS os usuários. O navegador não lê essas
--    tabelas diretamente (usa a Edge Function user-data, com service_role),
--    então aqui elas ficam SEM policy (RLS nega anon) + REVOKE explícito.
-- 2. search_path fixo nas funções SECURITY DEFINER (002/003/005): sem ele,
--    um atacante que criasse um schema/objeto com o mesmo nome podia
--    sequestrar a execução da função (search_path hijack).
-- =============================================================================

-- ── 1. project_auth / user_settings: só service_role ─────────────────────────

alter table public.project_auth  enable row level security;
alter table public.user_settings enable row level security;

drop policy if exists "project_auth: app managed rows" on public.project_auth;
drop policy if exists "project_auth: own rows" on public.project_auth;
drop policy if exists "project_auth: own rows only" on public.project_auth;
drop policy if exists "project_auth: acesso por email" on public.project_auth;
drop policy if exists "user_settings: app managed rows" on public.user_settings;
drop policy if exists "user_settings: own row only" on public.user_settings;
drop policy if exists "user_settings: own row" on public.user_settings;

revoke all on public.project_auth  from anon, authenticated;
revoke all on public.user_settings from anon, authenticated;
grant all on public.project_auth  to service_role;
grant all on public.user_settings to service_role;

-- ── 2. search_path nas funções SECURITY DEFINER ──────────────────────────────

create or replace function public.set_session_email(p_email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('request.user_email', p_email, true);
end;
$$;

create or replace function public.acquire_autopilot_lock(
    p_project_id   text,
    p_locked_by    text,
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
        autopilot_locked_by    = p_locked_by,
        updated_at             = now()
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
        autopilot_locked_by    = null,
        updated_at             = now()
    where id = p_project_id;
end;
$$;

grant execute on function public.acquire_autopilot_lock(text, text, int) to anon, authenticated, service_role;
grant execute on function public.release_autopilot_lock(text)            to anon, authenticated, service_role;
