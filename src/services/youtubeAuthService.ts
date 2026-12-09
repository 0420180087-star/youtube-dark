/**
 * youtubeAuthService — wrapper around the Supabase Edge Function `refresh-token`.
 * Centralises the fetch + headers + error handling used by AuthContext.
 */
import { loadEncryptedString } from './securityService';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const ACCESS_TOKEN_STORAGE_KEY = 'ds_youtube_access_token';
/**
 * Token do LOGIN no app (identidade do usuário). Fica separado do token do
 * YouTube porque o canal pode ser de OUTRA conta Google — usar o token do
 * canal para salvar as chaves gravava tudo no e-mail do canal, e a automação
 * (que procura pelo e-mail do dono do projeto) encontrava a linha vazia.
 */
export const LOGIN_TOKEN_STORAGE_KEY = 'ds_login_access_token';
export const NEEDS_RECONNECT_KEY = 'ds_yt_needs_reconnect';

export interface RefreshResult {
  accessToken: string | null;
  /** true quando o Google retornou invalid_grant — refresh_token foi revogado */
  needsReconnect: boolean;
    errorMessage?: string;
}

/**
 * Chama a edge function refresh-token.
 * Retorna { accessToken, needsReconnect }.
 * Nunca lança exceção — erros de rede viram accessToken: null.
 */
export const callRefreshToken = async (
    projectId: string,
    userEmail: string | null | undefined,
    clientId?: string,
): Promise<string | null> => {
    const result = await callRefreshTokenFull(projectId, userEmail, clientId);
    return result.accessToken;
};

/**
 * Token do login (ou do canal) já guardado neste navegador, para provar à
 * Edge Function refresh-token que quem pede a renovação é o dono da conta.
 * Sem ele a função recusa (ver supabase/functions/refresh-token).
 * Carregado aqui — e não via userDataService — para não criar import
 * circular (userDataService importa deste arquivo).
 */
const loadProofToken = async (): Promise<string | null> => {
  try {
    return (await loadEncryptedString(LOGIN_TOKEN_STORAGE_KEY))
      || (await loadEncryptedString(ACCESS_TOKEN_STORAGE_KEY));
  } catch {
    return null;
  }
};

export const callRefreshTokenFull = async (
    projectId: string,
    userEmail: string | null | undefined,
    clientId?: string,
): Promise<RefreshResult> => {
    if (!SUPABASE_URL || !SUPABASE_ANON) {
        return { accessToken: null, needsReconnect: false, errorMessage: 'Supabase não configurado: VITE_SUPABASE_URL ou VITE_SUPABASE_ANON_KEY ausente.' };
    }
    if (!userEmail) {
        return { accessToken: null, needsReconnect: false, errorMessage: 'Usuário sem e-mail. Faça login novamente.' };
    }
    try {
        const googleToken = await loadProofToken();
        const res = await fetch(`${SUPABASE_URL}/functions/v1/refresh-token`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${SUPABASE_ANON}`,
            },
            body: JSON.stringify({ project_id: projectId, user_email: userEmail, client_id: clientId, google_token: googleToken }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
            const needsReconnect = data?.needsReconnect === true;
            if (needsReconnect) {
                // Marca no localStorage para a UI mostrar o aviso
                localStorage.setItem(NEEDS_RECONNECT_KEY, '1');
            }
            return { accessToken: null, needsReconnect, errorMessage: data?.error || data?.message };
        }

        // Sucesso — limpa flag caso estivesse marcado
        localStorage.removeItem(NEEDS_RECONNECT_KEY);
        return { accessToken: data?.access_token ?? null, needsReconnect: false };
    } catch {
        return { accessToken: null, needsReconnect: false, errorMessage: 'Falha de rede ao renovar token do YouTube' };
    }
};

/**
 * Lightweight Google tokeninfo check. Returns true if the access token is
 * still valid. Used to decide whether to restore a cached token at boot.
 *
 * SECURITY (revisão 2026-12-08): o token vai no cabeçalho Authorization,
 * nunca na query string (?access_token=...). Na URL ele vazava para logs
 * de servidor/proxy, histórico do navegador e cabeçalho Referer.
 */
export const isAccessTokenValid = async (token: string): Promise<boolean> => {
    try {
        const res = await fetch(
            'https://www.googleapis.com/oauth2/v3/tokeninfo',
            { headers: { Authorization: `Bearer ${token}` } },
        );
        return res.ok;
    } catch {
        return false;
    }
};
