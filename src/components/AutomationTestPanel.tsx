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
  opencode: { label: 'OpenCode', hint: 'CLI local do OpenCode (run --auto)' },
  hermes: { label: 'Hermes', hint: 'CLI/API local do Hermes (-z ... --yolo)' },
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
      if (s.hermes_api_url) setHermesUrl(s.hermes_api_url);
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
      setOcMsg({ ok: true, text: `Chave do OpenCode salva ${r.masked || ''}. O worker passa essa chave para o CLI.` });
    } catch (e: any) {
      setOcMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setOcSaving(false);
    }
  };

  const handleClearOpencode = async () => {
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
          '. O worker reinicia a ordem no próximo job (reinicie o worker para aplicar agora).',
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

  const chip = (state: 'ok' | 'warn' | 'fail', label: string) => (
    <span className={`text-[10px] px-2 py-0.5 rounded border flex items-center gap-1 ${
      state === 'ok'
        ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
        : state === 'warn'
          ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
          : 'bg-red-500/10 text-red-400 border-red-500/20'
    }`}>
      {state === 'ok' ? <CheckCircle2 className="w-3 h-3" /> : state === 'warn' ? <AlertTriangle className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
      {label}
    </span>
  );

  return (
    <section className="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
      <div className="p-6 border-b border-slate-800 bg-slate-900/60">
        <h2 className="text-lg font-bold text-white flex items-center gap-2">
          <Zap className="w-5 h-5 text-orange-400" />
          Chave da API e teste da automação
        </h2>
        <p className="text-xs text-slate-400 mt-1">
          Cole a chave gerada no Google AI Studio, salve e teste na hora. É a mesma chave que o robô do GitHub Actions usa.
        </p>
      </div>

      <div className="p-6 space-y-6">
        {/* 1. Chave */}
        <div>
          <label className="block text-sm font-medium text-slate-300 mb-2">
            Chave Gemini do projeto
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <Key className="h-4 w-4 text-slate-500" />
              </div>
              <input
                type="password"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="Cole aqui a chave (AIza...) e clique em Salvar ou Testar"
                className="block w-full pl-10 pr-3 py-2.5 border border-slate-700 rounded-lg leading-5 bg-slate-950 text-slate-300 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500 sm:text-sm font-mono"
              />
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleSaveKey}
                disabled={savingKey || !keyInput.trim()}
                className="px-4 py-2 bg-orange-600 hover:bg-orange-500 text-white rounded-lg font-medium disabled:opacity-50 flex items-center gap-2"
              >
                {savingKey ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />} Salvar
              </button>
              <button
                onClick={handleTestKey}
                disabled={test.state === 'running'}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center gap-2"
              >
                {test.state === 'running' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />} Testar
              </button>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
            <span>{savedKeys.length} chave(s) salva(s) neste navegador</span>
            {savedKeys.length > 0 && <span className="font-mono text-slate-400">última {maskKey(savedKeys[savedKeys.length - 1])}</span>}
          </div>

          {saveMsg && (
            <p className={`mt-3 text-xs rounded-lg p-3 border ${saveMsg.ok
              ? 'text-emerald-300 bg-emerald-500/5 border-emerald-500/20'
              : 'text-red-300 bg-red-500/5 border-red-500/20'}`}>
              {saveMsg.text}
            </p>
          )}

          {test.state !== 'idle' && (
            <div className={`mt-3 text-xs rounded-lg p-3 border ${test.state === 'running'
              ? 'text-slate-300 bg-slate-800/50 border-slate-700'
              : test.state === 'ok'
                ? 'text-emerald-300 bg-emerald-500/5 border-emerald-500/20'
                : 'text-red-300 bg-red-500/5 border-red-500/20'}`}>
              {test.state === 'running' ? (
                <span className="flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Testando a chave no Google...</span>
              ) : test.state === 'ok' ? (
                <div className="space-y-1">
                  <p className="flex items-center gap-2 font-medium"><CheckCircle2 className="w-3.5 h-3.5" /> Chave válida — resposta em {test.ms} ms</p>
                  <p className="text-slate-400">Modelo: <span className="font-mono">{test.model}</span> · Resposta: “{test.text}”</p>
                </div>
              ) : (
                <div className="space-y-1">
                  <p className="flex items-center gap-2 font-medium"><XCircle className="w-3.5 h-3.5" /> A chave não respondeu</p>
                  <p>{test.message}</p>
                  {test.status && <p className="text-slate-400">HTTP {test.status} · modelo {test.model} · {test.ms} ms</p>}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. Estado da automação */}
        <div className="pt-5 border-t border-slate-800">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-slate-300 flex items-center gap-2">
              <Activity className="w-4 h-4 text-emerald-400" /> Como está a automação agora
            </h3>
            <button
              onClick={refreshStatus}
              disabled={loadingStatus}
              className="text-[11px] px-2.5 py-1 rounded border border-slate-600 bg-slate-800 text-slate-300 hover:bg-slate-700 disabled:opacity-50 flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} /> Atualizar
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
              <p className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">Runner (GitHub Actions)</p>
              {chip(hbState as any, hbAgeMin === null ? 'nunca rodou' : `sinal há ${hbAgeMin} min`)}
              <p className="text-[11px] text-slate-500 mt-2 truncate">{status?.heartbeatDetail || '—'}</p>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
              <p className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">Lock do projeto</p>
              {chip(lockActive ? 'ok' : 'warn', lockActive ? 'execução em andamento' : 'livre')}
              <p className="text-[11px] text-slate-500 mt-2">
                {status?.lock ? `até ${new Date(status.lock).toLocaleString('pt-BR')}` : 'sem lock'}
              </p>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
              <p className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">Último vídeo</p>
              {status?.video ? (
                <>
                  {chip(status.video.status === 'PUBLISHED' ? 'ok' : status.video.status === 'FAILED' ? 'fail' : 'warn', status.video.status)}
                  <p className="text-[11px] text-slate-500 mt-2 font-mono truncate">{status.video.id}</p>
                </>
              ) : (
                <span className="text-[11px] text-slate-500">nenhum vídeo</span>
              )}
            </div>
          </div>

          {status?.video?.lastError && (
            <p className="mt-2 text-[11px] text-amber-300/90 bg-amber-500/5 border border-amber-500/20 rounded-lg p-2">
              Último erro do vídeo: {status.video.lastError}
            </p>
          )}

          <div className="mt-3 space-y-1">
            {(status?.logs || []).map((l, i) => (
              <div key={i} className="flex items-start gap-2 text-[11px] text-slate-400">
                <Clock className="w-3 h-3 mt-0.5 text-slate-600 shrink-0" />
                <span className="text-slate-500 font-mono shrink-0">{new Date(l.created_at).toLocaleTimeString('pt-BR')}</span>
                <span className="text-slate-500 shrink-0">{l.step}</span>
                <span className="truncate">{l.message}</span>
              </div>
            ))}
            {!status?.logs?.length && <p className="text-[11px] text-slate-500">Sem registros ainda.</p>}
          </div>
        </div>

        {/* 3. Vigia automático */}
        <div className="pt-5 border-t border-slate-800">
          <h3 className="text-sm font-bold text-slate-300 flex items-center gap-2 mb-1">
            <Github className="w-4 h-4 text-slate-300" /> Vigia automático (cron confiável)
          </h3>
          <p className="text-[11px] text-slate-500 mb-3">
            O agendador do GitHub falha e dispara poucas vezes por dia. Com um token do GitHub salvo aqui, o Supabase
            chama o workflow a cada 10 minutos — e você pode disparar na hora pelo botão abaixo.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2">
            <input
              type="text"
              value={ghRepo}
              onChange={(e) => setGhRepo(e.target.value)}
              placeholder="dono/repositorio"
              className="px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm font-mono focus:outline-none focus:border-orange-500"
            />
            <input
              type="password"
              value={ghTokenInput}
              onChange={(e) => setGhTokenInput(e.target.value)}
              placeholder={ghHasToken ? `Token salvo ${ghMasked || ''} — cole outro para trocar` : 'github_pat_...'}
              className="px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm font-mono focus:outline-none focus:border-orange-500"
            />
            <button
              onClick={handleSaveGithub}
              disabled={ghSaving || !ghTokenInput.trim()}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {ghSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />} Salvar token
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            {chip(ghHasToken ? 'ok' : 'warn', ghHasToken ? `token salvo ${ghMasked || ''}` : 'sem token do GitHub')}
            <button
              onClick={handleDispatchNow}
              disabled={dispatching}
              className="text-[11px] px-2.5 py-1 rounded border border-orange-500/40 bg-orange-500/10 text-orange-300 hover:bg-orange-500/20 disabled:opacity-50 flex items-center gap-1.5"
            >
              {dispatching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />} Disparar execução agora
            </button>
          </div>

          {ghMsg && (
            <p className={`mt-3 text-xs rounded-lg p-3 border ${ghMsg.ok
              ? 'text-emerald-300 bg-emerald-500/5 border-emerald-500/20'
              : 'text-red-300 bg-red-500/5 border-red-500/20'}`}>
              {ghMsg.text}
            </p>
          )}

          <p className="mt-3 text-[10px] text-slate-500 leading-relaxed">
            Como criar o token: GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens →
            Only select repositories: <span className="font-mono">youtube-dark</span> → Permissions → Actions:
            <strong className="text-slate-300"> Read and write</strong> → Generate token.
          </p>
        </div>

        {/* 4. Hermes (API local) */}
        <div className="pt-5 border-t border-slate-800">
          <h3 className="text-sm font-bold text-slate-300 flex items-center gap-2 mb-1">
            <Bot className="w-4 h-4 text-slate-300" /> Hermes (API local)
          </h3>
          <p className="text-[11px] text-slate-500 mb-3">
            Chave do API server do Hermes (compatível com OpenAI). Fica salva mascarada na nuvem e é lida pelo agente
            local ao iniciar — assim você não precisa colar de novo.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2">
            <input
              type="text"
              value={hermesUrl}
              onChange={(e) => setHermesUrl(e.target.value)}
              placeholder="http://host:8642"
              className="px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm font-mono focus:outline-none focus:border-orange-500"
            />
            <input
              type="password"
              value={hermesKeyInput}
              onChange={(e) => setHermesKeyInput(e.target.value)}
              placeholder={hermesHasKey ? `Chave salva ${hermesMasked || ''} — cole outra para trocar` : 'sk-hermes...'}
              className="px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm font-mono focus:outline-none focus:border-orange-500"
            />
            <button
              onClick={handleSaveHermes}
              disabled={hermesSaving || !hermesKeyInput.trim()}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {hermesSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />} Salvar chave
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            {chip(hermesHasKey ? 'ok' : 'warn', hermesHasKey ? `chave salva ${hermesMasked || ''}` : 'sem chave do Hermes')}
            {hermesHasKey && (
              <button
                onClick={handleClearHermes}
                disabled={hermesSaving}
                className="text-[11px] px-2.5 py-1 rounded border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-50 flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" /> Remover
              </button>
            )}
          </div>

          {hermesMsg && (
            <p className={`mt-3 text-xs rounded-lg p-3 border ${hermesMsg.ok
              ? 'text-emerald-300 bg-emerald-500/5 border-emerald-500/20'
              : 'text-red-300 bg-red-500/5 border-red-500/20'}`}>
              {hermesMsg.text}
            </p>
          )}

          {/* Modelo padrao do Hermes (a lista e publicada pelo worker) */}
          <div className="mt-4 pt-3 border-t border-slate-800/70 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[11px] text-slate-400">Modelo padrão do Hermes</label>
              <span className="text-[10px] text-slate-500">
                {hermesCatalog.length
                  ? hermesCatalog.reduce((n, s) => n + s.models.length, 0) + ' modelos em ' + hermesCatalog.length + ' provedores' +
                    (hermesCatalogAt ? ' · atualizado ' + new Date(hermesCatalogAt).toLocaleString('pt-BR') : '')
                  : 'lista ainda não publicada — o worker publica ao iniciar'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2">
              <select
                value={hermesModel}
                onChange={(e) => setHermesModel(e.target.value)}
                className="px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm font-mono focus:outline-none focus:border-orange-500"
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
                onClick={() => handleSaveHermesModel(hermesModel)}
                disabled={hermesModelSaving}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {hermesModelSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />} Salvar modelo
              </button>
              <button
                onClick={() => void loadHermesCatalog()}
                title="Recarregar a lista publicada pelo worker"
                className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-lg border border-slate-700 flex items-center justify-center"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>

            {hermesModelMsg && (
              <p className={`text-xs rounded-lg p-3 border ${hermesModelMsg.ok
                ? 'text-emerald-300 bg-emerald-500/5 border-emerald-500/20'
                : 'text-red-300 bg-red-500/5 border-red-500/20'}`}>
                {hermesModelMsg.text}
              </p>
            )}

            <p className="text-[10px] text-slate-500 leading-relaxed">
              Cada projeto pode escolher um modelo próprio (aba de configurações do projeto). Sem escolha no projeto,
              vale este padrão. O worker chama o Hermes com <span className="font-mono">-m modelo --provider provedor</span>.
            </p>
          </div>

          <p className="mt-3 text-[10px] text-slate-500 leading-relaxed">
            Endpoint: <span className="font-mono">{hermesUrl}/v1/chat/completions</span> (o worker chama
            <span className="font-mono"> {hermesUrl}/health</span> para confirmar). O servidor do Hermes recusa chamadas
            vindas do navegador (CORS/Origin), então o teste real é feito pelo agente local, não pelo painel.
          </p>
        </div>

        {/* 5. OpenCode (CLI local) */}
        <div className="pt-5 border-t border-slate-800">
          <h3 className="text-sm font-bold text-slate-300 flex items-center gap-2 mb-1">
            <Terminal className="w-4 h-4 text-slate-300" /> OpenCode (CLI local)
          </h3>
          <p className="text-[11px] text-slate-500 mb-3">
            Chave usada pelo CLI do OpenCode (formato <span className="font-mono">oc_sk_...</span>). Fica salva mascarada
            e é injetada pelo worker como <span className="font-mono">OPENCODE_API_KEY</span> / <span className="font-mono">OPENCODE_ZEN_API_KEY</span>.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2">
            <input
              type="password"
              value={ocKeyInput}
              onChange={(e) => setOcKeyInput(e.target.value)}
              placeholder={ocHasKey ? `Chave salva ${ocMasked || ''} — cole outra para trocar` : 'oc_sk_...'}
              className="px-3 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm font-mono focus:outline-none focus:border-orange-500"
            />
            <button
              onClick={handleSaveOpencode}
              disabled={ocSaving || !ocKeyInput.trim()}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {ocSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Shield className="w-4 h-4" />} Salvar chave
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            {chip(ocHasKey ? 'ok' : 'warn', ocHasKey ? `chave salva ${ocMasked || ''}` : 'sem chave do OpenCode')}
            {ocHasKey && (
              <button
                onClick={handleClearOpencode}
                disabled={ocSaving}
                className="text-[11px] px-2.5 py-1 rounded border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-50 flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" /> Remover
              </button>
            )}
          </div>

          {ocMsg && (
            <p className={`mt-3 text-xs rounded-lg p-3 border ${ocMsg.ok
              ? 'text-emerald-300 bg-emerald-500/5 border-emerald-500/20'
              : 'text-red-300 bg-red-500/5 border-red-500/20'}`}>
              {ocMsg.text}
            </p>
          )}
        </div>

        {/* 6. Ordem de prioridade dos agentes */}
        <div className="pt-5 border-t border-slate-800">
          <h3 className="text-sm font-bold text-slate-300 flex items-center gap-2 mb-1">
            <Zap className="w-4 h-4 text-slate-300" /> Prioridade dos agentes
          </h3>
          <p className="text-[11px] text-slate-500 mb-3">
            O worker tenta o primeiro da lista; se ele falhar ou não gerar o arquivo, cai para o próximo —
            e assim por diante. Só entram na fila os agentes instalados no PC.
          </p>

          <ol className="space-y-2">
            {priority.map((kind, index) => (
              <li
                key={kind}
                className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
              >
                <span className="w-6 h-6 shrink-0 rounded-full bg-slate-800 text-slate-300 text-[11px] font-bold flex items-center justify-center">
                  {index + 1}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-slate-200 font-medium">{AGENT_META[kind].label}</span>
                  <span className="block text-[10px] text-slate-500">{AGENT_META[kind].hint}</span>
                </span>
                <button
                  onClick={() => movePriority(index, -1)}
                  disabled={index === 0 || prioritySaving}
                  title="Subir"
                  className="p-1.5 rounded border border-slate-700 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => movePriority(index, 1)}
                  disabled={index === priority.length - 1 || prioritySaving}
                  title="Descer"
                  className="p-1.5 rounded border border-slate-700 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ol>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            {chip('ok', 'inicia por ' + AGENT_META[priority[0] || 'opencode'].label)}
            {prioritySaving && (
              <span className="text-[11px] text-slate-500 flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin" /> salvando ordem
              </span>
            )}
          </div>

          {priorityMsg && (
            <p className={`mt-3 text-xs rounded-lg p-3 border ${priorityMsg.ok
              ? 'text-emerald-300 bg-emerald-500/5 border-emerald-500/20'
              : 'text-red-300 bg-red-500/5 border-red-500/20'}`}>
              {priorityMsg.text}
            </p>
          )}
        </div>
      </div>
    </section>
  );
};
