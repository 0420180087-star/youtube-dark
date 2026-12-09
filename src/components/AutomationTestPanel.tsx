/**
 * AutomationTestPanel — "cola a chave e vê a automação funcionando".
 *
 * Responde, sem abrir o console:
 *   1. A chave Gemini que eu colei é válida? (chamada real ao Google, com latência)
 *   2. A automação está viva? (heartbeat, último passo, lock, último vídeo)
 *   3. O vigia automático está configurado? (token do GitHub + disparo manual)
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity, AlertTriangle, ArrowDown, ArrowUp, Bot, CheckCircle2, Clock, Github, Key, Loader2,
  Play, RefreshCw, Shield, Terminal, Trash2, XCircle, Zap,
} from 'lucide-react';
import {
  getUserSettings, saveGithubDispatch, dispatchAutomationNow, saveHermesKey, clearHermesKey,
  saveOpencodeKey, clearOpencodeKey, saveAgentPriority, getHermesModels, saveHermesModel,
  type AgentKind, type HermesModelSource,
} from '../services/userDataService';
import { isProjectDataConfigured, getCloudHeartbeat, getCloudAutomationStatus } from '../services/projectDataService';

const DEFAULT_REPO = '0420180087-star/youtube-dark';
const AGENT_META: Record<AgentKind, { label: string; hint: string }> = {
  opencode: { label: 'OpenCode', hint: 'agente instalado no seu computador' },
  hermes: { label: 'Hermes', hint: 'agente instalado no seu computador' },
};
const TEST_MODELS = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.0-flash'];

interface KeyTest {
  state: 'idle' | 'running' | 'ok' | 'fail';
  model?: string;
  ms?: number;
  text?: string;
  status?: number;
  message?: string;
}

interface AutoStatus {
  heartbeatAt: string | null;
  heartbeatDetail: string | null;
  lock: string | null;
  logs: { created_at: string; step: string | null; status: string; message: string | null }[];
  video: { id: string; status: string; retryCount?: number; lastError?: string } | null;
  loadedAt: string;
}

interface Props {
  /** Adiciona a chave à lista do Settings (criptografa + sincroniza na nuvem). */
  onAddKey: (key: string) => Promise<void>;
  savedKeys: string[];
}

const maskKey = (k: string) => (k.length > 8 ? `••••${k.slice(-4)}` : k);

const friendlyGoogleError = (status: number | undefined, message: string): string => {
  if (status === 401 || status === 403) return 'Chave inválida ou sem permissão — o Google recusou esta chave.';
  if (status === 429) return 'Limite por minuto (RPM) atingido — a chave funciona, mas está sobrecarregada agora.';
  if (status === 503) return 'Servidor do Google sobrecarregado (503) — tente de novo em instantes.';
  if (status === 400) return 'Requisição recusada pelo Google (400).';
  if (/timeout|abort|sem resposta/i.test(message)) return 'Sem resposta em 45s — a API está lenta/pendurada.';
  return message;
};

export const AutomationTestPanel: React.FC<Props> = ({ onAddKey, savedKeys }) => {
  const [keyInput, setKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [test, setTest] = useState<KeyTest>({ state: 'idle' });

  const [status, setStatus] = useState<AutoStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);

  const [ghRepo, setGhRepo] = useState(DEFAULT_REPO);
  const [ghTokenInput, setGhTokenInput] = useState('');
  const [ghHasToken, setGhHasToken] = useState(false);
  const [ghMasked, setGhMasked] = useState<string | null>(null);
  const [ghSaving, setGhSaving] = useState(false);
  const [ghMsg, setGhMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [dispatching, setDispatching] = useState(false);

  const [hermesUrl, setHermesUrl] = useState('http://100.65.204.67:8642');
  const [hermesKeyInput, setHermesKeyInput] = useState('');
  const [hermesHasKey, setHermesHasKey] = useState(false);
  const [hermesMasked, setHermesMasked] = useState<string | null>(null);
  const [hermesSaving, setHermesSaving] = useState(false);
  const [hermesMsg, setHermesMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [ocKeyInput, setOcKeyInput] = useState('');
  const [ocHasKey, setOcHasKey] = useState(false);
  const [ocMasked, setOcMasked] = useState<string | null>(null);
  const [ocSaving, setOcSaving] = useState(false);
  const [ocMsg, setOcMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [priority, setPriority] = useState<AgentKind[]>(['opencode', 'hermes']);
  const [prioritySaving, setPrioritySaving] = useState(false);
  const [priorityMsg, setPriorityMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [hermesModel, setHermesModel] = useState<string>('');
  const [hermesCatalog, setHermesCatalog] = useState<HermesModelSource[]>([]);
  const [hermesCatalogAt, setHermesCatalogAt] = useState<string | null>(null);
  const [hermesModelSaving, setHermesModelSaving] = useState(false);
  const [hermesModelMsg, setHermesModelMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Só UX: confirmações em dois passos e origem do endereço do Hermes.
  const [confirmClear, setConfirmClear] = useState<'hermes' | 'opencode' | null>(null);
  const [confirmDispatch, setConfirmDispatch] = useState(false);
  const [hermesUrlFromCloud, setHermesUrlFromCloud] = useState(false);

  const refreshStatus = useCallback(async () => {
    if (!isProjectDataConfigured()) return;
    setLoadingStatus(true);
    try {
      // Heartbeat, logs e lock/vídeo só do dono, via Edge Function.
      const [hb, auto] = await Promise.all([
        getCloudHeartbeat('github-actions'),
        getCloudAutomationStatus(),
      ]);
      setStatus({
        heartbeatAt: hb.data?.last_seen_at || null,
        heartbeatDetail: hb.data?.detail || null,
        lock: auto.data?.lock || null,
        logs: (auto.data?.logs || []) as AutoStatus['logs'],
        video: auto.data?.video || null,
        loadedAt: new Date().toISOString(),
      });
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const loadGithubConfig = useCallback(async () => {
    try {
      const s = await getUserSettings();
      setGhHasToken(!!s.has_github_token);
      setGhMasked(s.github_token_masked || null);
      if (s.github_repo) setGhRepo(s.github_repo);
      setHermesHasKey(!!s.has_hermes_key);
      setHermesMasked(s.hermes_key_masked || null);
      if (s.hermes_api_url) { setHermesUrl(s.hermes_api_url); setHermesUrlFromCloud(true); }
      setOcHasKey(!!s.has_opencode_key);
      setOcMasked(s.opencode_key_masked || null);
      if (Array.isArray(s.agent_priority) && s.agent_priority.length) {
        setPriority(s.agent_priority.filter((k): k is AgentKind => k === 'opencode' || k === 'hermes'));
      }
    } catch {
      /* sem sessão — o painel mostra o aviso ao salvar */
    }
  }, []);

  const loadHermesCatalog = useCallback(async () => {
    try {
      const r = await getHermesModels();
      setHermesCatalog(r.sources || []);
      setHermesCatalogAt(r.updated_at || null);
      setHermesModel(r.default_model || '');
    } catch {
      /* sem sessão — a lista aparece depois que o worker publicar */
    }
  }, []);

  useEffect(() => {
    refreshStatus();
    loadGithubConfig();
    loadHermesCatalog();
  }, [refreshStatus, loadGithubConfig, loadHermesCatalog]);

  // ── Chave Gemini ──────────────────────────────────────────────────────────
  const handleSaveKey = async () => {
    const key = keyInput.trim();
    if (!key) {
      setSaveMsg({ ok: false, text: 'Cole a chave antes de salvar.' });
      return;
    }
    setSavingKey(true);
    setSaveMsg(null);
    try {
      await onAddKey(key);
      const s = await getUserSettings();
      const count = Array.isArray(s.gemini_api_keys) ? s.gemini_api_keys.length : savedKeys.length + 1;
      setSaveMsg({ ok: true, text: `Chave adicionada. A automação vê ${count} chave(s) na nuvem para ${s.email || 'sua conta'}.` });
      setKeyInput('');
    } catch (e: any) {
      setSaveMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setSavingKey(false);
    }
  };

  const handleTestKey = async () => {
    const key = keyInput.trim() || savedKeys[savedKeys.length - 1] || '';
    if (!key) {
      setTest({ state: 'fail', message: 'Nenhuma chave para testar. Cole uma acima.' });
      return;
    }
    setTest({ state: 'running' });
    const started = performance.now();
    let last: KeyTest = { state: 'fail', message: 'Falha desconhecida.' };

    for (const model of TEST_MODELS) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: 'POST',
            // SECURITY (revisão 2026-12-08): a chave vai no cabeçalho
            // x-goog-api-key, nunca na query string (?key=...), onde ela
            // vazava para logs, histórico e Referer.
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify({
              contents: [{ parts: [{ text: 'Responda apenas: OK' }] }],
              generationConfig: { maxOutputTokens: 8, temperature: 0 },
            }),
            signal: AbortSignal.timeout(45_000),
          },
        );
        const ms = Math.round(performance.now() - started);
        const body: any = await res.json().catch(() => ({}));
        if (res.ok) {
          const text = body?.candidates?.[0]?.content?.parts?.[0]?.text || '(vazio)';
          setTest({ state: 'ok', model, ms, text: String(text).trim().slice(0, 120) });
          return;
        }
        const raw = String(body?.error?.message || `HTTP ${res.status}`);
        last = { state: 'fail', model, ms, status: res.status, message: friendlyGoogleError(res.status, raw) };
        // 404/400 = modelo errado; tenta o próximo. 401/429/503 = chave/limite; para.
        if (res.status !== 404 && res.status !== 400) break;
      } catch (e: any) {
        const ms = Math.round(performance.now() - started);
        const raw = e?.name === 'TimeoutError' ? 'Sem resposta em 45s' : String(e?.message || e);
        last = { state: 'fail', model, ms, message: friendlyGoogleError(undefined, raw) };
      }
    }
    setTest(last);
  };

  // ── Vigia automático ──────────────────────────────────────────────────────
  const handleSaveGithub = async () => {
    const token = ghTokenInput.trim();
    if (!token) {
      setGhMsg({ ok: false, text: 'Cole o token do GitHub antes de salvar.' });
      return;
    }
    setGhSaving(true);
    setGhMsg(null);
    try {
      const r = await saveGithubDispatch(token, ghRepo.trim() || DEFAULT_REPO);
      setGhHasToken(true);
      setGhMasked(`••••${token.slice(-4)}`);
      setGhTokenInput('');
      setGhMsg({ ok: true, text: `Token salvo para ${r.repo}. O vigia do Supabase dispara a automação a cada 10 minutos.` });
    } catch (e: any) {
      setGhMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setGhSaving(false);
    }
  };

  const handleDispatchNow = async () => {
    setConfirmDispatch(false);
    setDispatching(true);
    setGhMsg(null);
    try {
      const r = await dispatchAutomationNow();
      setGhMsg({ ok: !!r.ok, text: r.message || (r.ok ? 'Execução solicitada.' : 'Falha ao disparar.') });
      if (r.ok) setTimeout(() => refreshStatus(), 8_000);
    } catch (e: any) {
      setGhMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setDispatching(false);
    }
  };

  // ── Hermes (API local) ────────────────────────────────────────────────────
  const handleSaveHermes = async () => {
    const url = hermesUrl.trim();
    const key = hermesKeyInput.trim();
    if (!url || !key) {
      setHermesMsg({ ok: false, text: 'Informe a URL e a chave do Hermes.' });
      return;
    }
    setHermesSaving(true);
    setHermesMsg(null);
    try {
      const r = await saveHermesKey(url, key);
      setHermesHasKey(true);
      setHermesMasked(r.masked || null);
      setHermesKeyInput('');
      setHermesMsg({ ok: true, text: `Chave salva ${r.masked || ''} para ${r.url}. O agente local passa a usá-la ao iniciar.` });
    } catch (e: any) {
      setHermesMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setHermesSaving(false);
    }
  };

  const handleClearHermes = async () => {
    setConfirmClear(null);
    setHermesSaving(true);
    setHermesMsg(null);
    try {
      await clearHermesKey();
      setHermesHasKey(false);
      setHermesMasked(null);
      setHermesMsg({ ok: true, text: 'Chave do Hermes removida.' });
    } catch (e: any) {
      setHermesMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setHermesSaving(false);
    }
  };

  // ── OpenCode (CLI local) ──────────────────────────────────────────────────
  const handleSaveOpencode = async () => {
    const key = ocKeyInput.trim();
    if (!key) {
      setOcMsg({ ok: false, text: 'Cole a chave do OpenCode antes de salvar.' });
      return;
    }
    setOcSaving(true);
    setOcMsg(null);
    try {
      const r = await saveOpencodeKey(key);
      setOcHasKey(true);
      setOcMasked(r.masked || null);
      setOcKeyInput('');
      setOcMsg({ ok: true, text: `Chave do OpenCode salva ${r.masked || ''}. O agente no seu computador passa a usá-la ao iniciar.` });
    } catch (e: any) {
      setOcMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setOcSaving(false);
    }
  };

  const handleClearOpencode = async () => {
    setConfirmClear(null);
    setOcSaving(true);
    setOcMsg(null);
    try {
      await clearOpencodeKey();
      setOcHasKey(false);
      setOcMasked(null);
      setOcMsg({ ok: true, text: 'Chave do OpenCode removida.' });
    } catch (e: any) {
      setOcMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setOcSaving(false);
    }
  };

  // ── Ordem de prioridade / fallback ────────────────────────────────────────
  const persistPriority = async (next: AgentKind[]) => {
    setPriority(next);
    setPrioritySaving(true);
    setPriorityMsg(null);
    try {
      const r = await saveAgentPriority(next);
      setPriority(r.agent_priority);
      setPriorityMsg({
        ok: true,
        text: 'Ordem salva: ' + next.map((k) => AGENT_META[k].label).join(' → ') +
          '. A nova ordem vale a partir da próxima execução (reinicie o agente para aplicar agora).',
      });
    } catch (e: any) {
      setPriorityMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setPrioritySaving(false);
    }
  };

  const movePriority = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= priority.length) return;
    const next = [...priority];
    [next[index], next[target]] = [next[target], next[index]];
    persistPriority(next);
  };

  // ── Modelo padrão do Hermes ───────────────────────────────────────────────
  const handleSaveHermesModel = async (value: string) => {
    setHermesModelSaving(true);
    setHermesModelMsg(null);
    try {
      const r = await saveHermesModel(value || null);
      setHermesModel(r.hermes_model || '');
      setHermesModelMsg({
        ok: true,
        text: r.hermes_model
          ? 'Modelo padrão salvo: ' + r.hermes_model + '. Projetos sem modelo próprio usam esse.'
          : 'Modelo padrão removido — o Hermes usa o modelo configurado no próprio Hermes.',
      });
    } catch (e: any) {
      setHermesModelMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setHermesModelSaving(false);
    }
  };

  // ── Render helpers ────────────────────────────────────────────────────────
  const hbAgeMin = status?.heartbeatAt
    ? Math.round((Date.now() - new Date(status.heartbeatAt).getTime()) / 60_000)
    : null;
  const hbState = hbAgeMin === null ? 'fail' : hbAgeMin <= 20 ? 'ok' : hbAgeMin <= 90 ? 'warn' : 'fail';
  const lockActive = status?.lock ? new Date(status.lock).getTime() > Date.now() : false;

  // Feedback sempre com ícone + texto: sucesso e erro nunca dependem só da cor.
  const feedback = (msg: { ok: boolean; text: string } | null) => msg ? (
    <p role={msg.ok ? 'status' : 'alert'} aria-live="polite" className={`mt-3 text-sm rounded-lg p-3 border flex items-start gap-2 ${msg.ok
      ? 'text-emerald-200 bg-emerald-500/10 border-emerald-500/30'
      : 'text-red-200 bg-red-500/10 border-red-500/30'}`}>
      {msg.ok ? <CheckCircle2 aria-hidden="true" className="w-4 h-4 mt-0.5 shrink-0" /> : <XCircle aria-hidden="true" className="w-4 h-4 mt-0.5 shrink-0" />}
      <span>{msg.text}</span>
    </p>
  ) : null;

  const chip = (state: 'ok' | 'warn' | 'fail', label: string) => (
    <span className={`text-xs px-2 py-1 rounded border inline-flex items-center gap-1 ${
      state === 'ok'
        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'
        : state === 'warn'
          ? 'bg-amber-500/10 text-amber-300 border-amber-500/20'
          : 'bg-red-500/10 text-red-300 border-red-500/20'
    }`}>
      {state === 'ok' ? <CheckCircle2 aria-hidden="true" className="w-3.5 h-3.5" /> : state === 'warn' ? <AlertTriangle aria-hidden="true" className="w-3.5 h-3.5" /> : <XCircle aria-hidden="true" className="w-3.5 h-3.5" />}
      {label}
    </span>
  );

  return (
    <section className="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
      <div className="p-6 border-b border-slate-800 bg-slate-900/60">
        <h2 className="text-lg font-bold text-white flex items-center gap-2">
          <Zap aria-hidden="true" className="w-5 h-5 text-orange-400" />
          Testar a chave e ver a automação
        </h2>
        <p className="text-sm text-slate-300 mt-1">
          Aqui você testa se uma chave Gemini funciona e vê se a automação está viva.
          É a <strong className="text-slate-100">mesma lista de chaves</strong> da seção acima ({savedKeys.length} chave(s) agora) —
          colar aqui adiciona lá. Cada botão desta seção salva na hora, sem usar o botão Salvar do fim da tela.
        </p>
      </div>

      <div className="p-6 space-y-6">
        {/* 1. Chave */}
        <div>
          <label htmlFor="automation-gemini-key" className="block text-sm font-medium text-slate-200 mb-2">
            Chave Gemini para testar ou adicionar à lista acima
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <Key className="h-4 w-4 text-slate-400" />
              </div>
              <input
                id="automation-gemini-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-describedby="automation-gemini-key-help"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="Cole aqui a chave (AIza...) e clique em Salvar ou Testar"
                className="block w-full min-h-[44px] pl-10 pr-3 py-2.5 border border-slate-700 rounded-lg leading-5 bg-slate-950 text-slate-300 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500 sm:text-sm font-mono"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleSaveKey}
                disabled={savingKey || !keyInput.trim()}
                className="min-h-[44px] px-4 py-2 bg-orange-600 hover:bg-orange-500 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
              >
                {savingKey ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />} Salvar
              </button>
              <button
                type="button"
                onClick={handleTestKey}
                disabled={test.state === 'running'}
                className="min-h-[44px] px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
              >
                {test.state === 'running' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />} Testar
              </button>
            </div>
          </div>

          <p id="automation-gemini-key-help" className="mt-2 text-xs text-slate-400">
            “Salvar” adiciona à mesma lista da seção de chaves acima. “Testar” só verifica no Google e não salva nada — sem colar nada, testa a última chave da lista.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span>{savedKeys.length} chave(s) na lista acima (neste navegador)</span>
            {savedKeys.length > 0 && <span className="font-mono text-slate-400">última {maskKey(savedKeys[savedKeys.length - 1])}</span>}
          </div>

          {feedback(saveMsg)}

          {test.state !== 'idle' && (
            <div role={test.state === 'fail' ? 'alert' : 'status'} aria-live="polite" className={`mt-3 text-sm rounded-lg p-3 border ${test.state === 'running'
              ? 'text-slate-300 bg-slate-800/50 border-slate-700'
              : test.state === 'ok'
                ? 'text-emerald-200 bg-emerald-500/10 border-emerald-500/30'
                : 'text-red-200 bg-red-500/10 border-red-500/30'}`}>
              {test.state === 'running' ? (
                <span className="flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Testando a chave no Google...</span>
              ) : test.state === 'ok' ? (
                <div className="space-y-1">
                  <p className="flex items-center gap-2 font-medium"><CheckCircle2 className="w-3.5 h-3.5" /> Chave válida — resposta em {test.ms} ms</p>
                  <p className="text-slate-300">Modelo: <span className="font-mono">{test.model}</span> · Resposta: “{test.text}”</p>
                </div>
              ) : (
                <div className="space-y-1">
                  <p className="flex items-center gap-2 font-medium"><XCircle className="w-3.5 h-3.5" /> A chave não respondeu</p>
                  <p>{test.message}</p>
                  {test.status && <p className="text-slate-300">HTTP {test.status} · modelo {test.model} · {test.ms} ms</p>}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. Estado da automação */}
        <div className="pt-5 border-t border-slate-800">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-slate-200 flex items-center gap-2">
              <Activity aria-hidden="true" className="w-4 h-4 text-emerald-400" /> Como está a automação agora
            </h3>
            <button
              type="button"
              onClick={refreshStatus}
              disabled={loadingStatus}
              className="text-sm min-h-[40px] px-3 py-2 rounded-lg border border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-50 flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
            >
              <RefreshCw aria-hidden="true" className={`w-4 h-4 ${loadingStatus ? 'animate-spin' : ''}`} /> Atualizar
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
              <p className="text-xs uppercase tracking-wider text-slate-400 mb-1">Automação na nuvem</p>
              {chip(hbState as any, hbAgeMin === null ? 'nunca deu sinal' : hbState === 'ok' ? `viva — sinal há ${hbAgeMin} min` : hbState === 'warn' ? `atenção — sinal há ${hbAgeMin} min` : `sem sinal há ${hbAgeMin} min`)}
              <p className="text-xs text-slate-400 mt-2">
                {status?.heartbeatAt ? `Último sinal em ${new Date(status.heartbeatAt).toLocaleString('pt-BR')}. ` : ''}
                {status?.heartbeatDetail || ''}
              </p>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
              <p className="text-xs uppercase tracking-wider text-slate-400 mb-1">Execução em andamento?</p>
              {chip(lockActive ? 'ok' : 'warn', lockActive ? 'sim, executando agora' : 'não, está livre')}
              <p className="text-xs text-slate-400 mt-2">
                {lockActive && status?.lock
                  ? `Uma execução está reservada até ${new Date(status.lock).toLocaleString('pt-BR')} para não rodar duas ao mesmo tempo.`
                  : 'Nenhuma execução reservada no momento.'}
              </p>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
              <p className="text-xs uppercase tracking-wider text-slate-400 mb-1">Último vídeo</p>
              {status?.video ? (
                <>
                  {chip(status.video.status === 'PUBLISHED' ? 'ok' : status.video.status === 'FAILED' ? 'fail' : 'warn',
                    ({ PUBLISHED: 'publicado', FAILED: 'falhou', SCHEDULED: 'agendado', PENDING: 'aguardando', PROCESSING: 'processando', DRAFT: 'rascunho' } as Record<string, string>)[status.video.status] || status.video.status)}
                  <p className="text-xs text-slate-400 mt-2 font-mono break-all">{status.video.id}</p>
                </>
              ) : (
                <span className="text-xs text-slate-400">nenhum vídeo ainda</span>
              )}
            </div>
          </div>

          <p className="mt-3 text-xs text-slate-400">
            Como ler o sinal: até 20 minutos = viva; de 21 a 90 minutos = atenção; mais de 90 minutos ou nunca = provavelmente parada.
            {status?.loadedAt ? ` Verificado em ${new Date(status.loadedAt).toLocaleString('pt-BR')}.` : ' Clique em Atualizar para verificar.'}
            {hbState !== 'ok' && ' Se estiver parada, confira o vigia automático abaixo e dispare uma execução.'}
          </p>

          {status?.video?.lastError && (
            <p className="mt-2 text-xs text-amber-200 bg-amber-500/5 border border-amber-500/20 rounded-lg p-2">
              Último erro do vídeo: {status.video.lastError}
            </p>
          )}

          <div className="mt-3 space-y-1">
            {(status?.logs || []).map((l, i) => (
              <div key={i} className="flex items-start gap-2 text-xs text-slate-300">
                <Clock aria-hidden="true" className="w-3.5 h-3.5 mt-0.5 text-slate-400 shrink-0" />
                <span className="text-slate-400 font-mono shrink-0">{new Date(l.created_at).toLocaleTimeString('pt-BR')}</span>
                <span className="text-slate-400 shrink-0">{l.step}</span>
                <span className="break-words">{l.message}</span>
              </div>
            ))}
            {!status?.logs?.length && <p className="text-xs text-slate-400">Sem registros ainda.</p>}
          </div>
        </div>

        {/* 3. Vigia automático */}
        <div className="pt-5 border-t border-slate-800">
          <h3 className="text-sm font-bold text-slate-200 flex items-center gap-2 mb-1">
            <Github aria-hidden="true" className="w-4 h-4 text-slate-300" /> Vigia automático
          </h3>
          <p className="text-xs text-slate-400 mb-3">
            É ele que acorda a automação a cada 10 minutos para gerar e postar os vídeos no horário.
            Sem o token do GitHub salvo aqui, a automação só roda quando você dispara manualmente.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2 items-end">
            <div>
              <label htmlFor="automation-github-repo" className="block text-xs font-medium text-slate-300 mb-1">Repositório no GitHub</label>
            <input
              id="automation-github-repo"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={ghRepo}
              onChange={(e) => setGhRepo(e.target.value)}
              placeholder="dono/repositorio"
              className="block w-full min-h-[44px] px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 placeholder-slate-400 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
            />
            </div>
            <div>
              <label htmlFor="automation-github-token" className="block text-xs font-medium text-slate-300 mb-1">Token do GitHub</label>
            <input
              id="automation-github-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-describedby="automation-github-token-help"
              value={ghTokenInput}
              onChange={(e) => setGhTokenInput(e.target.value)}
              placeholder={ghHasToken ? `Token salvo ${ghMasked || ''} — cole outro para trocar` : 'github_pat_...'}
              className="block w-full min-h-[44px] px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 placeholder-slate-400 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
            />
            </div>
            <button
              type="button"
              onClick={handleSaveGithub}
              disabled={ghSaving || !ghTokenInput.trim()}
              className="min-h-[44px] px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
            >
              {ghSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />} Salvar token
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            {chip(ghHasToken ? 'ok' : 'warn', ghHasToken ? `token salvo ${ghMasked || ''}` : 'sem token do GitHub')}
            {confirmDispatch ? (
              <>
                <span className="text-xs text-amber-200">Disparar agora roda a automação fora do horário (gera/poste o que estiver pendente).</span>
                <button type="button" onClick={handleDispatchNow} disabled={dispatching} className="text-sm min-h-[44px] px-3 py-2 rounded-lg bg-orange-600 hover:bg-orange-500 text-white font-bold disabled:opacity-50 flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-300">
                  {dispatching ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> : <Play aria-hidden="true" className="w-4 h-4" />} Confirmar disparo
                </button>
                <button type="button" onClick={() => setConfirmDispatch(false)} className="text-sm min-h-[44px] px-3 py-2 rounded-lg border border-slate-600 bg-slate-800 text-slate-200 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">Cancelar</button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmDispatch(true)} disabled={dispatching} className="text-sm min-h-[44px] px-3 py-2 rounded-lg border border-orange-500/40 bg-orange-500/10 text-orange-200 hover:bg-orange-500/20 disabled:opacity-50 flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">
                {dispatching ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" /> : <Play aria-hidden="true" className="w-4 h-4" />} Disparar execução agora
              </button>
            )}
          </div>

          {feedback(ghMsg)}

          <p id="automation-github-token-help" className="mt-3 text-xs text-slate-400 leading-relaxed">
            Como criar o token: GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens →
            Only select repositories: <span className="font-mono">youtube-dark</span> → Permissions → Actions:
            <strong className="text-slate-300"> Read and write</strong> → Generate token.
          </p>
        </div>

        {/* 4. Hermes (API local) */}
        <div className="pt-5 border-t border-slate-800">
          <h3 className="text-sm font-bold text-slate-200 flex items-center gap-2 mb-1">
            <Bot aria-hidden="true" className="w-4 h-4 text-slate-300" /> Hermes (agente no seu computador)
          </h3>
          <p className="text-xs text-slate-400 mb-3">
            Endereço e chave do Hermes que roda no seu computador. Ficam salvos mascarados na nuvem e o agente
            lê ao iniciar — assim você não precisa colar de novo.
          </p>

          {!hermesUrlFromCloud && (
            <p role="status" className="mb-3 text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3">
              <strong>Endereço ainda não configurado:</strong> o endereço abaixo veio preenchido como exemplo.
              Confira se é mesmo o endereço do Hermes no seu computador antes de salvar.
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2 items-end">
            <div>
              <label htmlFor="automation-hermes-url" className="block text-xs font-medium text-slate-300 mb-1">Endereço do Hermes{hermesUrlFromCloud ? '' : ' (exemplo, não configurado)'}</label>
            <input
              id="automation-hermes-url"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={hermesUrl}
              onChange={(e) => setHermesUrl(e.target.value)}
              placeholder="http://host:8642"
              className="block w-full min-h-[44px] px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 placeholder-slate-400 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
            />
            </div>
            <div>
              <label htmlFor="automation-hermes-key" className="block text-xs font-medium text-slate-300 mb-1">Chave do Hermes</label>
            <input
              id="automation-hermes-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={hermesKeyInput}
              onChange={(e) => setHermesKeyInput(e.target.value)}
              placeholder={hermesHasKey ? `Chave salva ${hermesMasked || ''} — cole outra para trocar` : 'sk-hermes...'}
              className="block w-full min-h-[44px] px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 placeholder-slate-400 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
            />
            </div>
            <button
              type="button"
              onClick={handleSaveHermes}
              disabled={hermesSaving || !hermesKeyInput.trim()}
              className="min-h-[44px] px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
            >
              {hermesSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />} Salvar chave
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            {chip(hermesHasKey ? 'ok' : 'warn', hermesHasKey ? `chave salva ${hermesMasked || ''}` : 'sem chave do Hermes')}
            {hermesHasKey && (confirmClear === 'hermes' ? (
              <>
                <span className="text-xs text-red-200">Remover a chave do Hermes? O agente para de conseguir usar o Hermes até salvar outra.</span>
                <button type="button" onClick={handleClearHermes} disabled={hermesSaving} className="text-sm min-h-[44px] px-3 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-bold disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300">Remover</button>
                <button type="button" onClick={() => setConfirmClear(null)} className="text-sm min-h-[44px] px-3 py-2 rounded-lg border border-slate-600 bg-slate-800 text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">Cancelar</button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmClear('hermes')} disabled={hermesSaving} aria-label="Remover chave do Hermes" className="text-sm min-h-[44px] px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 hover:bg-red-500/20 disabled:opacity-50 flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
                <Trash2 aria-hidden="true" className="w-4 h-4" /> Remover
              </button>
            ))}
          </div>

          {feedback(hermesMsg)}

          {/* Modelo padrao do Hermes (a lista e publicada pelo worker) */}
          <div className="mt-4 pt-3 border-t border-slate-800/70 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="automation-hermes-model" className="text-xs font-medium text-slate-300">Modelo padrão do Hermes</label>
              <span className="text-xs text-slate-400">
                {hermesCatalog.length
                  ? hermesCatalog.reduce((n, s) => n + s.models.length, 0) + ' modelos em ' + hermesCatalog.length + ' provedores' +
                    (hermesCatalogAt ? ' · atualizado ' + new Date(hermesCatalogAt).toLocaleString('pt-BR') : '')
                  : 'lista ainda não publicada — o agente publica ao iniciar'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2">
              <select
                id="automation-hermes-model"
                value={hermesModel}
                onChange={(e) => setHermesModel(e.target.value)}
                className="min-h-[44px] px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
              >
                <option value="">Padrão do Hermes (o que estiver configurado nele)</option>
                {hermesCatalog.map((source, i) => (
                  <optgroup
                    key={source.provider}
                    label={source.provider.startsWith('custom:') ? 'local ' + (i + 1) : source.provider}
                  >
                    {source.models.map((model) => (
                      <option key={source.provider + '|' + model} value={source.provider + '|' + model}>
                        {model}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <button
                type="button"
                onClick={() => handleSaveHermesModel(hermesModel)}
                disabled={hermesModelSaving}
                className="min-h-[44px] px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
              >
                {hermesModelSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />} Salvar modelo
              </button>
              <button
                type="button"
                onClick={() => void loadHermesCatalog()}
                aria-label="Recarregar a lista de modelos publicada pelo agente"
                title="Recarregar a lista de modelos"
                className="min-h-[44px] px-3 py-2 bg-slate-900 hover:bg-slate-800 text-slate-200 text-sm rounded-lg border border-slate-700 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
              >
                <RefreshCw aria-hidden="true" className="w-4 h-4" /> Recarregar lista
              </button>
            </div>

            {feedback(hermesModelMsg)}

            <p className="text-xs text-slate-400 leading-relaxed">
              Cada projeto pode escolher um modelo próprio (aba de configurações do projeto). Sem escolha no projeto,
              vale este padrão. O agente chama o Hermes com <span className="font-mono">-m modelo --provider provedor</span>.
            </p>
          </div>

          <details className="mt-3 rounded-lg border border-slate-800">
            <summary className="min-h-[44px] flex items-center px-3 py-2 text-xs font-medium text-slate-300 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 rounded-lg">Detalhes técnicos do Hermes</summary>
            <p className="px-3 pb-3 text-xs text-slate-400 leading-relaxed">
              Endereço usado pelo agente: <span className="font-mono">{hermesUrl}/v1/chat/completions</span> (confirmação em
              <span className="font-mono"> {hermesUrl}/health</span>). O Hermes recusa chamadas vindas do navegador,
              então o teste real é feito pelo agente no seu computador, não por este painel.
              Trocar só o endereço hoje exige colar a chave de novo ao salvar.
            </p>
          </details>
        </div>

        {/* 5. OpenCode (CLI local) */}
        <div className="pt-5 border-t border-slate-800">
          <h3 className="text-sm font-bold text-slate-200 flex items-center gap-2 mb-1">
            <Terminal aria-hidden="true" className="w-4 h-4 text-slate-300" /> OpenCode (agente no seu computador)
          </h3>
          <p className="text-xs text-slate-400 mb-3">
            Chave do OpenCode (formato <span className="font-mono">oc_sk_...</span>). Fica salva mascarada na nuvem
            e o agente no seu computador a usa ao iniciar.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2 items-end">
            <div>
              <label htmlFor="automation-opencode-key" className="block text-xs font-medium text-slate-300 mb-1">Chave do OpenCode</label>
            <input
              id="automation-opencode-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={ocKeyInput}
              onChange={(e) => setOcKeyInput(e.target.value)}
              placeholder={ocHasKey ? `Chave salva ${ocMasked || ''} — cole outra para trocar` : 'oc_sk_...'}
              className="block w-full min-h-[44px] px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 placeholder-slate-400 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500"
            />
            </div>
            <button
              type="button"
              onClick={handleSaveOpencode}
              disabled={ocSaving || !ocKeyInput.trim()}
              className="min-h-[44px] px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center justify-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
            >
              {ocSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />} Salvar chave
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            {chip(ocHasKey ? 'ok' : 'warn', ocHasKey ? `chave salva ${ocMasked || ''}` : 'sem chave do OpenCode')}
            {ocHasKey && (confirmClear === 'opencode' ? (
              <>
                <span className="text-xs text-red-200">Remover a chave do OpenCode? O agente para de conseguir usar o OpenCode até salvar outra.</span>
                <button type="button" onClick={handleClearOpencode} disabled={ocSaving} className="text-sm min-h-[44px] px-3 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-bold disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300">Remover</button>
                <button type="button" onClick={() => setConfirmClear(null)} className="text-sm min-h-[44px] px-3 py-2 rounded-lg border border-slate-600 bg-slate-800 text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">Cancelar</button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmClear('opencode')} disabled={ocSaving} aria-label="Remover chave do OpenCode" className="text-sm min-h-[44px] px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 hover:bg-red-500/20 disabled:opacity-50 flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
                <Trash2 aria-hidden="true" className="w-4 h-4" /> Remover
              </button>
            ))}
          </div>

          {feedback(ocMsg)}
        </div>

        {/* 6. Ordem de prioridade dos agentes */}
        <div className="pt-5 border-t border-slate-800">
          <h3 className="text-sm font-bold text-slate-200 flex items-center gap-2 mb-1">
            <Zap aria-hidden="true" className="w-4 h-4 text-slate-300" /> Ordem dos agentes
          </h3>
          <p className="text-xs text-slate-400 mb-3">
            A automação tenta o primeiro da lista; se ele falhar, tenta o próximo. Mudar a ordem salva na hora.
            Só entram na fila os agentes instalados no seu computador.
          </p>

          <ol className="space-y-2">
            {priority.map((kind, index) => (
              <li
                key={kind}
                className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
              >
                <span className="w-6 h-6 shrink-0 rounded-full bg-slate-800 text-slate-200 text-xs font-bold flex items-center justify-center">
                  {index + 1}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-slate-200 font-medium">{AGENT_META[kind].label}</span>
                  <span className="block text-xs text-slate-400">{AGENT_META[kind].hint}</span>
                </span>
                <button
                  type="button"
                  onClick={() => movePriority(index, -1)}
                  disabled={index === 0 || prioritySaving}
                  aria-label={`Mover ${AGENT_META[kind].label} para cima na ordem dos agentes`}
                  title="Subir"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-30 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
                >
                  <ArrowUp aria-hidden="true" className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => movePriority(index, 1)}
                  disabled={index === priority.length - 1 || prioritySaving}
                  aria-label={`Mover ${AGENT_META[kind].label} para baixo na ordem dos agentes`}
                  title="Descer"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-30 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
                >
                  <ArrowDown aria-hidden="true" className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ol>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            {chip('ok', 'inicia por ' + AGENT_META[priority[0] || 'opencode'].label)}
            {prioritySaving && (
              <span role="status" className="text-xs text-slate-400 flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin" /> salvando ordem
              </span>
            )}
          </div>

          {feedback(priorityMsg)}
        </div>
      </div>
    </section>
  );
};
