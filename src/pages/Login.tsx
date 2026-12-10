import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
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
  const { user, isReady, isLoading, googleClientId, setGoogleClientId, login, logout } = useAuth();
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

  useEffect(() => {
    if (!isReady || !user?.email) {
      setCheck('idle');
      return;
    }
    void runCheck();
  }, [isReady, user?.email, runCheck]);

  const checking = check === 'checking';

  return (
    <div className="min-h-screen w-full flex flex-col items-center justify-center bg-[#080D1A] px-4 py-10">
      <main className="w-full max-w-md flex flex-col gap-6">
        <header className="flex flex-col items-center gap-3 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-orange-500 text-slate-950 shadow-lg shadow-orange-500/20">
            <Zap aria-hidden="true" className="h-8 w-8" />
          </span>
          <div>
            <h1 className="text-2xl font-bold text-white">{strings.appName}</h1>
            <p className="mt-1 text-sm text-slate-400">{strings.login.subtitle}</p>
          </div>
        </header>

        <section className="rounded-2xl border border-white/10 bg-[#0F1629] p-6 sm:p-8 shadow-2xl flex flex-col gap-5">
          {!isReady || checking ? (
            <div role="status" aria-live="polite" className="flex flex-col items-center gap-3 py-6 text-slate-400">
              <Loader2 aria-hidden="true" className="h-7 w-7 animate-spin text-orange-500" />
              <span className="text-sm">
                {!isReady ? strings.login.sessionChecking : strings.login.checking}
              </span>
            </div>
          ) : check === 'denied' ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-red-500/10 text-red-400">
                  <ShieldAlert aria-hidden="true" className="h-5 w-5" />
                </span>
                <div>
                  <h2 className="text-base font-bold text-white">{strings.login.deniedTitle}</h2>
                  <p className="mt-1 text-sm text-slate-400">{strings.login.deniedBody}</p>
                </div>
              </div>
              {user?.email && (
                <p className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-slate-300 break-all">
                  {user.email}
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px] border-white/10 bg-white/5 text-white hover:bg-white/10"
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
                <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2">
                  <p className="text-sm font-medium text-red-300">{strings.login.errorTitle}</p>
                  <p className="mt-1 text-xs text-red-200/80">{strings.login.errorBody}</p>
                  {detail && (
                    <p className="mt-2 text-xs text-red-200/60 break-words">{detail}</p>
                  )}
                </div>
              )}

              <Button
                type="button"
                className="min-h-[48px] w-full gap-2 bg-orange-500 text-base font-semibold text-slate-950 hover:bg-orange-400"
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

              {check === 'error' && (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px] border-white/10 bg-white/5 text-white hover:bg-white/10"
                  onClick={() => void runCheck()}
                >
                  {strings.login.retry}
                </Button>
              )}
            </div>
          )}

          {isReady && !googleClientId && (
            <div className="flex flex-col gap-2 border-t border-white/10 pt-4">
              <label htmlFor="google-client-id" className="text-xs font-medium text-slate-400">
                {strings.login.clientIdLabel}
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id="google-client-id"
                  value={clientIdInput}
                  onChange={(event) => setClientIdInput(event.target.value)}
                  placeholder="000000000000-xxxxxxxx.apps.googleusercontent.com"
                  autoComplete="off"
                  className="min-h-[44px] border-white/10 bg-black/20 text-white placeholder:text-slate-600"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-[44px] shrink-0 border-white/10 bg-white/5 text-white hover:bg-white/10"
                  disabled={!clientIdInput.trim()}
                  onClick={() => void setGoogleClientId(clientIdInput.trim())}
                >
                  {strings.login.clientIdSave}
                </Button>
              </div>
              <p className="text-xs text-slate-500">{strings.login.clientIdHelp}</p>
            </div>
          )}
        </section>

        <p className="text-center text-xs text-slate-500">{strings.login.footer}</p>
      </main>
    </div>
  );
};
