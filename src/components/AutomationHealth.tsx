/**
 * AutomationHealth — painel de diagnóstico da automação.
 *
 * Responde, sem abrir o console, às 4 perguntas que travam a automação:
 *   1. O banco de dados da automação está completo?
 *   2. As chaves de API estão salvas?
 *   3. O canal do YouTube está conectado e com acesso válido?
 *   4. A automação em nuvem (GitHub Actions) está viva?
 *
 * Critério único de "automação em nuvem ativa" (mesmo do Scheduler e do
 * painel de teste): sinal até 20 min = ativa, 21–90 min = atenção, mais
 * de 90 min = provavelmente parada (o vigia acorda a automação a cada
 * 10 min).
 * A linguagem da tela é simples; o detalhe técnico fica recolhido.
 */

import React, { useEffect, useState } from 'react';
import { CheckCircle2, XCircle, AlertTriangle, Loader2, Stethoscope, RefreshCw, ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { isProjectDataConfigured, getProjectDataHealth, listCloudQuotaEvents, getCloudHeartbeat } from '../services/projectDataService';
import { useAuth } from '../context/AuthContext';
import { useProjects } from '../context/ProjectContext';
import { getUserSettings, getProjectAuthStatuses, renewGoogleToken } from '../services/userDataService';
import { loadEncryptedString } from '../services/securityService';
import { LOGIN_TOKEN_STORAGE_KEY, isAccessTokenValid } from '../services/youtubeAuthService';

type State = 'ok' | 'warn' | 'fail' | 'checking';

interface Check {
  label: string;
  state: State;
  detail: string;
  /** Detalhe técnico, mostrado recolhido (nunca como instrução principal). */
  tech?: string;
  /** Caminho direto para onde se corrige. */
  action?: { label: string; to: string };
}

const STATE_LABEL: Record<State, string> = {
  ok: 'Tudo certo',
  warn: 'Atenção',
  fail: 'Problema',
  checking: 'Verificando',
};

const SETTINGS_ACTION = { label: 'Abrir Configurações', to: '/settings' };

// Nenhuma tabela é legível pelo navegador com a chave anon (projects,
// user_profiles e autopilot_logs entraram no lockdown da migration 008;
// project_auth/user_settings já eram restritas). O schema é verificado via
// Edge Function project-data (ação health) e as chaves/canais via user-data.

const StateIcon: React.FC<{ state: State }> = ({ state }) => {
  if (state === 'checking') return <Loader2 className="w-4 h-4 text-slate-300 animate-spin flex-shrink-0" />;
  if (state === 'ok') return <CheckCircle2 className="w-4 h-4 text-green-400 flex-shrink-0" />;
  if (state === 'warn') return <AlertTriangle className="w-4 h-4 text-yellow-400 flex-shrink-0" />;
  return <XCircle className="w-4 h-4 text-red-400 flex-shrink-0" />;
};

export const AutomationHealth: React.FC = () => {
  const { user } = useAuth();
  const { projects } = useProjects();
  const [checks, setChecks] = useState<Check[]>([]);
  const [isChecking, setIsChecking] = useState(false);
  const [verifiedAt, setVerifiedAt] = useState<string | null>(null);

  const runChecks = async () => {
    setIsChecking(true);
    const result: Check[] = [];
    // Resultado progressivo: cada verificação aparece assim que termina,
    // em vez de esperar todas para mostrar qualquer coisa.
    const push = (check: Check) => { result.push(check); setChecks([...result]); };

    if (!isProjectDataConfigured()) {
      setChecks([{
        label: 'Conexão com a nuvem',
        state: 'fail',
        detail: 'A conexão com a nuvem não está configurada nesta versão do app, então a automação não consegue rodar com a página fechada.',
        tech: 'VITE_SUPABASE_URL ausente no build.',
      }]);
      setVerifiedAt(new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }));
      setIsChecking(false);
      return;
    }

    // 1. Schema — via Edge Function project-data (o navegador não lê mais
    // as tabelas direto; o probe de lock roda no servidor, sem lock real).
    try {
      const health = await getProjectDataHealth();
      const missing = Object.entries(health.tables).filter(([, ok]) => !ok).map(([name]) => name);
      if (!health.lock_function) missing.push('acquire_autopilot_lock()');
      push({
        label: 'Banco de dados da automação',
        state: missing.length === 0 ? 'ok' : 'fail',
        detail: missing.length === 0
          ? 'Está completo: tudo o que a automação precisa guardar tem onde ficar.'
          : 'Está incompleto: falta parte da estrutura que a automação usa para guardar projetos e registros. Isso é um ajuste de instalação, não algo para você resolver na tela.',
        tech: missing.length === 0 ? undefined : `Faltando: ${missing.join(', ')}. Correção técnica: aplicar supabase/bootstrap.sql e conferir o deploy.`,
      });
    } catch (e: any) {
      // Função ainda não deployada / sessão expirada: aviso claro, sem travar.
      const msg = String(e?.message || e);
      const sessionExpired = /401|Token do Google|Sessão de login/i.test(msg);
      push({
        label: 'Banco de dados da automação',
        state: 'warn',
        detail: sessionExpired
          ? 'Não deu para verificar agora porque sua sessão de login do app expirou. Entre novamente em Configurações para a verificação voltar a funcionar.'
          : 'Não deu para verificar agora. Se uma atualização acabou de ser publicada, aguarde alguns minutos e reverifique.',
        tech: `Verificação via project-data falhou: ${msg}`,
        action: sessionExpired ? SETTINGS_ACTION : undefined,
      });
    }

    // 1b. Sessão de login — o token do Google do APP (não confundir com o do
    // canal). Se venceu, as leituras/gravações de chaves falham com 401 mesmo
    // com o usuário logado. Tenta renovar em silêncio antes de reclamar.
    if (user?.email) {
      let loginToken: string | null = null;
      try { loginToken = await loadEncryptedString(LOGIN_TOKEN_STORAGE_KEY); } catch { /* sem token */ }
      let valid = loginToken ? await isAccessTokenValid(loginToken) : false;
      if (!valid) {
        const fresh = await renewGoogleToken(false, user.email.trim().toLowerCase());
        if (fresh) { loginToken = fresh; valid = true; }
      }
      push({
        label: 'Sessão de login',
        state: valid ? 'ok' : 'warn',
        detail: valid
          ? 'Você está conectada e a nuvem aceita ler e gravar suas chaves.'
          : 'Sua sessão de login do app expirou. A conexão do canal do YouTube NÃO foi afetada. Em Configurações, clique em "Entrar novamente e sincronizar".',
        action: valid ? undefined : SETTINGS_ACTION,
      });
    }

    // 2. Chaves de API — via Edge Function (user_settings não é legível pelo navegador)
    if (user?.email) {
      try {
        const settings = await getUserSettings();
        const geminiCount = settings.gemini_api_keys?.length || 0;
        const hasPexels = !!settings.pexels_api_key;
        const cloudEmail = (settings.email || '').toLowerCase();
        const appEmail = user.email.trim().toLowerCase();
        if (cloudEmail && cloudEmail !== appEmail) {
          push({
            label: 'Chaves de API',
            state: 'fail',
            detail: `A nuvem respondeu pela conta ${cloudEmail}, mas seus projetos pertencem a ${appEmail}, e é lá que a automação procura as chaves. Em Configurações, clique em "Entrar novamente e sincronizar" e escolha ${appEmail}.`,
            action: SETTINGS_ACTION,
          });
        } else
        push({
          label: 'Chaves de API',
          state: geminiCount > 0 ? (hasPexels ? 'ok' : 'warn') : 'fail',
          detail: geminiCount === 0
            ? `Nenhuma chave Gemini salva para ${cloudEmail || appEmail}. Sem ela a automação não gera nada — salve uma em Configurações.`
            : `${geminiCount} chave(s) Gemini salva(s) para ${cloudEmail || appEmail}${hasPexels ? ', e a chave de imagens (Pexels) também.' : '. Falta a chave de imagens (Pexels): sem ela, as imagens são geradas por IA.'}`,
          action: geminiCount === 0 || !hasPexels ? SETTINGS_ACTION : undefined,
        });
      } catch (e: any) {
        const msg = String(e?.message || e);
        const sessionExpired = /401|Token do Google|Sessão de login/i.test(msg);
        push({
          label: 'Chaves de API',
          state: 'fail',
          detail: sessionExpired
            ? 'Sua sessão de login do app expirou, então as chaves não puderam ser lidas. Clique em "Entrar novamente e sincronizar" em Configurações. (A conexão do canal continua salva.)'
            : 'Não foi possível ler suas chaves agora. Tente reverificar em alguns minutos.',
          tech: sessionExpired ? undefined : `Leitura via user-data falhou: ${msg}`,
          action: SETTINGS_ACTION,
        });
      }
    }

    // 2b. Cota do Gemini — lida de automation_quota_events (compartilhado entre
    // o navegador e o runner do GitHub Actions). O estado em memória da aba
    // (getKeysStatusSummary) só reflete ESTA aba, então não serve para o painel.
    if (user?.email) {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: quota, error: quotaError } = await listCloudQuotaEvents(since, 50);

      if (quotaError) {
        push({
          label: 'Limite de uso do Gemini',
          state: 'warn',
          detail: 'Não deu para verificar se o limite de uso do Gemini foi atingido. Tente reverificar em alguns minutos.',
          tech: `Leitura de eventos de cota falhou: ${quotaError.message}`,
        });
      } else if (!quota?.length) {
        push({
          label: 'Limite de uso do Gemini',
          state: 'ok',
          detail: 'O Gemini não recusou pedidos por limite de uso nas últimas 24h.',
        });
      } else {
        const keys = new Set(quota.map((q: any) => q.key_masked));
        const last = quota[0] as any;
        const daily = quota.filter((q: any) => (q.cooldown_ms || 0) >= 30 * 60 * 1000).length;
        push({
          label: 'Limite de uso do Gemini',
          state: daily > 0 ? 'fail' : 'warn',
          detail: `O Gemini recusou pedidos por limite de uso ${quota.length} vez(es) nas últimas 24h, em ${keys.size} chave(s)${daily > 0 ? ` — ${daily} vez(es) foi o limite do dia, que só libera no dia seguinte` : ''}. Última recusa em ${new Date(last.created_at).toLocaleString('pt-BR')}.${daily > 0 ? ' Adicionar outra chave em Configurações ajuda a não parar.' : ''}`,
          tech: `Último evento: ${last.reason} (origem: ${last.runner}, chave ${last.key_masked}).`,
          action: daily > 0 ? SETTINGS_ACTION : undefined,
        });
      }
    }


    // 3. Canais do YouTube por projeto (com Auto-Pilot ligado) — via Edge Function
    const autoProjects = projects.filter(p => p.scheduleSettings?.autoGenerate);
    if (autoProjects.length > 0 && user?.email) {
      try {
        const authRows = await getProjectAuthStatuses();
        const disconnected = autoProjects.filter(p => {
          const row = authRows.find(r => r.project_id === p.id);
          return !row?.has_refresh_token || row?.token_status === 'revoked';
        });
        push({
          label: 'Canais do YouTube',
          state: disconnected.length === 0 ? 'ok' : 'warn',
          detail: disconnected.length === 0
            ? `${autoProjects.length} projeto(s) com automação ligada e canal do YouTube conectado.`
            : `${disconnected.length} projeto(s) sem canal conectado (${disconnected.map(p => p.title).join(', ')}). Os vídeos continuam sendo gerados e ficam agendados até você reconectar o canal nas configurações do projeto.`,
          action: disconnected.length === 0 ? undefined : { label: 'Abrir meus projetos', to: '/projects' },
        });
      } catch (e: any) {
        const msg = String(e?.message || e);
        const sessionExpired = /401|Token do Google|Sessão de login/i.test(msg);
        push({
          label: 'Canais do YouTube',
          state: 'warn',
          detail: sessionExpired
            ? 'Não deu para verificar os canais porque sua sessão de login do app expirou. A conexão do canal continua salva na nuvem — renove a sessão em Configurações ("Entrar novamente e sincronizar").'
            : 'Não deu para verificar os canais agora. Tente reverificar em alguns minutos.',
          tech: sessionExpired ? undefined : `Verificação de canais falhou: ${msg}`,
          action: sessionExpired ? SETTINGS_ACTION : undefined,
        });
      }
    }

    // 4. Heartbeat do runner headless
    const { data: hb } = await getCloudHeartbeat('github-actions');

    if (!hb?.last_seen_at) {
      push({
        label: 'Automação em nuvem (GitHub Actions)',
        state: 'fail',
        detail: 'Ela nunca deu sinal de vida, então nada é gerado com a página fechada. "Executar Agora" nesta aba continua funcionando.',
        tech: 'Nenhum heartbeat de github-actions registrado. Configuração técnica: secrets do repositório (SETUP.md, passo 3).',
      });
    } else {
      const ageMin = Math.round((Date.now() - new Date(hb.last_seen_at).getTime()) / 60000);
      push({
        label: 'Automação em nuvem (GitHub Actions)',
        state: ageMin <= 20 ? 'ok' : ageMin <= 90 ? 'warn' : 'fail',
        detail: ageMin <= 20
          ? `Ativa — último sinal há ${ageMin} min (critério: até 20 min ativa, 21–90 atenção, mais de 90 provavelmente parada).`
          : ageMin <= 90
            ? `Atenção — último sinal há ${ageMin} min (critério: até 20 min ativa, 21–90 atenção, mais de 90 provavelmente parada).`
            : `Sem sinal há ${ageMin} min, acima de 90 min: provavelmente parada. Com a página fechada, nada é gerado até ela voltar; nesta aba, "Executar Agora" continua funcionando.`,
        tech: hb.detail ? `Último detalhe registrado: ${hb.detail}` : undefined,
      });
    }

    setChecks(result);
    setVerifiedAt(new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }));
    setIsChecking(false);
  };

  useEffect(() => {
    runChecks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.email, projects.length]);

  const worst: State = checks.some(c => c.state === 'fail')
    ? 'fail'
    : checks.some(c => c.state === 'warn') ? 'warn' : 'ok';

  const borderClass = worst === 'fail'
    ? 'border-red-500/30 bg-red-950/10'
    : worst === 'warn' ? 'border-yellow-500/30 bg-yellow-950/10' : 'border-green-500/20 bg-green-950/10';

  return (
    <div className={`rounded-2xl border p-5 space-y-3 ${borderClass}`}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Stethoscope className="w-5 h-5 text-orange-400" />
          Saúde da Automação
        </h2>
        <div className="flex items-center gap-3">
          <span role="status" className="text-xs text-slate-300">
            {isChecking ? 'Verificando…' : verifiedAt ? `Verificado às ${verifiedAt}` : ''}
          </span>
          <button
            onClick={runChecks}
            disabled={isChecking}
            aria-label="Reverificar a saúde da automação"
            className="flex min-h-[44px] items-center gap-1.5 px-3 rounded-lg bg-slate-800/70 hover:bg-slate-700 text-sm text-slate-200 disabled:opacity-50 transition-colors"
          >
            <RefreshCw aria-hidden="true" className={`w-4 h-4 ${isChecking ? 'animate-spin' : ''}`} />
            Reverificar
          </button>
        </div>
      </div>

      <div className="space-y-2">
        {checks.length === 0 && isChecking && (
          <div role="status" className="flex items-center gap-2 text-sm text-slate-300">
            <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> Verificando a automação…
          </div>
        )}
        {checks.map(c => (
          <div key={c.label} className="flex items-start gap-2 bg-slate-950/50 px-3 py-2.5 rounded-lg border border-slate-800/50">
            <div className="mt-0.5"><StateIcon state={c.state} /></div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-slate-100">
                {c.label}
                <span className={`ml-2 text-xs font-semibold ${c.state === 'ok' ? 'text-green-300' : c.state === 'warn' ? 'text-yellow-300' : c.state === 'fail' ? 'text-red-300' : 'text-slate-300'}`}>
                  {STATE_LABEL[c.state]}
                </span>
              </p>
              <p className="text-sm text-slate-300 leading-relaxed break-words">{c.detail}</p>
              {c.action && c.state !== 'ok' && (
                <Link to={c.action.to} className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-bold text-orange-300 hover:text-orange-200 hover:underline">
                  {c.action.label} <ArrowRight aria-hidden="true" className="w-4 h-4" />
                </Link>
              )}
              {c.tech && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-xs text-slate-400 hover:text-slate-200 min-h-[32px] flex items-center">Detalhes técnicos</summary>
                  <p className="text-xs text-slate-400 break-words leading-relaxed">{c.tech}</p>
                </details>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
