import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useProjects } from '../context/ProjectContext';
import { getFreshLoginToken } from '../services/userDataService';
import { Loader2, CheckCircle, XCircle, RotateCcw, ArrowLeft, Copy } from 'lucide-react';

/**
 * OAuthCallback — handles the YouTube Authorization Code Flow redirect.
 *
 * URL: /oauth/callback
 *
 * This is the STATIC redirect_uri registered in Google Console.
 * It never changes regardless of which project triggered the auth.
 *
 * Flow:
 *   1. Google redirects here with ?code=...&state=...
 *   2. We validate the state from sessionStorage (CSRF check)
 *   3. Exchange the code for tokens via the exchange-code Edge Function
 *   4. The edge function saves refresh_token to Supabase project_auth table
 *   5. We set the access_token in AuthContext (memory + localStorage)
 *   6. Fetch channel data and save to the target project
 *   7. Redirect back to the project hub
 *
 * Google Console setup (one-time):
 *   Add to Authorized redirect URIs:
 *     https://your-domain.com/oauth/callback
 *     http://localhost:5173/oauth/callback   (for local dev)
 */
export const OAuthCallback: React.FC = () => {
  const navigate = useNavigate();
  const { setYoutubeToken, setYoutubeChannelData } = useAuth();
  const { updateProject } = useProjects();

  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [message, setMessage] = useState('Conectando ao YouTube...');
  // Detalhe técnico fica recolhido: a mensagem simples vem primeiro e a tela
  // de erro NÃO redireciona sozinha — a pessoa lê, copia e decide o próximo passo.
  const [detail, setDetail] = useState('');
  const [targetProjectId, setTargetProjectId] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState('');

  const fail = (simple: string, technical?: string) => {
    setStatus('error');
    setMessage(simple);
    setDetail(technical || simple);
  };

  // Só LÊ o projeto alvo (sem consumir a sessão) para oferecer a volta certa.
  const readTargetProjectId = (): string | null => {
    try {
      const fromTarget = sessionStorage.getItem('yt_oauth_target_project');
      if (fromTarget && fromTarget !== 'default') return fromTarget;
      const raw = sessionStorage.getItem('yt_oauth_pending');
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed?.projectId && parsed.projectId !== 'default' ? parsed.projectId : null;
    } catch {
      return null;
    }
  };

  const copyDetails = async () => {
    try {
      await navigator.clipboard.writeText(detail || message);
      setCopyFeedback('Detalhes copiados.');
    } catch {
      setCopyFeedback('Não foi possível copiar automaticamente — abra “Detalhes técnicos” e copie o texto manualmente.');
    }
  };

  useEffect(() => {
    const handle = async () => {
      const urlParams = new URLSearchParams(window.location.search);
      const code = urlParams.get('code');
      const state = urlParams.get('state');
      const errorParam = urlParams.get('error');
      setTargetProjectId(readTargetProjectId());

      // Clean URL immediately so the code can't be replayed
      window.history.replaceState({}, '', '/oauth/callback');

      if (errorParam) {
        fail(
          'O Google não autorizou a conexão do canal. Nada foi alterado — você pode tentar de novo e aceitar a autorização.',
          `Acesso negado pelo Google: ${errorParam}`,
        );
        return;
      }

      if (!code) {
        fail(
          'Não recebemos a confirmação do Google, então o canal não foi conectado. Tente conectar de novo a partir do projeto.',
          'Código de autorização não encontrado na URL de retorno.',
        );
        return;
      }

      // Validate CSRF state
      const pendingRaw = sessionStorage.getItem('yt_oauth_pending');
      if (!pendingRaw) {
        fail(
          'Esta tentativa de conexão expirou (pode ter passado muito tempo ou a aba foi reaberta). Volte ao projeto e clique em conectar novamente.',
          'Sessão de autenticação expirada: yt_oauth_pending ausente no sessionStorage.',
        );
        return;
      }

      let pending: { state: string; projectId: string; userEmail: string; redirectUri: string; clientId?: string };
      try {
        pending = JSON.parse(pendingRaw);
      } catch {
        sessionStorage.removeItem('yt_oauth_pending');
        fail(
          'Os dados desta tentativa de conexão ficaram inválidos. Volte ao projeto e clique em conectar novamente.',
          'Dados de sessão corrompidos: yt_oauth_pending não é JSON válido.',
        );
        return;
      }

      if (pending.state !== state) {
        sessionStorage.removeItem('yt_oauth_pending');
        fail(
          'A verificação de segurança desta conexão não bateu, então ela foi cancelada por proteção. Volte ao projeto e tente conectar de novo.',
          'Falha de verificação de segurança (state mismatch).',
        );
        return;
      }

      sessionStorage.removeItem('yt_oauth_pending');

      // Prova de que quem está concluindo é a conta DONA do app. O canal pode
      // ser de outra conta Google; a troca do código exige essa prova para
      // impedir que alguém grave um canal em um projeto sem ser o dono.
      setMessage('Confirmando sua sessão de login...');
      let loginToken: string | null = null;
      try {
        loginToken = await getFreshLoginToken(pending.userEmail);
      } catch {
        loginToken = null;
      }
      if (!loginToken) {
        fail(
          'Sua sessão de login no app expirou antes de concluir a conexão do canal. Entre novamente no app e conecte o canal outra vez.',
          'Não foi possível obter o token de login do dono para autorizar a troca do código OAuth. Faça login novamente e repita a conexão.',
        );
        return;
      }

      // Exchange code for tokens via Edge Function
      setMessage('Confirmando a autorização com o Google...');
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const supabaseAnon = import.meta.env.VITE_SUPABASE_ANON_KEY;

      if (!supabaseUrl) {
        fail(
          'A conexão não pôde ser concluída porque o servidor da plataforma não está configurado. O canal não foi conectado.',
          'Supabase não configurado. Configure VITE_SUPABASE_URL nas variáveis de ambiente.',
        );
        return;
      }

      try {
        const edgeFunctionUrl = `${supabaseUrl}/functions/v1/exchange-code`;
        setMessage('Conectando ao servidor para concluir a conexão do canal...');

        let res: Response;
        try {
          res = await fetch(edgeFunctionUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${supabaseAnon}`,
            },
            body: JSON.stringify({
              code,
              redirect_uri: pending.redirectUri,
              project_id: pending.projectId,
              user_email: pending.userEmail,
              client_id: pending.clientId,
              google_token: loginToken,
            }),
          });
        } catch (networkErr: any) {
          // "Failed to fetch" = CORS bloqueou o preflight OU função não existe/não deployada
          const diagnosis = [
            `Falha de rede ao chamar a Edge Function.`,
            ``,
            `URL chamada: ${edgeFunctionUrl}`,
            ``,
            `Causas mais prováveis:`,
            `1. A Edge Function não foi deployada no Supabase`,
            `   → Rode: supabase functions deploy exchange-code`,
            ``,
            `2. CORS bloqueado (ALLOWED_ORIGIN errado)`,
            `   → Verifique o secret ALLOWED_ORIGIN no Supabase`,
            `   → Deve ser: https://0420180087-star.github.io`,
            ``,
            `3. VITE_SUPABASE_URL inválido`,
            `   → URL atual: ${supabaseUrl}`,
            ``,
            `Erro original: ${networkErr?.message ?? String(networkErr)}`,
          ].join('\n');

          console.error('[OAuthCallback] Network/CORS error:\n' + diagnosis);
          fail(
            'Não conseguimos falar com o servidor para concluir a conexão. O canal não foi conectado — tente de novo em instantes; se repetir, copie os detalhes técnicos.',
            diagnosis,
          );
          return;
        }

        // Função respondeu — captura corpo mesmo em erro HTTP
        let data: any = {};
        try {
          data = await res.json();
        } catch {
          data = { error: `Resposta inválida (HTTP ${res.status} ${res.statusText}) — a função pode ter crashado` };
        }

        if (!res.ok) {
          // 401 com needsLogin = a prova de login do dono venceu/ausentou.
          // O código OAuth já foi consumido pelo navegador; a pessoa precisa
          // entrar de novo no app e recomeçar a conexão pelo projeto.
          if (res.status === 401 && data?.needsLogin) {
            fail(
              'Sua sessão de login no app expirou antes de concluir a conexão do canal. Entre novamente no app e conecte o canal outra vez.',
              String(data.error || 'O servidor recusou a conexão porque a prova de login do dono estava ausente ou vencida.'),
            );
            return;
          }

          const diagnosis = [
            `Edge Function retornou erro HTTP ${res.status}`,
            ``,
            `Mensagem: ${data.error || data.message || JSON.stringify(data)}`,
            ``,
            res.status === 404
              ? `→ Função "exchange-code" não encontrada no Supabase. Deploy necessário.`
              : res.status === 401 || res.status === 403
              ? `→ Sessão de login do app expirada ou SUPABASE_ANON_KEY inválida.`
              : res.status === 500
              ? `→ Erro interno da função. Verifique os logs no Supabase Dashboard.`
              : `→ Verifique os logs da Edge Function no Supabase Dashboard.`,
          ].join('\n');

          console.error('[OAuthCallback] Edge Function HTTP error:\n' + diagnosis);
          throw new Error(diagnosis);
        }

        // Save access_token into AuthContext + localStorage
        await setYoutubeToken(data.access_token);
        setMessage('Autorização confirmada. Buscando os dados do canal...');

        let channelData = data.channel;
        if (!channelData?.id) {
          const chRes = await fetch(
            'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
            { headers: { Authorization: `Bearer ${data.access_token}` } }
          );

          if (!chRes.ok) throw new Error('Falha ao buscar dados do canal YouTube.');

          const chData = await chRes.json();
          const ch = chData.items?.[0];
          if (!ch) throw new Error('Nenhum canal YouTube encontrado nesta conta.');

          channelData = {
            id: ch.id,
            title: ch.snippet.title,
            thumbnailUrl: ch.snippet.thumbnails?.default?.url || '',
            subscriberCount: ch.statistics?.subscriberCount,
          };
        }

        await setYoutubeChannelData(channelData);

        // Save channel metadata into the target project
        // The projectId was saved to sessionStorage before the redirect
        const targetProjectId =
          sessionStorage.getItem('yt_oauth_target_project') || pending.projectId;
        sessionStorage.removeItem('yt_oauth_target_project');

        if (targetProjectId && targetProjectId !== 'default') {
          updateProject(targetProjectId, {
            isYoutubeConnected: true,
            youtubeChannelData: channelData,
          });
        }

        setStatus('success');
        setMessage(`Canal "${channelData.title}" conectado com sucesso!`);

        // Redirect back to the project (or home if no project)
        const redirectTo = targetProjectId && targetProjectId !== 'default'
          ? `/project/${targetProjectId}`
          : '/';

        setTimeout(() => navigate(redirectTo), 2000);
      } catch (err: any) {
        console.error('[OAuthCallback] Error:', err);
        fail(
          'Não foi possível concluir a conexão do canal. Nada foi conectado — tente de novo a partir do projeto; se repetir, copie os detalhes técnicos.',
          String(err?.message || err),
        );
      }
    };

    handle();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const backTo = targetProjectId ? `/project/${targetProjectId}` : '/projects';
  const backLabel = targetProjectId ? 'Voltar ao projeto' : 'Voltar para os projetos';

  return (
    <div className="min-h-screen bg-[#080D1A] flex items-center justify-center p-4">
      <div className="bg-[#0F1629] border border-white/10 rounded-2xl p-8 sm:p-10 max-w-md w-full flex flex-col items-center gap-6 shadow-2xl">
        {status === 'loading' && (
          <Loader2 aria-hidden="true" className="w-12 h-12 text-orange-400 animate-spin" />
        )}
        {status === 'success' && (
          <CheckCircle aria-hidden="true" className="w-12 h-12 text-green-400" />
        )}
        {status === 'error' && (
          <XCircle aria-hidden="true" className="w-12 h-12 text-red-400" />
        )}
        <div className="text-center w-full">
          <h1 className="text-xl font-bold text-white mb-2">
            {status === 'loading' && 'Conectando YouTube'}
            {status === 'success' && 'Conectado!'}
            {status === 'error' && 'Não foi possível conectar'}
          </h1>
          <p
            role={status === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            className="text-slate-200 text-base leading-relaxed"
          >
            {message}
          </p>

          {status === 'success' && (
            <>
              <p className="text-slate-400 text-sm mt-3">Voltando ao projeto em instantes...</p>
              <button
                type="button"
                onClick={() => navigate(backTo)}
                className="mt-4 min-h-[44px] px-5 py-2.5 rounded-lg bg-orange-600 hover:bg-orange-500 text-white font-bold focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-300"
              >
                {targetProjectId ? 'Ir ao projeto agora' : 'Ir para os projetos agora'}
              </button>
            </>
          )}

          {status === 'error' && (
            <div className="mt-5 space-y-4 text-left">
              <p className="text-sm text-slate-300">
                Esta tela não sai sozinha. Para tentar de novo, volte ao projeto e clique em
                “Conectar canal” — a autorização precisa começar de lá.
              </p>
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => navigate(backTo)}
                  className="min-h-[48px] px-5 py-3 rounded-lg bg-orange-600 hover:bg-orange-500 text-white font-bold flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-300"
                >
                  <RotateCcw aria-hidden="true" className="w-4 h-4" />
                  Tentar de novo no projeto
                </button>
                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    type="button"
                    onClick={() => navigate(backTo)}
                    className="flex-1 min-h-[44px] px-4 py-2.5 rounded-lg border border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-100 font-medium flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-300"
                  >
                    <ArrowLeft aria-hidden="true" className="w-4 h-4" />
                    {backLabel}
                  </button>
                  <button
                    type="button"
                    onClick={copyDetails}
                    className="flex-1 min-h-[44px] px-4 py-2.5 rounded-lg border border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-100 font-medium flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-300"
                  >
                    <Copy aria-hidden="true" className="w-4 h-4" />
                    Copiar detalhes
                  </button>
                </div>
              </div>
              {copyFeedback && (
                <p role="status" aria-live="polite" className="text-sm text-slate-200">{copyFeedback}</p>
              )}
              {detail && (
                <details className="rounded-lg border border-slate-700 bg-slate-900">
                  <summary className="min-h-[44px] flex items-center px-4 py-2.5 text-sm font-medium text-slate-200 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-300 rounded-lg">
                    Detalhes técnicos
                  </summary>
                  <pre className="text-left text-xs text-slate-300 border-t border-slate-700 p-4 whitespace-pre-wrap break-words max-h-80 overflow-y-auto">
                    {detail}
                  </pre>
                </details>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
