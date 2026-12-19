/**
 * userDataService — ponte do navegador para a Edge Function `user-data`.
 *
 * As tabelas `user_settings` e `project_auth` não são mais acessíveis com a
 * chave anon (contêm chaves de API e refresh tokens do YouTube). Todo acesso
 * do frontend passa por aqui, autenticado com o access_token do Google.
 */
import { loadEncryptedString, loadEncryptedJSON, saveEncryptedString } from './securityService';
import { LOGIN_TOKEN_STORAGE_KEY, isAccessTokenValid } from './youtubeAuthService';

export interface ProjectAuthStatus {
  project_id: string;
  has_refresh_token: boolean;
  token_status: string | null;
  token_error: string | null;
  youtube_channel_title: string | null;
}

const FUNCTIONS_URL = (() => {
  const url = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  return url ? `${url}/functions/v1/user-data` : '';
})();

// SEMPRE o token do login (conta do app) — nunca o do canal do YouTube.
const getGoogleToken = async (): Promise<string | null> => {
  try {
    return await loadEncryptedString(LOGIN_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
};

export const getAppEmail = async (): Promise<string> => {
  try {
    const p = await loadEncryptedJSON<{ email?: string }>('ds_user_profile');
    return (p?.email || '').trim().toLowerCase();
  } catch {
    return '';
  }
};

/**
 * Renova o access token do Google (GIS token client, silencioso quando o
 * usuário já consentiu). Retorna null se não for possível — nesse caso a UI
 * oferece o botão "Entrar novamente e sincronizar".
 */
export const renewGoogleToken = async (interactive = false, loginHint?: string): Promise<string | null> => {
  const g = (globalThis as any).google;
  if (!g?.accounts?.oauth2) return null;
  let clientId = '';
  try {
    clientId = (await loadEncryptedString('ds_google_client_id')) || '';
  } catch { /* sem client id */ }
  // O Client ID normalmente vem do build (VITE_GOOGLE_CLIENT_ID). Antes só o
  // valor digitado em Configurações era aceito, então quem usa o ID do build
  // nunca renovava: o token do LOGIN morria em ~1h e o app passava a "não
  // reconhecer" a sessão (user-data 401 e pacote de chaves recusado).
  if (!clientId) clientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
  if (!clientId) return null;
  // Alinha o localStorage: login e Agentes locais leem esta chave direto.
  try { await saveEncryptedString('ds_google_client_id', clientId); } catch { /* ignore */ }

  return new Promise<string | null>((resolve) => {
    let settled = false;
    const done = (v: string | null) => { if (!settled) { settled = true; resolve(v); } };
    try {
      const client = g.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: 'https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/userinfo.email',
        callback: async (resp: any) => {
          const token = resp?.access_token || null;
          if (token) {
            try {
              await saveEncryptedString(LOGIN_TOKEN_STORAGE_KEY, token);
            } catch { /* segue com o token em memória */ }
          }
          done(token);
        },
        error_callback: () => done(null),
      });
      const hint = loginHint ? { login_hint: loginHint } : {};
      client.requestAccessToken(interactive ? { prompt: 'select_account', ...hint } : { prompt: '', ...hint });
      setTimeout(() => done(null), 30_000);
    } catch {
      done(null);
    }
  });
};

async function postUserData(action: string, payload: Record<string, unknown>, token: string) {
  const res = await fetch(FUNCTIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || '',
    },
    body: JSON.stringify({ action, ...payload }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

// Cache curto da validação do token (evita tokeninfo a cada chamada).
let lastTokenCheck: { token: string; at: number } | null = null;
const TOKEN_CHECK_TTL_MS = 60_000;
const isTokenFresh = async (token: string | null): Promise<boolean> => {
  if (!token) return false;
  if (lastTokenCheck && lastTokenCheck.token === token && Date.now() - lastTokenCheck.at < TOKEN_CHECK_TTL_MS) return true;
  return isAccessTokenValid(token);
};

/**
 * Token do LOGIN pronto para uso: devolve o cache quando ainda vale e renova
 * em silêncio (GIS) quando venceu. Retorna null só quando o navegador não tem
 * sessão Google para renovar — aí a UI pede "Entrar novamente e sincronizar".
 */
export const getFreshLoginToken = async (loginHint?: string): Promise<string | null> => {
  const cached = await getGoogleToken();
  if (cached && (await isTokenFresh(cached))) return cached;
  const fresh = await renewGoogleToken(false, loginHint);
  if (fresh) return fresh;
  // Renovação silenciosa indisponível: aceita o cache se ele ainda responder.
  return cached && (await isAccessTokenValid(cached)) ? cached : null;
};

async function callUserData<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  if (!FUNCTIONS_URL) throw new Error('VITE_SUPABASE_URL não configurado');
  const appEmail = await getAppEmail();
  // expected_email: a função recusa gravar/ler se o token for de outra conta.
  payload = { ...payload, expected_email: appEmail || undefined };
  // Antes de gastar a chamada: token vencido → renova em silêncio AGORA
  // (antes só renovava depois de levar um 401, dobrando o erro).
  let token = await getFreshLoginToken(appEmail || undefined);
  if (!token) throw new Error('Sessão de login do app expirada — abra Configurações e clique em "Entrar novamente e sincronizar"');
  lastTokenCheck = { token, at: Date.now() };

  let { res, body } = await postUserData(action, payload, token);

  // 401 = token expirado/revogado. Renova uma vez e repete.
  if (res.status === 401) {
    const fresh = await renewGoogleToken(false, appEmail || undefined);
    if (fresh) {
      token = fresh;
      lastTokenCheck = { token, at: Date.now() };
      ({ res, body } = await postUserData(action, payload, fresh));
    }
  }

  if (!res.ok) {
    const detail = `${body?.error || 'user-data falhou'} (HTTP ${res.status})`;
    if (res.status === 401) throw new Error(`Sessão de login do app expirada — clique em "Entrar novamente e sincronizar" em Configurações. (${detail})`);
    throw new Error(detail);
  }
  return body as T;
}

export interface CloudSettings {
  /** E-mail em que a nuvem leu/gravou (o da sessão Google, não o digitado). */
  email?: string;
  count?: number;
  updated_at?: string | null;
  gemini_api_keys: string[];
  pexels_api_key: string | null;
  /** Vigia automático: token do GitHub salvo (nunca devolvido inteiro). */
  has_github_token?: boolean;
  github_token_masked?: string | null;
  github_repo?: string | null;
  /** Hermes: chave do API server salva (nunca devolvida inteira). */
  has_hermes_key?: boolean;
  hermes_key_masked?: string | null;
  hermes_api_url?: string | null;
  /** OpenCode: chave do CLI salva (nunca devolvida inteira). */
  has_opencode_key?: boolean;
  opencode_key_masked?: string | null;
  /** Ordem de fallback dos agentes locais (ex.: ['opencode','hermes']). */
  agent_priority?: AgentKind[];
  /** Modelo padrao do Hermes ("provider|modelo") salvo no painel. */
  hermes_model?: string | null;
  /** Skill padrao do Hermes (ex.: video-blender). */
  hermes_skill?: string | null;
  /** Quando o worker publicou a lista de modelos do Hermes. */
  hermes_models_updated_at?: string | null;
}

export type AgentKind = 'opencode' | 'hermes';

/** Modelos que o worker encontrou no Hermes (agrupados por provedor). */
export interface HermesModelSource {
  provider: string;
  models: string[];
}

export interface HermesModelCatalog {
  sources: HermesModelSource[];
  updated_at: string | null;
  default_model: string | null;
  skills?: string[];
  default_skill?: string | null;
}

export const getUserSettings = () => callUserData<CloudSettings>('get_settings');

/** Responde só sobre a própria sessão: e-mail verificado e se é o dono. */
export interface WhoAmI {
  email: string;
  is_owner: boolean;
}

export const whoAmI = () => callUserData<WhoAmI>('whoami');

export const saveUserSettings = (geminiApiKeys: string[], pexelsApiKey: string | null) =>
  callUserData<{ ok: true; email?: string; count?: number; updated_at?: string | null }>('save_settings', {
    gemini_api_keys: geminiApiKeys,
    pexels_api_key: pexelsApiKey,
  });

/** Salva o token do GitHub usado pelo vigia (pg_cron) para disparar o workflow. */
export const saveGithubDispatch = (githubToken: string, githubRepo: string) =>
  callUserData<{ ok: true; repo: string; has_token: boolean }>('save_github_dispatch', {
    github_token: githubToken,
    github_repo: githubRepo,
  });

export const clearGithubDispatch = () =>
  callUserData<{ ok: true }>('clear_github_dispatch');

/** Salva a URL + chave do API server do Hermes (usada pelo agente local). */
export const saveHermesKey = (hermesApiUrl: string, hermesApiKey: string) =>
  callUserData<{ ok: true; url: string; has_key: boolean; masked: string }>('save_hermes_key', {
    hermes_api_url: hermesApiUrl,
    hermes_api_key: hermesApiKey,
  });

export const clearHermesKey = () =>
  callUserData<{ ok: true }>('clear_hermes_key');

/** Salva a chave do CLI do OpenCode (usada pelo agente local). */
export const saveOpencodeKey = (opencodeApiKey: string) =>
  callUserData<{ ok: true; has_key: boolean; masked: string }>('save_opencode_key', {
    opencode_api_key: opencodeApiKey,
  });

export const clearOpencodeKey = () =>
  callUserData<{ ok: true }>('clear_opencode_key');

/** Ordem de uso dos agentes locais: o primeiro atende, os outros são fallback. */
export const saveAgentPriority = (agentPriority: AgentKind[]) =>
  callUserData<{ ok: true; agent_priority: AgentKind[] }>('save_agent_priority', {
    agent_priority: agentPriority,
  });

/**
 * Modelos que o worker viu no Hermes (provedor + lista). O Hermes roda no PC,
 * então o Supabase não alcança a API dele: quem publica a lista é o worker.
 */
export const getHermesModels = () =>
  callUserData<HermesModelCatalog>('hermes_models');

/** Modelo padrão do Hermes, formato "provider|modelo". */
export const saveHermesModel = (hermesModel: string | null) =>
  callUserData<{ ok: true; hermes_model: string | null }>('save_hermes_model', {
    hermes_model: hermesModel,
  });

/** Skill padrão do Hermes (ex.: "video-blender"). */
export const saveHermesSkill = (hermesSkill: string | null) =>
  callUserData<{ ok: true; hermes_skill: string | null }>('save_hermes_skill', {
    hermes_skill: hermesSkill,
  });

/** Dispara o workflow agora (botão do painel), sem esperar o cron. */
export const dispatchAutomationNow = () =>
  callUserData<{ ok: boolean; status: number; message: string }>('dispatch_now');

export const getProjectAuthStatuses = async (): Promise<ProjectAuthStatus[]> => {
  const { rows } = await callUserData<{ rows: ProjectAuthStatus[] }>('get_project_auth');
  return rows || [];
};

export const deleteProjectAuth = (projectId: string) =>
  callUserData<{ ok: true }>('delete_project_auth', { project_id: projectId });
