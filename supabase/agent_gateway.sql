

-- ─────────────────────────────────────────────────────────────────────────
-- 6. ROTEAMENTO POR TIPO DE AGENTE (OpenCode e o padrao)
-- ─────────────────────────────────────────────────────────────────────────
alter table public.agent_jobs
  add column if not exists preferred_kind text;

alter table public.agent_jobs
  drop constraint if exists agent_jobs_preferred_kind_check;
alter table public.agent_jobs
  add constraint agent_jobs_preferred_kind_check
  check (preferred_kind is null or preferred_kind in ('opencode','hermes','custom'));

drop function if exists public.claim_agent_job(text, uuid, integer);

create or replace function public.claim_agent_job(
  p_user_email    text,
  p_agent_id      uuid,
  p_agent_kind    text,
  p_lease_seconds integer default 900
)
returns setof public.agent_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  select j.id into v_id
    from public.agent_jobs j
   where j.user_email = p_user_email
     and j.attempts < j.max_attempts
     and (
           j.preferred_kind is null
        or j.preferred_kind = p_agent_kind
        or p_agent_kind = 'custom'
     )
     and (
           j.status = 'queued'
        or (j.status in ('claimed','running') and j.lease_until is not null and j.lease_until < now())
     )
   order by j.created_at asc
   for update skip locked
   limit 1;

  if v_id is null then
    return;
  end if;

  update public.agent_jobs
     set status      = 'claimed',
         agent_id    = p_agent_id,
         attempts    = attempts + 1,
         lease_until = now() + (greatest(60, coalesce(p_lease_seconds, 900)) || ' seconds')::interval,
         claimed_at  = coalesce(claimed_at, now()),
         updated_at  = now()
   where id = v_id;

  return query select * from public.agent_jobs where id = v_id;
end;
$$;

revoke all on function public.claim_agent_job(text, uuid, text, integer) from public, anon, authenticated;
grant execute on function public.claim_agent_job(text, uuid, text, integer) to service_role;
