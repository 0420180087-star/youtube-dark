import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { startPanelLogin, finishPanelLogin } from '../services/panelLogin';
import { Loader2, LogIn, ShieldAlert, Zap } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { whoAmI } from '../services/userDataService';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { strings } from '../lib/strings';

type CheckState = 'idle' | 'checking' | 'denied' | 'error';

/**
 * Login — única porta de entrada do app.
 *
 * Depois do login Google, o e-mail verificado é conferido na Edge Function
 * `whoami` contra o OWNER_EMAIL. Conta diferente não entra: o painel mostra o
 * aviso e oferece sair. As Edge Functions recusam a conta por conta própria,
 * então esta tela é apenas a experiência — a trava real é no servidor.
 */
export const Login: React.FC = () => {
  const { user, isReady, isLoading, googleClientId, setGoogleClientId, login, logout, loginError, acceptLogin } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const rawFrom = (location.state as { from?: unknown } | null)?.from;
  const from =
    typeof rawFrom === 'string' && rawFrom.startsWith('/') && !rawFrom.startsWith('//')
      ? rawFrom
      : '/';

  const [check, setCheck] = useState<CheckState>('idle');
  const [detail, setDetail] = useState('');
  const [clientIdInput, setClientIdInput] = useState('');
  const requestId = useRef(0);

  const runCheck = useCallback(async () => {
    if (!user?.email) {
      setCheck('idle');
      return;
    }
    const id = ++requestId.current;
    setCheck('checking');
    setDetail('');
    try {
      const result = await whoAmI();
      if (requestId.current !== id) return;
      if (result.is_owner) {
        navigate(from, { replace: true });
      } else {
        setCheck('denied');
      }
    } catch (e) {
      if (requestId.current !== id) return;
      setDetail(e instanceof Error ? e.message : String(e));
      setCheck('error');
    }
  }, [user?.email, from, navigate]);

  const receiving = useRef(false);
  useEffect(() => {
    if (isReady && location.pathname === '/oauth/callback' && !receiving.current) {
      receiving.current = true;
      const query = new URLSearchParams(location.search);
      window.history.replaceState(window.history.state, '', window.location.pathname);
      setCheck('checking');
      void finishPanelLogin(query).then(acceptLogin).then(() => navigate('/', { replace: true }))
        .catch(() => navigate('/entrar', { replace: true, state: { failed: true } }));
      return;
    }
    if (receiving.current && location.pathname === '/oauth/callback') return;
    if (!isReady || !user?.email) {
      setCheck('idle');
      return;
    }
    void runCheck();
  }, [isReady, user?.email, runCheck, location.pathname, location.search, navigate, acceptLogin]);

  const checking = check === 'checking';

  return (
    <div className="flex min-h-screen w-full flex-col items-center justify-center bg-background bg-page-glow px-4 py-10">
      <main className="flex w-full max-w-md flex-col gap-6">
        <header className="flex flex-col items-center gap-3 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-gradient text-brand-foreground shadow-lg shadow-brand/20">
            <Zap aria-hidden="true" className="h-8 w-8" />
          </span>
          <div>
            <h1 className="font-display text-2xl font-bold text-strong">{strings.appName}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{strings.login.subtitle}</p>
          </div>
        </header>

        <section className="surface-card flex flex-col gap-5 p-6 sm:p-8">
          {!isReady || checking ? (
            <div role="status" aria-live="polite" className="flex flex-col items-center gap-3 py-6 text-muted-foreground">
              <Loader2 aria-hidden="true" className="h-7 w-7 animate-spin text-brand" />
              <span className="text-sm">
                {!isReady ? strings.login.sessionChecking : strings.login.checking}
              </span>
            </div>
          ) : check === 'denied' ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-danger/10 text-danger-soft">
                  <ShieldAlert aria-hidden="true" className="h-5 w-5" />
                </span>
                <div>
                  <h2 className="text-base font-bold text-strong">{strings.login.deniedTitle}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">{strings.login.deniedBody}</p>
                </div>
              </div>
              {user?.email && (
                <p className="break-all rounded-lg border border-border bg-background/60 px-3 py-2 text-sm text-foreground">
                  {user.email}
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px]"
                onClick={() => {
                  logout();
                  setCheck('idle');
                }}
              >
                {strings.login.logout}
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {check === 'error' && (
                <div className="rounded-lg border border-danger/25 bg-danger/10 px-3 py-2">
                  <p className="text-sm font-medium text-danger-soft">{strings.login.errorTitle}</p>
                  <p className="mt-1 text-xs text-danger-soft">{strings.login.errorBody}</p>
                  {detail && (
                    <p className="mt-2 break-words text-xs text-danger-soft">{detail}</p>
                  )}
                </div>
              )}

              <Button
                type="button"
                className="min-h-[48px] w-full gap-2 text-base font-semibold"
                disabled={isLoading || checking}
                onClick={() => void login()}
              >
                {isLoading ? (
                  <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" />
                ) : (
                  <LogIn aria-hidden="true" className="h-5 w-5" />
                )}
                {strings.login.googleButton}
              </Button>
              {(loginError || location.state?.failed || detail && check === 'idle') && (
                <p role="alert" className="text-sm text-danger-soft">{loginError || strings.login.loginFailed}</p>
              )}
              {googleClientId && <Button type="button" variant="outline" className="min-h-[44px]"
                onClick={() => void startPanelLogin(googleClientId).catch(() => setDetail(strings.login.loginFailed))}>
                {strings.login.sameTab}
              </Button>}
              {check === 'error' && (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px]"
                  onClick={() => void runCheck()}
                >
                  {strings.login.retry}
                </Button>
              )}
            </div>
          )}

          {isReady && !googleClientId && (
            <div className="flex flex-col gap-2 border-t border-border pt-4">
              <label htmlFor="google-client-id" className="text-xs font-medium text-muted-foreground">
                {strings.login.clientIdLabel}
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id="google-client-id"
                  value={clientIdInput}
                  onChange={(event) => setClientIdInput(event.target.value)}
                  placeholder="000000000000-xxxxxxxx.apps.googleusercontent.com"
                  autoComplete="off"
                  className="min-h-[44px]"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px] shrink-0"
                  disabled={!clientIdInput.trim()}
                  onClick={() => void setGoogleClientId(clientIdInput.trim())}
                >
                  {strings.login.clientIdSave}
                </Button>
              </div>
              <p className="text-xs text-subtle">{strings.login.clientIdHelp}</p>
            </div>
          )}
        </section>

      </main>
    </div>
  );
};
