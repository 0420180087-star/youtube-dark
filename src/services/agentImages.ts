/**
 * agentImages — tenta gerar as imagens das cenas nos agentes locais
 * (OpenCode/Hermes) pela fila do agent-gateway.
 *
 * Regras de ouro:
 *  - So entra em acao quando o projeto escolheu um agente para imagens.
 *  - So enfileira se existir um agente DAQUELE tipo visto nos ultimos 2 min.
 *  - Se o agente nao pegar/entregar dentro do prazo, o job e cancelado e a
 *    funcao devolve null: o pipeline segue no Pexels/Gemini, sem travar video.
 *
 * Contrato do resultado (tolerante, para nao quebrar workers diferentes):
 *   { images: [{ slot: 0, url: 'https://...' }, ...] }
 *   { images: ['https://...', ...] }      // na ordem dos slots pedidos
 *   { urls:   ['https://...', ...] }
 */
import { GenerationProvider, Project, Video } from '../types';
import type { VisualSlotSpec } from './visualsPipeline';

export interface AgentImageRequest {
  project: Pick<Project, 'id' | 'title' | 'channelTheme' | 'defaultTone' | 'visualPacing'>;
  video: Pick<Video, 'id' | 'title' | 'format'>;
  slots: VisualSlotSpec[];
  kind: Exclude<GenerationProvider, 'auto'>;
  /** Indices de `slots` que ainda precisam de imagem. */
  slotIndexes: number[];
  timeoutMs?: number;
}

export interface AgentImageResult {
  /** URL por indice de slot original (null quando o agente nao entregou). */
  urls: (string | null)[];
  source: 'opencode' | 'hermes';
}

const ONLINE_WINDOW_MS = 2 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 300_000;
const POLL_MS = 6_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** E-mail do dono dos jobs no runner headless (o navegador usa o token). */
let injectedUserEmail = '';
export function setAgentUserEmail(email: string): void {
  injectedUserEmail = (email || '').trim().toLowerCase();
}

function nodeEnv(): Record<string, string | undefined> {
  const proc = (globalThis as any).process;
  return (proc && proc.env) || {};
}

function buildPayload(req: AgentImageRequest, slots: VisualSlotSpec[], indexes: number[]) {
  return {
    source: 'darkstream-app',
    task: 'images',
    requested_at: new Date().toISOString(),
    project: {
      id: req.project.id,
      title: req.project.title,
      channel_theme: req.project.channelTheme || null,
      default_tone: req.project.defaultTone || null,
      visual_pacing: req.project.visualPacing || null,
    },
    video: { id: req.video.id, title: req.video.title, format: req.video.format || null },
    layout: { aspect_ratio: aspectRatio(req.video.format) },
    slots: indexes.map((idx) => ({
      slot: idx,
      prompt: slots[idx]?.prompt || '',
      section: slots[idx]?.sectionTitle || '',
      start: slots[idx]?.startTime || 0,
      duration: slots[idx]?.duration || 0,
    })),
    instructions: {
      goal: 'Gerar uma imagem por slot, no estilo visual do projeto.',
      output:
        'Enviar cada imagem para o bucket agent-renders (image/jpeg|png|webp) e completar o job com ' +
        'result.images = [{ slot, url }] (URL assinada). Nao alterar o numero de slots.',
      keep_platform_pipeline: true,
    },
  };
}

function aspectRatio(format?: string): string {
  const f = (format || '').toLowerCase();
  if (f.includes('9:16') || f.includes('portrait')) return '9:16';
  if (f.includes('1:1') || f.includes('square')) return '1:1';
  return '16:9';
}

function parseResult(result: unknown, count: number): (string | null)[] {
  const out: (string | null)[] = new Array(count).fill(null);
  const obj = (result || {}) as Record<string, any>;
  const list = Array.isArray(obj.images) ? obj.images : Array.isArray(obj.urls) ? obj.urls : null;
  if (!list) return out;
  list.forEach((item: any, i: number) => {
    if (typeof item === 'string') {
      if (i < count) out[i] = item;
      return;
    }
    const url = item?.url || item?.image_url || item?.signed_url || null;
    if (!url) return;
    const slot = Number(item?.slot);
    const at = Number.isInteger(slot) && slot >= 0 && slot < count ? slot : i;
    out[at] = url;
  });
  return out;
}

function isHttpUrl(value: unknown): value is string {
  return typeof value === 'string' && (/^https?:\/\//.test(value) || /^data:image\/[a-z+]+;base64,/i.test(value));
}

/** Caminho do navegador: usa o token do login via agentGateway. */
async function tryBrowser(req: AgentImageRequest, indexes: number[], timeoutMs: number): Promise<AgentImageResult | null> {
  const gateway = await import('./agentGateway');
  const keys = await gateway.listAgentKeys();
  const online = keys.some(
    (k) => k.kind === req.kind && !k.revoked_at && k.online && Date.now() - new Date(k.last_used_at || 0).getTime() < ONLINE_WINDOW_MS,
  );
  if (!online) return null;

  const job = await gateway.enqueueAgentJob({
    projectId: req.project.id,
    videoId: req.video.id,
    stage: 'images',
    preferredKind: req.kind,
    maxAttempts: 1,
    payload: buildPayload(req, req.slots, indexes),
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    let detail: Awaited<ReturnType<typeof gateway.getAgentJob>>;
    try {
      detail = await gateway.getAgentJob(job.id);
    } catch {
      continue;
    }
    if (detail.job.status === 'succeeded') {
      return { urls: parseResult(detail.job.result, indexes.length), source: req.kind };
    }
    if (detail.job.status === 'failed' || detail.job.status === 'canceled') return null;
  }

  await gateway.cancelAgentJob(job.id).catch(() => {});
  return null;
}

/** Caminho do runner headless: service_role, sem depender de token do usuario. */
async function tryNode(req: AgentImageRequest, indexes: number[], timeoutMs: number): Promise<AgentImageResult | null> {
  const env = nodeEnv();
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;

  const { createClient } = await import('@supabase/supabase-js');
  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const email = injectedUserEmail || (env.APP_USER_EMAIL || '').trim().toLowerCase();
  if (!email) return null;

  const onlineSince = new Date(Date.now() - ONLINE_WINDOW_MS).toISOString();
  const { data: keys } = await supabase
    .from('agent_api_keys')
    .select('id, kind, last_used_at')
    .eq('user_email', email)
    .eq('kind', req.kind)
    .is('revoked_at', null)
    .gte('last_used_at', onlineSince)
    .limit(1);
  if (!keys?.length) return null;

  const { data: inserted, error } = await supabase
    .from('agent_jobs')
    .insert({
      user_email: email,
      project_id: req.project.id,
      video_id: req.video.id,
      stage: 'images',
      preferred_kind: req.kind,
      payload: buildPayload(req, req.slots, indexes),
      max_attempts: 1,
    })
    .select('id')
    .single();
  if (error || !inserted) return null;

  const jobId = inserted.id as string;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const { data: row } = await supabase
      .from('agent_jobs')
      .select('status, result')
      .eq('id', jobId)
      .maybeSingle();
    if (!row) return null;
    if (row.status === 'succeeded') {
      return { urls: parseResult(row.result, indexes.length), source: req.kind };
    }
    if (row.status === 'failed' || row.status === 'canceled') return null;
  }

  await supabase
    .from('agent_jobs')
    .update({ status: 'canceled', error: 'Tempo esgotado: agente nao concluiu as imagens.', finished_at: new Date().toISOString() })
    .eq('id', jobId);
  return null;
}

/**
 * Tenta o agente escolhido. Nunca lanca: qualquer falha vira `null` e o
 * chamador segue no caminho padrao.
 */
export async function requestImagesFromAgent(req: AgentImageRequest): Promise<AgentImageResult | null> {
  const indexes = req.slotIndexes.filter((i) => i >= 0 && i < req.slots.length);
  if (!indexes.length) return null;
  const timeoutMs = Math.max(30_000, req.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    const attempt = typeof window === 'undefined' ? tryNode : tryBrowser;
    const result = await attempt(req, indexes, timeoutMs);
    if (!result) return null;

    // So entrega o que for utilizavel; slots vazios caem no pipeline padrao.
    const urls: (string | null)[] = new Array(req.slots.length).fill(null);
    indexes.forEach((slotIdx, i) => {
      const value = result.urls[i];
      urls[slotIdx] = isHttpUrl(value) ? value : null;
    });
    return { urls, source: result.source };
  } catch (e) {
    console.warn('[Agentes] Imagens via agente indisponiveis — usando o padrao.', e);
    return null;
  }
}
