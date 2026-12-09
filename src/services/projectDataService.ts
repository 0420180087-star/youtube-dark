/**
 * projectDataService — ponte do navegador para a Edge Function
 * `project-data`.
 *
 * SECURITY (2026-12-09, PENDENTE 1): `projects`, `user_profiles` e
 * `autopilot_logs` não são mais acessíveis com a chave anon (migration 008
 * revoga anon/authenticated). Todo acesso do frontend a essas tabelas —
 * e às leituras de heartbeat/cota do painel — passa por aqui, autenticado
 * com o access_token do Google do login do app, igual à user-data.
 *
 * Os retornos seguem o formato { data, error } do supabase-js para os
 * chamadores existentes mudarem o mínimo possível.
 */
import { getAppEmail, getFreshLoginToken, renewGoogleToken } from './userDataService';

const FUNCTIONS_URL = (() => {
  const url = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  return url ? `${url}/functions/v1/project-data` : '';
})();

export const isProjectDataConfigured = (): boolean => !!FUNCTIONS_URL;

export interface CloudError { message: string }
export interface CloudResult<T> { data: T | null; error: CloudError | null }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ProjectRow = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AutopilotLogRow = any;

async function postProjectData(action: string, payload: Record<string, unknown>, token: string, timeoutMs: number) {
  const res = await fetch(FUNCTIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || '',
    },
    body: JSON.stringify({ action, ...payload }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

async function callProjectData<T>(action: string, payload: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<T> {
  if (!FUNCTIONS_URL) throw new Error('VITE_SUPABASE_URL não configurado');
  const appEmail = await getAppEmail();
  const fullPayload = { ...payload, expected_email: appEmail || undefined };
  let token = await getFreshLoginToken(appEmail || undefined);
  if (!token) throw new Error('Sessão de login do app expirada — abra Configurações e clique em "Entrar novamente e sincronizar"');

  let { res, body } = await postProjectData(action, fullPayload, token, timeoutMs);
  if (res.status === 401) {
    const fresh = await renewGoogleToken(false, appEmail || undefined);
    if (fresh) {
      token = fresh;
      ({ res, body } = await postProjectData(action, fullPayload, fresh, timeoutMs));
    }
  }
  if (!res.ok) {
    const detail = `${body?.error || 'project-data falhou'} (HTTP ${res.status})`;
    if (res.status === 401) throw new Error(`Sessão de login do app expirada — clique em "Entrar novamente e sincronizar" em Configurações. (${detail})`);
    if (res.status === 404) throw new Error(`Edge Function project-data não deployada ainda. (${detail})`);
    throw new Error(detail);
  }
  return body as T;
}

const wrap = async <T>(fn: () => Promise<T>): Promise<CloudResult<T>> => {
  try {
    return { data: await fn(), error: null };
  } catch (e) {
    return { data: null, error: { message: e instanceof Error ? e.message : String(e) } };
  }
};

// ── Projetos ────────────────────────────────────────────────────────────────

export const listCloudProjects = (): Promise<CloudResult<ProjectRow[]>> =>
  wrap(async () => (await callProjectData<{ rows: ProjectRow[] }>('list_projects', {}, 60_000)).rows || []);

export const listCloudProjectMetas = (): Promise<CloudResult<Array<{ id: string; updated_at: string }>>> =>
  wrap(async () => (await callProjectData<{ rows: Array<{ id: string; updated_at: string }> }>('list_project_metas')).rows || []);

export const getCloudProjectMeta = (projectId: string): Promise<CloudResult<{ id: string; updated_at: string } | null>> =>
  wrap(async () => (await callProjectData<{ row: { id: string; updated_at: string } | null }>('get_project_meta', { project_id: projectId })).row);

export const getCloudProject = (projectId: string): Promise<CloudResult<ProjectRow | null>> =>
  wrap(async () => (await callProjectData<{ row: ProjectRow | null }>('get_project', { project_id: projectId }, 60_000)).row);

export const getCloudProjectsByIds = (projectIds: string[]): Promise<CloudResult<ProjectRow[]>> =>
  wrap(async () => (await callProjectData<{ rows: ProjectRow[] }>('get_projects_by_ids', { project_ids: projectIds }, 60_000)).rows || []);

/** Retorna data como lista [{id, updated_at}], igual ao upsert().select() antigo. */
export const upsertCloudProject = (
  projectId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any,
): Promise<CloudResult<Array<{ id: string; updated_at: string }>>> =>
  wrap(async () => (await callProjectData<{ rows: Array<{ id: string; updated_at: string }> }>(
    'upsert_project', { project_id: projectId, data }, 60_000,
  )).rows || []);

/** Apaga o projeto do dono e os logs dele (uma chamada só). */
export const deleteCloudProject = (projectId: string): Promise<CloudResult<{ ok: true }>> =>
  wrap(() => callProjectData<{ ok: true }>('delete_project', { project_id: projectId }));

export const acquireCloudAutopilotLock = (
  projectId: string,
  lockedBy = 'browser',
  lockMinutes = 90,
): Promise<CloudResult<boolean>> =>
  wrap(async () => (await callProjectData<{ acquired: boolean }>('acquire_lock', {
    project_id: projectId, locked_by: lockedBy, lock_minutes: lockMinutes,
  })).acquired === true);

export const releaseCloudAutopilotLock = (projectId: string): Promise<CloudResult<{ ok: true }>> =>
  wrap(() => callProjectData<{ ok: true }>('release_lock', { project_id: projectId }));

// ── Perfil ──────────────────────────────────────────────────────────────────

export const upsertCloudProfile = (name: string, picture: string): Promise<CloudResult<{ ok: true }>> =>
  wrap(() => callProjectData<{ ok: true }>('upsert_profile', { name, picture }));

// ── Logs / status da automação ──────────────────────────────────────────────

export const listCloudAutopilotLogs = (
  projectIds?: string[],
  limit = 50,
): Promise<CloudResult<AutopilotLogRow[]>> =>
  wrap(async () => (await callProjectData<{ rows: AutopilotLogRow[] }>('list_autopilot_logs', {
    ...(projectIds ? { project_ids: projectIds } : {}),
    limit,
  })).rows || []);

export interface AutomationStatus {
  logs: Array<{ created_at: string; step: string | null; status: string; message: string | null }>;
  lock: string | null;
  video: { id: string; status: string; retryCount?: number; lastError?: string } | null;
}

export const getCloudAutomationStatus = (): Promise<CloudResult<AutomationStatus>> =>
  wrap(() => callProjectData<AutomationStatus>('automation_status', { limit: 5 }));

// ── Key drop / heartbeat / cota ─────────────────────────────────────────────

export const insertCloudKeyDrop = (message: string): Promise<CloudResult<{ ok: true }>> =>
  wrap(() => callProjectData<{ ok: true }>('insert_key_drop', { message }));

export const getCloudHeartbeat = (
  runner: string,
): Promise<CloudResult<{ last_seen_at: string; detail: string | null } | null>> =>
  wrap(async () => (await callProjectData<{ row: { last_seen_at: string; detail: string | null } | null }>(
    'get_heartbeat', { runner },
  )).row);

export interface QuotaEventRow {
  runner: string;
  key_masked: string;
  reason: string;
  cooldown_ms: number;
  created_at: string;
}

export const listCloudQuotaEvents = (sinceIso: string, limit = 50): Promise<CloudResult<QuotaEventRow[]>> =>
  wrap(async () => (await callProjectData<{ rows: QuotaEventRow[] }>('list_quota_events', {
    since: sinceIso, limit,
  })).rows || []);

export const insertCloudQuotaEvent = (
  keyMasked: string,
  reason: string,
  cooldownMs: number,
): Promise<CloudResult<{ ok: true }>> =>
  wrap(() => callProjectData<{ ok: true }>('insert_quota_event', {
    key_masked: keyMasked, reason, cooldown_ms: cooldownMs,
  }));

// ── Saúde do schema ─────────────────────────────────────────────────────────

export interface ProjectDataHealth {
  ok: boolean;
  tables: Record<string, boolean>;
  lock_function: boolean;
}

/** Lança erro se a função não estiver deployada — o painel mostra o aviso. */
export const getProjectDataHealth = (): Promise<ProjectDataHealth> =>
  callProjectData<ProjectDataHealth>('health');
