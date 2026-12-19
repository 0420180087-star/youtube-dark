/**
 * agent-publish.js — publica no YouTube os videos que os agentes locais
 * renderizaram e devolveram ao bucket privado `agent-renders`.
 *
 * Roda no GitHub Actions (workflow agent-publish). Fluxo por job:
 *   1. baixa o MP4 do bucket (service_role);
 *   2. renova o token do canal do projeto (project_auth);
 *   3. sobe no YouTube e aplica a thumbnail, se o agente mandou uma;
 *   4. grava youtubeUrl/status no projeto com merge de 3 vias;
 *   5. marca o job como publicado e APAGA o MP4 do bucket.
 *
 * Falhas sao registradas em agent_job_events e tentadas de novo na proxima
 * execucao (ate MAX_PUBLISH_ATTEMPTS).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import { createPersistState, persistMerged } from '../src/services/projectSync.ts';
import { refreshAccessToken, uploadVideoFile, uploadThumbnail } from './youtubeUploader.js';

const {
  SUPABASE_URL,
  VITE_SUPABASE_URL,
  SUPABASE_SERVICE_KEY,
  SUPABASE_SERVICE_ROLE_KEY,
  YOUTUBE_CLIENT_ID: ENV_YOUTUBE_CLIENT_ID,
  GOOGLE_CLIENT_ID,
  VITE_GOOGLE_CLIENT_ID,
  YOUTUBE_CLIENT_SECRET,
} = process.env;

const ACTIVE_SUPABASE_URL = SUPABASE_URL || VITE_SUPABASE_URL;
const ACTIVE_SERVICE_KEY = SUPABASE_SERVICE_KEY || SUPABASE_SERVICE_ROLE_KEY;
const YOUTUBE_CLIENT_ID = ENV_YOUTUBE_CLIENT_ID || GOOGLE_CLIENT_ID || VITE_GOOGLE_CLIENT_ID;

const BUCKET = 'agent-renders';
const MAX_PER_RUN = 3;
const MAX_PUBLISH_ATTEMPTS = 3;

const log = (...args) => console.log('[agent-publish]', ...args);

// Heartbeat do runner: o cron do Supabase (dispatch_autopost) usa este sinal
// para não empilhar um segundo agent-publish enquanto o atual está vivo.
async function writeHeartbeat(detail) {
  try {
    await supabase.from('automation_heartbeat').upsert({
      runner: 'agent-publish',
      last_seen_at: new Date().toISOString(),
      detail: String(detail || '').slice(0, 500),
    }, { onConflict: 'runner' });
  } catch { /* nao-fatal */ }
}

if (!ACTIVE_SUPABASE_URL || !ACTIVE_SERVICE_KEY) {
  console.error('Faltam SUPABASE_URL/SUPABASE_SERVICE_KEY.');
  process.exit(1);
}
if (!YOUTUBE_CLIENT_ID || !YOUTUBE_CLIENT_SECRET) {
  console.error('Faltam YOUTUBE_CLIENT_ID/YOUTUBE_CLIENT_SECRET.');
  process.exit(1);
}

const supabase = createClient(ACTIVE_SUPABASE_URL, ACTIVE_SERVICE_KEY);

const projectStore = {
  async read(projectId) {
    const { data, error } = await supabase.from('projects').select('data').eq('id', projectId).maybeSingle();
    return { data: data?.data ?? null, error: error ? error.message : null };
  },
  async write(projectId, data) {
    const { error } = await supabase
      .from('projects')
      .update({ data, updated_at: new Date().toISOString() })
      .eq('id', projectId);
    return { error: error ? error.message : null };
  },
};

const persistStates = new Map();
function getPersistState(projectId, data) {
  let state = persistStates.get(projectId);
  if (!state) {
    state = createPersistState(data);
    persistStates.set(projectId, state);
  }
  return state;
}

const DEFAULT_AGENT_PUBLISH_VISIBILITY = (process.env.AGENT_PUBLISH_VISIBILITY || 'private').trim().toLowerCase();

function resolvePublishVisibility(meta, payload) {
  const forced = (process.env.AGENT_PUBLISH_FORCE_PRIVATE || '').trim() === '1'
    || payload?.test === true
    || payload?.force_private === true
    || payload?.instructions?.force_private === true;
  if (forced) return 'private';
  const requested = String(meta?.visibility || DEFAULT_AGENT_PUBLISH_VISIBILITY || 'private').toLowerCase();
  return ['public', 'private', 'unlisted'].includes(requested) ? requested : 'private';
}

function fallbackMetadata(video, projectData) {
  const script = video.script || {};
  return {
    youtubeTitle: video.title || script.title || projectData.title || 'Video',
    youtubeDescription: script.description || projectData.description || '',
    tags: Array.isArray(script.coreThemes) ? script.coreThemes.slice(0, 15) : [],
    categoryId: '22',
    visibility: DEFAULT_AGENT_PUBLISH_VISIBILITY || 'private',
  };
}

async function logEvent(jobId, level, message) {
  try {
    await supabase.from('agent_job_events').insert({ job_id: jobId, level, message });
  } catch { /* log e melhor esforco */ }
}

async function logAutopilot(payload) {
  try {
    await supabase.from('autopilot_logs').insert(payload);
  } catch { /* idem */ }
}

async function failPublish(job, message) {
  const attempts = Number(job.result?.publish_attempts || 0) + 1;
  const result = { ...(job.result || {}), publish_attempts: attempts, publish_error: message };
  const { error } = await supabase.from('agent_jobs').update({ result }).eq('id', job.id);
  if (error) log('Nao consegui salvar o erro do job:', error.message);
  await logEvent(job.id, 'error', 'Falha ao publicar (tentativa ' + attempts + '/' + MAX_PUBLISH_ATTEMPTS + '): ' + message);
  log('Job ' + job.id.slice(0, 8) + ' falhou ao publicar:', message);
}

async function downloadToFile(bucketPath, filePath) {
  const { data, error } = await supabase.storage.from(BUCKET).download(bucketPath);
  if (error || !data) throw new Error('Download do bucket falhou: ' + (error?.message || 'sem dados'));
  const buffer = Buffer.from(await data.arrayBuffer());
  fs.writeFileSync(filePath, buffer);
  return buffer.length;
}

function thumbnailBufferFromDataUrl(value) {
  const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(value);
  if (!match) return null;
  return match[2]
    ? Buffer.from(match[3], 'base64')
    : Buffer.from(decodeURIComponent(match[3]), 'utf8');
}

// SECURITY (revisão 2026-12-08): o caminho do vídeo/thumbnail vem do
// `result` que o agente local gravou. Sem validar, um agente comprometido
// podia apontar para o vídeo de OUTRO usuário no bucket e publicá-lo no
// canal da vítima (ou apagar o arquivo alheio no fim). O caminho tem que
// ser `<email-do-dono>/<job-id>/<arquivo>`, sem '..'.
function assertOwnedBucketPath(bucketPath, ownerEmail) {
  const p = String(bucketPath || '');
  if (!p.startsWith(ownerEmail + '/') || p.includes('..') || p.includes('\\')) {
    throw new Error('Caminho do bucket fora da pasta do dono do job: ' + p);
  }
}

// Mesma proteção SSRF do videoRenderer, para a thumbnail do projeto quando
// ela é uma URL http(s) (o resto do fluxo usa download do bucket).
const ALLOWED_THUMB_HOSTS = new Set(['images.pexels.com', 'videos.pexels.com', 'storage.googleapis.com']);
const ALLOWED_THUMB_SUFFIXES = ['.googleusercontent.com', '.gstatic.com', '.pexels.com'];
function assertSafeThumbUrl(url) {
  const parsed = new URL(String(url));
  if (parsed.protocol !== 'https:') throw new Error('Thumbnail só por HTTPS');
  const host = parsed.hostname.toLowerCase();
  const ok = ALLOWED_THUMB_HOSTS.has(host) || ALLOWED_THUMB_SUFFIXES.some((s) => host.endsWith(s));
  if (!ok) throw new Error('Host de thumbnail não permitido: ' + host);
}

/**
 * Capa da publicacao: usa a thumbnail que o agente devolveu ao bucket; se ele
 * nao mandou nenhuma, aproveita a thumbnail que a plataforma ja gerou para o
 * video (data URL ou http). Sem isso a capa do projeto se perdia quando o
 * render vinha de um agente local.
 */
async function resolveThumbnailBase64(job, video, tmpDir) {
  const thumbPath = String(job.result?.thumbnail_path || '');
  if (thumbPath) {
    assertOwnedBucketPath(thumbPath, job.user_email);
    const localThumb = path.join(tmpDir, 'thumbnail.jpg');
    await downloadToFile(thumbPath, localThumb);
    return fs.readFileSync(localThumb).toString('base64');
  }

  const source = String(video.thumbnailUrl || '');
  if (!source) return null;
  if (source.startsWith('data:')) {
    const buffer = thumbnailBufferFromDataUrl(source);
    if (!buffer || buffer.length === 0) {
      log('Thumbnail do projeto em data URL invalida; seguindo sem capa.');
      return null;
    }
    return buffer.toString('base64');
  }
  if (/^https?:\/\//i.test(source)) {
    assertSafeThumbUrl(source);
    const res = await fetch(source);
    if (!res.ok) throw new Error('Falha ao baixar a thumbnail do projeto: HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 20 * 1024 * 1024) throw new Error('Thumbnail grande demais');
    return buf.toString('base64');
  }
  log('Thumbnail do projeto em formato nao suportado; seguindo sem capa.');
  return null;
}

async function publishOne(job) {
  const attempts = Number(job.result?.publish_attempts || 0);
  if (attempts >= MAX_PUBLISH_ATTEMPTS) {
    log('Job ' + job.id.slice(0, 8) + ' ignorado: ' + attempts + ' tentativas de publicacao falharam.');
    return;
  }

  const videoPath = String(job.result?.video_path || '');
  if (!videoPath) {
    await failPublish(job, 'job sem result.video_path');
    return;
  }
  // SECURITY: só publicar (e depois apagar) vídeo da pasta do dono do job.
  assertOwnedBucketPath(videoPath, job.user_email);
  const thumbPathCheck = String(job.result?.thumbnail_path || '');
  if (thumbPathCheck) assertOwnedBucketPath(thumbPathCheck, job.user_email);
  if (!job.video_id) {
    await failPublish(job, 'job sem video_id (nao sei qual video do projeto atualizar)');
    return;
  }

  const { data: projectRow, error: projectError } = await supabase
    .from('projects')
    .select('id,data,user_email')
    .eq('id', job.project_id)
    .maybeSingle();
  if (projectError || !projectRow) {
    await failPublish(job, 'projeto nao encontrado: ' + (projectError?.message || job.project_id));
    return;
  }

  const data = projectRow.data || {};
  // SECURITY (revisão 2026-12-08): o job tem que ser do dono do projeto.
  // Sem isso, um usuário podia enfileirar um job apontando para o projeto
  // de outra pessoa e publicar o próprio vídeo no canal dela.
  if (job.user_email && String(job.user_email).toLowerCase() !== String(projectRow.user_email || '').toLowerCase()) {
    await failPublish(job, 'job de outro usuário (' + job.user_email + ') — não é dono do projeto');
    return;
  }
  const videos = Array.isArray(data.videos) ? data.videos : [];
  const videoIndex = videos.findIndex((v) => v.id === job.video_id);
  if (videoIndex === -1) {
    await failPublish(job, 'video ' + job.video_id + ' nao existe mais no projeto');
    return;
  }
  const video = videos[videoIndex];

  const { data: authRows, error: authError } = await supabase
    .from('project_auth')
    .select('youtube_refresh_token, project_id, user_email')
    .eq('project_id', job.project_id)
    .eq('user_email', projectRow.user_email)
    .order('updated_at', { ascending: false })
    .limit(1);
  if (authError) {
    await failPublish(job, 'erro ao ler project_auth: ' + authError.message);
    return;
  }
  const refreshToken = authRows?.[0]?.youtube_refresh_token;
  if (!refreshToken) {
    await failPublish(job, 'projeto sem refresh_token do YouTube (reconecte o canal)');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-publish-'));
  const localVideo = path.join(tmpDir, 'video.mp4');
  try {
    const size = await downloadToFile(videoPath, localVideo);
    log('Baixado ' + (size / 1024 / 1024).toFixed(1) + ' MB de ' + videoPath);

    const thumbnailBase64 = await resolveThumbnailBase64(job, video, tmpDir);
    if (thumbnailBase64) log('Thumbnail pronta para aplicar (' + (thumbnailBase64.length / 1024).toFixed(0) + ' KB base64).');

    const accessToken = await refreshAccessToken(YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, refreshToken);
    const metadataBase = video.videoMetadata
      || job.payload?.video?.video_metadata
      || fallbackMetadata(video, data);
    const metadata = { ...metadataBase, visibility: resolvePublishVisibility(metadataBase, job.payload) };
    const uploaded = await uploadVideoFile(accessToken, localVideo, metadata, data.youtubeChannelData?.id);
    if (thumbnailBase64) {
      await uploadThumbnail(accessToken, uploaded.videoId, thumbnailBase64);
    }

    data.videos[videoIndex] = {
      ...video,
      status: 'PUBLISHED',
      youtubeUrl: uploaded.videoUrl,
      updatedAt: new Date().toISOString(),
      retryCount: 0,
      nextRetryAt: undefined,
      standbyInfo: undefined,
      lastError: undefined,
    };

    const persisted = await persistMerged(projectStore, projectRow.id, data, getPersistState(projectRow.id, projectRow.data));
    if (!persisted.ok) throw new Error('Falha ao gravar o projeto: ' + persisted.error);

    const result = {
      ...(job.result || {}),
      published_at: new Date().toISOString(),
      youtube_video_id: uploaded.videoId,
      youtube_url: uploaded.videoUrl,
    };
    const { error: jobError } = await supabase.from('agent_jobs').update({
      published_at: new Date().toISOString(),
      youtube_url: uploaded.videoUrl,
      result,
      error: null,
    }).eq('id', job.id);
    if (jobError) throw new Error('Falha ao marcar o job como publicado: ' + jobError.message);

    await supabase.storage.from(BUCKET).remove([videoPath]);
    const uploadedThumbPath = String(job.result?.thumbnail_path || '');
    if (uploadedThumbPath) await supabase.storage.from(BUCKET).remove([uploadedThumbPath]);

    await logEvent(job.id, 'success', 'Publicado no YouTube: ' + uploaded.videoUrl + ' (MP4 apagado do bucket)');
    await logAutopilot({
      user_email: projectRow.user_email,
      project_id: projectRow.id,
      status: 'success',
      message: 'Agente local publicou: ' + uploaded.videoUrl,
      step: 'agent-publish',
      video_title: video.title || metadata.youtubeTitle || '',
      runner: 'agent-publish',
    });
    log('Publicado: ' + uploaded.videoUrl + ' (job ' + job.id.slice(0, 8) + ')');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* temporario */ }
  }
}

async function main() {
  await writeHeartbeat('ciclo iniciado');

  const { data: jobs, error } = await supabase
    .from('agent_jobs')
    .select('*')
    .eq('status', 'succeeded')
    .is('published_at', null)
    // So etapas finais viram video no YouTube. Voz/imagens sao insumos que o
    // usuario baixa pelo painel; publicar esses arquivos quebraria o canal.
    .in('stage', ['full', 'render'])
    .order('created_at', { ascending: true })
    .limit(MAX_PER_RUN);

  if (error) {
    await writeHeartbeat('erro ao listar jobs: ' + error.message);
    console.error('Falha ao listar jobs:', error.message);
    process.exit(1);
  }
  if (!jobs || jobs.length === 0) {
    log('Nenhum video de agente esperando publicacao.');
    await writeHeartbeat('nenhum video pronto para publicar');
    return;
  }

  log(jobs.length + ' job(s) para publicar.');
  let ok = 0;
  let fail = 0;
  for (const job of jobs) {
    try {
      await publishOne(job);
      ok++;
    } catch (err) {
      fail++;
      await failPublish(job, err?.message || String(err));
    }
  }
  await writeHeartbeat('ciclo concluido: ' + ok + ' publicado(s), ' + fail + ' falha(s)');
}

main().catch((err) => {
  console.error('agent-publish encerrou com erro:', err?.message || err);
  process.exit(1);
});
