/**
 * LocalAgentsPanel — chaves de API dos agentes locais (OpenCode/Hermes) e a
 * fila de renderizacao.
 *
 * Fluxo: o app enfileira o roteiro/prompts -> o agente no PC do usuario puxa
 * o job com a chave dsk_... -> gera o MP4 -> envia para o bucket privado.
 * A publicacao no YouTube e feita pelo workflow agent-publish.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity, AlertTriangle, Check, ChevronDown, ChevronUp, Copy, Cpu, Download,
  KeyRound, Plus, RefreshCw, Send, Terminal, Trash2, XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useProjects } from '../context/ProjectContext';
import {
  AGENT_KIND_LABELS, AgentJob, AgentJobEvent, AgentJobStage, AgentKey, AgentKind,
  cancelAgentJob, createAgentKey, enqueueAgentJob, getAgentJob, getAgentJobDownloadUrl,
  getAgentStatus, listAgentJobs, listAgentKeys, revokeAgentKey,
} from '../services/agentGateway';

const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

const GATEWAY_URL = (() => {
  const url = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  return url ? url + '/functions/v1/agent-gateway' : '';
})();

const STATUS_STYLE: Record<string, string> = {
  queued: 'bg-slate-800 text-slate-300 border-slate-700',
  claimed: 'bg-blue-500/10 text-blue-300 border-blue-500/30',
  running: 'bg-orange-500/10 text-orange-300 border-orange-500/30',
  succeeded: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
  failed: 'bg-red-500/10 text-red-300 border-red-500/30',
  canceled: 'bg-slate-800 text-slate-500 border-slate-700',
};

const STATUS_LABEL: Record<string, string> = {
  queued: 'Na fila',
  claimed: 'Reservado',
  running: 'Renderizando',
  succeeded: 'Pronto',
  failed: 'Falhou',
  canceled: 'Cancelado',
};

const STAGE_LABEL: Record<string, string> = {
  full: 'Video completo (voz + imagens + montagem)',
  voice: 'Somente voz',
  images: 'Somente imagens',
  render: 'Somente montagem',
};

const kindLabel = (kind: string) => AGENT_KIND_LABELS[kind as AgentKind] || kind;

/**
 * Resolucao por formato — espelha exatamente o que o renderService usa
 * (Landscape 1920x1080, Portrait 1080x1920, Square 1080x1080). O formato
 * efetivo e o do video; sem ele, o padrao do projeto; sem os dois, 16:9.
 */
const FORMAT_SPECS: Record<string, { orientation: string; resolution: string; aspect_ratio: string }> = {
  'Landscape 16:9': { orientation: 'horizontal', resolution: '1920x1080', aspect_ratio: '16:9' },
  'Portrait 9:16 (Shorts)': { orientation: 'vertical', resolution: '1080x1920', aspect_ratio: '9:16' },
  'Square 1:1': { orientation: 'quadrado', resolution: '1080x1080', aspect_ratio: '1:1' },
};
const DEFAULT_FORMAT = 'Landscape 16:9';

interface FormatSpec {
  label: string;
  orientation: string;
  resolution: string;
  aspect_ratio: string;
}

const resolveFormat = (videoFormat?: string | null, projectFormat?: string | null): FormatSpec => {
  const label = videoFormat || projectFormat || DEFAULT_FORMAT;
  const spec = FORMAT_SPECS[label] || FORMAT_SPECS[DEFAULT_FORMAT];
  return { label, ...spec };
};

/** O que cada etapa deve produzir e como o agente deve descrever a saida. */
const STAGE_SPEC: Record<AgentJobStage, { file: string; mime: string; goal: (f: FormatSpec) => string }> = {
  full: {
    file: 'video.mp4',
    mime: 'video/mp4',
    goal: (f) => 'Gerar o video completo (voz, imagens e montagem) em ' + f.resolution + ' (' + f.aspect_ratio + ', ' + f.orientation + ') e devolver o MP4 final.',
  },
  render: {
    file: 'video.mp4',
    mime: 'video/mp4',
    goal: (f) => 'Montar o video final em ' + f.resolution + ' (' + f.aspect_ratio + ', ' + f.orientation + ') usando a narracao e as imagens disponiveis, e devolver o MP4.',
  },
  voice: {
    file: 'voice.mp3',
    mime: 'audio/mpeg',
    goal: () => 'Gerar somente a narracao em audio (voz), sem imagens e sem montagem, e devolver o arquivo de audio.',
  },
  images: {
    file: 'images.zip',
    mime: 'application/zip',
    goal: (f) => 'Gerar somente as imagens/cenas do roteiro em ' + f.aspect_ratio + ' e devolver um .zip com os arquivos na ordem das cenas.',
  },
};

const formatDate = (iso: string | null) => {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString('pt-BR'); } catch { return iso; }
};

export const LocalAgentsPanel: React.FC = () => {
  const { user } = useAuth();
  const { projects } = useProjects();

  const [agents, setAgents] = useState<AgentKey[]>([]);
  const [counts, setCounts] = useState({ queued: 0, claimed: 0, running: 0 });
  const [jobs, setJobs] = useState<AgentJob[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<AgentKind>('opencode');
  const [creating, setCreating] = useState(false);
  const [createdKey, setCreatedKey] = useState<{ key: string; name: string; kind: AgentKind } | null>(null);
  const [copied, setCopied] = useState(false);

  const [projectId, setProjectId] = useState('');
  const [videoId, setVideoId] = useState('');
  const [stage, setStage] = useState<AgentJobStage>('full');
  const [preferredKind, setPreferredKind] = useState<AgentKind>('opencode');
  const [queueing, setQueueing] = useState(false);
  const [queueMsg, setQueueMsg] = useState('');

  const [expanded, setExpanded] = useState<string | null>(null);
  const [events, setEvents] = useState<Record<string, AgentJobEvent[]>>({});

  const email = user?.email || '';
  const project = useMemo(() => projects.find((p) => p.id === projectId) || null, [projects, projectId]);
  const video = useMemo(() => (project?.videos || []).find((v) => v.id === videoId) || null, [project, videoId]);

  const refresh = useCallback(async () => {
    if (!email) return;
    setLoading(true);
    setError('');
    try {
      const [status, list] = await Promise.all([getAgentStatus(), listAgentJobs(20)]);
      setAgents(status.agents || []);
      setCounts(status.counts || { queued: 0, claimed: 0, running: 0 });
      setJobs(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [email]);

  useEffect(() => {
    if (email) void refresh();
  }, [email, refresh]);

  useEffect(() => {
    if (!project && projectId) setProjectId('');
    if (project && !(project.videos || []).some((v) => v.id === videoId)) {
      setVideoId(project.videos?.[0]?.id || '');
    }
  }, [project, projectId, videoId]);

  const handleCreate = async () => {
    if (!email) return;
    setCreating(true);
    setError('');
    try {
      const res = await createAgentKey(newName.trim() || kindLabel(newKind), newKind);
      setCreatedKey({ key: res.key, name: res.agent.name, kind: res.agent.kind });
      setNewName('');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (agent: AgentKey) => {
    if (!confirm('Revogar a chave "' + agent.name + '"? O agente para de puxar jobs imediatamente.')) return;
    try {
      await revokeAgentKey(agent.id);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleQueue = async () => {
    if (!project) { setQueueMsg('Escolha um projeto.'); return; }
    if (!video || !video.script) { setQueueMsg('Escolha um video que ja tenha roteiro.'); return; }
    setQueueing(true);
    setQueueMsg('');
    setError('');
    try {
      const format = resolveFormat(video.format, project.defaultFormat);
      const stageSpec = STAGE_SPEC[stage];
      const payload = {
        source: 'darkstream-app',
        requested_at: new Date().toISOString(),
        stage,
        project: {
          id: project.id,
          title: project.title,
          description: project.description || null,
          channel_theme: project.channelTheme,
          language: project.language || 'pt-BR',
          default_tone: project.defaultTone || null,
          default_voice: project.defaultVoice || null,
          narration_speed: project.narrationSpeed || null,
          default_duration: project.defaultDuration || null,
          format: project.defaultFormat || null,
          max_media_duration_seconds: project.maxMediaDurationSeconds || null,
          visual_pacing: project.visualPacing || null,
          visual_source_mix: project.visualSourceMix || null,
          generation_priority: project.generationPriority || null,
          audio_style: project.audioStyle || null,
          auto_generate_shorts: project.autoGenerateShorts ?? null,
        },
        video: {
          id: video.id,
          title: video.title,
          target_duration: video.targetDuration,
          format: video.format || null,
          specific_context: video.specificContext || null,
          thumbnail_url: video.thumbnailUrl || null,
          video_metadata: video.videoMetadata || null,
        },
        format: {
          label: format.label,
          orientation: format.orientation,
          resolution: format.resolution,
          aspect_ratio: format.aspect_ratio,
        },
        script: video.script,
        script_text: (video.script.segments || []).map((s) => s.narratorText).join('\n\n'),
        instructions: {
          goal: stageSpec.goal(format),
          output_file: stageSpec.file,
          mime_type: stageSpec.mime,
          output: 'Enviar ' + stageSpec.file + ' (' + stageSpec.mime + ') pelo agent_upload_url e completar com agent_complete.',
          keep_platform_pipeline: true,
        },
      };
      const job = await enqueueAgentJob({
        projectId: project.id,
        videoId: video.id,
        stage,
        preferredKind,
        payload,
      });
      setQueueMsg('Job ' + job.id.slice(0, 8) + ' enfileirado para ' + kindLabel(preferredKind) + '.');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setQueueing(false);
    }
  };

  const handleCancel = async (job: AgentJob) => {
    if (!confirm('Cancelar este job? O agente vai descarta-lo no proximo heartbeat.')) return;
    try {
      await cancelAgentJob(job.id);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDownload = async (job: AgentJob) => {
    try {
      const url = await getAgentJobDownloadUrl(job.id);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const toggleDetails = async (job: AgentJob) => {
    if (expanded === job.id) { setExpanded(null); return; }
    setExpanded(job.id);
    try {
      const detail = await getAgentJob(job.id);
      setEvents((prev) => ({ ...prev, [job.id]: detail.events || [] }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const copyKey = async () => {
    if (!createdKey) return;
    try {
      await navigator.clipboard.writeText(createdKey.key);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard bloqueado */ }
  };

  const activeTotal = counts.queued + counts.claimed + counts.running;
  const onlineAgents = agents.filter((a) => a.online && !a.revoked_at).length;

  return (
    <section className="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
      <div className="p-6 border-b border-slate-800 bg-slate-900/60 flex justify-between items-start gap-4">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <Cpu className="w-5 h-5 text-cyan-400" />
            Agentes locais (OpenCode / Hermes)
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            O roteiro vai para a fila; o agente no seu PC gera o video e devolve pronto. A plataforma publica no YouTube.
          </p>
        </div>
        <button
          onClick={() => void refresh()}
          disabled={!email || loading}
          className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg border border-slate-700 text-sm flex items-center gap-2 disabled:opacity-50"
        >
          <RefreshCw className={cx('w-4 h-4', loading && 'animate-spin')} /> Atualizar
        </button>
      </div>

      <div className="p-6 space-y-6">
        {!email && (
          <div className="p-4 rounded-xl border border-yellow-700/30 bg-yellow-900/10 text-yellow-300 text-sm flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5" />
            Entre com a conta Google para criar chaves de agente.
          </div>
        )}

        {error && (
          <div className="p-4 rounded-xl border border-red-700/30 bg-red-900/10 text-red-300 text-sm flex items-start gap-2">
            <XCircle className="w-4 h-4 mt-0.5" /> {error}
          </div>
        )}

        {/* STATUS */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60">
            <div className="text-xs text-slate-500">Online agora</div>
            <div className="text-xl font-bold text-emerald-400">{onlineAgents}</div>
          </div>
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60">
            <div className="text-xs text-slate-500">Na fila</div>
            <div className="text-xl font-bold text-slate-200">{counts.queued}</div>
          </div>
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60">
            <div className="text-xs text-slate-500">Em andamento</div>
            <div className="text-xl font-bold text-orange-400">{counts.claimed + counts.running}</div>
          </div>
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60">
            <div className="text-xs text-slate-500">Jobs ativos</div>
            <div className="text-xl font-bold text-cyan-400">{activeTotal}</div>
          </div>
        </div>

        {/* CREATE KEY */}
        <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/50 space-y-3">
          <div className="text-sm font-bold text-slate-300 flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-cyan-400" /> Chaves de agente
          </div>
          <div className="flex flex-col md:flex-row gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Nome do agente (ex: PC da sala)"
              className="flex-1 px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-cyan-500"
            />
            <select
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as AgentKind)}
              className="px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
            >
              {(Object.keys(AGENT_KIND_LABELS) as AgentKind[]).map((k) => (
                <option key={k} value={k}>{AGENT_KIND_LABELS[k]}</option>
              ))}
            </select>
            <button
              onClick={() => void handleCreate()}
              disabled={!email || creating}
              className="px-4 py-2.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg font-medium text-sm disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {creating ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Gerar chave
            </button>
          </div>

          {createdKey && (
            <div className="p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 space-y-3">
              <div className="text-xs text-emerald-300 font-bold uppercase tracking-wider">
                Copie agora — esta chave nao sera mostrada de novo
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  readOnly
                  value={createdKey.key}
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-emerald-300 font-mono text-xs"
                />
                <button onClick={() => void copyKey()} className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg border border-slate-700 flex items-center gap-2 text-sm">
                  {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />} {copied ? 'Copiado' : 'Copiar'}
                </button>
              </div>
              <div className="text-xs text-slate-400 space-y-1">
                <div className="flex items-center gap-2"><Terminal className="w-3 h-3" /> Configure o agente ({kindLabel(createdKey.kind)}) com:</div>
                <pre className="p-3 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-300 overflow-x-auto whitespace-pre-wrap">
{'DSK_GATEWAY=' + GATEWAY_URL + '\nDSK_KEY=' + createdKey.key}
                </pre>
                <div className="text-slate-500">A chave autoriza apenas jobs da sua conta. Revogue quando quiser.</div>
              </div>
            </div>
          )}

          <div className="divide-y divide-slate-800/80">
            {agents.length === 0 && email && (
              <div className="py-3 text-sm text-slate-500">Nenhuma chave ainda. Gere a primeira para o OpenCode.</div>
            )}
            {agents.map((agent) => (
              <div key={agent.id} className="py-3 flex flex-col md:flex-row md:items-center justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <span className={cx('w-2 h-2 rounded-full shrink-0', agent.online && !agent.revoked_at ? 'bg-emerald-400' : 'bg-slate-600')} />
                  <div className="min-w-0">
                    <div className="text-sm text-slate-200 truncate">
                      {agent.name}
                      <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded border border-slate-700 text-slate-400 uppercase">{kindLabel(agent.kind)}</span>
                      {agent.kind === 'opencode' && !agent.revoked_at && (
                        <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 uppercase">padrao</span>
                      )}
                      {agent.revoked_at && (
                        <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-red-500/10 border border-red-500/30 text-red-300 uppercase">revogada</span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 font-mono">
                      {agent.key_prefix}… · criada {formatDate(agent.created_at)} · ultimo uso {formatDate(agent.last_used_at)}
                    </div>
                  </div>
                </div>
                {!agent.revoked_at && (
                  <button
                    onClick={() => void handleRevoke(agent)}
                    className="self-start md:self-auto px-3 py-1.5 rounded-lg text-xs bg-red-500/10 text-red-300 border border-red-500/20 hover:bg-red-500/20 flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" /> Revogar
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* QUEUE */}
        <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/50 space-y-3">
          <div className="text-sm font-bold text-slate-300 flex items-center gap-2">
            <Send className="w-4 h-4 text-cyan-400" /> Enviar roteiro para a fila
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <select
              value={projectId}
              onChange={(e) => { setProjectId(e.target.value); setVideoId(''); }}
              className="px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
            >
              <option value="">Projeto...</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
            <select
              value={videoId}
              onChange={(e) => setVideoId(e.target.value)}
              disabled={!project}
              className="px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500 disabled:opacity-50"
            >
              <option value="">Video...</option>
              {(project?.videos || []).map((v) => (
                <option key={v.id} value={v.id}>{v.title}{v.script ? '' : ' (sem roteiro)'}</option>
              ))}
            </select>
            <select
              value={stage}
              onChange={(e) => setStage(e.target.value as AgentJobStage)}
              className="px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
            >
              {(Object.keys(STAGE_LABEL) as AgentJobStage[]).map((s) => (
                <option key={s} value={s}>{STAGE_LABEL[s]}</option>
              ))}
            </select>
            <select
              value={preferredKind}
              onChange={(e) => setPreferredKind(e.target.value as AgentKind)}
              className="px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
            >
              {(Object.keys(AGENT_KIND_LABELS) as AgentKind[]).map((k) => (
                <option key={k} value={k}>Para: {AGENT_KIND_LABELS[k]}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
            <p className="text-xs text-slate-500">
              {video?.script
                ? 'Roteiro: ' + (video.script.segments || []).length + ' segmentos · ' + (video.script.totalWords || 0) + ' palavras.'
                : 'O video precisa ter roteiro gerado antes de ir para a fila.'}
            </p>
            <button
              onClick={() => void handleQueue()}
              disabled={!email || !video?.script || queueing}
              className="px-4 py-2.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg font-medium text-sm disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {queueing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Enfileirar
            </button>
          </div>
          {queueMsg && <div className="text-xs text-emerald-400">{queueMsg}</div>}
        </div>

        {/* JOBS */}
        <div className="space-y-2">
          <div className="text-sm font-bold text-slate-300 flex items-center gap-2">
            <Activity className="w-4 h-4 text-cyan-400" /> Jobs recentes
          </div>
          {jobs.length === 0 && (
            <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/50 text-sm text-slate-500">
              Nenhum job ainda. Envie um roteiro acima.
            </div>
          )}
          {jobs.map((job) => {
            const projectTitle = projects.find((p) => p.id === job.project_id)?.title || job.project_id;
            const jobEvents = events[job.id] || [];
            const canDownload = job.status === 'succeeded' && !!job.result?.video_path;
            const isActive = job.status === 'queued' || job.status === 'claimed' || job.status === 'running';
            return (
              <div key={job.id} className="rounded-xl border border-slate-800 bg-slate-950/50 overflow-hidden">
                <div className="p-3 flex flex-col md:flex-row md:items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={cx('text-[11px] px-2 py-0.5 rounded-full border', STATUS_STYLE[job.status] || STATUS_STYLE.queued)}>
                        {STATUS_LABEL[job.status] || job.status}
                      </span>
                      <span className="text-sm text-slate-200 truncate">{projectTitle}</span>
                      <span className="text-[10px] text-slate-500 font-mono">{job.id.slice(0, 8)}</span>
                      <span className="text-[10px] text-slate-500 uppercase">{job.stage}</span>
                      <span className="text-[10px] text-slate-500">→ {job.preferred_kind ? kindLabel(job.preferred_kind) : 'qualquer agente'}</span>
                    </div>
                    <div className="text-xs text-slate-500 mt-1">
                      {job.progress_message || job.error || 'Criado em ' + formatDate(job.created_at)}
                      {job.attempts > 0 && ' · tentativa ' + job.attempts + '/' + job.max_attempts}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {isActive && (
                      <div className="w-24 h-1.5 bg-slate-800 rounded-full overflow-hidden">
                        <div className="h-full bg-cyan-500 transition-all" style={{ width: Math.max(3, job.progress) + '%' }} />
                      </div>
                    )}
                    {job.youtube_url && (
                      <a href={job.youtube_url} target="_blank" rel="noreferrer" className="text-xs text-red-400 hover:underline">YouTube</a>
                    )}
                    {canDownload && (
                      <button onClick={() => void handleDownload(job)} className="px-2.5 py-1.5 rounded-lg text-xs bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 hover:bg-emerald-500/20 flex items-center gap-1">
                        <Download className="w-3 h-3" /> MP4
                      </button>
                    )}
                    {isActive && (
                      <button onClick={() => void handleCancel(job)} className="px-2.5 py-1.5 rounded-lg text-xs bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700">
                        Cancelar
                      </button>
                    )}
                    <button onClick={() => void toggleDetails(job)} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-slate-800" title="Detalhes">
                      {expanded === job.id ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                {expanded === job.id && (
                  <div className="border-t border-slate-800 bg-slate-950/80 p-3 space-y-1 max-h-56 overflow-y-auto">
                    {jobEvents.length === 0 && <div className="text-xs text-slate-500">Sem eventos registrados.</div>}
                    {jobEvents.map((ev) => (
                      <div key={ev.id} className="text-xs flex gap-2">
                        <span className="text-slate-600 font-mono shrink-0">{formatDate(ev.created_at)}</span>
                        <span className={cx(
                          ev.level === 'error' && 'text-red-300',
                          ev.level === 'warn' && 'text-yellow-300',
                          ev.level === 'success' && 'text-emerald-300',
                          !['error', 'warn', 'success'].includes(ev.level) && 'text-slate-400',
                        )}>{ev.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
