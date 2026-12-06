/**
 * agentGateway — ponte do navegador para a Edge Function 'agent-gateway'.
 *
 * Chaves de agente e fila de jobs NAO sao acessiveis com a chave anon
 * (RLS so para service_role). Tudo passa por aqui, autenticado com o
 * access_token do Google — o mesmo padrao de userDataService.
 *
 * As acoes do agente local (claim/upload/complete) usam a chave dsk_... e
 * sao chamadas pelo script no PC do usuario, nao por este arquivo.
 */
import { loadEncryptedJSON, loadEncryptedString } from './securityService';
import { renewGoogleToken } from './userDataService';
import { LOGIN_TOKEN_STORAGE_KEY, isAccessTokenValid } from './youtubeAuthService';

export type AgentKind = 'opencode' | 'hermes' | 'custom';
export type AgentJobStage = 'full' | 'voice' | 'images' | 'render';
export type AgentJobStatus = 'queued' | 'claimed' | 'running' | 'succeeded' | 'failed' | 'canceled';

export interface AgentKey {
  id: string;
  name: string;
  kind: AgentKind;
  key_prefix: string;
  scopes?: string[];
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  /** Calculado pela funcao: usou a chave nos ultimos 2 minutos. */
  online?: boolean;
  is_default?: boolean;
}

export interface AgentJobResult {
  video_path?: string;
  [key: string]: unknown;
}

export interface AgentJob {
  id: string;
  project_id: string;
  video_id: string | null;
  agent_id: string | null;
  stage: AgentJobStage;
  status: AgentJobStatus;
  preferred_kind: AgentKind | null;
  progress: number;
  progress_message: string | null;
  error: string | null;
  attempts: number;
  max_attempts: number;
  created_at: string;
  updated_at: string;
  claimed_at: string | null;
  finished_at: string | null;
  published_at: string | null;
  youtube_url: string | null;
  result?: AgentJobResult | null;
  payload?: Record<string, unknown>;
}

export interface AgentJobEvent {
  id: number;
  level: string;
  message: string;
  created_at: string;
}

export interface AgentStatus {
  agents: AgentKey[];
  counts: { queued: number; claimed: number; running: number };
}

/** Prefixos que o usuario pode enviar na fila. */
export const AGENT_KIND_LABELS: Record<AgentKind, string> = {
  opencode: 'OpenCode (padrao)',
  hermes: 'Hermes',
  custom: 'Qualquer agente',
};

const FUNCTIONS_URL = (() => {
  const url = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  return url ? url + '/functions/v1/agent-gateway' : '';
})();

const getGoogleToken = async (): Promise<string | null> => {
  try {
    return await loadEncryptedString(LOGIN_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
};

const getAppEmail = async (): Promise<string> => {
  try {
    const p = await loadEncryptedJSON<{ email?: string }>('ds_user_profile');
    return (p?.email || '').trim().toLowerCase();
  } catch {
    return '';
  }
};

const TOKEN_CHECK_TTL_MS = 60_000;
let lastTokenCheck: { token: string; at: number } | null = null;

const isTokenFresh = async (token: string | null): Promise<boolean> => {
  if (!token) return false;
  if (lastTokenCheck && lastTokenCheck.token === token && Date.now() - lastTokenCheck.at < TOKEN_CHECK_TTL_MS) return true;
  return isAccessTokenValid(token);
};

async function postAgent(action: string, payload: Record<string, unknown>, token: string) {
  const res = await fetch(FUNCTIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || '',
    },
    body: JSON.stringify({ action, ...payload }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

async function callAgent<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  if (!FUNCTIONS_URL) throw new Error('VITE_SUPABASE_URL nao configurado');
  const appEmail = await getAppEmail();
  const body2 = { ...payload, expected_email: appEmail || undefined };
  let token = await getGoogleToken();
  if (token && !(await isTokenFresh(token))) token = await renewGoogleToken(false, appEmail || undefined);
  if (!token) token = await renewGoogleToken(false, appEmail || undefined);
  if (!token) throw new Error('Sessao de login do app expirada — abra Configuracoes e clique em "Entrar novamente e sincronizar"');
  lastTokenCheck = { token, at: Date.now() };

  let { res, body } = await postAgent(action, body2, token);

  if (res.status === 401) {
    const fresh = await renewGoogleToken(false, appEmail || undefined);
    if (fresh) {
      token = fresh;
      lastTokenCheck = { token, at: Date.now() };
      ({ res, body } = await postAgent(action, body2, fresh));
    }
  }

  if (!res.ok) {
    const detail = (body?.error || 'agent-gateway falhou') + ' (HTTP ' + res.status + ')';
    if (res.status === 401) throw new Error('Sessao de login do app expirada — clique em "Entrar novamente e sincronizar" em Configuracoes. (' + detail + ')');
    throw new Error(detail);
  }
  return body as T;
}

/** Cria uma chave. A chave completa volta UMA vez — o banco guarda so o SHA-256. */
export const createAgentKey = (name: string, kind: AgentKind = 'opencode') =>
  callAgent<{ key: string; agent: AgentKey }>('create_key', { name, kind });

export const listAgentKeys = async (): Promise<AgentKey[]> => {
  const { keys } = await callAgent<{ keys: AgentKey[] }>('list_keys');
  return keys || [];
};

export const revokeAgentKey = (keyId: string) =>
  callAgent<{ ok: true }>('revoke_key', { key_id: keyId });

export const getAgentStatus = () => callAgent<AgentStatus>('status');

export interface EnqueueAgentJobInput {
  projectId: string;
  videoId?: string | null;
  stage?: AgentJobStage;
  /** null = qualquer agente; 'opencode' e o padrao da plataforma. */
  preferredKind?: AgentKind | null;
  payload: Record<string, unknown>;
  maxAttempts?: number;
}

export const enqueueAgentJob = async (input: EnqueueAgentJobInput): Promise<AgentJob> => {
  const { job } = await callAgent<{ job: AgentJob }>('enqueue_job', {
    project_id: input.projectId,
    video_id: input.videoId || null,
    stage: input.stage || 'full',
    preferred_kind: input.preferredKind === undefined ? 'opencode' : input.preferredKind,
    payload: input.payload,
    max_attempts: input.maxAttempts,
  });
  return job;
};

export const listAgentJobs = async (limit = 20): Promise<AgentJob[]> => {
  const { jobs } = await callAgent<{ jobs: AgentJob[] }>('list_jobs', { limit });
  return jobs || [];
};

export const getAgentJob = (jobId: string) =>
  callAgent<{ job: AgentJob; events: AgentJobEvent[] }>('job_detail', { job_id: jobId });

export const cancelAgentJob = (jobId: string) =>
  callAgent<{ ok: true }>('cancel_job', { job_id: jobId });

/** URL assinada (1h) do MP4 renderizado pelo agente. */
export const getAgentJobDownloadUrl = async (jobId: string): Promise<string> => {
  const { url } = await callAgent<{ url: string; path: string }>('signed_download', { job_id: jobId });
  return url;
};
