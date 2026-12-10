import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Loader2, ShieldAlert, RefreshCw, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { whoAmI } from '../services/userDataService';
import { strings } from '../lib/strings';

type GateState = 'checking' | 'owner' | 'denied' | 'error';

const FullScreenLoader: React.FC<{ label: string }> = ({ label }) => (
  <div
    role="status"
    aria-live="polite"
    className="min-h-screen w-full flex flex-col items-center justify-center gap-3 bg-[#080D1A] text-slate-400"
  >
    <Loader2 aria-hidden="true" className="w-8 h-8 animate-spin text-orange-500" />
    <span className="text-sm">{label}</span>
  </div>
);

/**
 * RequireOwner — barreira de acesso do app.
 *
 * O e-mail do token do Google é conferido na Edge Function `whoami` contra o
 * OWNER_EMAIL do servidor. Falha fechada: sem confirmação positiva, nada do
 * app é renderizado. A proteção real está nas Edge Functions; esta camada é
 * só a experiência de acesso.
 */
export const RequireOwner: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isReady, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState<GateState>('checking');
  const [detail, setDetail] = useState('');
  const requestId = useRef(0);

  const check = useCallback(async () => {
    if (!user?.email) return;
    const id = ++requestId.current;
    setState('checking');
    setDetail('');
    try {
      const result = await whoAmI();
      if (requestId.current !== id) return;
      setState(result.is_owner ? 'owner' : 'denied');
    } catch (e) {
      if (requestId.current !== id) return;
      setDetail(e instanceof Error ? e.message : String(e));
      setState('error');
    }
  }, [user?.email]);

  useEffect(() => {
    if (!isReady || !user?.email) return;
    void check();
  }, [isReady, user?.email, check]);

  if (!isReady) return <FullScreenLoader label={strings.ownerGate.checkingSession} />;
  if (!user) {
    return (
      <Navigate
        to="/entrar"
        replace
        state={{ from: location.pathname + location.search }}
      />
    );
  }
  if (state === 'owner') return <>{children}</>;
  if (state === 'checking') return <FullScreenLoader label={strings.ownerGate.checkingAccess} />;

  const denied = state === 'denied';

  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-[#080D1A] px-4 py-10">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0F1629] p-6 sm:p-8 shadow-2xl flex flex-col gap-5">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-red-500/10 text-red-400">
            <ShieldAlert aria-hidden="true" className="h-6 w-6" />
          </span>
          <div>
            <h1 className="text-lg font-bold text-white">
              {denied ? strings.ownerGate.deniedTitle : strings.ownerGate.errorTitle}
            </h1>
            <p className="text-sm text-slate-400">
              {denied ? strings.ownerGate.deniedBody : strings.ownerGate.errorBody}
            </p>
          </div>
        </div>

        {denied && user.email && (
          <p className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-slate-300 break-all">
            {user.email}
          </p>
        )}

        {!denied && detail && (
          <p className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-xs text-slate-400 break-words">
            {detail}
          </p>
        )}

        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => void check()}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            {strings.ownerGate.retry}
          </button>
          <button
            type="button"
            onClick={() => {
              logout();
              navigate('/entrar', { replace: true });
            }}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors hover:bg-orange-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-300"
          >
            <LogOut aria-hidden="true" className="h-4 w-4" />
            {strings.ownerGate.logout}
          </button>
        </div>
      </div>
    </div>
  );
};
