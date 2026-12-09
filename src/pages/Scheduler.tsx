import React, { useState, useEffect } from 'react';
import { useProjects, AutoPilotLogEntry } from '../context/ProjectContext';
import { ProjectStatus } from '../types';
import { STEP_LABELS } from '../services/automationService';
import { isProjectDataConfigured, listCloudAutopilotLogs } from '../services/projectDataService';
import { AutomationHealth } from '../components/AutomationHealth';
import { isUsableImageUrl } from '../services/projectSync';

import { 
  Calendar as CalendarIcon, Clock, ListOrdered, PlayCircle, Bot, Zap, 
  CheckCircle, XCircle, Loader2, Timer, ArrowRight, AlertTriangle, 
  Activity, PauseCircle
} from 'lucide-react';
import { Link } from 'react-router-dom';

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
      .filter(v => v.status === ProjectStatus.STANDBY && v.standbyInfo)
      .map(v => ({ ...v, projectTitle: p.title }))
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

const AutoPilotProjects: React.FC = () => {
  const { projects, autoPilotLog, isAutoPilotRunning, triggerAutoPilotNow, releaseAutoPilotLock, getNextAutoRunInfo } = useProjects();
  const [remoteLogs, setRemoteLogs] = useState<AutoPilotLogEntry[]>([]);
  // Feedback por projeto do "Executar Agora" (a execução em si é disparada
  // sem bloquear a tela; aqui só registramos início/erro do disparo).
  const [runFeedback, setRunFeedback] = useState<Record<string, { kind: 'starting' | 'started' | 'error'; message: string; at: string }>>({});
  const [confirmReleaseId, setConfirmReleaseId] = useState<string | null>(null);

  const handleRunNow = async (projectId: string, projectTitle: string) => {
    const at = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    setRunFeedback(prev => ({ ...prev, [projectId]: { kind: 'starting', message: `Iniciando a geração de ${projectTitle} nesta aba…`, at } }));
    try {
      await triggerAutoPilotNow(projectId);
      setRunFeedback(prev => ({ ...prev, [projectId]: { kind: 'started', message: `Geração iniciada às ${at} nesta aba. Acompanhe no painel de progresso e na atividade recente abaixo.`, at } }));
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

  const logIcon = (status: AutoPilotLogEntry['status']) => {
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
                        <button
                          onClick={() => { setConfirmReleaseId(null); void releaseAutoPilotLock(p.id); }}
                          className="min-h-[44px] font-bold text-white bg-red-600 hover:bg-red-500 px-3 py-2 rounded-lg"
                        >
                          Sim, liberar a trava
                        </button>
                        <button
                          onClick={() => setConfirmReleaseId(null)}
                          className="min-h-[44px] font-bold text-slate-100 bg-slate-800 hover:bg-slate-700 px-3 py-2 rounded-lg"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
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
                <button
                  onClick={() => void handleRunNow(p.id, p.title)}
                  disabled={isRunning || runFeedback[p.id]?.kind === 'starting'}
                  aria-label={`Executar agora a geração automática de ${p.title}`}
                  title={isRunning ? 'Já existe uma geração em andamento nesta aba; aguarde ela terminar.' : undefined}
                  className="flex-1 min-h-[44px] flex items-center justify-center gap-1.5 bg-orange-600 hover:bg-orange-500 disabled:bg-slate-700 disabled:text-slate-300 text-white text-sm font-bold py-2 rounded-lg transition-colors"
                >
                  {runFeedback[p.id]?.kind === 'starting'
                    ? <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />
                    : <Zap aria-hidden="true" className="w-4 h-4" />}
                  {runFeedback[p.id]?.kind === 'starting' ? 'Iniciando…' : 'Executar Agora'}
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

      {!headlessRunnerRecentlySeen && (
        <div className="flex items-start gap-2 text-sm text-yellow-200 bg-yellow-500/5 border border-yellow-500/20 rounded-lg px-3 py-2">
          <AlertTriangle aria-hidden="true" className="w-4 h-4 text-yellow-400 flex-shrink-0 mt-0.5" />
          <span>
            A automação em nuvem (GitHub Actions) não registrou execução nos últimos 90 min — acima disso ela é considerada provavelmente parada (mesmo critério da Saúde da Automação).
            "Executar Agora" continua funcionando nesta aba enquanto ela estiver aberta.
            Para gerar com a página fechada, a automação em nuvem precisa estar configurada no repositório.
          </span>
        </div>
      )}



      {/* Activity Log */}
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
                  {new Date(entry.timestamp).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}
                  <span className="block">{new Date(entry.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// --- MAIN PAGE ---

export const Scheduler: React.FC = () => {
  const { projects } = useProjects();
  const [, setTick] = useState(0);
  
  useEffect(() => {
    const interval = setInterval(() => setTick(t => t + 1), 30000);
    return () => clearInterval(interval);
  }, []);
  
  const allVideos = projects.flatMap(p => p.videos.map(v => ({ 
      ...v, projectTitle: p.title, projectTheme: p.channelTheme 
  })));

  const scheduledQueue = allVideos
    .filter(v => v.status === ProjectStatus.SCHEDULED && v.scheduledDate)
    .sort((a, b) => new Date(a.scheduledDate!).getTime() - new Date(b.scheduledDate!).getTime());

  const days = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

  // Semana atual (segunda a domingo), com a data real de cada coluna.
  // scheduledDate é um datetime-local completo (ex.: 2026-12-15T14:00),
  // então dá para filtrar pela data exata — não só pelo dia da semana.
  const weekStart = (() => {
    const now = new Date();
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    monday.setDate(monday.getDate() - ((now.getDay() + 6) % 7));
    return monday;
  })();
  const weekDates = days.map((_, index) => {
    const date = new Date(weekStart);
    date.setDate(weekStart.getDate() + index);
    return date;
  });
  const sameLocalDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const getVideosForDate = (columnDate: Date) =>
    allVideos
      .filter(v => {
        if (v.status !== ProjectStatus.SCHEDULED || !v.scheduledDate) return false;
        const date = new Date(v.scheduledDate);
        return !Number.isNaN(date.getTime()) && sameLocalDay(date, columnDate);
      })
      .sort((a, b) => new Date(a.scheduledDate!).getTime() - new Date(b.scheduledDate!).getTime());
  const scheduledOutsideWeek = scheduledQueue.filter(v => {
    const date = new Date(v.scheduledDate!);
    return Number.isNaN(date.getTime()) || !weekDates.some(columnDate => sameLocalDay(date, columnDate));
  }).length;
  const formatDayMonth = (date: Date) =>
    date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });

  return (
    <div className="h-full flex flex-col space-y-6">
      {/* HEADER */}
      <div className="flex flex-col lg:flex-row lg:justify-between lg:items-center gap-4 bg-slate-900/50 p-6 rounded-2xl border border-slate-800">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-3">
            <CalendarIcon className="w-7 h-7 text-orange-400" />
            Calendário & Automação
          </h1>
          <p className="text-slate-300 text-sm mt-1">Veja os uploads agendados e acompanhe a geração automática dos seus projetos.</p>
        </div>
        <ul aria-label="Legenda da grade semanal" className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <li className="flex items-center gap-2 text-sm text-slate-300">
            <div aria-hidden="true" className="w-2 h-2 rounded-full bg-yellow-500 shadow-[0_0_8px_rgba(234,179,8,0.5)]"></div>
            Agendado (é o que a grade mostra)
          </li>
        </ul>
      </div>

      {/* HEALTH — sempre o primeiro lugar para diagnosticar a automação */}
      <AutomationHealth />

      {/* PROGRESS PANEL (only visible during execution) */}
      <ProgressPanel />

      {/* STANDBY VIDEOS */}
      <StandbyVideos />


      {/* AUTO-PILOT PROJECTS */}
      <AutoPilotProjects />

      <div className="flex-1 flex flex-col xl:flex-row gap-6 min-h-[400px]">
        {/* LEFT: WEEKLY CALENDAR GRID */}
        <div className="flex-1 flex flex-col overflow-hidden">
          <h3 className="text-sm font-bold text-slate-300 uppercase tracking-wider mb-1 flex items-center gap-2">
            <CalendarIcon aria-hidden="true" className="w-4 h-4" /> Grade da semana
          </h3>
          <p className="text-sm text-slate-400 mb-4">
            Semana de {formatDayMonth(weekDates[0])} a {formatDayMonth(weekDates[6])} — cada coluna mostra só os vídeos agendados naquela data.
            {scheduledOutsideWeek > 0 && <> {scheduledOutsideWeek} vídeo(s) agendado(s) fora desta semana aparece(m) na Fila de Upload ao lado.</>}
          </p>
          <div className="flex-1 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-3">
            {days.map((day, index) => {
              const columnDate = weekDates[index];
              const dayVideos = getVideosForDate(columnDate);
              const isToday = sameLocalDay(columnDate, new Date());

              return (
                <div key={day} className={`flex flex-col rounded-xl border ${isToday ? 'bg-slate-900/60 border-orange-500/30' : 'bg-slate-900/30 border-slate-800/60'} overflow-hidden transition-colors hover:bg-slate-900/60`}>
                  <div className={`p-3 text-center border-b ${isToday ? 'border-orange-500/20 bg-orange-500/5' : 'border-slate-800/60 bg-slate-900/50'}`}>
                    <span className={`text-sm font-bold uppercase tracking-wider ${isToday ? 'text-orange-300' : 'text-slate-200'}`}>
                      {day} {formatDayMonth(columnDate)}{isToday ? ' · hoje' : ''}
                    </span>
                    <span className="block text-xs text-slate-400 mt-0.5">{dayVideos.length} vídeo(s) nesta data</span>
                  </div>
                  <div className="p-2 flex-1 space-y-2 overflow-y-auto custom-scrollbar relative">
                    {dayVideos.length === 0 && (
                      <p className="text-xs text-slate-400 text-center py-3">Nada agendado nesta data</p>
                    )}
                    {dayVideos.map(video => (
                      <Link to={`/project/${video.projectId}/video/${video.id}/editor`} key={video.id} aria-label={`Abrir vídeo ${video.title}`} className="block group relative bg-slate-800/80 backdrop-blur p-2.5 rounded-lg border border-slate-700 hover:border-orange-500/50 hover:shadow-lg transition-all hover:-translate-y-0.5">
                        <span className="flex items-center gap-1.5 mb-1.5 text-xs font-semibold text-slate-200">
                          <span aria-hidden="true" className="w-2 h-2 rounded-full bg-yellow-500" />
                          Agendado
                        </span>
                        <div className="font-semibold text-slate-100 text-sm leading-tight mb-1 line-clamp-2 break-words">
                          {video.title}
                        </div>
                        <div className="flex items-center text-slate-300 text-xs">
                          <Clock className="w-2.5 h-2.5 mr-1" />
                          <span>{new Date(video.scheduledDate!).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</span>
                        </div>
                      </Link>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* RIGHT: CHRONOLOGICAL QUEUE SIDEBAR */}
        <div className="w-full xl:w-80 flex-shrink-0 flex flex-col bg-slate-900/30 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 bg-slate-900/50 backdrop-blur-sm">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <ListOrdered className="w-4 h-4 text-orange-400" />
              Fila de Upload
            </h3>
            <p className="text-xs text-slate-300 mt-0.5">Ordenado por próximo upload · {scheduledQueue.length} na fila</p>
          </div>

          <div className="flex-1 overflow-y-auto custom-scrollbar p-3 space-y-3">
            {scheduledQueue.length === 0 ? (
              <div className="flex flex-col items-center justify-center min-h-40 text-slate-400 text-center p-4">
                <Clock aria-hidden="true" className="w-8 h-8 mb-2 opacity-50" />
                <p className="text-sm font-medium text-slate-300">Nenhum vídeo na fila.</p>
                <p className="text-xs mt-1">Quando um vídeo for agendado, ele aparece aqui em ordem de upload.</p>
                <Link to="/projects" className="text-sm font-medium text-orange-300 hover:underline mt-2 min-h-[44px] inline-flex items-center px-2">Agendar um vídeo</Link>
              </div>
            ) : (
              scheduledQueue.map((video, idx) => {
                const date = new Date(video.scheduledDate!);
                const isNext = idx === 0;
                const visual = video.visualScenes?.find(s => isUsableImageUrl(s.imageUrl))?.imageUrl;

                return (
                  <Link to={`/project/${video.projectId}/video/${video.id}/editor`} key={video.id} className="block group">
                    <div className={`relative p-3 rounded-xl border transition-all ${
                      isNext 
                        ? 'bg-gradient-to-r from-orange-900/20 to-slate-900 border-orange-500/40 shadow-lg shadow-orange-900/10' 
                        : 'bg-slate-950 border-slate-800 hover:border-slate-700'
                    }`}>
                      <div className="absolute -left-3 top-1/2 -translate-y-1/2 w-6 h-6 bg-slate-900 border border-slate-700 rounded-full flex items-center justify-center text-xs text-slate-300 font-mono shadow z-10">
                        {idx + 1}
                      </div>

                      <div className="flex gap-3">
                        <div className="w-12 h-12 rounded-lg bg-slate-900 flex-shrink-0 overflow-hidden border border-slate-700/50 relative">
                          {visual ? (
                            <img src={visual} alt="" loading="lazy" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center">
                              <PlayCircle className="w-5 h-5 text-slate-400" />
                            </div>
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex justify-between items-start">
                            <span className="text-xs text-orange-300 font-medium truncate max-w-[100px] block">
                              {video.projectTitle}
                            </span>
                            <span className="text-xs text-slate-300 font-mono whitespace-nowrap">
                              {date.toLocaleDateString(undefined, {month:'short', day:'numeric'})}
                            </span>
                          </div>
                          <h4 className="text-xs font-bold text-white leading-tight truncate mt-0.5 group-hover:text-orange-300 transition-colors">
                            {video.title}
                          </h4>
                          <div className="flex items-center gap-2 mt-1.5">
                            <div className="flex items-center text-xs text-slate-300 bg-slate-900 px-1.5 py-0.5 rounded border border-slate-800">
                              <Clock className="w-2.5 h-2.5 mr-1" />
                              {date.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}
                            </div>
                            {isNext && (
                              <span className="text-xs font-bold text-green-300 bg-green-400/10 px-1.5 py-0.5 rounded uppercase tracking-wider">
                                Próximo
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                    {idx < scheduledQueue.length - 1 && (
                      <div className="h-4 w-0.5 bg-slate-800 ml-8 my-1"></div>
                    )}
                  </Link>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
