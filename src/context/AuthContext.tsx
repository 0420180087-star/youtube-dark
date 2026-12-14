import React, { createContext, useContext, useState, useEffect } from 'react';
import { UserProfile } from '../types';
import { strings } from '../lib/strings';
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
import { buildYouTubeAuthUrl } from '../lib/youtubeOAuth';
import { toast } from '../hooks/use-toast';

declare const google: any;

interface AuthContextType {
  user: UserProfile | null;
  isLoading: boolean;
  /** true quando a sessão local terminou de ser carregada (evita redirect precoce). */
  isReady: boolean;
  googleClientId: string;
  reconnectProject: string | null;
  loginError: string;
  acceptLogin: (token: string) => Promise<void>;

  setGoogleClientId: (id: string) => Promise<void>;
  login: () => Promise<void>;
  logout: () => void;
  connectYoutube: (projectId: string) => Promise<void>;
  refreshYouTubeToken: (projectId: string, channelId: string) => Promise<string | null>;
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
  const [loginError, setLoginError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [googleClientId, setGoogleClientIdState] = useState('');
  const [reconnectProject, setReconnectProject] = useState<string | null>(null);
  const configuredGoogleClientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();

  useEffect(() => {
    const initAuth = async () => {
      try {
        const clientId = configuredGoogleClientId || await loadEncryptedString('ds_google_client_id');
        if (clientId) setGoogleClientIdState(clientId);

        const profile = await loadEncryptedJSON<UserProfile>('ds_user_profile');
        if (profile?.email) {
          setUser(profile);
        }

        if (!profile?.email || new URLSearchParams(location.search).get('state')?.startsWith('panel.')) return;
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
    setLoginError('');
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

    const timeout = window.setTimeout(() => {
      setLoginError(strings.login.popupFailed);
      setIsLoading(false);
    }, 45000);
    try {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: activeClientId,
        scope: 'https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/userinfo.email',
        callback: async (tokenResponse: any) => {
          window.clearTimeout(timeout);
          if (tokenResponse?.access_token) {
            await fetchUserProfile(tokenResponse.access_token).catch(() => setLoginError(strings.login.loginFailed));
          } else setLoginError(strings.login.loginFailed);
          setIsLoading(false);
        },
        error_callback: () => {
          window.clearTimeout(timeout);
          setLoginError(strings.login.popupFailed);
          setIsLoading(false);
        },
      });

      client.requestAccessToken();
    } catch (e: any) {
      window.clearTimeout(timeout);
      setLoginError(strings.login.popupFailed);
      setIsLoading(false);
    }
  };

  const fetchUserProfile = async (token: string) => {
    try {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error('Failed to fetch profile');
      const data = await res.json();
      const profile: UserProfile = {
        name: data.name,
        email: data.email,
        picture: data.picture,
      };
      if (!profile.email) throw new Error(strings.login.loginFailed);
      await saveEncryptedString(LOGIN_TOKEN_STORAGE_KEY, token);
      await saveEncryptedJSON('ds_user_profile', profile);
      setUser(profile);

      // O espelho do perfil não deve bloquear a conclusão do login.
      void upsertCloudProfile(profile.name || '', profile.picture || '')
        .then(({ error }) => { if (error) console.warn('[Supabase] Falha ao salvar perfil.'); })
        .catch(() => console.warn('[Supabase] Perfil indisponível.'));
    } catch {
      throw new Error(strings.login.loginFailed);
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

    // `select_account` é obrigatório para conectar canais de contas diferentes
    // da conta de login: sem ele o Google reaproveita a sessão ativa e o dono
    // não consegue escolher outra conta.
    window.location.href = buildYouTubeAuthUrl({
      clientId: activeClientId,
      redirectUri,
      state,
    });
  };

  const connectYoutube = async (projectId: string) => {
    if (!user || !projectId || projectId === 'default') return;
    await triggerYoutubeOAuth(projectId, user.email);
  };

  const refreshYouTubeToken = async (projectId: string, channelId: string) => {
    if (!projectId || !channelId) return null;
    const result = await callRefreshTokenFull(projectId, user?.email, googleClientId, channelId);
    if (result.needsReconnect) setReconnectProject(projectId);
    if (result.accessToken) setReconnectProject(prev => prev === projectId ? null : prev);
    return result.accessToken;
  };

  const logout = () => {
    // Sair só limpa a sessão local; a conexão do canal na nuvem continua
    // valendo para a automação.
    setReconnectProject(null);
    localStorage.removeItem('ds_youtube_channel');
    localStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
    localStorage.removeItem(NEEDS_RECONNECT_KEY);
    setUser(null);
    localStorage.removeItem('ds_user_profile');
    localStorage.removeItem(LOGIN_TOKEN_STORAGE_KEY);
  };

  return (
    <AuthContext.Provider value={{
      user, isLoading, isReady, googleClientId, loginError, acceptLogin: fetchUserProfile,
      setGoogleClientId, login, logout, connectYoutube, refreshYouTubeToken,
      reconnectProject, clearReconnectFlag: () => setReconnectProject(null),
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
