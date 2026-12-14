import React, { useState, useEffect } from 'react';
import { useProjects, AutoPilotLogEntry } from '../context/ProjectContext';
import { ProjectStatus } from '../types';
import { STEP_LABELS } from '../services/automationService';
import { isProjectDataConfigured, listCloudAutopilotLogs } from '../services/projectDataService';
import { AutomationHealth } from '../components/AutomationHealth';
import { PageHeader } from '../components/PageHeader';
import { LocalAgentsPanel } from '../components/LocalAgentsPanel';
import { AutomationTestPanel } from '../components/AutomationTestPanel';
import { strings } from '../lib/strings';
import { dateKey, formatDayMonth, formatDateTime, formatTime, getZonedParts } from '../lib/datetime';

import { Calendar as CalendarIcon, Clock, Bot, Zap, CheckCircle, XCircle, Loader2, Timer, ArrowRight, AlertTriangle, Activity, PauseCircle } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';

// --- Sub-Components ---

const formatTimeUntil = (date: Date): string => {
  const now = new Date();
  const diff = date.getTime() - now.getTime();
  if (diff <= 0) return 'Agora';
  const hours = Math.floor(diff / (1000 * 60 * 60));
  const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
  if (hours > 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
};

const formatElapsed = (ms: number): string => {
  const secs = Math.floor(ms / 1000);
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
};

const ALL_STEPS = ['idea', 'script', 'voice', 'visuals', 'studio', 'thumbnail', 'metadata', 'render', 'upload', 'shorts'] as const;

const ProgressPanel: React.FC = () => {
  const { autoPilotProgress } = useProjects();
  const [elapsed, setElapsed] = useState(0);
  const [stepElapsed, setStepElapsed] = useState(0);

  useEffect(() => {
    if (!autoPilotProgress.isRunning) return;
    const interval = setInterval(() => {
      if (autoPilotProgress.pipelineStartTime) setElapsed(Date.now() - autoPilotProgress.pipelineStartTime);
      if (autoPilotProgress.stepStartTime) setStepElapsed(Date.now() - autoPilotProgress.stepStartTime);
    }, 1000);
    return () => clearInterval(interval);
  }, [autoPilotProgress.isRunning, autoPilotProgress.pipelineStartTime, autoPilotProgress.stepStartTime]);

  if (!autoPilotProgress.isRunning) return null;

  const currentIdx = autoPilotProgress.currentStep 
    ? ALL_STEPS.indexOf(autoPilotProgress.currentStep) 
    : -1;

  return (
    <div className="bg-gradient-to-r from-orange-950/30 to-slate-900/60 border border-orange-500/30 rounded-2xl p-5 space-y-4 animate-in fade-in">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Activity className="w-5 h-5 text-orange-400 animate-pulse" />
          Geração em execução
        </h2>
        <div className="flex items-center gap-3 text-xs text-slate-400">
          <span>Total: <span className="text-white font-mono">{formatElapsed(elapsed)}</span></span>
          <span>Passo: <span className="text-orange-300 font-mono">{formatElapsed(stepElapsed)}</span></span>
        </div>
      </div>

      {/* Step Progress Bar */}
      <div role="progressbar" aria-label="Progresso da geração" aria-valuemin={0} aria-valuemax={ALL_STEPS.length} aria-valuenow={Math.max(0, currentIdx + 1)} aria-valuetext={autoPilotProgress.currentStep ? STEP_LABELS[autoPilotProgress.currentStep] : undefined} className="flex items-center gap-1">
        {ALL_STEPS.map((step, idx) => {
          const isDone = idx < currentIdx;
          const isCurrent = idx === currentIdx;
          return (
            <div key={step} className="flex-1 flex flex-col items-center gap-1">
              <div className={`h-1.5 w-full rounded-full transition-all duration-500 ${
                isDone ? 'bg-green-500' : isCurrent ? 'bg-orange-500 animate-pulse' : 'bg-slate-800'
              }`} />
              <span className={`hidden sm:block text-xs font-medium truncate max-w-full ${
                isDone ? 'text-green-400' : isCurrent ? 'text-orange-300' : 'text-slate-400'
              }`}>
                {STEP_LABELS[step].split(' ')[0]}
              </span>
            </div>
          );
        })}
      </div>

      {/* Current Status */}
      <div className="flex items-center gap-2 bg-slate-950/50 px-4 py-3 rounded-xl border border-slate-800">
        <Loader2 className="w-4 h-4 text-orange-400 animate-spin flex-shrink-0" />
        <span role="status" aria-live="polite" className="text-sm text-slate-200 break-words">{autoPilotProgress.stepMessage}</span>
      </div>
    </div>
  );
};

const StandbyVideos: React.FC = () => {
  const { projects } = useProjects();
  const standbyVideos = projects.flatMap(p => 
    p.videos
      .filter(v => v.status === ProjectStatus.STANDBY)
      .map(v => ({ ...v, projectId: p.id, projectTitle: p.title }))
  );

  if (standbyVideos.length === 0) return null;

  return (
    <div className="bg-yellow-950/20 border border-yellow-600/30 rounded-2xl p-5 space-y-3">
      <h2 className="text-sm font-bold text-yellow-400 flex items-center gap-2">
        <PauseCircle className="w-5 h-5" />
        Vídeos em espera para nova tentativa ({standbyVideos.length})
      </h2>
      <p className="text-sm text-slate-300">
        Falhas transitórias são reprocessadas sozinhas (até 4 tentativas, com espera crescente).
        Só os itens marcados como "tentativas esgotadas" precisam de você.
      </p>
      <div className="space-y-2">
        {standbyVideos.map(v => {
          const retries = v.retryCount || 0;
          const exhausted = retries >= 4;
          const willRetryAt = !exhausted && v.nextRetryAt ? new Date(v.nextRetryAt) : null;
          return (
            <Link
              key={v.id}
              to={`/project/${v.projectId}/video/${v.id}/editor`}
              className="flex min-h-[52px] items-center gap-3 bg-slate-950/50 px-4 py-3 rounded-xl border border-slate-800 hover:border-yellow-500/40 transition-colors group"
            >
              <AlertTriangle className={`w-4 h-4 flex-shrink-0 ${exhausted ? 'text-red-500' : 'text-yellow-500'}`} />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-white truncate">{v.title}</span>
                  <span className="text-xs text-slate-400">({v.projectTitle})</span>
                </div>
                <div className="flex items-center gap-2 mt-1 flex-wrap">
                  <span className="text-xs bg-red-500/10 text-red-300 px-2 py-0.5 rounded border border-red-500/20">
                    Falhou em: {v.standbyInfo ? STEP_LABELS[v.standbyInfo.failedStep] : '?'}
                  </span>
                  {exhausted ? (
                    <span className="text-xs bg-red-500/20 text-red-200 px-2 py-0.5 rounded border border-red-500/30 font-bold">
                      Tentativas esgotadas ({retries}/4) — precisa de ação manual
                    </span>
                  ) : (
                    <span className="text-xs bg-blue-500/10 text-blue-200 px-2 py-0.5 rounded border border-blue-500/20">
                      Nova tentativa automática {retries}/4
                      {willRetryAt ? ` — ${formatTimeUntil(willRetryAt)}` : ' — no próximo ciclo'}
                    </span>
                  )}
                  <span className="text-xs text-slate-400 break-words">{v.standbyInfo?.errorMessage}</span>
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-yellow-400 transition-colors" />
            </Link>
          );
        })}

      </div>
    </div>
  );
};

const AutoPilotProjects = ({ history = false }: { history?: boolean }) => {
  const { projects, autoPilotLog, isAutoPilotRunning, triggerAutoPilotNow, releaseAutoPilotLock, getNextAutoRunInfo } = useProjects();
  const [remoteLogs, setRemoteLogs] = useState<AutoPilotLogEntry[]>([]);
  const [logsLoaded, setLogsLoaded] = useState(false);
  // Feedback por projeto do "Executar Agora" (a execução em si é disparada
  // sem bloquear a tela; aqui só registramos início/erro do disparo).
  const [runFeedback, setRunFeedback] = useState<Record<string, { kind: 'starting' | 'started' | 'error'; message: string; at: string }>>({});
  const [confirmReleaseId, setConfirmReleaseId] = useState<string | null>(null);

  const handleRunNow = async (projectId: string, projectTitle: string) => {
    const at = formatTime(new Date());
    setRunFeedback(prev => ({ ...prev, [projectId]: { kind: 'starting', message: `Iniciando a geração de ${projectTitle} nesta aba…`, at } }));
    try {
      await triggerAutoPilotNow(projectId);
      setRunFeedback(prev => ({ ...prev, [projectId]: { kind: 'started', message: `Geração iniciada às ${at} nesta aba. ${strings.automation.recent}`, at } }));
    } catch (e: any) {
      setRunFeedback(prev => ({ ...prev, [projectId]: { kind: 'error', message: `Não foi possível iniciar: ${String(e?.message || e)}`, at } }));
    }
  };
  const autoProjects = projects.filter(p => p.scheduleSettings?.autoGenerate);
  const isRunning = isAutoPilotRunning;

  useEffect(() => {
    if (!isProjectDataConfigured() || projects.length === 0) return;
    const loadRemoteLogs = async () => {
      const ids = projects.map(p => p.id);
      // Logs só dos projetos do dono, via Edge Function project-data.
      const { data, error } = await listCloudAutopilotLogs(ids, 50);

      setLogsLoaded(!error && !!data);
      if (error || !data) return;
      setRemoteLogs(data.map((row: any) => {
        const project = projects.find(p => p.id === row.project_id);
        return {
          id: `remote_${row.project_id}_${row.created_at}_${row.step || 'log'}`,
          projectId: row.project_id,
          projectTitle: project?.title || project?.channelTheme || row.project_id,
          videoTitle: row.video_title || undefined,
          status: ['running', 'success', 'error', 'retrying'].includes(row.status) ? row.status : 'running',
          message: row.message || '',
          timestamp: row.created_at || new Date().toISOString(),
          step: row.step,
          elapsedMs: row.elapsed_ms || undefined,
          runner: row.runner || undefined,
        } as AutoPilotLogEntry;
      }));
    };
    loadRemoteLogs();
    const interval = window.setInterval(loadRemoteLogs, 30000);
    return () => window.clearInterval(interval);
  }, [projects]);

  const mergedLog = [...remoteLogs, ...autoPilotLog]
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  // Critério alinhado com Saúde/painel de teste: heartbeat até 20 min =
  // ativa, 21–90 = atenção, >90 = provavelmente parada. Aqui o sinal é o
  // registro de execução (mais esparso que o heartbeat), então o alerta
  // só aparece acima de 90 min sem registro.
  const headlessRunnerRecentlySeen = remoteLogs.some(l =>
    l.runner === 'github-actions' &&
    Date.now() - new Date(l.timestamp).getTime() < 90 * 60 * 1000
  );

    if (history) return <section className="ds-panel">
      {!mergedLog.length && <p>{strings.automation.noRuns}</p>}
      {mergedLog.length > 0 && (
        <div className="mt-4 space-y-2">
          <h3 className="text-sm font-bold text-slate-300 uppercase tracking-wider">Atividade recente</h3>
          <div className="max-h-56 overflow-y-auto custom-scrollbar space-y-1.5 pr-1">
            {mergedLog.slice(0, 20).map(entry => (
              <div key={entry.id} className="flex items-start gap-2 text-sm bg-slate-950/50 px-3 py-2.5 rounded-lg border border-slate-800/50">
                {logIcon(entry.status)}
                <div className="flex-1 min-w-0">
                  <span className="text-slate-200 font-medium">{entry.projectTitle}</span>
                  {entry.videoTitle && <span className="text-slate-400"> — {entry.videoTitle}</span>}
                  {entry.step && <span className="text-slate-400 text-xs"> · etapa: {STEP_LABELS[entry.step]}</span>}
                  {entry.runner && <span className="text-slate-400 text-xs"> · via {entry.runner === 'github-actions' ? 'automação em nuvem (GitHub Actions)' : entry.runner === 'local' || entry.runner === 'browser' ? 'esta aba' : entry.runner}</span>}
                  <p className="text-slate-300 break-words leading-relaxed">{entry.message}</p>
                  {entry.elapsedMs && (
                    <span className="text-xs text-slate-400">Duração: {formatElapsed(entry.elapsedMs)}</span>
                  )}
                </div>
                <span className="text-xs text-slate-300 whitespace-nowrap text-right">
                  {formatDayMonth(entry.timestamp)}
                  <span className="block">{formatTime(entry.timestamp)}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>;
    if (autoProjects.length === 0) {
    return (
      <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-5 space-y-3">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Bot className="w-5 h-5 text-orange-400" />
          Projetos com automação ativa
        </h2>
        <p className="text-sm text-slate-300">
          Nenhum projeto está com a geração automática ligada, então nada é gerado sozinho por enquanto.
          Para ativar, abra um projeto e ligue a opção de geração automática nas configurações dele.
        </p>
        <Link to="/projects" className="inline-flex min-h-[44px] items-center gap-2 bg-orange-600 hover:bg-orange-500 text-white text-sm font-bold px-4 py-2 rounded-lg transition-colors">
          Abrir meus projetos <ArrowRight aria-hidden="true" className="w-4 h-4" />
        </Link>
      </div>
    );
  }

  function logIcon(status: AutoPilotLogEntry['status']) {
    switch(status) {
      case 'success': return <CheckCircle className="w-3.5 h-3.5 text-green-400 flex-shrink-0" />;
      case 'error': return <XCircle className="w-3.5 h-3.5 text-red-400 flex-shrink-0" />;
      case 'running': return <Loader2 className="w-3.5 h-3.5 text-orange-400 animate-spin flex-shrink-0" />;
      default: return <Timer className="w-3.5 h-3.5 text-yellow-400 flex-shrink-0" />;
    }
  };

  return (
    <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Bot className="w-5 h-5 text-orange-400" />
          Projetos com automação ativa
        </h2>
        <span className="text-xs text-slate-300 uppercase tracking-wider">
          {autoProjects.length} projeto{autoProjects.length > 1 ? 's' : ''} ativo{autoProjects.length > 1 ? 's' : ''}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        {autoProjects.map(p => {
          const info = getNextAutoRunInfo(p.id);
          const freq = p.scheduleSettings?.frequencyDays || 1;
          const freqLabel = freq === 1 ? 'Diário' : freq === 7 ? 'Semanal' : `A cada ${freq} dias`;
          
          return (
            <div key={p.id} className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white break-words min-w-0">{p.title}</h3>
                <span className="text-xs bg-orange-500/10 text-orange-300 px-2 py-0.5 rounded-full border border-orange-500/20 font-medium">
                  {freqLabel}
                </span>
              </div>
              
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <Clock className="w-3.5 h-3.5" />
                <span>Janela: {p.scheduleSettings?.timeWindowStart} - {p.scheduleSettings?.timeWindowEnd}</span>
              </div>
              
              <div className="flex items-center gap-2 text-xs">
                <Timer className="w-4 h-4 text-slate-400" />
                {info.nextRunDate ? (
                  <span className={info.isEligible ? 'text-green-400 font-medium' : 'text-slate-400'}>
                    Próximo: {info.isEligible ? 'Pronto agora!' : formatTimeUntil(info.nextRunDate)}
                  </span>
                ) : (
                  <span className="text-slate-400">Sem próxima execução marcada</span>
                )}
              </div>
              {p.autopilotLockedUntil && new Date(p.autopilotLockedUntil) > new Date() && (
                <div className="space-y-2 text-sm text-orange-200 bg-orange-500/10 border border-orange-500/20 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin flex-shrink-0" />
                    <span className="break-words">Trava de execução ativa ({p.autopilotLockedBy || 'processando'}): outra execução está cuidando deste projeto para não gerar vídeo duplicado.</span>
                  </div>
                  {confirmReleaseId === p.id ? (
                    <div role="alert" className="space-y-2">
                      <p className="text-sm">Liberar a trava mesmo assim? Só faça isso se a execução travou de verdade — liberar com uma execução viva pode gerar vídeo duplicado.</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button"
                          onClick={() => { setConfirmReleaseId(null); void releaseAutoPilotLock(p.id); }}
                          className="min-h-[44px] font-bold text-white bg-red-600 hover:bg-red-500 px-3 py-2 rounded-lg"
                        >
                          Sim, liberar a trava
                        </button>
                        <button type="button"
                          onClick={() => setConfirmReleaseId(null)}
                          className="min-h-[44px] font-bold text-slate-100 bg-slate-800 hover:bg-slate-700 px-3 py-2 rounded-lg"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button type="button"
                      onClick={() => setConfirmReleaseId(p.id)}
                      aria-label={`Liberar a trava de execução de ${p.title}`}
                      className="min-h-[44px] font-bold text-orange-100 hover:text-white bg-orange-500/20 hover:bg-orange-500/40 px-3 py-2 rounded-lg"
                    >
                      Liberar trava…
                    </button>
                  )}
                </div>
              )}

              <div className="flex gap-2">
                <button type="button"
                  onClick={() => void handleRunNow(p.id, p.title)}
                  disabled={isRunning || runFeedback[p.id]?.kind === 'starting'}
                  aria-label={`Executar agora a geração automática de ${p.title}`}
                  title={isRunning ? 'Já existe uma geração em andamento nesta aba; aguarde ela terminar.' : undefined}
                  className="flex-1 min-h-[44px] flex items-center justify-center gap-1.5 bg-orange-600 hover:bg-orange-500 disabled:bg-slate-700 disabled:text-slate-300 text-white text-sm font-bold py-2 rounded-lg transition-colors"
                >
                  {runFeedback[p.id]?.kind === 'starting'
                    ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />
                    : <Zap aria-hidden="true" className="w-4 h-4" />}
                            {runFeedback[p.id]?.kind === 'starting' ? 'Iniciando…' : strings.automation.local}
                </button>
                <Link
                  to={`/project/${p.id}`}
                  aria-label={`Abrir projeto ${p.title}`}
                  title={`Abrir projeto ${p.title}`}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center gap-1 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs px-3 py-2 rounded-lg transition-colors"
                >
                  <ArrowRight aria-hidden="true" className="w-4 h-4" />
                </Link>
              </div>
              {isRunning && runFeedback[p.id]?.kind !== 'starting' && (
                <p className="text-xs text-slate-400">Botão pausado: já existe uma geração em andamento nesta aba.</p>
              )}
              {runFeedback[p.id] && (
                <p
                  role={runFeedback[p.id].kind === 'error' ? 'alert' : 'status'}
                  className={`text-sm break-words rounded-lg px-3 py-2 border ${runFeedback[p.id].kind === 'error' ? 'text-red-200 bg-red-500/10 border-red-500/30' : runFeedback[p.id].kind === 'started' ? 'text-green-200 bg-green-500/10 border-green-500/30' : 'text-orange-200 bg-orange-500/10 border-orange-500/30'}`}
                >
                  {runFeedback[p.id].message}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {logsLoaded && !headlessRunnerRecentlySeen && (
        <div className="flex items-start gap-2 text-sm text-yellow-200 bg-yellow-500/5 border border-yellow-500/20 rounded-lg px-3 py-2">
          <AlertTriangle aria-hidden="true" className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
          <span>
            {strings.automation.noActivity}{' '}
            <Link className="underline" to="/automation?tab=diagnostics">{strings.automation.check}</Link>
          </span>
        </div>
      )}



    </div>
  );
};

export function Automation() {
  const [params, setParams] = useSearchParams();
  const tabs = ['overview', 'runs', 'agents', 'diagnostics'] as const;
  const tab = tabs.find(t => t === params.get('tab')) || 'overview';
  const copy = strings.automation;
  return <div className="space-y-6">
    <PageHeader title={strings.pages.automation} icon={Bot} />
    <nav className="ds-tabs" aria-label={strings.pages.automation}>
      {tabs.map(t => <button key={t} aria-pressed={tab === t} onClick={() => setParams({tab:t})}>{copy[t]}</button>)}
    </nav>
    {tab === 'overview' && <>
      <ProgressPanel />
      <p className="text-sm text-muted-foreground">{copy.browserHint}</p>
      <AutoPilotProjects />
      <AutomationTestPanel section="github" />
    </>}
    {tab === 'runs' && <><StandbyVideos /><AutoPilotProjects history /></>}
    {tab === 'agents' && <>
      <details className="ds-panel"><summary className="cursor-pointer">{copy.provider}</summary>
        <AutomationTestPanel section="agents" />
      </details>
      <LocalAgentsPanel />
    </>}
    {tab === 'diagnostics' && <><AutomationHealth /><AutomationTestPanel section="diagnostics" /></>}
  </div>;
}

export function Scheduler() {
  const { projects } = useProjects();
  const [params, setParams] = useSearchParams();
  const [project, setProject] = useState('');
  const [offset, setOffset] = useState(0);
  const copy = strings.scheduler;
  const views = ['week', 'month', 'list', 'ready'] as const;
  const view = views.find(v => v === params.get('view')) ||
    (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches ? 'list' : 'week');
  const ready = view === 'ready';
  const list = view === 'list' || ready;
  const entries = projects.filter(p => !project || project === p.id).flatMap(p =>
    p.videos.filter(v => v.status === (ready ? ProjectStatus.VIDEO_GENERATED : ProjectStatus.SCHEDULED))
      .map(v => ({
        title: v.title, project: p.title, channel: p.youtubeChannelData?.title,
        url: `/project/${p.id}/video/${v.id}/editor?tab=publish`,
        date: v.scheduledDate && Number.isFinite(Date.parse(v.scheduledDate)) ? new Date(v.scheduledDate) : null,
      }))).sort((a,b) => (a.date?.getTime() ?? Infinity) - (b.date?.getTime() ?? Infinity));

  // Meio-dia UTC mantém a mesma data civil em Brasília, inclusive na virada do mês.
  const today = getZonedParts(new Date());
  const month = view === 'month';
  const anchor = new Date(Date.UTC(today.year, today.month - 1 + (month ? offset : 0), month ? 1 : today.day + offset*7, 12));
  const monday = (anchor.getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth()+1, 0)).getUTCDate();
  const days = Array.from({length: month ? 7*Math.ceil((length+monday)/7) : 7}, (_,i) =>
    new Date(anchor.getTime() + (i-monday)*86400000));
  const heading = month ? anchor.toLocaleDateString('pt-BR',{month:'long',year:'numeric',timeZone:'UTC'}) :
    `${formatDayMonth(days[0])} – ${formatDayMonth(days[6])} · ${days[6].getUTCFullYear()}`;
  const changeView = (next: string) => { setParams({ view: next }); setOffset(0); };
  return <div className="space-y-6">
    <PageHeader title={copy.title} description={copy.description} icon={CalendarIcon}
      actions={<select className="ds-field" aria-label={copy.all} value={project} onChange={e => setProject(e.target.value)}>
        <option value="">{copy.all}</option>
        {projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
      </select>} />
    <nav className="ds-tabs" aria-label={copy.title}>
      {views.map(v => <button key={v} aria-pressed={view === v} onClick={() => changeView(v)}>{copy[v]}</button>)}
    </nav>
    {list ? <section className="divide-y rounded-xl border bg-surface">
      {entries.map(v => <Link className="flex flex-wrap items-center justify-between gap-3 p-5 hover:bg-secondary" to={v.url} key={v.url}>
        <div className="min-w-0 break-words"><h2 className="font-semibold">{v.title}</h2>
          <p className="text-sm text-muted-foreground">{v.project} {v.channel && `· ${v.channel}`}</p></div>
        <span className="text-sm text-brand">{ready ? strings.editor.later : v.date ? formatDateTime(v.date) : copy.noDate}</span>
      </Link>)}
      {!entries.length && <div className="p-6 text-sm text-muted-foreground">
        <p>{ready ? copy.emptyReady : copy.empty}</p>
        {!ready && <button className="action-link" onClick={() => changeView('ready')}>{copy.review}</button>}
      </div>}
    </section> : <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold capitalize" aria-live="polite">{heading}</h2>
        <div className="flex gap-1">
          <button className="ds-button" aria-label={copy.previous} onClick={() => setOffset(offset-1)}>‹</button>
          <button className="ds-button" onClick={() => setOffset(0)}>{copy.today}</button>
          <button className="ds-button" aria-label={copy.next} onClick={() => setOffset(offset+1)}>›</button>
        </div>
      </div>
      <div className="overflow-x-auto rounded-xl border" tabIndex={0}>
        <div className="grid min-w-[735px] grid-cols-7 gap-px bg-border">
          {copy.days.map(day => <b className="bg-surface-raised p-3 text-xs text-muted-foreground" key={day}>{day}</b>)}
          {days.map(day => <section key={dateKey(day)} className={`bg-surface p-2 ${month ? 'min-h-24' : 'min-h-64'}`}>
            <time dateTime={dateKey(day)} className={`grid size-8 place-items-center rounded-full text-sm ${
              dateKey(day) === dateKey(new Date()) ? 'bg-brand text-brand-foreground' :
              month && day.getUTCMonth() !== anchor.getUTCMonth() ? 'text-muted-foreground' : ''}`}>{day.getUTCDate()}</time>
            {entries.filter(v => v.date && dateKey(v.date) === dateKey(day)).map(v =>
              <Link key={v.url} to={v.url} className="mt-2 block break-words rounded-md bg-brand/10 p-2 text-xs hover:bg-brand/20">
                <b className="text-brand">{formatTime(v.date!)}</b> {v.project}
                <span className="mt-1 block">{v.title}</span>
              </Link>)}
          </section>)}
        </div>
      </div>
      <button className="action-link" onClick={() => changeView('list')}>{copy.outside} ({entries.length})</button>
    </>}
  </div>;
}
