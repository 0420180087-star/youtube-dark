-- =============================================================================
-- DarkStream — Agentes locais (IA) + chaves de API + fila de renderizacao
-- Idempotente: pode rodar varias vezes no SQL Editor do Supabase.
--
-- Fluxo:
--   app cria um job (roteiro/prompts) -> agente local faz claim -> gera MP4
--   -> envia para o bucket agent-renders -> completa o job
--   -> workflow agent-publish publica no YouTube.
--
-- Seguranca: as tabelas NAO sao legiveis pela chave anon. Todo acesso passa
-- pela Edge Function agent-gateway (service_role), que autentica o navegador
-- com o token do Google ou o agente com a chave dsk_... (hash SHA-256).
-- =============================================================================

-- ─────────────────────────────────────────────────────────────────────────
-- 1. TABELAS
-- ─────────────────────────────────────────────────────────────────────────

create table if not exists public.agent_api_keys (
  id           uuid primary key default gen_random_uuid(),
  user_email   text not null,
  name         text not null default 'Agente local',
  -- opencode | hermes | custom
  kind         text not null default 'opencode',
  key_prefix   text not null,
  key_hash     text not null unique,
  scopes       text[] not null default array['render'],
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz,
  constraint agent_api_keys_kind_check check (kind in ('opencode','hermes','custom'))
);
create index if not exists idx_agent_keys_user on public.agent_api_keys(user_email, created_at desc);
create index if not exists idx_agent_keys_hash on public.agent_api_keys(key_hash) where revoked_at is null;

create table if not exists public.agent_jobs (
  id               uuid primary key default gen_random_uuid(),
  user_email       text not null,
  project_id       text not null,
  video_id         text,
  agent_id         uuid references public.agent_api_keys(id) on delete set null,
  -- full = voz + imagens + montagem; voice/images/render = etapas isoladas
  stage            text not null default 'full',
  status           text not null default 'queued',
  payload          jsonb not null default '{}'::jsonb,
  result           jsonb,
  error            text,
  attempts         integer not null default 0,
  max_attempts     integer not null default 3,
  progress         integer not null default 0,
  progress_message text,
  lease_until      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  claimed_at       timestamptz,
  finished_at      timestamptz,
  published_at     timestamptz,
  youtube_url      text,
  constraint agent_jobs_stage_check  check (stage in ('full','voice','images','render','thumbnail')),
  constraint agent_jobs_status_check check (status in ('queued','claimed','running','succeeded','failed','canceled')),
  constraint agent_jobs_progress_check check (progress between 0 and 100)
);
-- Bancos que já tinham a tabela precisam do stage novo 'thumbnail'.
alter table public.agent_jobs drop constraint if exists agent_jobs_stage_check;
alter table public.agent_jobs
  add constraint agent_jobs_stage_check check (stage in ('full','voice','images','render','thumbnail'));
create index if not exists idx_agent_jobs_user_created on public.agent_jobs(user_email, created_at desc);
create index if not exists idx_agent_jobs_queue on public.agent_jobs(status, created_at) where status in ('queued','claimed','running');
create index if not exists idx_agent_jobs_publish on public.agent_jobs(published_at, created_at) where status = 'succeeded' and published_at is null;
create index if not exists idx_agent_jobs_video on public.agent_jobs(video_id) where video_id is not null;

create table if not exists public.agent_job_events (
  id         bigserial primary key,
  job_id     uuid not null references public.agent_jobs(id) on delete cascade,
  agent_id   uuid,
  level      text not null default 'info',
  message    text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_agent_job_events_job on public.agent_job_events(job_id, created_at desc);

-- ─────────────────────────────────────────────────────────────────────────
-- 2. RLS — somente service_role (edge function / workflow de publicacao)
-- ─────────────────────────────────────────────────────────────────────────
alter table public.agent_api_keys    enable row level security;
alter table public.agent_jobs        enable row level security;
alter table public.agent_job_events  enable row level security;

revoke all on public.agent_api_keys   from anon, authenticated;
revoke all on public.agent_jobs       from anon, authenticated;
revoke all on public.agent_job_events from anon, authenticated;

grant all on public.agent_api_keys   to service_role;
grant all on public.agent_jobs       to service_role;
grant all on public.agent_job_events to service_role;
grant usage, select on sequence public.agent_job_events_id_seq to service_role;

-- ─────────────────────────────────────────────────────────────────────────
-- 3. FUNCOES
-- ─────────────────────────────────────────────────────────────────────────

create or replace function public.touch_agent_job_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists agent_jobs_touch_updated_at on public.agent_jobs;
create trigger agent_jobs_touch_updated_at
  before update on public.agent_jobs
  for each row execute function public.touch_agent_job_updated_at();

-- Claim atomico: pega o job mais antigo da fila do dono do agente e reserva
-- por um lease. Se o agente morrer, o lease vence e o job volta para a fila.
create or replace function public.claim_agent_job(
  p_user_email    text,
  p_agent_id      uuid,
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

revoke all on function public.claim_agent_job(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_agent_job(text, uuid, integer) to service_role;

-- Marca como failed os jobs cujo lease venceu e as tentativas acabaram.
create or replace function public.reap_agent_jobs(p_user_email text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  update public.agent_jobs
     set status      = 'failed',
         error       = coalesce(error, 'Lease expirou: o agente nao concluiu o job a tempo.'),
         finished_at = coalesce(finished_at, now()),
         updated_at  = now()
   where user_email = p_user_email
     and status in ('claimed','running')
     and lease_until is not null
     and lease_until < now()
     and attempts >= max_attempts;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.reap_agent_jobs(text) from public, anon, authenticated;
grant execute on function public.reap_agent_jobs(text) to service_role;

-- ─────────────────────────────────────────────────────────────────────────
-- 4. STORAGE — bucket privado para os videos renderizados no PC
-- ─────────────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'agent-renders',
  'agent-renders',
  false,
  524288000,
  array['video/mp4','video/webm','audio/mpeg','audio/mp3','audio/wav','image/jpeg','image/png','image/webp']
)
on conflict (id) do update
  set public             = false,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- O acesso ao bucket e sempre por URL assinada gerada pela edge function
-- (service_role). Nenhuma policy para anon/authenticated e necessaria.

-- ─────────────────────────────────────────────────────────────────────────
-- 5. OPCIONAL — limpeza de videos ja publicados (roda no SQL Editor)
-- ─────────────────────────────────────────────────────────────────────────
-- delete from storage.objects
--  where bucket_id = 'agent-renders'
--    and created_at < now() - interval '7 days';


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
