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
import { formatDateTime, formatTime } from '../lib/datetime';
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
  canceled: 'bg-slate-800 text-slate-300 border-slate-700',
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
  full: 'Vídeo completo (voz + imagens + montagem)',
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

const formatDate = (iso: string | null) => (iso ? formatDateTime(iso) : '—');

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
  const [copiedBlock, setCopiedBlock] = useState(false);
  const [copyError, setCopyError] = useState('');
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  const [projectId, setProjectId] = useState('');
  const [videoId, setVideoId] = useState('');
  const [stage, setStage] = useState<AgentJobStage>('full');
  const [queueing, setQueueing] = useState(false);
  const [queueMsg, setQueueMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const [expanded, setExpanded] = useState<string | null>(null);
  const [events, setEvents] = useState<Record<string, AgentJobEvent[]>>({});

  const email = user?.email || '';
  const project = useMemo(() => projects.find((p) => p.id === projectId) || null, [projects, projectId]);
  const video = useMemo(() => (project?.videos || []).find((v) => v.id === videoId) || null, [project, videoId]);

  // silent = atualização automática de fundo: não gira o botão nem apaga
  // um erro que a usuária ainda está lendo.
  const refresh = useCallback(async (silent = false) => {
    if (!email) return;
    if (!silent) { setLoading(true); setError(''); }
    try {
      const [status, list] = await Promise.all([getAgentStatus(), listAgentJobs(20)]);
      setAgents(status.agents || []);
      setCounts(status.counts || { queued: 0, claimed: 0, running: 0 });
      setJobs(list);
      setUpdatedAt(formatTime(new Date()));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [email]);

  useEffect(() => {
    if (email) void refresh();
  }, [email, refresh]);

  // "Ao vivo" de verdade, sem agressividade: reaproveita o mesmo loader a
  // cada 30s em modo silencioso e limpa o intervalo ao sair/trocar de conta.
  useEffect(() => {
    if (!email) return;
    const interval = window.setInterval(() => { void refresh(true); }, 30000);
    return () => window.clearInterval(interval);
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
    setConfirmRevokeId(null);
    try {
      await revokeAgentKey(agent.id);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleQueue = async () => {
    if (!project) { setQueueMsg({ kind: 'error', text: 'Escolha um projeto antes de enfileirar.' }); return; }
    if (!video || !video.script) { setQueueMsg({ kind: 'error', text: 'Escolha um vídeo que já tenha roteiro gerado.' }); return; }
    setQueueing(true);
    setQueueMsg(null);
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
          hermes_model: project.hermesModel || null,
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
        // Sem restricao de tipo: qualquer agente seu atende, na ordem de
        // prioridade definida em Configuracoes.
        preferredKind: null,
        payload,
      });
      setQueueMsg({ kind: 'success', text: 'Trabalho ' + job.id.slice(0, 8) + ' enfileirado. O próximo agente livre atende, na ordem de prioridade.' });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setQueueing(false);
    }
  };

  const handleCancel = async (job: AgentJob) => {
    setConfirmCancelId(null);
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

  const copyText = async (text: string, mark: (v: boolean) => void) => {
    setCopyError('');
    try {
      await navigator.clipboard.writeText(text);
      mark(true);
      setTimeout(() => mark(false), 3000);
    } catch {
      setCopyError('Não foi possível copiar automaticamente (o navegador bloqueou). Selecione o texto manualmente e copie com Ctrl+C.');
    }
  };

  const copyKey = () => { if (createdKey) void copyText(createdKey.key, setCopied); };
  const copyConfigBlock = () => {
    if (createdKey) void copyText('DSK_GATEWAY=' + GATEWAY_URL + '\nDSK_KEY=' + createdKey.key, setCopiedBlock);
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
          <p className="text-sm text-slate-300 mt-1">
            O roteiro vai para a fila; o agente no seu PC gera o vídeo e devolve pronto. A plataforma publica no YouTube.
          </p>
          <p role="status" className="text-xs text-slate-400 mt-1">
            {updatedAt ? `Atualizado às ${updatedAt} · atualiza sozinho a cada 30 segundos` : 'Carregando o estado dos agentes…'}
          </p>
        </div>
        <button type="button"
          onClick={() => void refresh()}
          disabled={!email || loading}
          className="min-h-[44px] px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg border border-slate-700 text-sm flex items-center gap-2 disabled:opacity-50"
        >
          <RefreshCw aria-hidden="true" className={cx('w-4 h-4', loading && 'animate-spin')} /> Atualizar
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
          <div role="alert" className="p-4 rounded-xl border border-red-700/30 bg-red-900/10 text-red-200 text-sm flex items-start gap-2">
            <XCircle aria-hidden="true" className="w-4 h-4 mt-0.5 shrink-0" /> <span className="break-words">{error}</span>
          </div>
        )}

        {/* STATUS */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60">
            <div className="text-sm text-slate-300">Online agora</div>
            <div className="text-xl font-bold text-emerald-400">{onlineAgents}</div>
          </div>
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60">
            <div className="text-sm text-slate-300">Na fila</div>
            <div className="text-xl font-bold text-slate-100">{counts.queued}</div>
          </div>
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60">
            <div className="text-sm text-slate-300">Em andamento</div>
            <div className="text-xl font-bold text-orange-400">{counts.claimed + counts.running}</div>
          </div>
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60">
            <div className="text-sm text-slate-300">Trabalhos ativos</div>
            <div className="text-xl font-bold text-cyan-400">{activeTotal}</div>
          </div>
        </div>

        {/* CREATE KEY */}
        <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/50 space-y-3">
          <div className="text-sm font-bold text-slate-300 flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-cyan-400" /> Chaves de agente
          </div>
          <div className="flex flex-col md:flex-row gap-2 md:items-end">
            <div className="flex-1">
              <label htmlFor="agent-new-name" className="block text-sm font-medium text-slate-300 mb-1">Nome do agente</label>
              <input
              id="agent-new-name"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Nome do agente (ex: PC da sala)"
              className="w-full min-h-[44px] px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 text-sm placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
            </div>
            <div>
              <label htmlFor="agent-new-kind" className="block text-sm font-medium text-slate-300 mb-1">Tipo de agente</label>
              <select
              id="agent-new-kind"
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as AgentKind)}
              className="w-full min-h-[44px] px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
              {(Object.keys(AGENT_KIND_LABELS) as AgentKind[]).map((k) => (
                <option key={k} value={k}>{AGENT_KIND_LABELS[k]}</option>
              ))}
              </select>
            </div>
            <button type="button"
              onClick={() => void handleCreate()}
              disabled={!email || creating}
              className="min-h-[44px] px-4 py-2.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg font-medium text-sm disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {creating ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Gerar chave
            </button>
          </div>

          {createdKey && (
            <div className="p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 space-y-3">
              <div role="status" className="text-sm text-emerald-200 font-bold uppercase tracking-wider">
                Copie agora — esta chave não será mostrada de novo
              </div>
              <div>
                <label htmlFor="agent-created-key" className="block text-sm font-medium text-slate-300 mb-1">Chave do agente {createdKey.name}</label>
                <div className="flex gap-2">
                  <input
                    id="agent-created-key"
                    type="text"
                    readOnly
                    value={createdKey.key}
                    onFocus={(e) => e.currentTarget.select()}
                    className="flex-1 min-h-[44px] px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-emerald-200 font-mono text-sm"
                  />
                  <button type="button" onClick={copyKey} aria-label="Copiar a chave do agente" className="min-h-[44px] px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg border border-slate-700 flex items-center gap-2 text-sm">
                    {copied ? <Check aria-hidden="true" className="w-4 h-4 text-emerald-400" /> : <Copy aria-hidden="true" className="w-4 h-4" />} {copied ? 'Copiado' : 'Copiar chave'}
                  </button>
                </div>
              </div>
              <div className="text-sm text-slate-300 space-y-2">
                <div className="flex items-center gap-2"><Terminal aria-hidden="true" className="w-4 h-4" /> Configure o agente ({kindLabel(createdKey.kind)}) com este bloco:</div>
                <pre className="p-3 rounded-lg bg-slate-950 border border-slate-800 text-sm text-slate-200 overflow-x-auto whitespace-pre-wrap break-all">
{'DSK_GATEWAY=' + GATEWAY_URL + '\nDSK_KEY=' + createdKey.key}
                </pre>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={copyConfigBlock} aria-label="Copiar o bloco de configuração do agente" className="min-h-[44px] px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg border border-slate-700 flex items-center gap-2 text-sm">
                    {copiedBlock ? <Check aria-hidden="true" className="w-4 h-4 text-emerald-400" /> : <Copy aria-hidden="true" className="w-4 h-4" />} {copiedBlock ? 'Bloco copiado' : 'Copiar bloco de configuração'}
                  </button>
                  <button type="button"
                    onClick={() => { setCreatedKey(null); setCopied(false); setCopiedBlock(false); setCopyError(''); }}
                    className="min-h-[44px] px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg font-medium text-sm"
                  >
                    Já copiei, fechar
                  </button>
                </div>
                {copyError && <p role="alert" className="text-sm text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{copyError}</p>}
                <div className="text-slate-400">A chave autoriza apenas trabalhos da sua conta. Revogue quando quiser.</div>
              </div>
            </div>
          )}

          <div className="divide-y divide-slate-800/80">
            {loading && !updatedAt && email && (
              <div role="status" className="py-3 text-sm text-slate-300 flex items-center gap-2">
                <RefreshCw aria-hidden="true" className="w-4 h-4 animate-spin" /> Carregando agentes e fila…
              </div>
            )}
            {agents.length === 0 && email && updatedAt && (
              <div className="py-3 text-sm text-slate-300">Nenhuma chave ainda. Gere a primeira para o OpenCode.</div>
            )}
            {agents.map((agent) => (
              <div key={agent.id} className="py-3 flex flex-col md:flex-row md:items-center justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <span aria-hidden="true" className={cx('w-2.5 h-2.5 rounded-full shrink-0', agent.online && !agent.revoked_at ? 'bg-emerald-400' : 'bg-slate-500')} />
                  <span className={cx('text-sm font-semibold shrink-0', agent.online && !agent.revoked_at ? 'text-emerald-300' : 'text-slate-400')}>
                    {agent.revoked_at ? 'Revogada' : agent.online ? 'Online' : 'Offline'}
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm text-slate-200 truncate">
                      {agent.name}
                      <span className="ml-2 text-xs px-1.5 py-0.5 rounded border border-slate-700 text-slate-300 uppercase">{kindLabel(agent.kind)}</span>
                      {agent.kind === 'opencode' && !agent.revoked_at && (
                        <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/30 text-cyan-200 uppercase">padrão</span>
                      )}
                      {agent.revoked_at && (
                        <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-red-500/10 border border-red-500/30 text-red-200 uppercase">revogada</span>
                      )}
                    </div>
                    <div className="text-xs text-slate-400 font-mono break-words">
                      {agent.key_prefix}… · criada {formatDate(agent.created_at)} · último uso {formatDate(agent.last_used_at)}
                    </div>
                  </div>
                </div>
                {!agent.revoked_at && confirmRevokeId !== agent.id && (
                  <button type="button"
                    onClick={() => setConfirmRevokeId(agent.id)}
                    aria-label={`Revogar a chave do agente ${agent.name}`}
                    className="self-start md:self-auto min-h-[44px] px-3 py-2 rounded-lg text-sm bg-red-500/10 text-red-200 border border-red-500/20 hover:bg-red-500/20 flex items-center gap-1.5"
                  >
                    <Trash2 aria-hidden="true" className="w-4 h-4" /> Revogar…
                  </button>
                )}
                {!agent.revoked_at && confirmRevokeId === agent.id && (
                  <div role="alert" className="self-start md:self-auto space-y-2">
                    <p className="text-sm text-red-200">Revogar a chave “{agent.name}”? O agente para de puxar trabalhos imediatamente.</p>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => void handleRevoke(agent)} className="min-h-[44px] px-3 py-2 rounded-lg text-sm font-bold bg-red-600 hover:bg-red-500 text-white">Sim, revogar</button>
                      <button type="button" onClick={() => setConfirmRevokeId(null)} className="min-h-[44px] px-3 py-2 rounded-lg text-sm bg-slate-800 hover:bg-slate-700 text-slate-100">Cancelar</button>
                    </div>
                  </div>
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
            <div>
              <label htmlFor="agent-queue-project" className="block text-sm font-medium text-slate-300 mb-1">Projeto</label>
              <select
              id="agent-queue-project"
              value={projectId}
              onChange={(e) => { setProjectId(e.target.value); setVideoId(''); }}
              className="w-full min-h-[44px] px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
              <option value="">Escolha o projeto…</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="agent-queue-video" className="block text-sm font-medium text-slate-300 mb-1">Vídeo</label>
              <select
              id="agent-queue-video"
              value={videoId}
              onChange={(e) => setVideoId(e.target.value)}
              disabled={!project}
              className="w-full min-h-[44px] px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500 disabled:opacity-50"
              >
              <option value="">Escolha o vídeo…</option>
              {(project?.videos || []).map((v) => (
                <option key={v.id} value={v.id}>{v.title}{v.script ? '' : ' (sem roteiro)'}</option>
              ))}
              </select>
            </div>
            <div>
              <label htmlFor="agent-queue-stage" className="block text-sm font-medium text-slate-300 mb-1">O que o agente deve gerar</label>
              <select
              id="agent-queue-stage"
              value={stage}
              onChange={(e) => setStage(e.target.value as AgentJobStage)}
              className="w-full min-h-[44px] px-3 py-2.5 border border-slate-700 rounded-lg bg-slate-950 text-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
              {(Object.keys(STAGE_LABEL) as AgentJobStage[]).map((s) => (
                <option key={s} value={s}>{STAGE_LABEL[s]}</option>
              ))}
              </select>
            </div>
          </div>
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
            <p className="text-sm text-slate-300">
              {video?.script
                ? 'Roteiro: ' + (video.script.segments || []).length + ' segmentos · ' + (video.script.totalWords || 0) + ' palavras.'
                : 'O vídeo precisa ter roteiro gerado antes de ir para a fila.'}
            </p>
            <button type="button"
              onClick={() => void handleQueue()}
              disabled={!email || queueing}
              className="min-h-[44px] px-4 py-2.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-lg font-medium text-sm disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {queueing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Enfileirar
            </button>
          </div>
          {queueMsg && (
            <div
              role={queueMsg.kind === 'error' ? 'alert' : 'status'}
              className={queueMsg.kind === 'error'
                ? 'text-sm text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2'
                : 'text-sm text-emerald-200 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2'}
            >
              {queueMsg.text}
            </div>
          )}
        </div>

        {/* JOBS */}
        <div className="space-y-2">
          <div className="text-sm font-bold text-slate-300 flex items-center gap-2">
            <Activity className="w-4 h-4 text-cyan-400" /> Trabalhos recentes
          </div>
          {jobs.length === 0 && loading && !updatedAt && (
            <div role="status" className="p-4 rounded-xl border border-slate-800 bg-slate-950/50 text-sm text-slate-300 flex items-center gap-2">
              <RefreshCw aria-hidden="true" className="w-4 h-4 animate-spin" /> Carregando a fila…
            </div>
          )}
          {jobs.length === 0 && updatedAt && (
            <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/50 text-sm text-slate-300">
              Nenhum trabalho ainda. Envie um roteiro acima.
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
                      <span className={cx('text-xs px-2 py-0.5 rounded-full border', STATUS_STYLE[job.status] || STATUS_STYLE.queued)}>
                        {STATUS_LABEL[job.status] || job.status}
                      </span>
                      <span className="text-sm text-slate-200 truncate">{projectTitle}</span>
                      <span className="text-xs text-slate-400 font-mono">{job.id.slice(0, 8)}</span>
                      <span className="text-xs text-slate-300">{STAGE_LABEL[job.stage] || job.stage}</span>
                      <span className="text-xs text-slate-400">→ {job.preferred_kind ? kindLabel(job.preferred_kind) : 'qualquer agente'}</span>
                    </div>
                    <div className="text-sm text-slate-300 mt-1 break-words">
                      {job.progress_message || job.error || 'Criado em ' + formatDate(job.created_at)}
                      {job.attempts > 0 && ' · tentativa ' + job.attempts + '/' + job.max_attempts}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {isActive && (
                      <div className="flex items-center gap-2">
                        <div role="progressbar" aria-label={`Progresso do trabalho ${job.id.slice(0, 8)}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress || 0)} className="w-24 h-2 bg-slate-800 rounded-full overflow-hidden">
                          <div className="h-full bg-cyan-500 transition-all" style={{ width: Math.max(3, job.progress) + '%' }} />
                        </div>
                        <span className="text-sm font-semibold text-cyan-200">{Math.round(job.progress || 0)}%</span>
                      </div>
                    )}
                    {job.youtube_url && (
                      <a href={job.youtube_url} target="_blank" rel="noreferrer" aria-label="Abrir o vídeo no YouTube" className="min-h-[44px] inline-flex items-center px-2 text-sm font-medium text-red-300 hover:underline">YouTube</a>
                    )}
                    {canDownload && (
                      <button type="button" onClick={() => void handleDownload(job)} className="min-h-[44px] px-3 py-2 rounded-lg text-sm bg-emerald-500/10 text-emerald-200 border border-emerald-500/20 hover:bg-emerald-500/20 flex items-center gap-1.5">
                        <Download aria-hidden="true" className="w-4 h-4" /> Baixar MP4
                      </button>
                    )}
                    {isActive && confirmCancelId !== job.id && (
                      <button type="button" onClick={() => setConfirmCancelId(job.id)} aria-label={`Cancelar o trabalho ${job.id.slice(0, 8)}`} className="min-h-[44px] px-3 py-2 rounded-lg text-sm bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700">
                        Cancelar…
                      </button>
                    )}
                    {isActive && confirmCancelId === job.id && (
                      <span role="alert" className="flex flex-wrap items-center gap-2">
                        <span className="text-sm text-red-200">Cancelar este trabalho? O agente descarta na próxima verificação.</span>
                        <button type="button" onClick={() => void handleCancel(job)} className="min-h-[44px] px-3 py-2 rounded-lg text-sm font-bold bg-red-600 hover:bg-red-500 text-white">Sim, cancelar</button>
                        <button type="button" onClick={() => setConfirmCancelId(null)} className="min-h-[44px] px-3 py-2 rounded-lg text-sm bg-slate-800 hover:bg-slate-700 text-slate-100">Voltar</button>
                      </span>
                    )}
                    <button type="button" onClick={() => void toggleDetails(job)} aria-label={expanded === job.id ? 'Fechar detalhes do trabalho' : 'Ver detalhes do trabalho'} aria-expanded={expanded === job.id} className="min-h-[44px] min-w-[44px] p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 flex items-center justify-center" title="Detalhes">
                      {expanded === job.id ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                {expanded === job.id && (
                  <div className="border-t border-slate-800 bg-slate-950/80 p-3 space-y-1 max-h-56 overflow-y-auto">
                    {jobEvents.length === 0 && <div className="text-sm text-slate-300">Sem eventos registrados.</div>}
                    {jobEvents.map((ev) => (
                      <div key={ev.id} className="text-sm flex gap-2">
                        <span className="text-slate-400 font-mono shrink-0">{formatDate(ev.created_at)}</span>
                        <span className={cx(
                          ev.level === 'error' && 'text-red-300',
                          ev.level === 'warn' && 'text-yellow-300',
                          ev.level === 'success' && 'text-emerald-300',
                          !['error', 'warn', 'success'].includes(ev.level) && 'text-slate-300',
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
