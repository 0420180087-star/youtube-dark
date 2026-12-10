import React, { createContext, useContext, useState, useEffect } from 'react';
import { UserProfile, YouTubeChannel } from '../types';
import {
  loadEncryptedJSON,
  loadEncryptedString,
  saveEncryptedJSON,
  saveEncryptedString,
} from '../services/securityService';
import {
  callRefreshTokenFull,
  isAccessTokenValid,
  ACCESS_TOKEN_STORAGE_KEY,
  LOGIN_TOKEN_STORAGE_KEY,
  NEEDS_RECONNECT_KEY,
} from '../services/youtubeAuthService';
import { upsertCloudProfile } from '../services/projectDataService';
import { toast } from '../hooks/use-toast';

declare const google: any;

interface AuthContextType {
  user: UserProfile | null;
  isLoading: boolean;
  /** true quando a sessão local terminou de ser carregada (evita redirect precoce). */
  isReady: boolean;
  googleClientId: string;
  youtubeChannel: YouTubeChannel | null;
  accessToken: string | null;
  /** true quando o Google revogou o refresh_token — app precisa reconectar */
  needsYoutubeReconnect: boolean;

  setGoogleClientId: (id: string) => void;
  login: () => Promise<void>;
  logout: () => void;
  connectYoutube: (projectId?: string) => Promise<void>;
  disconnectYoutube: () => void;
  refreshYouTubeToken: (projectId?: string) => Promise<string | null>;
  setYoutubeToken: (token: string) => Promise<void>;
  setYoutubeChannelData: (channel: YouTubeChannel | null) => Promise<void>;
  clearReconnectFlag: () => void;
}

// Mantém o MESMO objeto de contexto entre recargas a quente do editor: sem
// isso, editar este arquivo recriava o contexto e o ProjectProvider (ainda com
// a referência antiga) quebrava com "useAuth must be used within an AuthProvider".
const g = globalThis as any;
const AuthContext: React.Context<AuthContextType | undefined> =
  g.__dsAuthContext || (g.__dsAuthContext = createContext<AuthContextType | undefined>(undefined));

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [youtubeChannel, setYoutubeChannel] = useState<YouTubeChannel | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [googleClientId, setGoogleClientIdState] = useState('');
  const [needsYoutubeReconnect, setNeedsYoutubeReconnect] = useState(
    () => localStorage.getItem(NEEDS_RECONNECT_KEY) === '1'
  );
  const configuredGoogleClientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();

  const persistAccessToken = async (token: string) => {
    setAccessToken(token);
    setNeedsYoutubeReconnect(false);
    localStorage.removeItem(NEEDS_RECONNECT_KEY);
    try {
      await saveEncryptedString(ACCESS_TOKEN_STORAGE_KEY, token);
    } catch (e) {
      console.warn('[Auth] Não foi possível salvar token localmente:', e);
    }
  };

  useEffect(() => {
    const initAuth = async () => {
      try {
        const clientId = configuredGoogleClientId || await loadEncryptedString('ds_google_client_id');
        if (clientId) setGoogleClientIdState(clientId);

        const profile = await loadEncryptedJSON<UserProfile>('ds_user_profile');
        if (profile?.email) {
          setUser(profile);
        }

        const channel = await loadEncryptedJSON<YouTubeChannel>('ds_youtube_channel');
        if (channel?.id) setYoutubeChannel(channel);

        // ── Auto-refresh na inicialização ────────────────────────────────────
        //
        // Passa project_id vazio ('') para que a edge function use a camada B
        // (busca o refresh_token mais recente do usuário), independente de qual
        // projeto foi autenticado. Isso resolve o problema de reconexão diária.
        //
        // Fluxo:
        //   1. Tenta renovar via Supabase Edge Function (usa refresh_token salvo)
        //   2. Se a edge function retornar needsReconnect=true (invalid_grant),
        //      marca a flag para a UI exibir o aviso uma única vez
        //   3. Se falhar por rede, restaura o token cacheado se ainda for válido
        //
        // SECURITY (revisão 2026-12-08): a Edge Function refresh-token agora
        // exige prova de identidade (google_token). Antes de pedir a
        // renovação, tenta renovar em silêncio o token do login (GIS,
        // sem prompt) para que a prova exista e esteja válida. Se não der,
        // a chamada abaixo ainda tenta com o token guardado; se ele estiver
        // vencido, a função recusa e caímos no fluxo de token cacheado /
        // aviso de reconexão que já existia.
        try {
          const { renewGoogleToken } = await import('../services/userDataService');
          await renewGoogleToken(false, profile.email);
        } catch { /* segue com o token guardado */ }

        let freshTokenSet = false;
        if (profile?.email) {
          const result = await callRefreshTokenFull('', profile.email, clientId || undefined);

          if (result.accessToken) {
            await persistAccessToken(result.accessToken);
            freshTokenSet = true;
            console.log('[Auth] ✅ Token renovado automaticamente na inicialização');
          } else if (result.needsReconnect) {
            // refresh_token foi revogado pelo Google (invalid_grant)
            // Acontece se: usuário removeu permissão no Google Account settings,
            // ou o token ficou sem uso por 6 meses (muito raro com o cron ativo)
            setNeedsYoutubeReconnect(true);
            localStorage.setItem(NEEDS_RECONNECT_KEY, '1');
            console.warn('[Auth] ⚠️ refresh_token revogado — usuário precisa reconectar o YouTube');
          }
        }

        if (!freshTokenSet) {
          const cached = await loadEncryptedString(ACCESS_TOKEN_STORAGE_KEY);
          if (cached && (await isAccessTokenValid(cached))) {
            setAccessToken(cached);
            console.log('[Auth] Cached token válido — restaurado.');
          } else if (cached) {
            localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
            console.log('[Auth] Cached token expirado — descartado.');
          }
        }

        // ── Renovação do token do LOGIN (identidade do app) ──────────────────
        //
        // Antes só o token do CANAL era renovado no boot; o do login vencia em
        // ~1h e as leituras/gravações de chaves (user-data) falhavam com 401
        // mesmo com o usuário visivelmente logado.
        try {
          const loginToken = await loadEncryptedString(LOGIN_TOKEN_STORAGE_KEY);
          if (!loginToken || !(await isAccessTokenValid(loginToken))) {
            const { renewGoogleToken } = await import('../services/userDataService');
            const freshLogin = await renewGoogleToken(false, profile?.email);
            if (freshLogin) console.log('[Auth] ✅ Token do LOGIN renovado silenciosamente na inicialização');
          }
        } catch (e) {
          console.warn('[Auth] Renovação silenciosa do login indisponível agora:', e);
        }
      } catch (e) {
        console.error('Auth init failed:', e);
      } finally {
        setIsReady(true);
      }
    };

    initAuth();
  }, []);

  const setGoogleClientId = async (id: string) => {
    if (configuredGoogleClientId) {
      setGoogleClientIdState(configuredGoogleClientId);
      return;
    }
    const cleanId = id.trim();
    await saveEncryptedString('ds_google_client_id', cleanId);
    setGoogleClientIdState(cleanId);
  };

  const login = async () => {
    setIsLoading(true);

    const activeClientId = googleClientId ? googleClientId.trim() : '';

    if (!activeClientId) {
      toast({
        title: 'Configuração incompleta',
        description: 'Informe o Google Client ID nas Configurações.',
        variant: 'destructive',
      });
      setIsLoading(false);
      return;
    }

    if (typeof google === 'undefined') {
      let loaded = false;
      for (let i = 0; i < 10; i++) {
        await new Promise(r => setTimeout(r, 500));
        if (typeof google !== 'undefined') { loaded = true; break; }
      }
      if (!loaded) {
        toast({
          title: 'O Google não carregou',
          description: 'Verifique sua conexão e recarregue a página.',
          variant: 'destructive',
        });
        setIsLoading(false);
        return;
      }
    }

    try {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: activeClientId,
        scope: 'https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/userinfo.email',
        callback: async (tokenResponse: any) => {
          if (tokenResponse && tokenResponse.access_token) {
            await fetchUserProfile(tokenResponse.access_token);
          }
          setIsLoading(false);
        },
        error_callback: (err: any) => {
          console.error('GIS Error:', err);
          setIsLoading(false);
        },
      });

      client.requestAccessToken();
    } catch (e: any) {
      console.error('Auth Crash', e);
      setIsLoading(false);
    }
  };

  const fetchUserProfile = async (token: string) => {
    try {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Failed to fetch profile');
      const data = await res.json();
      const profile: UserProfile = {
        name: data.name,
        email: data.email,
        picture: data.picture,
      };
      setUser(profile);

      await saveEncryptedJSON('ds_user_profile', profile);

      // Persiste o token do login básico imediatamente — já provado válido
      // (acabou de responder ao userinfo acima) e suficiente para a Edge
      // Function de configurações, que exige apenas QUALQUER token Google
      // válido, não necessariamente com escopo do YouTube. Sem isso, salvar
      // as chaves de API (Gemini/Pexels) ficava bloqueado até o usuário
      // conectar o YouTube pelo menos uma vez — mesmo já estando logado.
      await persistAccessToken(token);
      // Identidade separada: este token é SEMPRE da conta de login.
      try { await saveEncryptedString(LOGIN_TOKEN_STORAGE_KEY, token); } catch { /* ignore */ }

      if (profile.email) {
        try {
          // user_profiles só via Edge Function project-data (e-mail do token).
          const { error } = await upsertCloudProfile(profile.name || '', profile.picture || '');
          if (error) console.warn('[Supabase] Falha ao salvar perfil:', error.message);
        } catch (e) {
          console.warn('[Supabase] Falha ao salvar perfil:', e);
        }
      }

      // Se o usuário já conectou o YouTube antes, troca pelo token com esse
      // escopo assim que disponível — melhor esforço, silencioso.
      try {
        const check = await callRefreshTokenFull('', profile.email, googleClientId || undefined);
        if (check.accessToken) {
          await persistAccessToken(check.accessToken);
        }
      } catch (e) {
        console.warn('[Auth] Verificação pós-login falhou:', e);
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Authorization Code Flow com offline+consent → exchange-code salva
  // o refresh_token em project_auth (Supabase).
  const triggerYoutubeOAuth = async (projectId: string, userEmail: string) => {
    const activeClientId = googleClientId?.trim();
    if (!activeClientId) {
      toast({
        title: 'Google Client ID ausente',
        description: 'Configure o Client ID nas Configurações antes de conectar o YouTube.',
        variant: 'destructive',
      });
      return;
    }
    const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
    const redirectUri = window.location.origin + base + '/oauth/callback';

    const state = crypto.randomUUID();
    sessionStorage.setItem('yt_oauth_pending', JSON.stringify({
      state,
      projectId,
      userEmail,
      clientId: activeClientId,
      redirectUri,
    }));

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', activeClientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', [
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.readonly',
    ].join(' '));
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('include_granted_scopes', 'true');
    authUrl.searchParams.set('state', state);

    window.location.href = authUrl.toString();
  };

  const connectYoutube = async (projectId?: string) => {
    if (!user) { await login(); return; }
    await triggerYoutubeOAuth(projectId || 'default', user.email);
  };

  const refreshYouTubeToken = async (projectId?: string): Promise<string | null> => {
    const result = await callRefreshTokenFull(projectId || '', user?.email, googleClientId || undefined);
    if (result.accessToken) {
      await persistAccessToken(result.accessToken);
      return result.accessToken;
    }
    if (result.needsReconnect) {
      setNeedsYoutubeReconnect(true);
      localStorage.setItem(NEEDS_RECONNECT_KEY, '1');
    }
    if (accessToken && await isAccessTokenValid(accessToken)) return accessToken;

    try {
      const cached = await loadEncryptedString(ACCESS_TOKEN_STORAGE_KEY);
      if (cached && await isAccessTokenValid(cached)) {
        setAccessToken(cached);
        return cached;
      }
    } catch (e) {
      console.warn('[Auth] Falha ao validar token cacheado:', e);
    }

    return null;
  };

  // IMPORTANTE: nunca chamar google.accounts.oauth2.revoke aqui. Revogar um
  // access_token revoga a AUTORIZAÇÃO INTEIRA no Google — inclusive o
  // refresh_token salvo na nuvem que a automação usa para postar. Era isso que
  // fazia o canal "desconectar sozinho" (invalid_grant / HTTP 401) depois que o
  // usuário saía e entrava de novo no app.
  const disconnectYoutube = () => {
    setYoutubeChannel(null);
    setAccessToken(null);
    setNeedsYoutubeReconnect(false);
    localStorage.removeItem('ds_youtube_channel');
    localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
    localStorage.removeItem(NEEDS_RECONNECT_KEY);
  };

  const logout = () => {
    // Sair só limpa a sessão local; a conexão do canal na nuvem continua
    // valendo para a automação.
    disconnectYoutube();
    setUser(null);
    localStorage.removeItem('ds_user_profile');
    localStorage.removeItem(LOGIN_TOKEN_STORAGE_KEY);
  };

  const setYoutubeToken = async (token: string) => {
    await persistAccessToken(token);
  };

  const setYoutubeChannelData = async (channel: YouTubeChannel | null) => {
    setYoutubeChannel(channel);
    if (channel?.id) {
      await saveEncryptedJSON('ds_youtube_channel', channel);
    } else {
      localStorage.removeItem('ds_youtube_channel');
    }
  };

  const clearReconnectFlag = () => {
    setNeedsYoutubeReconnect(false);
    localStorage.removeItem(NEEDS_RECONNECT_KEY);
  };

  return (
    <AuthContext.Provider value={{
      user, isLoading, isReady, googleClientId, youtubeChannel, accessToken,
      needsYoutubeReconnect,
      setGoogleClientId, login, logout, connectYoutube, disconnectYoutube,
      refreshYouTubeToken, setYoutubeToken, setYoutubeChannelData, clearReconnectFlag,
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};
