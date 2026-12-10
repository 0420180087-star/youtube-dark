/**
 * youtubeOAuth — monta a URL de autorização do Google para conectar um canal.
 *
 * O canal pode ser de QUALQUER conta Google; a restrição de acesso ao painel
 * é feita separadamente pelo owner gate no login. `select_account` sempre abre
 * o seletor de contas — sem ele o Google reaproveita a sessão ativa e fica
 * impossível conectar um canal de outra conta no mesmo navegador.
 */

export const YOUTUBE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
] as const;

export interface YouTubeAuthUrlParams {
  clientId: string;
  redirectUri: string;
  state: string;
}

export const buildYouTubeAuthUrl = ({ clientId, redirectUri, state }: YouTubeAuthUrlParams): string => {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', YOUTUBE_OAUTH_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  // consent = garante refresh_token; select_account = mostra o seletor de contas.
  url.searchParams.set('prompt', 'consent select_account');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', state);
  return url.toString();
};
