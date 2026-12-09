/**
 * YoutubeReconnectBanner — aviso quando o Google revogou o refresh_token
 * (invalid_grant). A reconexão SEMPRE precisa ser feita para um projeto
 * específico: a automação procura o refresh_token pelo id do projeto. Antes o
 * botão reconectava em um projeto "default", que a automação nunca lê — o
 * aviso sumia mas o projeto continuava sem token.
 */

import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface Props {
  projectId?: string;
}

export const YoutubeReconnectBanner: React.FC<Props> = ({ projectId }) => {
  const { needsYoutubeReconnect, connectYoutube, clearReconnectFlag, youtubeChannel } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [confirmingDismiss, setConfirmingDismiss] = useState(false);

  if (!needsYoutubeReconnect) return null;

  const currentProjectId = projectId || location.pathname.match(/\/project\/([^/]+)/)?.[1];
  const channelName = youtubeChannel?.title?.trim();

  const handleReconnect = () => {
    if (!currentProjectId) {
      navigate('/projects');
      return;
    }
    sessionStorage.setItem('yt_oauth_target_project', currentProjectId);
    connectYoutube(currentProjectId);
  };

  return (
    <div
      role="alert"
      aria-label="Autorização do YouTube expirada"
      className="w-full bg-amber-500/10 border-b border-amber-500/30 px-4 py-3 flex flex-wrap items-center gap-3"
    >
      <AlertTriangle aria-hidden="true" className="w-5 h-5 text-amber-400 shrink-0" />
      <p className="text-sm text-amber-100 flex-1 min-w-[220px]">
        A autorização do YouTube{channelName ? <> do canal <strong>{channelName}</strong></> : ''} expirou.
        Reconecte para continuar postando automaticamente — enquanto isso,{' '}
        <strong>vídeos agendados podem não postar</strong>.
        {!currentProjectId && ' A reconexão é feita dentro de cada projeto: abra o projeto do canal e clique em “Conectar canal”.'}
      </p>

      {confirmingDismiss ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-amber-100">
            Dispensar só esconde o aviso: a reconexão continua pendente e os vídeos agendados podem não postar.
          </span>
          <button
            type="button"
            onClick={clearReconnectFlag}
            className="min-h-[44px] px-4 py-2 rounded-lg border border-amber-400/50 text-sm font-medium text-amber-100 hover:bg-amber-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            Entendi, dispensar
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDismiss(false)}
            className="min-h-[44px] px-4 py-2 rounded-lg text-sm font-medium text-amber-200 hover:bg-amber-500/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            Manter aviso
          </button>
        </div>
      ) : (
        <>
          <button
            type="button"
            onClick={handleReconnect}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-amber-500/20 border border-amber-400/50 flex items-center gap-2 text-sm font-bold text-amber-100 hover:bg-amber-500/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            <RefreshCw aria-hidden="true" className="w-4 h-4" />
            {currentProjectId ? 'Reconectar' : 'Abrir projetos para reconectar'}
          </button>
          <button
            type="button"
            onClick={() => setConfirmingDismiss(true)}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-amber-300 hover:text-amber-100 hover:bg-amber-500/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
            aria-label="Dispensar aviso de reconexão do YouTube"
            title="Dispensar aviso (a reconexão continua pendente)"
          >
            <X aria-hidden="true" className="w-5 h-5" />
          </button>
        </>
      )}
    </div>
  );
};
