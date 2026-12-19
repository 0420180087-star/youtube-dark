/**
 * 🤖 Automation Runner — GitHub Actions Pipeline
 * Fully autonomous: generates idea → script → voice → visuals → thumbnail → metadata → render → upload.
 * Runs as a standalone Node.js script via GitHub Actions cron — NO browser needed.
 */

import { createClient } from '@supabase/supabase-js';
import ws from 'ws';
import axios from 'axios';

// WebSocket polyfill para Node 20 (Node 22 tem nativo)
if (typeof globalThis.WebSocket === 'undefined') {
  globalThis.WebSocket = ws;
}
import path from 'path';
import os from 'os';
import fs from 'fs';
import { spawn } from 'child_process';
import { renderVideo, cleanupTmp } from './videoRenderer.js';
import { refreshAccessToken, uploadVideoFile, uploadThumbnail } from './youtubeUploader.js';

// Shared visuals-resolution engine (Fase 2: unificação com o app). Same
// Pexels→Gemini logic, reuse-on-resume, and no-placeholder guarantee as the
// browser. Requires running this script with `tsx` (see package.json /
// auto-post.yml) since these are .ts files — plain `node` can't resolve them.
import { resolveVisualSlots } from '../src/services/visualsPipeline.ts';
import { setInjectedPexelsKey } from '../src/services/pexelsService.ts';
import { setInjectedGeminiKeys } from '../src/services/geminiCore.ts';
import { buildVisualSlotPlan, collectPexelsIds } from '../src/services/visualSceneService.ts';
import { generateVoiceover } from '../src/services/geminiCore.ts';
import { resolveAudioProfile, resolveGenerationProvider } from '../src/services/generationPreferences.ts';
import { setAgentUserEmail } from '../src/services/agentImages.ts';
import {
  getConversationalScriptGuidance,
  getScriptVisualGuidance,
  normalizeNarrationSpeed,
  buildSegmentStarts,
  buildVideoCaptionCues,
  buildAssSubtitleScript,
  normalizeConceptCards,
} from '../src/services/videoCraft.ts';
import { createPersistState, persistMerged } from '../src/services/projectSync.ts';
import {
  buildIdeasPrompt,
  buildChannelMemory,
  buildLibraryContext,
  buildFallbackIdeas,
  selectFreshIdeas,
  isTooSimilarTopic,
  linkIdeaToVideo,
  backfillIdeaVideoLinks,
  FRESH_ANGLES,
} from '../src/services/ideaEngine.ts';
import {
  getScriptBudget,
  countScriptWords,
  isScriptOverBudget,
  buildCondensePrompt,
  parseCondensedScript,
  WORDS_PER_MINUTE,
} from '../src/services/scriptBudget.ts';
import {
  buildThumbnailBriefPrompt,
  buildThumbnailImagePrompt,
  buildFallbackThumbnailBrief,
  parseThumbnailBrief,
} from '../src/services/thumbnailPrompt.ts';
import {
  THUMBNAIL_IMAGE_MODELS,
  imageConfigVariants,
  pickGeneratedImage,
  describeNoImage,
  describeImageError,
  isTransientImageError,
} from '../src/services/geminiImageModels.ts';
// Resolvedor dinâmico de modelos: o Google desliga modelos (ex.: gemini-2.5-flash
// "no longer available to new users" em 11/2026) — nunca mais fixar nome no código.
import {
  getTextModel,
  setKeyProvider,
  isModelUnavailableError,
  extractModelNameFromError,
  markModelUnavailable,
} from '../src/services/geminiModelResolver.ts';

// --- ENV ---
const {
  SUPABASE_URL,
  SUPABASE_SERVICE_KEY,
  SUPABASE_SERVICE_ROLE_KEY,
  VITE_SUPABASE_URL,
  GEMINI_API_KEY: ENV_GEMINI_API_KEY,
  VITE_GEMINI_API_KEY,
  PEXELS_API_KEY: ENV_PEXELS_API_KEY,
  VITE_PEXELS_API_KEY,
  YOUTUBE_CLIENT_ID: ENV_YOUTUBE_CLIENT_ID,
  VITE_GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_ID,
  YOUTUBE_CLIENT_SECRET,
  PROJECT_ID,
} = process.env;

const ACTIVE_SUPABASE_URL = SUPABASE_URL || VITE_SUPABASE_URL;
const ACTIVE_SUPABASE_SERVICE_KEY = SUPABASE_SERVICE_KEY || SUPABASE_SERVICE_ROLE_KEY;
const YOUTUBE_CLIENT_ID = ENV_YOUTUBE_CLIENT_ID || GOOGLE_CLIENT_ID || VITE_GOOGLE_CLIENT_ID;

if (!ACTIVE_SUPABASE_URL || !ACTIVE_SUPABASE_SERVICE_KEY) {
  console.error('❌ Missing required environment variables (SUPABASE_URL, SUPABASE_SERVICE_KEY)');
  process.exit(1);
}

const supabase = createClient(ACTIVE_SUPABASE_URL, ACTIVE_SUPABASE_SERVICE_KEY);

// --- SCHEMA PREFLIGHT ---
// The runner must never die because the database is incomplete. It probes each
// dependency once, prints a single actionable block, and degrades gracefully.
const SCHEMA = {
  projects: true,
  project_auth: true,
  user_settings: true,
  autopilot_logs: true,
  automation_heartbeat: true,
  automation_quota_events: true,
  agent_jobs: true,
  agent_api_keys: true,
  lockRpc: true,
};


async function tableExists(name) {
  const { error } = await supabase.from(name).select('*').limit(1);
  if (!error) return true;
  const msg = (error.message || '').toLowerCase();
  // 42P01 = undefined_table, 42501/permission = missing GRANT — both mean "run bootstrap.sql"
  if (msg.includes('does not exist') || msg.includes('permission denied') || error.code === '42P01') return false;
  // Unknown error (network etc.) — assume present so we don't disable features wrongly
  return true;
}

async function preflight() {
  const missing = [];

  for (const name of ['projects', 'project_auth', 'user_settings', 'autopilot_logs', 'automation_heartbeat']) {
    SCHEMA[name] = await tableExists(name);
    if (!SCHEMA[name]) missing.push(`tabela ${name}`);
  }

  // Tabela opcional (observabilidade de cota) — ausência não bloqueia o run.
  SCHEMA.automation_quota_events = await tableExists('automation_quota_events');

  // Fila dos agentes locais (OpenCode/Hermes) — opcional: sem ela o pipeline
  // da nuvem segue normalmente.
  SCHEMA.agent_jobs = await tableExists('agent_jobs');
  SCHEMA.agent_api_keys = await tableExists('agent_api_keys');


  // Probe the lock RPC with a project id that cannot exist: a working RPC
  // returns false, a missing one returns a 404/undefined-function error.
  const { error: lockErr } = await supabase.rpc('acquire_autopilot_lock', {
    p_project_id: '__preflight_probe__',
    p_locked_by: 'preflight',
    p_lock_minutes: 1,
  });
  if (lockErr) {
    SCHEMA.lockRpc = false;
    missing.push('função acquire_autopilot_lock');
  }

  if (missing.length) {
    console.error('');
    console.error('════════════════════════════════════════════════════════════════');
    console.error('⚠️  PREFLIGHT FALHOU — schema incompleto no Supabase');
    console.error('    Faltando: ' + missing.join(', '));
    console.error('');
    console.error('    CORREÇÃO: abra o SQL Editor do Supabase e execute o arquivo');
    console.error('              supabase/bootstrap.sql (inteiro, é idempotente).');
    console.error('════════════════════════════════════════════════════════════════');
    console.error('');
  }

  if (!SCHEMA.projects) {
    console.error('❌ Sem a tabela "projects" o runner não tem o que processar. Abortando.');
    return false;
  }
  if (!SCHEMA.lockRpc) {
    log('🔁', 'Lock RPC ausente — usando lock por coluna (fallback degradado).');
  }
  if (!SCHEMA.user_settings) {
    log('🔁', 'Tabela user_settings ausente — usando chaves de API do ambiente.');
  }
  return true;
}

// --- DISTRIBUTED LOCK (com fallback sem RPC) ---

async function acquireLock(projectId, lockMinutes = 90) {
  if (SCHEMA.lockRpc) {
    const { data, error } = await supabase.rpc('acquire_autopilot_lock', {
      p_project_id: String(projectId),
      p_locked_by: 'github-actions',
      p_lock_minutes: lockMinutes,
    });
    if (!error) return { acquired: data === true, error: null };
    SCHEMA.lockRpc = false;
    log('🔁', `Lock RPC falhou (${error.message}) — caindo para lock por coluna.`);
  }

  // Fallback: conditional UPDATE on the lock columns (same semantics as the RPC).
  const nowIso = new Date().toISOString();
  const untilIso = new Date(Date.now() + lockMinutes * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from('projects')
    .update({
      autopilot_locked_until: untilIso,
      autopilot_locked_by: 'github-actions',
      updated_at: nowIso,
    })
    .eq('id', String(projectId))
    .or(`autopilot_locked_until.is.null,autopilot_locked_until.lt.${nowIso}`)
    .select('id');

  if (error) {
    // Lock columns missing too — run unlocked rather than never running at all.
    log('⚠️', `Lock indisponível (${error.message}) — prosseguindo sem lock.`);
    return { acquired: true, error: null };
  }
  return { acquired: (data?.length || 0) > 0, error: null };
}

// Renova o lock a cada etapa salva: um render longo não deixa o lock
// expirar no meio e abrir espaço para um segundo runner criar outro vídeo.
let lastLockRenew = 0;
async function renewLock(projectId, lockMinutes = 90) {
  if (Date.now() - lastLockRenew < 5 * 60 * 1000) return;
  lastLockRenew = Date.now();
  try {
    await supabase
      .from('projects')
      .update({ autopilot_locked_until: new Date(Date.now() + lockMinutes * 60 * 1000).toISOString() })
      .eq('id', String(projectId))
      .eq('autopilot_locked_by', 'github-actions');
  } catch (e) {
    log('⚠️', `Renovação do lock falhou: ${e.message}`);
  }
}

async function releaseLock(projectId) {
  try {
    if (SCHEMA.lockRpc) {
      const { error } = await supabase.rpc('release_autopilot_lock', { p_project_id: String(projectId) });
      if (!error) return;
    }
    await supabase
      .from('projects')
      .update({ autopilot_locked_until: null, autopilot_locked_by: null })
      .eq('id', String(projectId));
  } catch (e) {
    log('⚠️', `Failed to release autopilot lock for ${projectId}: ${e.message}`);
  }
}

// --- HEARTBEAT ---
// Lets the app prove the headless runner is alive. Without this, "enqueued for
// headless" is indistinguishable from "secrets missing, nothing ever runs".
async function writeHeartbeat(detail) {
  if (!SCHEMA.automation_heartbeat) return;
  try {
    await supabase.from('automation_heartbeat').upsert({
      runner: 'github-actions',
      last_seen_at: new Date().toISOString(),
      detail: String(detail || '').slice(0, 500),
    }, { onConflict: 'runner' });
  } catch { /* non-fatal */ }
}


// --- RECEBIMENTO DAS CHAVES ENVIADAS PELO APP (sem depender da função user-data) ---
// Ver src/services/keyDropService.ts. A chave privada fica em user_settings
// (só service_role lê); a pública vai para automation_heartbeat (o app lê).
const KEYPAIR_ROW = '__runner_keypair__';
const KEY_DROP_PROJECT_ID = '__keys__';
const b64ToBytes = (b64) => Uint8Array.from(Buffer.from(String(b64 || ''), 'base64'));

async function ensureRunnerKeypair() {
  if (!SCHEMA.user_settings) return null;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) { log('⚠️', 'WebCrypto indisponível — envio de chaves pelo app desativado.'); return null; }
  try {
    const { data, error } = await supabase
      .from('user_settings').select('pexels_api_key').eq('user_email', KEYPAIR_ROW).maybeSingle();
    if (error) { log('⚠️', `Par de chaves: leitura falhou (${error.message})`); return null; }
    let pair = null;
    try { pair = data?.pexels_api_key ? JSON.parse(data.pexels_api_key) : null; } catch { pair = null; }
    if (!pair?.privateJwk || !pair?.publicJwk) {
      const kp = await subtle.generateKey(
        { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
        true, ['encrypt', 'decrypt']);
      pair = { privateJwk: await subtle.exportKey('jwk', kp.privateKey), publicJwk: await subtle.exportKey('jwk', kp.publicKey) };
      const { error: upErr } = await supabase.from('user_settings').upsert({
        user_email: KEYPAIR_ROW, gemini_api_keys: [], pexels_api_key: JSON.stringify(pair), updated_at: new Date().toISOString(),
      }, { onConflict: 'user_email' });
      if (upErr) { log('⚠️', `Par de chaves: gravação falhou (${upErr.message})`); return null; }
      log('🔐', 'Par de chaves da automação criado.');
    }
    if (SCHEMA.automation_heartbeat) {
      const { error: pubErr } = await supabase.from('automation_heartbeat').upsert({
        runner: 'runner_public_key', last_seen_at: new Date().toISOString(), detail: JSON.stringify(pair.publicJwk),
      }, { onConflict: 'runner' });
      log(pubErr ? '⚠️' : '🔐', pubErr
        ? `Chave pública NÃO publicada (${pubErr.message}) — o app não conseguirá enviar as chaves.`
        : 'Recebimento de chaves pelo app: pronto (chave pública publicada).');
    } else {
      log('⚠️', 'Tabela automation_heartbeat ausente — o app não consegue enviar as chaves. Rode supabase/bootstrap.sql.');
    }
    return await subtle.importKey('jwk', pair.privateJwk, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']);
  } catch (e) {
    log('⚠️', `Par de chaves: ${e.message}`);
    return null;
  }
}

async function reportKeyDrop(email, detail) {
  if (!SCHEMA.automation_heartbeat || !email) return;
  try {
    await supabase.from('automation_heartbeat').upsert({
      runner: `keys:${email}`, last_seen_at: new Date().toISOString(), detail: String(detail).slice(0, 500),
    }, { onConflict: 'runner' });
  } catch { /* non-fatal */ }
}

async function consumeKeyDrops(privateKey) {
  if (!privateKey) return;
  const subtle = globalThis.crypto.subtle;
  const { data: rows, error } = await supabase
    .from('autopilot_logs').select('id,user_email,message,created_at')
    .eq('project_id', KEY_DROP_PROJECT_ID).order('created_at', { ascending: true }).limit(50);
  if (error) { log('⚠️', `Leitura das chaves enviadas pelo app falhou: ${error.message}`); return; }
  if (!rows?.length) {
    log('📭', 'Nenhum envio de chaves pelo app desde a última execução (ninguém clicou em Salvar em Configurações, ou o envio falhou no navegador).');
    return;
  }
  log('📨', `${rows.length} envio(s) de chaves pelo app para processar`);

  for (const row of rows) {
    const rowEmail = normalizeEmail(row.user_email);
    try {
      const env = JSON.parse(row.message || '{}');
      const aesRaw = await subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, b64ToBytes(env.wk));
      const aes = await subtle.importKey('raw', aesRaw, 'AES-GCM', false, ['decrypt']);
      const pt = await subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(env.iv) }, aes, b64ToBytes(env.ct));
      const payload = JSON.parse(new TextDecoder().decode(pt));
      const payloadEmail = normalizeEmail(payload.email);
      const keys = (Array.isArray(payload.gemini_api_keys) ? payload.gemini_api_keys : [])
        .map((k) => String(k || '').trim()).filter((k) => k.length > 20);

      if (!rowEmail || rowEmail !== payloadEmail) throw new Error('e-mail do pacote não confere');

      // Prova de identidade: o token do login do app precisa ser desta conta.
      let verified = false;
      let tokenExpired = false;
      if (payload.token) {
        try {
          // SECURITY (revisão 2026-12-08): além do e-mail, conferir a
          // audiência do token — um token emitido para OUTRO app Google
          // não pode validar o pacote de chaves, mesmo com o mesmo e-mail.
          const audRes = await fetch('https://www.googleapis.com/oauth2/v3/tokeninfo', {
            headers: { Authorization: `Bearer ${payload.token}` }, signal: AbortSignal.timeout(15_000),
          });
          const expectedAud = YOUTUBE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '';
          if (!expectedAud) throw new Error('GOOGLE_CLIENT_ID não configurado no runner — não é possível conferir a audiência do token');
          if (audRes.ok) {
            const audInfo = await audRes.json().catch(() => ({}));
            // Sem aud conferível não há prova: tokeninfo de token válido
            // sempre traz a audiência.
            if (audInfo?.aud !== expectedAud) throw new Error('token emitido para outro app Google');
          }
          const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${payload.token}` }, signal: AbortSignal.timeout(15_000),
          });
          if (res.ok) {
            const info = await res.json();
            if (normalizeEmail(info?.email) !== payloadEmail) throw new Error(`token é da conta ${info?.email}, não de ${payloadEmail}`);
            verified = true;
          } else {
            tokenExpired = true;
          }
        } catch (e) {
          const msg = String(e.message);
          if (msg.startsWith('token é da conta') || msg.startsWith('token emitido para outro app') || msg.startsWith('GOOGLE_CLIENT_ID não configurado')) throw e;
          tokenExpired = true;
        }
      }

      if (!verified) {
        // SECURITY (2026-12-09, PENDENTE 4): sem token válido e com audiência
        // conferida o pacote é recusado SEMPRE — acabou o fallback de
        // "primeiro cadastro", que aceitava chaves sem prova de identidade
        // para contas sem chaves. Se o token expirou antes do cron, a pessoa
        // entra de novo no app e salva outra vez (o pacote é apagado no
        // finally e o status keys:<email> mostra o motivo).
        throw new Error(tokenExpired
          ? 'sessão do login expirou antes da automação rodar — em Configurações clique em "Entrar novamente e sincronizar" e salve de novo'
          : 'pacote sem sessão de login — saia e entre de novo no app e salve');
      }

      if (!keys.length) throw new Error('pacote sem nenhuma chave Gemini válida');

      const { error: upErr } = await supabase.from('user_settings').upsert({
        user_email: payloadEmail,
        gemini_api_keys: keys,
        pexels_api_key: payload.pexels_api_key ? String(payload.pexels_api_key).trim() : null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_email' });
      if (upErr) throw new Error(`gravação falhou: ${upErr.message}`);

      log('🔑', `Chaves enviadas pelo app aplicadas para ${payloadEmail}: ${keys.length} Gemini${payload.pexels_api_key ? ' + Pexels' : ''}`);
      await reportKeyDrop(payloadEmail, `ok: ${keys.length} chave(s) Gemini aplicadas`);
    } catch (e) {
      log('⚠️', `Envio de chaves de ${rowEmail || '?'} recusado: ${e.message}`);
      await reportKeyDrop(rowEmail, `recusado: ${e.message}`);
    } finally {
      await supabase.from('autopilot_logs').delete().eq('id', row.id);
    }
  }
}

// Per-run mutable keys — populated from user_settings before each project runs.
// Falls back to ENV if no per-user key is configured.
let GEMINI_API_KEY = (ENV_GEMINI_API_KEY || VITE_GEMINI_API_KEY || '').trim();
let GEMINI_API_KEYS = GEMINI_API_KEY ? [GEMINI_API_KEY] : [];
// O provedor lê GEMINI_API_KEYS na hora da chamada — acompanha loadUserKeys().
setKeyProvider(async () => [...GEMINI_API_KEYS]);
let GEMINI_KEY_INDEX = 0;
let PEXELS_API_KEY = ENV_PEXELS_API_KEY || VITE_PEXELS_API_KEY || '';

// ─── Cota do Gemini: detecção, cooldown por chave e rotação ─────────────────
// Portado de src/services/geminiCore.ts (isQuotaError / getCooldownMs /
// keyCooldowns / isKeyReady) para o runner ter o MESMO comportamento do
// navegador. Não duplicar limiares: 503 → 15s, diária → 30min, RPM → 65s.

/** key -> { availableAt, reason, cooldownMs } */
const keyCooldowns = new Map();
/** Chaves que o Google recusou como inválidas nesta execução (401/403). */
const deadKeys = new Set();

function isQuotaError(err) {
  if (!err) return false;
  const status = err.response?.status || err.status || err.error?.code || err.code;
  if (status === 429 || status === '429' || status === 503 || status === '503') return true;

  const body = err.response?.data;
  const bodyStatus = String(body?.error?.status || '').toUpperCase();
  if (['RESOURCE_EXHAUSTED', 'TOO_MANY_REQUESTS', 'UNAVAILABLE'].includes(bodyStatus)) return true;
  const bodyCode = body?.error?.code;
  if (bodyCode === 429 || bodyCode === 503) return true;

  const msg = String(err.message || '').toLowerCase();
  return [
    'quota', 'rate_limit', 'rate limit', 'too many requests', 'resource_exhausted',
    'requests per', 'limit exceeded', 'exceeded your current quota', '429', '503',
    'unavailable', 'high demand', 'overloaded', 'try again later',
  ].some((kw) => msg.includes(kw));
}

/** Chave inválida/expirada/revogada — 401, ou 403 com mensagem de API key. */
function isAuthError(err) {
  if (!err) return false;
  const status = Number(err.response?.status ?? err.status ?? err.error?.code ?? err.code);
  const msg = String(err.response?.data?.error?.message || err.message || '').toLowerCase();
  if (status === 401) return true;
  return /api key (not valid|expired|invalid)|invalid api key|api_key_invalid|api key expired|unauthenticated/.test(msg);
}

/** Texto curto da resposta do Google para aparecer no log do painel/runner. */
function googleErrorDetail(err) {
  if (!err) return 'erro desconhecido';
  const status = err.response?.status ?? err.status ?? err.error?.code ?? err.code ?? '';
  const body = err.response?.data?.error || err.error || null;
  const msg = String(body?.message || err.message || '').replace(/\s+/g, ' ').slice(0, 180);
  const reason = body?.status ? ` [${body.status}]` : '';
  return `${status ? status + ': ' : ''}${msg}${reason}`;
}

/** Timeout/queda de rede: a requisição não respondeu no teto de tempo. */
function isTransientNetError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  if (['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENOTFOUND'].includes(code)) return true;
  const msg = String(err.message || '').toLowerCase();
  return /timeout of \d+ms exceeded|excedeu \d+s \(timeout\)|socket hang up|network error|econnreset/.test(msg);
}

/**
 * Marca uma chave como morta NESTA execução (não adianta insistir nela).
 * Usada quando o Google responde 401/403 — antes isso derrubava o passo
 * inteiro mesmo com outras chaves válidas na lista.
 */
function markKeyDead(key, reason = 'chave inválida') {
  if (!key) return;
  deadKeys.add(key);
  keyCooldowns.set(cdKey(key, 'text'), {
    availableAt: Date.now() + 6 * 60 * 60 * 1000,
    reason,
    cooldownMs: 6 * 60 * 60 * 1000,
  });
}

/** Extrai o RetryInfo/retry-after quando o Google manda; senão heurística. */
function getCooldownMs(err) {
  const body = err?.response?.data;
  const retryAfter = err?.response?.headers?.['retry-after'];
  if (retryAfter) {
    const s = parseInt(retryAfter, 10);
    if (!isNaN(s) && s > 0) return s * 1000;
  }

  const details = body?.error?.details;
  if (Array.isArray(details)) {
    for (const d of details) {
      const delay = d?.retryDelay || d?.retry_delay;
      if (typeof delay === 'string') {
        const s = parseFloat(delay.replace('s', ''));
        // retryDelay longo (ex: 59514s) = reset DIÁRIO de cota. Não podemos
        // estacionar o projeto por 16h: limitamos a 30 min, igual ao caso RPD.
        if (!isNaN(s) && s > 0) return Math.min(Math.ceil(s * 1000), 30 * 60 * 1000);
      }
    }
  }

  const status = err?.response?.status || body?.error?.code;
  const raw = `${err?.message || ''} ${JSON.stringify(body?.error?.message || '')}`.toLowerCase();

  if (status === 503 || raw.includes('unavailable') || raw.includes('high demand') || raw.includes('overloaded')) {
    return 15_000;
  }
  if (raw.includes('per-day') || raw.includes('per_day') || raw.includes('rpd') || raw.includes('daily')) {
    return 30 * 60 * 1000;
  }
  return 65_000;
}

function quotaReason(err) {
  const status = err?.response?.status || err?.response?.data?.error?.code;
  const raw = String(err?.message || '').toLowerCase();
  if (status === 503 || raw.includes('unavailable') || raw.includes('overloaded')) return 'Servidor sobrecarregado (503)';
  if (raw.includes('per-day') || raw.includes('rpd') || raw.includes('daily')) return 'Limite diário (RPD) atingido';
  // retryDelay > 1h = reset diário de cota, não limite por minuto.
  const details = err?.response?.data?.error?.details;
  if (Array.isArray(details)) {
    for (const d of details) {
      const delay = d?.retryDelay || d?.retry_delay;
      if (typeof delay === 'string') {
        const s = parseFloat(delay.replace('s', ''));
        if (!isNaN(s) && s > 3600) return 'Limite diário (RPD) atingido';
      }
    }
  }
  return 'Limite por minuto (RPM/429) atingido';
}

function maskKey(key) {
  if (!key) return '(vazia)';
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

// Cooldowns são POR TIPO de chamada ('text' | 'image'): um 429 do modelo de
// imagem (thumbnail) NÃO pode bloquear chamadas de texto (script/metadata/TTS),
// que têm cotas separadas no Google. Antes disto, um estouro de cota de imagem
// derrubava o vídeo inteiro na etapa de metadata.
function cdKey(key, kind) {
  return `${key}::${kind || 'text'}`;
}

function isKeyReady(key, kind = 'text') {
  if (deadKeys.has(key)) return false;
  const k = cdKey(key, kind);
  const cd = keyCooldowns.get(k);
  if (!cd) return true;
  if (Date.now() >= cd.availableAt) {
    keyCooldowns.delete(k);
    return true;
  }
  return false;
}

/** Menor tempo restante até alguma chave VIVA voltar. null se alguma já está pronta. */
function shortestCooldownMs(kind = 'text') {
  if (GEMINI_API_KEYS.some((k) => !deadKeys.has(k) && isKeyReady(k, kind))) return null;
  let min = Infinity;
  for (const k of GEMINI_API_KEYS) {
    if (deadKeys.has(k)) continue;
    const cd = keyCooldowns.get(cdKey(k, kind));
    if (cd) min = Math.min(min, cd.availableAt - Date.now());
  }
  return min === Infinity ? null : Math.max(1000, min);
}

/** Registra o evento de cota no Supabase para o painel de Saúde ver. */
async function recordQuotaEvent(key, err, cooldownMs) {
  if (!SCHEMA.automation_quota_events) return;
  try {
    await supabase.from('automation_quota_events').insert({
      user_email: CURRENT_USER_EMAIL || 'unknown@runner',
      runner: 'github-actions',
      key_masked: maskKey(key),
      reason: quotaReason(err),
      cooldown_ms: cooldownMs,
    });
  } catch (e) {
    log('⚠️', `Falha ao registrar evento de cota: ${e.message}`);
  }
}

/** Coloca a chave atual em cooldown (para o tipo de chamada) e persiste o evento. */
async function cooldownCurrentKey(err, kind = 'text') {
  const key = GEMINI_API_KEY;
  const ms = getCooldownMs(err);
  keyCooldowns.set(cdKey(key, kind), { availableAt: Date.now() + ms, reason: quotaReason(err), cooldownMs: ms });
  log('🧊', `Chave ${maskKey(key)} em cooldown (${kind}) por ${Math.round(ms / 1000)}s — ${quotaReason(err)}`);
  await recordQuotaEvent(key, err, ms);
}

/** Move para a próxima chave PRONTA (para o tipo de chamada). Retorna false se todas estão em cooldown. */
function rotateGeminiKey(kind = 'text') {
  if (!GEMINI_API_KEYS.length) return false;
  for (let i = 1; i <= GEMINI_API_KEYS.length; i++) {
    const idx = (GEMINI_KEY_INDEX + i) % GEMINI_API_KEYS.length;
    const candidate = GEMINI_API_KEYS[idx];
    if (deadKeys.has(candidate)) continue;
    if (isKeyReady(candidate, kind)) {
      GEMINI_KEY_INDEX = idx;
      GEMINI_API_KEY = candidate;
      log('🔁', `Usando chave Gemini #${idx + 1}/${GEMINI_API_KEYS.length} (${maskKey(candidate)})`);
      return true;
    }
  }
  return false;
}

/** Erro sinalizando "todas as chaves em cooldown" — não gasta tentativa. */
class GeminiQuotaExhaustedError extends Error {
  constructor(waitMs, reason) {
    super(`Cota Gemini esgotada em todas as ${GEMINI_API_KEYS.length} chave(s) — ${reason}. Retomando em ${Math.ceil(waitMs / 60000)} min.`);
    this.name = 'GeminiQuotaExhaustedError';
    this.isQuotaExhausted = true;
    this.waitMs = waitMs;
    this.reason = reason;
  }
}


// E-mail do dono do projeto em execução — usado nos logs remotos (a coluna
// autopilot_logs.user_email é NOT NULL em bancos já existentes).
let CURRENT_USER_EMAIL = null;

function normalizeEmail(email) {
  return (email || '').trim().toLowerCase();
}

async function loadUserKeys(userEmail) {
  const email = normalizeEmail(userEmail);
  if (!email) return;
  setAgentUserEmail(email);
  if (!SCHEMA.user_settings) return; // schema incompleto — segue com chaves do ENV

  const envGemini = ENV_GEMINI_API_KEY || VITE_GEMINI_API_KEY;
  const envPexels = ENV_PEXELS_API_KEY || VITE_PEXELS_API_KEY;

  try {
    let { data, error } = await supabase
      .from('user_settings')
      .select('gemini_api_keys, pexels_api_key, updated_at')
      .eq('user_email', email)
      .maybeSingle();

    // Segunda tentativa: e-mail salvo com outra caixa/espaços.
    if (!error && !data) {
      const retry = await supabase
        .from('user_settings')
        .select('gemini_api_keys, pexels_api_key, updated_at')
        .ilike('user_email', email)
        .maybeSingle();
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      // NUNCA tratar erro de query como "usuário sem chave" — isso mascarou o
      // bug de colunas ausentes (gemini_api_keys) por várias execuções.
      log('⚠️', `QUERY FALHOU ao ler user_settings de ${email}: ${error.message}. Rode supabase/bootstrap.sql para criar/atualizar as colunas.`);
    } else if (data?.gemini_api_keys?.length) {
      GEMINI_API_KEYS = data.gemini_api_keys.map((k) => String(k || '').trim()).filter(Boolean);
      GEMINI_KEY_INDEX = 0;
      GEMINI_API_KEY = GEMINI_API_KEYS[0];
      keyCooldowns.clear();
      deadKeys.clear();
      log('🔑', `Loaded ${GEMINI_API_KEYS.length} Gemini key(s) for ${email}`);

    } else if (data) {
      log('ℹ️', `user_settings TEM linha para ${email} (última atualização: ${data.updated_at || 'desconhecida'}), mas gemini_api_keys está vazio. Se a tela de Configurações mostrar "Salva na nuvem" com OUTRO e-mail, as chaves foram gravadas na conta errada; se a função user-data não estiver publicada, nada é gravado. Abra Configurações no app, confira o selo "Salva na nuvem" e clique em Salvar/Sincronizar.${envGemini ? ' Usando a chave do ambiente por enquanto.' : ''}`);
    } else {
      log('ℹ️', `Nenhuma LINHA em user_settings para ${email} (consulta OK). As chaves ficaram só no navegador: abra Configurações, veja o selo de sincronização e clique em "Entrar novamente e sincronizar".${envGemini ? ' Usando a chave do ambiente por enquanto.' : ''}`);
    }

    if (!GEMINI_API_KEYS.length && envGemini) {
      GEMINI_API_KEYS = [envGemini];
      GEMINI_KEY_INDEX = 0;
      GEMINI_API_KEY = envGemini;
    } else if (envGemini) {
      // Rede de segurança: se a chave salva no app for revogada, a chave do
      // secret do GitHub (se configurada e diferente) entra na rotação.
      const envKey = String(envGemini).trim();
      if (envKey && !GEMINI_API_KEYS.includes(envKey)) GEMINI_API_KEYS.push(envKey);
    }

    if (data?.pexels_api_key) {
      PEXELS_API_KEY = data.pexels_api_key;
      log('🔑', `Loaded Pexels key for ${email}`);
    } else if (envPexels) {
      PEXELS_API_KEY = envPexels;
    }
  } catch (e) {
    log('⚠️', `Failed to load user_settings for ${email}: ${e.message}`);
    if (!GEMINI_API_KEY && envGemini) {
      GEMINI_API_KEYS = [envGemini];
      GEMINI_API_KEY = envGemini;
    }
  }
}


// --- HELPERS ---

function log(emoji, msg) {
  console.log(`${emoji} [${new Date().toISOString()}] ${msg}`);
}

function makeProjectIdea(raw, status = 'new') {
  return {
    id: `idea_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    topic: String(raw?.topic || '').trim(),
    context: String(raw?.context || '').trim(),
    specificContext: String(raw?.specificContext || raw?.context || '').trim(),
    status,
    createdAt: new Date().toISOString(),
  };
}

function normalizeIdeaBatch(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.ideas) ? raw.ideas : raw ? [raw] : [];
  return list
    .map((i) => makeProjectIdea(i, 'new'))
    .filter((i) => i.topic.length > 0);
}

function runFfmpeg(args, label = 'ffmpeg') {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    p.stderr.on('data', (d) => { stderr += d.toString(); });
    p.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} exit ${code}: ${stderr.slice(-500)}`));
    });
  });
}

// O YouTube aceita thumbnail de no máximo 2 MB e a recomendada é 1280x720. Converte QUALQUER imagem
// do Gemini (PNG ou JPEG, 16:9 ou não) para 1280x720 JPEG (corte central) abaixo de ~1,9 MB.
async function normalizeThumbnailImage(base64) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thumb_'));
  try {
    const input = path.join(dir, 'in');
    fs.writeFileSync(input, Buffer.from(base64, 'base64'));
    for (const q of [2, 4, 7, 12]) { // -q:v do mjpeg: 2 = melhor qualidade
      const out = path.join(dir, `out_${q}.jpg`);
      await runFfmpeg(['-y', '-i', input, '-vf', 'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720', '-frames:v', '1', '-q:v', String(q), out], 'thumbnail');
      const buf = fs.readFileSync(out);
      if (buf.length <= 1_900_000) return buf.toString('base64');
    }
    return base64;
  } catch (e) {
    log('⚠️', `Normalização da thumbnail falhou (${e.message}) — usando a imagem original`);
    return base64;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ─── Thumbnail a partir de um CORTE DO VÍDEO ────────────────────────────────
// A geração de imagem do Gemini estoura cota com frequência (RPD minúsculo) e
// já travou o pipeline várias vezes. A thumbnail agora é montada sobre um frame
// real do vídeo renderizado, com o texto de clickbait desenhado por cima via
// ffmpeg. A geração de imagem pelo Gemini vira APENAS fallback.

function probeVideoDurationSeconds(file) {
  return new Promise((resolve) => {
    const p = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.on('close', () => {
      const v = parseFloat(out.trim().split(/\s+/)[0]);
      resolve(Number.isFinite(v) && v > 0 ? v : 0);
    });
    p.on('error', () => resolve(0));
  });
}

/** Escreve o texto num arquivo — drawtext com `textfile=` evita escapar aspas/colons. */
function writeDrawtextFile(tmpDir, name, text) {
  const file = path.join(tmpDir, name);
  fs.writeFileSync(file, String(text || '').replace(/[\r\n]+/g, ' ').trim());
  return file;
}

/**
 * Desenha o clickbait sobre o frame: texto principal (branco, contorno preto),
 * linha de apoio (amarela) e a barra de progresso falsa de 70% na base.
 */
async function drawThumbnailOverlay(framePng, outJpg, mainText, accentText) {
  const font = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
  const hasFont = fs.existsSync(font);
  const fontArg = hasFont ? `fontfile=${font},` : '';
  const mainFile = writeDrawtextFile(path.dirname(framePng), 'txt_main.txt', mainText);
  const accentFile = writeDrawtextFile(path.dirname(framePng), 'txt_accent.txt', accentText);
  const mainSize = String(mainText).length > 18 ? 68 : 92;
  const filters = [
    // faixa escura atrás dos textos, para legibilidade em qualquer cena
    `drawbox=x=0:y=ih*0.06:w=iw:h=${Math.round(720 * 0.34)}:color=black@0.45:t=fill`,
    `${fontArg}textfile=${mainFile}:fontsize=${mainSize}:fontcolor=white:borderw=8:bordercolor=black:x=(w-text_w)/2:y=ih*0.10`,
    `${fontArg}textfile=${accentFile}:fontsize=52:fontcolor=0xFFD400:borderw=6:bordercolor=black:x=(w-text_w)/2:y=ih*0.10+${mainSize + 28}`,
    `drawbox=x=0:y=ih-24:w=iw*0.70:h=24:color=0xFFD400@1:t=fill`,
  ];
  await runFfmpeg(['-y', '-i', framePng, '-vf', filters.join(','), '-frames:v', '1', '-q:v', '2', outJpg], 'thumbnail overlay');
}

/**
 * Thumbnail final = frame do vídeo (~35% da duração, trecho de cena forte) +
 * clickbait do briefing (Gemini TEXTO — cota de imagem não é necessária).
 * Devolve base64 JPEG 1280x720 < 2 MB (normalização reaproveitada).
 */
async function buildThumbnailFromFrame(videoPath, videoTitle, projectData, script, tmpDir) {
  const thumbCtx = {
    channelTheme: projectData.channelTheme,
    title: videoTitle,
    language: projectData.language,
    script,
    fallbackSummary: (script?.segments || []).slice(0, 3).map((s) => s.narratorText).join(' ').slice(0, 500),
  };
  let brief;
  try {
    const raw = await withStepTimeout(geminiWithRetry(() => geminiGenerateJSON(buildThumbnailBriefPrompt(thumbCtx), 1024)), 25000, 'thumb_brief');
    brief = parseThumbnailBrief(raw, thumbCtx);
  } catch (err) {
    log('⚠️', `Briefing da thumbnail falhou (${err.message}) — usando briefing local`);
    brief = buildFallbackThumbnailBrief(thumbCtx);
  }

  const mainText = String(brief.hookWord || videoTitle.split(' ').slice(0, 4).join(' ')).toUpperCase().slice(0, 40);
  const accentText = String(brief.directHint || '').toUpperCase().slice(0, 40);
  if (!accentText) log('⚠️', 'Thumbnail sem linha de apoio — usando só o texto principal');

  const dur = await probeVideoDurationSeconds(videoPath);
  const at = dur > 3 ? Math.min(dur * 0.35, dur - 1) : 1;
  const framePng = path.join(tmpDir, 'thumb_frame.png');
  const outJpg = path.join(tmpDir, 'thumbnail.jpg');
  await runFfmpeg(['-y', '-ss', String(at), '-i', videoPath, '-frames:v', '1', framePng], 'extrair frame da thumbnail');
  await drawThumbnailOverlay(framePng, outJpg, mainText, accentText);
  const base64 = await normalizeThumbnailImage(fs.readFileSync(outJpg).toString('base64'));
  log('🖼️', `Thumbnail criada de um corte do vídeo em ${at.toFixed(1)}s: "${mainText}"`);
  return { thumbnailBase64: base64, clickbaitText: `${mainText}${accentText ? ' ' + accentText : ''}`.trim(), brief };
}

async function normalizeAudioChunkToPcm(audioBuffer, mimeType, tmpDir, index) {
  const inputPath = path.join(tmpDir, `tts_${index}`);
  const outputPath = path.join(tmpDir, `tts_${index}.pcm`);
  fs.writeFileSync(inputPath, audioBuffer);
  const isRawPcm = !mimeType || mimeType.includes('pcm') || mimeType.includes('L16');

  if (isRawPcm) {
    return audioBuffer;
  }

  await runFfmpeg([
    '-y',
    '-i', inputPath,
    '-f', 's16le',
    '-ar', '24000',
    '-ac', '1',
    outputPath,
  ], `normalize tts ${index}`);

  return fs.readFileSync(outputPath);
}

// Teto de tempo padrão para chamadas de rede — nenhuma chamada do pipeline
// pode ficar pendurada até o timeout de 120 min do job do GitHub Actions.
const NET_TIMEOUT = {
  TEXT: 180_000,  // roteiro / ideia / metadados — 90s era curto: o roteiro
                  // pede até 16k tokens e o Google passou a demorar mais.
  TTS: 60_000,    // narração por segmento
  IMAGE: 45_000,  // thumbnail / cena
  PEXELS: 12_000,
};

// Helper único de timeout — usado por TODA chamada de rede deste runner.
function raceTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} excedeu ${Math.round(ms / 1000)}s (timeout)`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

let geminiRequestCount = 0;

async function geminiGenerate(prompt, maxTokens = 4096) {
  geminiRequestCount++;
  // Modelo resolvido DINAMICAMENTE (ListModels) — sobrevive a desligamentos
  // de modelos pelo Google. Um 404 de modelo re-resolve e tenta de novo uma vez.
  const attempt = async () => {
    const model = await getTextModel();
    const res = await raceTimeout(
      axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: maxTokens, temperature: 0.9 },
        },
        // SECURITY (revisão 2026-12-08): chave no cabeçalho x-goog-api-key,
        // nunca na query string (?key=...), onde vazava para logs do
        // GitHub Actions, proxies e URLs registradas.
        { timeout: NET_TIMEOUT.TEXT, headers: { 'x-goog-api-key': GEMINI_API_KEY } }
      ),
      NET_TIMEOUT.TEXT + 5_000,
      'Gemini (texto)'
    );
    return res.data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  };
  try {
    return await attempt();
  } catch (err) {
    if (!isModelUnavailableError(err)) throw err;
    const failed = extractModelNameFromError(err);
    if (failed) markModelUnavailable(failed);
    log('🔁', `Modelo ${failed || 'atual'} indisponível (desligado pelo Google) — re-resolvendo e tentando de novo.`);
    return attempt();
  }
}


// Em erro de cota: cooldown na chave + rotação para a próxima PRONTA, sem
// gastar tentativa. Só falha quando TODAS as chaves estão em cooldown — e nesse
// caso lança GeminiQuotaExhaustedError (o vídeo é reagendado, não marcado como
// falha definitiva).
async function geminiWithRetry(fn, retries = 3) {
  let attempt = 0;
  let lastErr = null;

  // Garante que a chave atual está pronta antes de começar (tipo 'text').
  if (!isKeyReady(GEMINI_API_KEY, 'text')) {
    if (rotateGeminiKey('text')) {
      // próxima chave pronta
    } else if (GEMINI_API_KEYS.every((k) => deadKeys.has(k))) {
      throw new Error('Nenhuma chave Gemini válida (todas recusadas pelo Google). Reconfigure as chaves em Configurações > API Keys.');
    } else {
      const wait = shortestCooldownMs('text') || 65_000;
      throw new GeminiQuotaExhaustedError(wait, keyCooldowns.get(cdKey(GEMINI_API_KEY, 'text'))?.reason || 'cota');
    }
  }

  while (attempt < retries) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;

      // Chave inválida (401 ou 403 "API key not valid"): descarta SÓ essa
      // chave e tenta a próxima. Antes, um 401 matava o passo mesmo com
      // outras chaves boas na lista.
      if (isAuthError(err)) {
        markKeyDead(GEMINI_API_KEY, 'chave inválida (401/403)');
        log('🔑', `Chave ${maskKey(GEMINI_API_KEY)} recusada pelo Google (${googleErrorDetail(err)}) — tentando a próxima.`);
        if (rotateGeminiKey('text')) continue;

        if (GEMINI_API_KEYS.every((k) => deadKeys.has(k))) {
          throw new Error(`Nenhuma chave Gemini válida. Último erro do Google — ${googleErrorDetail(err)}. Reconfigure as chaves em Configurações > API Keys.`);
        }
        // Ainda há chave viva, mas em cooldown (ex.: 503 de segundos atrás):
        // espera em vez de declarar inválida.
        const wait = shortestCooldownMs('text') || 65_000;
        if (wait <= 90_000 && attempt < retries - 1) {
          attempt++;
          log('⏳', `Aguardando ${Math.round(wait / 1000)}s pela próxima chave (tentativa ${attempt + 1}/${retries}).`);
          await new Promise((r) => setTimeout(r, wait + 1000));
          rotateGeminiKey('text');
          continue;
        }
        throw new GeminiQuotaExhaustedError(wait, 'chaves em cooldown');
      }

      // Timeout/queda de rede: tenta de novo uma vez com o mesmo modelo
      // (o teto de tempo do roteiro é alto, mas o Google às vezes demora).
      if (isTransientNetError(err) && attempt < retries - 1) {
        attempt++;
        log('⏳', `Gemini não respondeu (${googleErrorDetail(err)}) — tentando de novo (${attempt + 1}/${retries}).`);
        if (!isKeyReady(GEMINI_API_KEY, 'text')) rotateGeminiKey('text');
        continue;
      }

      if (!isQuotaError(err)) throw err;

      await cooldownCurrentKey(err, 'text');

      if (rotateGeminiKey('text')) {
        log('⏭️', 'Erro de cota — trocando de chave sem gastar tentativa.');
        continue; // rotação não consome tentativa
      }

      const wait = shortestCooldownMs('text') || getCooldownMs(err);
      // Espera curta (RPM/503) pode ser absorvida aqui mesmo.
      if (wait <= 90_000 && attempt < retries - 1) {
        attempt++;
        log('⏳', `Todas as chaves em cooldown — aguardando ${Math.round(wait / 1000)}s (tentativa ${attempt + 1}/${retries}).`);
        await new Promise((r) => setTimeout(r, wait + 1000));
        for (const k of GEMINI_API_KEYS) isKeyReady(k, 'text'); // expira cooldowns vencidos
        rotateGeminiKey('text');
        continue;
      }

      throw new GeminiQuotaExhaustedError(wait, quotaReason(err));
    }
  }

  throw lastErr || new Error('geminiWithRetry: falha desconhecida');
}


async function geminiGenerateJSON(prompt, maxTokens = 4096) {
  const raw = await geminiWithRetry(() => geminiGenerate(prompt, maxTokens));
  const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  let jsonStr = match ? match[1].trim() : raw.trim();
  if (!match) {
    const firstObj = jsonStr.indexOf('{');
    const lastObj = jsonStr.lastIndexOf('}');
    const firstArr = jsonStr.indexOf('[');
    const lastArr = jsonStr.lastIndexOf(']');
    if (firstObj >= 0 && lastObj > firstObj) jsonStr = jsonStr.slice(firstObj, lastObj + 1);
    else if (firstArr >= 0 && lastArr > firstArr) jsonStr = jsonStr.slice(firstArr, lastArr + 1);
  }
  return JSON.parse(jsonStr);
}

// Implementação própria (não usa geminiWithRetry): o fallback aqui é por
// MODELO, não por tentativa. Cada modelo é tentado com a chave atual e, em erro
// de cota, a chave entra em cooldown e o mesmo modelo é retentado com a próxima
// chave pronta. 400/403/404 = modelo indisponível → próximo modelo.
// Uma requisição de imagem a UM modelo (com a chave atual). Tenta o imageConfig do mais completo ao
// mais simples (400 = o modelo recusou o parâmetro) e repete UMA vez falhas passageiras (5xx/timeout).
async function requestThumbnailImage(spec, prompt) {
  let lastErr;
  for (const imageConfig of imageConfigVariants(spec)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        geminiRequestCount++;
        const res = await raceTimeout(
          axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/${spec.id}:generateContent`,
            {
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseModalities: ['IMAGE', 'TEXT'], ...(imageConfig ? { imageConfig } : {}) },
            },
            // SECURITY (revisão 2026-12-08): chave no cabeçalho, não na URL.
            { timeout: NET_TIMEOUT.IMAGE, headers: { 'x-goog-api-key': GEMINI_API_KEY } }
          ),
          NET_TIMEOUT.IMAGE + 5_000,
          `Gemini (${spec.id})`
        );
        // Ignora imagens intermediárias ("thought") dos modelos Gemini 3 e usa a imagem FINAL.
        const image = pickGeneratedImage(res.data);
        if (image) return image;
        throw new Error(describeNoImage(res.data, spec.id));
      } catch (err) {
        lastErr = err;
        if (err?.response?.status === 400 && imageConfig !== undefined) break; // próxima variante, mais simples
        if (isTransientImageError(err) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 2_000));
          continue;
        }
        throw err;
      }
    }
  }
  throw lastErr;
}

// Gera a imagem da THUMBNAIL (o texto é desenhado dentro dela). Percorre os modelos ATUAIS de
// src/services/geminiImageModels.ts — os antigos (imagen-3, gemini-2.0-flash-preview-image-generation)
// foram desligados pelo Google. Falhou tudo → lança erro com a CAUSA real (ex.: chave sem faturamento).
async function geminiGenerateImage(prompt) {
  let lastError = null;
  for (const spec of THUMBNAIL_IMAGE_MODELS) {
    // Uma volta por chave disponível para este modelo.
    for (let keyTry = 0; keyTry < Math.max(1, GEMINI_API_KEYS.length); keyTry++) {
      if (!isKeyReady(GEMINI_API_KEY, 'image') && !rotateGeminiKey('image')) break;
      try {
        const image = await requestThumbnailImage(spec, prompt);
        log('🖼️', `Imagem gerada via ${spec.id}`);
        return image.data;
      } catch (err) {
        lastError = err;
        if (isQuotaError(err)) {
          await cooldownCurrentKey(err, 'image');
          if (rotateGeminiKey('image')) continue; // mesmo modelo, próxima chave
          break; // todas em cooldown — tenta o próximo modelo
        }
        log('⚠️', `${spec.id} falhou: ${describeImageError(err)}`);
        break; // modelo indisponível → próximo modelo
      }
    }
  }

  if (shortestCooldownMs('image')) {
    throw new GeminiQuotaExhaustedError(shortestCooldownMs('image'), describeImageError(lastError));
  }
  throw new Error(`nenhum modelo de imagem gerou a thumbnail: ${describeImageError(lastError)}`);
}


// ─── Generate a Node-side ambient music track via FFmpeg (no API needed) ─────
function generateAmbienceTrack(outputPath, durationSec, tone = '') {
  return new Promise((resolve, reject) => {
    const t = (tone || '').toLowerCase();
    // Map tone to a base sine frequency for the drone
    let freq = 110; // A2 default
    if (t.includes('horror') || t.includes('dark') || t.includes('suspense')) freq = 65;   // C2 deep drone
    else if (t.includes('motiv') || t.includes('energ')) freq = 220;                       // A3 brighter
    else if (t.includes('child') || t.includes('kid') || t.includes('cozy')) freq = 196;   // G3 warm
    else if (t.includes('tech') || t.includes('gaming')) freq = 87;                        // F2

    const dur = Math.max(30, Math.ceil(durationSec) + 5);

    // Mix: sine drone + perfect 5th + brown noise pad, lowpass for warmth, fade in/out
    const filter = [
      `sine=frequency=${freq}:duration=${dur}[s1]`,
      `sine=frequency=${Math.round(freq * 1.5)}:duration=${dur}[s2]`,
      `anoisesrc=color=brown:duration=${dur}:amplitude=0.4[n]`,
      `[s1][s2]amix=inputs=2:duration=longest[drone]`,
      `[drone][n]amix=inputs=2:weights=1.0 0.35:duration=longest,lowpass=f=900,volume=0.6,afade=t=in:st=0:d=2,afade=t=out:st=${dur - 2}:d=2[out]`,
    ].join(';');

    const args = [
      '-y',
      '-f', 'lavfi',
      '-i', `sine=frequency=${freq}:duration=${dur}`,
      '-f', 'lavfi',
      '-i', `sine=frequency=${Math.round(freq * 1.5)}:duration=${dur}`,
      '-f', 'lavfi',
      '-i', `anoisesrc=color=brown:duration=${dur}:amplitude=0.4`,
      '-filter_complex',
      `[0:a][1:a]amix=inputs=2:duration=longest[drone];[drone][2:a]amix=inputs=2:weights=1.0 0.35:duration=longest,lowpass=f=900,volume=0.6,afade=t=in:st=0:d=2,afade=t=out:st=${dur - 2}:d=2[out]`,
      '-map', '[out]',
      '-ac', '2',
      '-ar', '44100',
      '-b:a', '160k',
      outputPath,
    ];

    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    p.stderr.on('data', (d) => { stderr += d.toString(); });
    p.on('close', (code) => {
      if (code === 0 && fs.existsSync(outputPath)) resolve(outputPath);
      else reject(new Error(`ffmpeg ambience exit ${code}: ${stderr.slice(-300)}`));
    });
  });
}



// --- TONE MODIFIERS ---

const TONE_MODIFIERS = {
  'Suspenseful & Dark': 'dark fog abandoned',
  'Children\'s Story': 'colorful bright nature',
  'True Crime Analysis': 'urban serious documentary',
  'Educational & Explanatory': 'clean minimal office',
  'Documentary Style': 'landscape formal journalistic',
  'Fast-paced Facts': 'dynamic colorful impact',
  'Enthusiastic Vlog': 'people energy lifestyle',
  'Calm & Cozy': 'nature warm soft light',
  'Motivational & Energetic': 'sunset active determination',
  'Tech Reviewer': 'technology studio gadgets',
  'High-Energy Gaming': 'neon gaming action',
  'Professional Business': 'corporate meeting city',
  'Urban Legend Storyteller': 'forest mystery night',
};

function getToneModifier(tone) {
  return TONE_MODIFIERS[tone] || 'cinematic atmospheric';
}

// --- PIPELINE STEPS ---

// Similaridade de tópicos (Jaccard) e fallback agora vêm de src/services/ideaEngine.ts
// — a mesma lógica do app, compartilhada e testada.

// Estoque mínimo de ideias "novas" no Brainstorm depois de cada vídeo produzido.
const BRAINSTORM_MIN_POOL = 3;
const IDEA_BATCH_SIZE = 5;
const IDEA_AI_ATTEMPTS = 3;

/**
 * Gera um lote de ideias NOVAS com o MESMO prompt do app (descrição do canal,
 * Biblioteca, ângulo diferente a cada tentativa) + a "memória do canal" (o que
 * já foi produzido e o que você descartou).
 *  - Erro de COTA nunca vira ideia genérica: propaga, e o pipeline reagenda.
 *  - Falha de rede/JSON: tenta de novo com outro ângulo; só no fim usa o
 *    fallback, que fala o idioma do projeto.
 */
async function generateIdeaBatch(projectData, { allowFallback = true, attempts = IDEA_AI_ATTEMPTS } = {}) {
  const ideas = projectData.ideas || [];
  // Do mais antigo ao mais novo: o prompt só leva as 25 últimas exclusões.
  const videoTitlesOldestFirst = (projectData.videos || []).map((v) => v.title).filter(Boolean).reverse();
  const previous = [...ideas.map((i) => i.topic), ...videoTitlesOldestFirst].filter(Boolean);
  const libraryContext = buildLibraryContext(projectData.library);
  const channelMemory = buildChannelMemory(projectData);

  let fresh = [];
  for (let attempt = 0; attempt < attempts && fresh.length === 0; attempt++) {
    const freshAngle = attempt === 0 ? '' : FRESH_ANGLES[Math.floor(Math.random() * FRESH_ANGLES.length)];
    try {
      const prompt = buildIdeasPrompt({
        channelTheme: projectData.channelTheme,
        description: projectData.description,
        tone: projectData.defaultTone,
        language: projectData.language,
        excludeTopics: previous,
        libraryContext,
        freshAngle,
        channelMemory,
        count: IDEA_BATCH_SIZE,
        jsonInstruction: true,
      });
      const batch = normalizeIdeaBatch(await geminiGenerateJSON(prompt, 6144));
      fresh = selectFreshIdeas(batch, previous);
      if (!fresh.length) {
        log('⚠️', `Brainstorm (tentativa ${attempt + 1}/${attempts}): ${batch.length} ideia(s), todas repetidas/parecidas — tentando outro ângulo.`);
      }
    } catch (e) {
      if (e?.isQuotaExhausted) throw e; // nunca troca um problema de cota por ideia genérica
      log('⚠️', `Brainstorm (tentativa ${attempt + 1}/${attempts}) falhou: ${e.message}`);
    }
  }

  if (!fresh.length && allowFallback) {
    log('⚠️', 'Brainstorm sem ideias novas pela IA — usando ideias automáticas no idioma do projeto.');
    const fallback = buildFallbackIdeas({
      channelTheme: projectData.channelTheme,
      description: projectData.description,
      language: projectData.language,
    }).map((i) => makeProjectIdea(i, 'new'));
    fresh = selectFreshIdeas(fallback, previous);
  }
  return fresh;
}

async function stepIdea(projectData) {
  log('💡', 'Step 1: Finding idea...');

  const ideas = projectData.ideas || [];
  const videoTitles = (projectData.videos || []).map((v) => v.title).filter(Boolean);
  for (const i of ideas) {
    if (i.status === 'new' && isTooSimilarTopic(i.topic, videoTitles)) i.status = 'dismissed';
  }
  const unused = ideas.find((i) => i.status === 'new');

  if (unused) {
    unused.status = 'used';
    unused.usedAt = new Date().toISOString();
    log('✅', `Using existing idea: "${unused.topic}"`);
    return {
      ideaId: unused.id,
      topic: unused.topic,
      context: unused.context,
      specificContext: unused.specificContext,
      updatedIdeas: ideas,
      newIdeaIds: [],
    };
  }

  log('🔄', 'No unused ideas, generating new brainstorm batch...');
  const freshIdeas = await generateIdeaBatch(projectData);
  if (!freshIdeas.length) {
    // Nunca grava duplicata: falha explícita.
    throw new Error('Brainstorm só devolveu ideias repetidas/parecidas com vídeos anteriores — nova tentativa em breve');
  }
  const chosen = freshIdeas[0];
  const usedAt = new Date().toISOString();
  const updatedIdeas = [
    ...ideas,
    ...freshIdeas.map((i, idx) => (idx === 0 ? { ...i, status: 'used', usedAt } : i)),
  ];

  log('✅', `Generated brainstorm batch (${freshIdeas.length}) and selected: "${chosen.topic}"`);
  return {
    ideaId: chosen.id,
    topic: chosen.topic,
    context: chosen.context,
    specificContext: chosen.specificContext,
    updatedIdeas,
    newIdeaIds: freshIdeas.map((i) => i.id),
  };
}

/**
 * Depois de cada vídeo produzido, repõe o estoque de ideias "novas" do
 * Brainstorm usando a memória do canal (que já inclui o vídeo recém-feito).
 * É isso que mantém a aba AI Brainstorming sempre abastecida.
 * Melhor esforço: se falhar, o vídeo já está salvo e NADA é afetado.
 */
async function topUpBrainstorm(projectId, data, persistState) {
  try {
    const pool = (data.ideas || []).filter((i) => i.status === 'new').length;
    if (pool >= BRAINSTORM_MIN_POOL || !GEMINI_API_KEY) return 0;
    if (!isKeyReady(GEMINI_API_KEY, 'text') && !rotateGeminiKey('text')) {
      log('🧊', 'Reposição do Brainstorm adiada: nenhuma chave Gemini pronta agora.');
      return 0;
    }
    // Melhor esforço: 2 tentativas bastam (a próxima execução tenta de novo se o estoque continuar baixo).
    const batch = await generateIdeaBatch(data, { allowFallback: false, attempts: 2 });
    if (!batch.length) {
      log('ℹ️', 'Reposição do Brainstorm: a IA não trouxe ideias novas desta vez.');
      return 0;
    }
    data.ideas = [...(data.ideas || []), ...batch];
    batch.forEach((i) => persistState.ownedIdeaIds.add(i.id));
    await persistProjectData(projectId, data, 'Brainstorm replenished');
    await safeInsertAutopilotLog({
      project_id: projectId,
      status: 'success',
      message: `Brainstorm reabastecido: +${batch.length} ideias novas (estoque era ${pool})`,
      step: 'idea',
      runner: 'github-actions',
    });
    log('💡', `Brainstorm reabastecido: +${batch.length} ideias novas (estoque era ${pool}).`);
    return batch.length;
  } catch (e) {
    log('⚠️', `Reposição do Brainstorm falhou (o vídeo já está salvo): ${e.message}`);
    return 0;
  }
}

async function stepScript(topic, projectData, specificContext = '') {
  log('📝', 'Step 2: Generating script...');
  
  // Orçamento de palavras por duração (src/services/scriptBudget.ts — mesma tabela de sempre).
  const { minWords, maxWords, segments } = getScriptBudget(projectData.defaultDuration);

  // Conhecimento do canal: o ângulo escolhido no Brainstorm e a Biblioteca (como no app).
  const angleBlock = specificContext
    ? `\nSPECIFIC ANGLE / KEY POINTS TO COVER (chosen in the channel brainstorm — follow this direction):\n${specificContext}\n`
    : '';
  const libraryCtx = buildLibraryContext(projectData.library);
  const libraryBlock = libraryCtx
    ? `\nCHANNEL KNOWLEDGE BASE & REFERENCES (use as factual source material, never copy verbatim; [YOUTUBE_REFERENCE_CHANNEL] items are style references only):\n${libraryCtx.substring(0, 12000)}\n`
    : '';

  const prompt = `Write a YouTube video script about "${topic}" for a ${projectData.defaultTone || 'Engaging'} channel about "${projectData.channelTheme}".
Target duration: ${projectData.defaultDuration || 'Standard (5-8 min)'}.
Language: ${projectData.language || 'en'}.
${getConversationalScriptGuidance(projectData.language || 'the requested language')}
${getScriptVisualGuidance()}
${angleBlock}${libraryBlock}
WORD COUNT REQUIREMENT: Write narrator text totaling between ${minWords} and ${maxWords} words across all segments combined.
NUMBER OF SEGMENTS: Generate exactly ${segments} segments.
SPEAKING RATE: Assume 150 words per minute for narration timing. Each segment's estimatedDuration should reflect the word count of its narratorText at this rate.
CRITICAL: Each segment's narratorText MUST be a complete, detailed, word-for-word spoken paragraph. Do NOT write short summaries. Write the FULL narration script.

Return JSON with this structure:
{
  "title": "video title",
  "description": "brief summary",
  "segments": [
    {
      "sectionTitle": "Introduction",
      "narratorText": "full narration text for this section",
      "visualDescriptions": ["visual prompt 1", "visual prompt 2"],
      "estimatedDuration": 30
    }
  ],
  "conceptCards": [{ "segmentIndex": 0, "title": "short idea label", "items": ["term A", "term B"], "relationship": "→" }]
}
Return zero to three conceptCards only when the narration actually explains a relationship; do not add facts not present in the script.`;

  const script = await geminiWithRetry(() => geminiGenerateJSON(prompt, 16384));
  script.conceptCards = normalizeConceptCards(script.conceptCards, script.segments?.length || 24);
  const totalWords = (script.segments || []).reduce((sum, s) => sum + (s.narratorText || '').split(/\s+/).filter(Boolean).length, 0);
  const estMin = (totalWords / 150).toFixed(1);
  log('✅', `Script generated: ${script.segments?.length || 0} segments, ~${totalWords} words (~${estMin} min)`);
  return script;
}

// Quantas vezes pedir à IA para condensar um roteiro que estourou o limite de palavras.
const SCRIPT_CONDENSE_ATTEMPTS = 2;

/**
 * Garante que o roteiro CAIBA na duração-alvo ANTES de ser narrado. O Gemini nem sempre obedece
 * "entre N e M palavras": um roteiro de 10 min para um alvo de 3 min era narrado por inteiro e
 * depois cortado no meio da frase na hora de montar o vídeo. Se passar do limite, pede à IA para
 * CONDENSAR (mantendo gancho, fatos principais e um final de verdade) — nunca corta o texto.
 * Se a condensação falhar, o roteiro original é mantido e narrado por INTEIRO (o vídeo fica um
 * pouco mais longo que o alvo, mas nunca é cortado).
 */
async function enforceScriptBudget(script, topic, projectData) {
  const budget = getScriptBudget(projectData.defaultDuration);
  let best = script;
  let words = countScriptWords(best);

  for (let attempt = 1; attempt <= SCRIPT_CONDENSE_ATTEMPTS && isScriptOverBudget(best, budget); attempt++) {
    log('✂️', `Roteiro com ${words} palavras (~${(words / WORDS_PER_MINUTE).toFixed(1)} min) acima do limite de ${budget.maxWords} para "${projectData.defaultDuration || 'Standard (5-8 min)'}" — condensando (tentativa ${attempt}/${SCRIPT_CONDENSE_ATTEMPTS})...`);
    try {
      const prompt = buildCondensePrompt({ script: best, budget, topic, language: projectData.language, tone: projectData.defaultTone });
      const raw = await geminiWithRetry(() => geminiGenerateJSON(prompt, 16384));
      const candidate = parseCondensedScript(raw, best);
      if (!candidate) {
        log('⚠️', 'Condensação devolveu um formato inválido — tentando de novo / mantendo o roteiro atual.');
        continue;
      }
      const candidateWords = countScriptWords(candidate);
      log('✂️', `  Versão condensada: ${candidateWords} palavras (era ${words}).`);
      if (candidateWords < words) { best = candidate; words = candidateWords; }
    } catch (e) {
      log('⚠️', `Condensação do roteiro falhou (${e.message}) — mantendo o roteiro atual, que será narrado por inteiro.`);
      break;
    }
  }

  if (isScriptOverBudget(best, budget)) {
    log('⚠️', `Roteiro segue com ${words} palavras (limite ${budget.maxWords}). Será narrado POR INTEIRO: o vídeo fica um pouco mais longo que o alvo, mas NUNCA é cortado.`);
  } else {
    log('✅', `Roteiro dentro do limite: ${words} palavras (~${(words / WORDS_PER_MINUTE).toFixed(1)} min).`);
  }
  return best;
}

/**
 * 🎙️ Step 3: Generate voice narration for ALL segments using Gemini TTS.
 * Concatenates all segment audio into a single base64 buffer.
 * Returns the combined audio as a base64 string ready for the renderer.
 */
// PCM bruto do TTS: 24 kHz, mono, 16 bits → 48.000 bytes por segundo.
const PCM_BYTES_PER_SECOND = 24000 * 2;

async function stepVoice(script, projectData) {
  log('🎙️', 'Step 3: Generating voice narration...');

  // Node has no localStorage — inject the keys loadUserKeys() already
  // resolved for this project's user (same pattern as the visuals step).
  setInjectedGeminiKeys(GEMINI_API_KEYS);

  const segments = script.segments || [];
  if (segments.length === 0) throw new Error('No segments in script for TTS');

  const audioChunks = [];
  // Duração REAL de áudio de cada segmento (inclui a pausa depois dele). É ela — e não a
  // estimativa da IA — que define quanto tempo de vídeo cada segmento precisa.
  const spokenSeconds = new Array(segments.length).fill(0);
  const pauseSeconds = 0.35;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autopost_tts_'));

  try {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const text = seg.narratorText;
      if (!text || !text.trim()) {
        log('⚠️', `  Segment ${i + 1} has no text, skipping`);
        continue;
      }

      log('🎤', `  Generating TTS for segment ${i + 1}/${segments.length} (${text.length} chars)...`);

      const audioProfile = resolveAudioProfile(projectData);
      const arrayBuffer = await generateVoiceover(text, audioProfile.voice, audioProfile.tone, undefined, projectData.language || 'Portuguese (BR)');
      geminiRequestCount++;

      const normalizedPcm = await normalizeAudioChunkToPcm(Buffer.from(arrayBuffer), 'audio/pcm', tmpDir, i);
      audioChunks.push(normalizedPcm);
      spokenSeconds[i] = normalizedPcm.length / PCM_BYTES_PER_SECOND;

      // Small delay between segments to avoid rate limits
      if (i < segments.length - 1) {
        const silence = Buffer.alloc(Math.floor(24000 * 2 * 0.35));
        audioChunks.push(silence);
        await new Promise(r => setTimeout(r, 2000));
      }
    }

    if (audioChunks.length === 0) throw new Error('No audio generated for any segment');

    // Concatenate normalized raw PCM buffers into one renderable stream.
    const combined = Buffer.concat(audioChunks);
    const combinedBase64 = combined.toString('base64');
    const mimeType = 'audio/pcm';

    const totalSeconds = combined.length / PCM_BYTES_PER_SECOND;
    const narrationSpeed = normalizeNarrationSpeed(projectData.narrationSpeed);
    const segmentAudioDurations = spokenSeconds.map((seconds) => seconds / narrationSpeed);
    const segmentStarts = buildSegmentStarts(segmentAudioDurations, pauseSeconds / narrationSpeed);
    const visualSegmentDurations = segmentAudioDurations.map((seconds, index) =>
      seconds + (index < segmentAudioDurations.length - 1 ? pauseSeconds / narrationSpeed : 0)
    );
    log('✅', `Voice generated: ${(segments.length)} segments, ${(combined.length / 1024 / 1024).toFixed(1)}MB total, ${totalSeconds.toFixed(1)}s de narração, normalized=${mimeType}`);
    return { audioBase64: combinedBase64, mimeType, segmentSeconds: visualSegmentDurations, segmentAudioDurations, segmentStarts, narrationSpeed, totalSeconds };
  } finally {
    try { cleanupTmp(tmpDir); } catch {}
  }
}

// Safety net only (not a normal operating limit) — protects against a
// corrupted/pathological duration value, not against legitimate long-form
// videos. A 25-min "Deep Dive" at a 4s pace needs ~375 slots; this leaves
// comfortable headroom above that so Long/Deep-Dive videos are never
// silently truncated.
const VISUAL_MAX_SLOTS_TOTAL = 500;
const VISUAL_SLOT_TIMEOUT_MS = 90_000;
const VISUAL_CONCURRENCY = 3;

// raceTimeout é definido uma única vez no topo do arquivo (helper de timeout
// compartilhado por TODAS as chamadas de rede do runner).


async function stepVisuals(script, projectData, existingScenes, segmentSeconds, segmentStarts) {
  log('🎨', 'Step 4: Searching visuals...');

  // Node has no localStorage — inject the keys loadUserKeys() already
  // resolved for this project's user before calling into the shared
  // (browser-authored) resolution engine.
  setInjectedPexelsKey(PEXELS_API_KEY || null);
  setInjectedGeminiKeys(GEMINI_API_KEYS);

  // Keep each media on screen at most this many seconds — configurable per-project.
  // This is the authoritative limit; slot count is derived from it below,
  // never the other way around.
  const MAX_MEDIA_DUR = Math.max(2, Number(projectData.maxMediaDurationSeconds) || 6);

  // 1. Plan all slots up front — same shape as before, now also tracking
  // startTime/narratorText/sectionTitle, which the shared resolver uses for
  // richer Pexels queries.
  const hasRealDurations = Array.isArray(segmentSeconds) && segmentSeconds.length === script.segments.length;
  const measuredStarts = Array.isArray(segmentStarts) && segmentStarts.length === script.segments.length
    ? segmentStarts
    : buildSegmentStarts(segmentSeconds || script.segments.map((seg) => Number(seg.estimatedDuration) || 5));
  const plannedDurations = script.segments.map((seg, index) => {
    const measured = Number(segmentSeconds?.[index]) || 0;
    return measured > 0.05 ? measured : Math.max(2, Number(seg.estimatedDuration) || 5);
  });
  const slots = buildVisualSlotPlan(
    script.segments,
    measuredStarts,
    plannedDurations,
    MAX_MEDIA_DUR,
    projectData.channelTheme,
    0,
    VISUAL_MAX_SLOTS_TOTAL,
    projectData.visualPacing,
  );

  const total = slots.length;
  const pexelsUsedIds = collectPexelsIds(existingScenes || []);
  const project = {
    visualSourceMix: projectData.visualSourceMix,
    defaultTone: projectData.defaultTone,
    channelTheme: projectData.channelTheme,
    defaultFormat: projectData.defaultFormat,
  };
  const video = { format: projectData.defaultFormat || 'Landscape 16:9' };

  // 2. Resolve every slot through the shared engine: Pexels → Gemini, with
  // throttling, reuse of `existingScenes` where still valid, and no
  // placeholder in the output unless Pexels+Gemini are both down for the
  // entire video (see visualsPipeline.ts).
  const scenes = await resolveVisualSlots({
    project,
    video,
    slots,
    pexelsUsedIds,
    existingScenes: existingScenes && existingScenes.length === total ? existingScenes : undefined,
    force: false,
    concurrency: VISUAL_CONCURRENCY,
    slotTimeoutMs: VISUAL_SLOT_TIMEOUT_MS,
    geminiThrottleMs: 6_000,
    onSlotResolved: ({ origin, reason, doneCount, total: t }) => {
      const suffix = reason ? ` — ${reason}` : '';
      log('🔍', `  Scene ${doneCount}/${t} ready (${origin}${suffix})`);
    },
  });

  // Cenas reaproveitadas de um vídeo retomado mantêm a duração do plano ANTIGO: reaplica a do
  // plano atual (as cenas voltam alinhadas aos slots, na mesma ordem).
  const timedScenes = scenes.length === slots.length
    ? scenes.map((sc, i) => ({ ...sc, startTime: slots[i].startTime, duration: slots[i].duration, segmentIndex: slots[i].segmentIndex }))
    : scenes;

  const plannedSeconds = timedScenes.reduce((sum, sc) => sum + (Number(sc.duration) || 0), 0);
  log('✅', `Found ${timedScenes.length} visual scenes (max ${MAX_MEDIA_DUR}s per media, ${plannedSeconds.toFixed(1)}s no total${hasRealDurations ? ' — igual à narração real' : ' — pela estimativa do roteiro'})`);
  return timedScenes;
}



/** Rejeita se a promise passar de `ms` — impede travamento do passo. */
function withStepTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`${label}_timeout`)), ms)),
  ]);
}

async function stepThumbnail(title, script, projectData) {
  log('🖼️', 'Step 5: Generating thumbnail (Gemini — prompt-base faceless/clickbait)...');

  // Mesmos campos do app e do piloto automático: tema, título, resumo e roteiro do vídeo
  // (prompt-base único em src/services/thumbnailPrompt.ts).
  const thumbCtx = {
    channelTheme: projectData.channelTheme,
    title,
    language: projectData.language,
    script,
    fallbackSummary: (script?.segments || []).slice(0, 3).map((s) => s.narratorText).join(' ').slice(0, 500),
  };

  // 1) Briefing criativo (gancho, dica direta, dica visual, elemento central) — 25s de teto.
  //    Se falhar, entra o briefing local por tema: a thumbnail nunca fica com campo vazio.
  let brief;
  try {
    const raw = await withStepTimeout(geminiWithRetry(() => geminiGenerateJSON(buildThumbnailBriefPrompt(thumbCtx), 1024)), 25000, 'thumb_brief');
    brief = parseThumbnailBrief(raw, thumbCtx);
  } catch (err) {
    log('⚠️', `Briefing da thumbnail falhou (${err.message}) — usando briefing local`);
    brief = buildFallbackThumbnailBrief(thumbCtx);
  }

  // 2) Imagem INTEIRA pelo Gemini com o prompt-base preenchido — teto de 100s. Estourando, segue sem imagem.
  const imagePrompt = buildThumbnailImagePrompt(thumbCtx, brief);
  let thumbnailBase64 = null;
  try {
    const raw = await withStepTimeout(geminiGenerateImage(imagePrompt), 100000, 'thumb_image');
    thumbnailBase64 = raw ? await normalizeThumbnailImage(raw) : null;
  } catch (err) {
    // Falha VISÍVEL: vai para o log do Actions e para o log do projeto no app (nada de plano B com
    // outro estilo — a thumbnail é sempre a do prompt-base ou nenhuma).
    log('⚠️', `THUMBNAIL NÃO GERADA — ${String(err.message).replace(/\.+$/, '')}. O YouTube usará um quadro do vídeo.`);
    if (projectData.id) {
      await safeInsertAutopilotLog({
        project_id: projectData.id,
        status: 'error',
        step: 'thumbnail',
        message: `Thumbnail não gerada: ${err.message}`,
        runner: 'github-actions',
      });
    }
  }

  const clickbaitText = `${brief.hookWord} ${brief.directHint}`.trim();
  log('✅', `Thumbnail: "${brief.hookWord}" / "${brief.directHint}" ${thumbnailBase64 ? '(image generated)' : '(no image)'}`);
  return { clickbaitText, imagePrompt, thumbnailBase64 };
}


async function stepMetadata(title, script, projectData) {
  log('📊', 'Step 6: Generating SEO metadata...');

  const fullText = script.segments.map((s) => s.narratorText).join(' ');
  const prompt = `Generate YouTube SEO metadata for a video titled "${title}".
Channel: ${projectData.channelTheme}. Tone: ${projectData.defaultTone}. Language: ${projectData.language || 'en'}.
Script: ${fullText.slice(0, 1000)}

Return JSON:
{
  "title": "optimized YouTube title with light clickbait (max 70 chars)",
  "description": "3-layer description: hook (2 lines) + summary (3-5 sentences) + hashtags (8-12) and CTA",
  "tags": ["tag1", "tag2", "...up to 15 tags"]
}`;

  const metadata = await geminiWithRetry(() => geminiGenerateJSON(prompt));
  const rawVisibility = String(metadata.visibility || process.env.YOUTUBE_DEFAULT_VISIBILITY || 'public').toLowerCase();
  metadata.visibility = ['public', 'private', 'unlisted'].includes(rawVisibility) ? rawVisibility : 'public';
  log('✅', `Metadata: "${metadata.title}" (visibilidade: ${metadata.visibility})`);
  return metadata;
}

async function stepRenderVideo(scenes, script, audioBase64, thumbnailBase64, projectData, audioMimeType = 'audio/pcm', audioSeconds = 0, voiceMetrics = {}) {
  log('🎬', 'Step 7: Rendering video with FFmpeg...');

  const tmpDir = path.join(os.tmpdir(), `autopost_${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  // Build per-scene visuals with duration from scene data
  const visuals = scenes.map((s, i) => ({
    url: s.videoUrl || s.imageUrl,
    effect: s.effect || 'zoom-in',
    duration: s.duration || (script.segments[s.segmentIndex || i]?.estimatedDuration) || 5,
    isVideo: !!s.videoUrl,
  }));

  const clipSegments = visuals.map((v) => ({ estimatedDuration: v.duration }));

  // 🎵 Step 6.5: Generate procedural ambience to match total video duration
  // A ambiência cobre o MAIOR entre os visuais e a narração (nunca acaba antes da fala).
  const narrationSpeed = normalizeNarrationSpeed(voiceMetrics.narrationSpeed ?? projectData.narrationSpeed);
  const totalDuration = Math.max(visuals.reduce((sum, v) => sum + (v.duration || 0), 0), (Number(audioSeconds) || 0) / narrationSpeed);
  const format = projectData.defaultFormat || 'Landscape 16:9';
  const isPortrait = String(format).includes('9:16');
  const isSquare = String(format).includes('1:1');
  const width = isPortrait ? 1080 : isSquare ? 1080 : 1920;
  const height = isPortrait ? 1920 : isSquare ? 1080 : 1080;
  const captionCues = buildVideoCaptionCues(
    script.segments || [],
    voiceMetrics.segmentStarts || [],
    voiceMetrics.segmentAudioDurations || [],
  );
  const subtitleScript = captionCues.length
    ? buildAssSubtitleScript(captionCues, normalizeConceptCards(script.conceptCards, script.segments?.length || 24), width, height)
    : '';
  let musicPath = null;
  try {
    musicPath = path.join(tmpDir, 'ambience.m4a');
    const musicTone = resolveAudioProfile(projectData).musicTone;
    await generateAmbienceTrack(musicPath, totalDuration, musicTone);
    log('🎵', `Ambience gerada (${totalDuration.toFixed(1)}s, tom: ${musicTone || 'default'})`);
  } catch (e) {
    log('⚠️', `Falha ao gerar ambience: ${e.message} — continuando sem música`);
    musicPath = null;
  }

  const { videoPath } = await renderVideo({
    visuals,
    segments: clipSegments,
    audioBase64: audioBase64,
    audioMimeType: audioMimeType,
    musicUrl: musicPath,
    thumbnailBase64: thumbnailBase64 || null,
    audioDurationSeconds: Number(audioSeconds) || 0,
    narrationSpeed,
    format,
    width,
    height,
    visualStyle: projectData.visualPacing?.style || 'cinematic',
    subtitleScript,
    tmpDir,
  });

  log('✅', `Video rendered: ${videoPath}`);
  return { videoPath, tmpDir };
}

async function stepUploadYouTube(projectData, metadata, renderResult, thumbnailBase64, userEmail) {
  log('📤', 'Step 8: Uploading to YouTube...');

  if (!YOUTUBE_CLIENT_ID || !YOUTUBE_CLIENT_SECRET) {
    throw new Error('YouTube credentials not configured');
  }

  // Resolve refresh_token strictly from this project. Falling back to another
  // project can post to the wrong channel in multi-channel setups.
  const projectId = projectData.id || projectData.projectId || '';
  let authRow = null;

  if (projectId && userEmail) {
    const { data, error } = await supabase
      .from('project_auth')
      .select('youtube_refresh_token, youtube_access_token, token_expires_at, project_id, user_email')
      .eq('project_id', projectId)
      .eq('user_email', userEmail)
      .order('updated_at', { ascending: false })
      .limit(1);
    if (error) throw new Error(`Falha ao buscar auth do projeto: ${error.message}`);
    authRow = data?.[0] || null;

  }

  const refreshToken = authRow?.youtube_refresh_token;
  if (!refreshToken) {
    throw new Error('Nenhum refresh_token do YouTube encontrado para este projeto. Reconecte o canal na aba Settings do projeto.');
  }

  // Sempre renova pelo refresh_token antes de postar. O access_token salvo
  // pode ter sido sobrescrito por outra sessão/conta ou revogado mesmo com
  // "validade" restante — reaproveitá-lo causou HTTP 401 no upload.
  let accessToken = null;

  try {
    if (!accessToken) {
      // Auto-login: exchange refresh_token → fresh access_token
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: YOUTUBE_CLIENT_ID,
          client_secret: YOUTUBE_CLIENT_SECRET,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      });
      const tokens = await tokenRes.json();
      if (!tokens.access_token) {
        const needsReconnect = tokens.error === 'invalid_grant';
        throw new Error(
          needsReconnect
            ? 'YouTube refresh_token foi revogado pelo Google. Reconecte o canal no app.'
            : 'Falha ao renovar a autorização do YouTube.'
        );
      }
      accessToken = tokens.access_token;
      const expiresAt = new Date(Date.now() + (tokens.expires_in || 3600) * 1000).toISOString();
      log('🔑', 'Access token renovado via refresh_token (auto-login)');

      // Persist fresh access_token + expiry back to project_auth so o app
      // e próximas execuções reusem sem precisar revalidar
      if (authRow?.project_id && authRow?.user_email) {
        await supabase
          .from('project_auth')
          .update({
            youtube_access_token: accessToken,
            token_expires_at: expiresAt,
            updated_at: new Date().toISOString(),
          })
          .eq('project_id', authRow.project_id)
          .eq('user_email', authRow.user_email);
      }
    }

    const { videoUrl, videoId } = await uploadVideoFile(accessToken, renderResult.videoPath, metadata, projectData.youtubeChannelData?.id);

    if (thumbnailBase64) {
      await uploadThumbnail(accessToken, videoId, thumbnailBase64);
    }

    return { uploaded: true, videoUrl, videoId };
  } finally {
    cleanupTmp(renderResult.tmpDir);
  }
}

// --- MAIN ORCHESTRATOR ---


async function safeInsertAutopilotLog(payload) {
  // autopilot_logs.user_email é NOT NULL em bancos já existentes — sem isso
  // todos os logs remotos eram silenciosamente rejeitados.
  const row = { user_email: payload.user_email || CURRENT_USER_EMAIL || 'unknown@runner', ...payload };
  try {
    const { error } = await supabase.from('autopilot_logs').insert(row);
    if (!error) return;

    // Older databases may not have the new columns yet; keep logging non-fatal.
    if ((error.message || '').includes('video_title') || (error.message || '').includes('elapsed_ms') || (error.message || '').includes('runner')) {
      const fallback = { ...row };
      delete fallback.video_title;
      delete fallback.elapsed_ms;
      delete fallback.runner;
      const retry = await supabase.from('autopilot_logs').insert(fallback);
      if (retry.error) log('⚠️', `Failed to write autopilot log: ${retry.error.message}`);
      return;
    }
    log('⚠️', `Failed to write autopilot log: ${error.message}`);
  } catch (e) {
    log('⚠️', `Failed to write autopilot log: ${e.message}`);
  }
}

function lightVideoRecord(video) {
  if (!video) return video;
  return {
    ...video,
    audioUrl: video.audioUrl ? '__runner_audio__' : undefined,
    backgroundMusicUrl: video.backgroundMusicUrl ? '__runner_music__' : undefined,
    thumbnailUrl: video.thumbnailUrl?.startsWith?.('data:') ? '__runner_thumbnail__' : video.thumbnailUrl,
    visualScenes: video.visualScenes?.map((scene) => ({
      ...scene,
      imageUrl: scene.imageUrl?.startsWith?.('data:') ? '__runner_image__' : scene.imageUrl,
    })),
  };
}

function calculateNextRunIso(settings = {}) {
  const freqDays = Math.max(1, Number(settings.frequencyDays) || 1);
  const [startH = 9, startM = 0] = String(settings.timeWindowStart || '09:00').split(':').map(Number);
  const [endH = 21, endM = 0] = String(settings.timeWindowEnd || '21:00').split(':').map(Number);
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;
  const windowSize = Math.max(0, endMinutes - startMinutes);
  const offset = windowSize > 0 ? Math.floor(Math.random() * windowSize) : 0;
  const total = startMinutes + offset;
  const nextRun = new Date();
  nextRun.setDate(nextRun.getDate() + freqDays);
  nextRun.setHours(Math.floor(total / 60), total % 60, 0, 0);
  return nextRun.toISOString();
}

// Gravação com merge. O projeto inteiro vive numa linha (projects.data) e o app
// grava nela enquanto o runner trabalha por 20–50 min. Antes o runner regravava
// o projeto inteiro com a cópia lida no INÍCIO da execução (velha), apagando o
// que o app tinha feito; e o app apagava o que o runner tinha feito. Agora cada
// gravação lê a linha atual, mescla (ver src/services/projectSync.ts) e só então
// grava. O vídeo e as ideias que o runner está produzindo sempre prevalecem.
const persistStates = new Map(); // projectId -> { base, ownedVideoIds, ownedIdeaIds }

function getPersistState(projectId, data) {
  let st = persistStates.get(projectId);
  if (!st) {
    st = createPersistState(data);
    persistStates.set(projectId, st);
  }
  return st;
}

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

async function persistProjectData(projectId, data, message = 'Project data persisted') {
  const res = await persistMerged(projectStore, projectId, data, getPersistState(projectId, data));
  if (!res.ok) log('⚠️', `${message} failed: ${res.error}`);
  else if (res.readFailed) log('⚠️', `${message}: leitura da nuvem falhou — gravado sem mesclar`);
}

async function updateRunnerVideo(projectId, data, videoId, updates, logMessage) {
  if (!data.videos) data.videos = [];
  await renewLock(projectId);
  const idx = data.videos.findIndex((v) => v.id === videoId);
  if (idx === -1) return;
  data.videos[idx] = lightVideoRecord({
    ...data.videos[idx],
    ...updates,
    updatedAt: new Date().toISOString(),
  });
  await persistProjectData(projectId, data, logMessage || `Video ${videoId} updated`);
}

// --- RETRY POLICY ---
// Transient failures (Gemini "OTHER", network timeouts, Pexels 429) must not
// require a human click. Backoff: 5 min → 20 min → 1 h → 4 h, then give up.
const MAX_AUTO_RETRIES = 4;
const RETRY_BACKOFF_MS = [5 * 60 * 1000, 20 * 60 * 1000, 60 * 60 * 1000, 4 * 60 * 60 * 1000];

// Teto para reagendamentos por cota (que não gastam tentativa): evita mascarar
// cota permanentemente insuficiente como retry infinito silencioso.
const MAX_QUOTA_SKIPS = 12;
const QUOTA_SKIP_WINDOW_MS = 48 * 60 * 60 * 1000;


function retryBackoffMs(retryCount) {
  return RETRY_BACKOFF_MS[Math.min(retryCount, RETRY_BACKOFF_MS.length - 1)];
}

// A video is retryable when:
//   • está em STANDBY, com tentativas restantes e backoff vencido; ou
//   • está em SCHEDULED por falta de canal do YouTube (upload pendente) —
//     nesse caso é retomado sem gastar tentativa, assim que o token voltar.
const PENDING_UPLOAD_MARK = 'Upload pendente';
// > TTL do lock (90 min): ninguém mais está trabalhando nesse vídeo.
const ORPHAN_AFTER_MS = 100 * 60 * 1000;

function findRetryableVideo(data, now = Date.now(), youtubeReady = false) {
  const videos = Array.isArray(data?.videos) ? data.videos : [];

  if (youtubeReady) {
    const pendingUpload = videos.find(
      (v) => v?.status === 'SCHEDULED' && String(v.lastError || '').startsWith(PENDING_UPLOAD_MARK)
    );
    if (pendingUpload) return pendingUpload;
  }

  // Órfãos: o job anterior morreu (timeout/OOM) sem passar pelo catch e o
  // vídeo ficou num estado intermediário. Retoma em vez de criar outro.
  const ORPHAN_STATES = ['DRAFT', 'SCRIPTING', 'AUDIO_GENERATED', 'VIDEO_GENERATED'];
  const orphan = videos.find((v) => {
    if (!ORPHAN_STATES.includes(v?.status)) return false;
    if (!String(v.id || '').startsWith('auto_')) return false;
    // Vídeo entregue a um agente local: quem publica é o workflow
    // agent-publish. Reenfileirar aqui criaria um segundo render.
    if (v.agentJobId) return false;
    const t = new Date(v.updatedAt || v.createdAt || 0).getTime();
    return now - t > ORPHAN_AFTER_MS;
  });
  if (orphan) return orphan;

  return videos.find((v) => {
    if (v?.status !== 'STANDBY') return false;
    if ((v.retryCount || 0) >= MAX_AUTO_RETRIES) return false;
    if (!v.nextRetryAt) return true; // legacy standby video — retry on next cycle
    return new Date(v.nextRetryAt).getTime() <= now;
  }) || null;
}


// --- AGENTES LOCAIS: VIDEO COMPLETO (OpenCode/Hermes) ---
// Fluxo pedido:
//   Gemini escreve o roteiro e a descricao SEO -> o agente escolhido monta
//   imagens + video + thumbnail -> o workflow agent-publish publica no YouTube.
// Se o agente nao estiver online, falhar ou estourar o prazo, este runner
// continua no pipeline Gemini/Pexels/ffmpeg (fallback), sem travar o projeto.
const AGENT_ONLINE_WINDOW_MS = 2 * 60 * 1000;
const AGENT_VIDEO_TIMEOUT_MS = Math.max(5 * 60_000, Number(process.env.AGENT_VIDEO_TIMEOUT_MS) || 45 * 60_000);
const AGENT_POLL_MS = 20_000;

const AGENT_FORMAT_SPECS = {
  'Landscape 16:9': { orientation: 'horizontal', resolution: '1920x1080', aspect_ratio: '16:9' },
  'Portrait 9:16 (Shorts)': { orientation: 'vertical', resolution: '1080x1920', aspect_ratio: '9:16' },
  'Square 1:1': { orientation: 'quadrado', resolution: '1080x1080', aspect_ratio: '1:1' },
};

function resolveAgentFormat(videoFormat, projectFormat) {
  const label = videoFormat || projectFormat || 'Landscape 16:9';
  return { label, ...(AGENT_FORMAT_SPECS[label] || AGENT_FORMAT_SPECS['Landscape 16:9']) };
}

async function agentKindIsOnline(kind, email) {
  if (!SCHEMA.agent_api_keys) return false;
  const since = new Date(Date.now() - AGENT_ONLINE_WINDOW_MS).toISOString();
  const { data, error } = await supabase
    .from('agent_api_keys')
    .select('id,last_used_at')
    .eq('user_email', normalizeEmail(email))
    .eq('kind', kind)
    .is('revoked_at', null)
    .gte('last_used_at', since)
    .limit(1);
  if (error) {
    log('⚠️', `Não consegui verificar agentes ${kind} online: ${error.message}`);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

async function readAgentJob(jobId) {
  if (!SCHEMA.agent_jobs || !jobId) return null;
  const { data, error } = await supabase
    .from('agent_jobs')
    .select('id,status,stage,result,error,preferred_kind')
    .eq('id', jobId)
    .maybeSingle();
  if (error) return null;
  return data || null;
}

function buildAgentVideoPayload(data, video, script, metadata, format) {
  const audio = resolveAudioProfile(data);
  const segments = Array.isArray(script?.segments) ? script.segments : [];
  return {
    source: 'darkstream-runner',
    requested_at: new Date().toISOString(),
    stage: 'full',
    project: {
      id: data.id,
      title: data.title,
      description: data.description || null,
      channel_theme: data.channelTheme,
      language: data.language || 'pt-BR',
      default_tone: audio.tone,
      default_voice: audio.voice,
      narration_speed: data.narrationSpeed || null,
      default_duration: data.defaultDuration || null,
      format: data.defaultFormat || null,
      max_media_duration_seconds: data.maxMediaDurationSeconds || null,
      visual_pacing: data.visualPacing || null,
      visual_source_mix: data.visualSourceMix || null,
      generation_priority: data.generationPriority || null,
      hermes_model: data.hermesModel || null,
      hermes_skill: data.hermesSkill || null,
      audio_style: data.audioStyle || null,
      resolved_audio: audio,
      auto_generate_shorts: data.autoGenerateShorts ?? null,
    },
    video: {
      id: video.id,
      title: video.title,
      target_duration: video.targetDuration,
      format: video.format || null,
      specific_context: video.specificContext || null,
      thumbnail_url: video.thumbnailUrl || null,
      video_metadata: metadata || null,
    },
    format,
    script,
    script_text: segments.map((s) => s.narratorText).join('\n\n'),
    instructions: {
      goal: `Gerar o vídeo completo (voz, imagens e montagem) em ${format.resolution} (${format.aspect_ratio}, ${format.orientation}) e a thumbnail 1280x720 com o título/hook do vídeo.`,
      output_file: 'video.mp4',
      mime_type: 'video/mp4',
      thumbnail_file: 'thumbnail.jpg',
      thumbnail_size: '1280x720',
      output: 'Envie video.mp4 (video/mp4) e thumbnail.jpg (image/jpeg) pelo agent_upload_url e complete o job com agent_complete. Não publique no YouTube: o agent-publish faz isso.',
      keep_platform_pipeline: true,
    },
  };
}

async function enqueueAgentVideo(data, video, script, metadata, kind, userEmail) {
  if (!SCHEMA.agent_jobs) return null;
  const format = resolveAgentFormat(video.format, data.defaultFormat);
  const payload = buildAgentVideoPayload(data, video, script, metadata, format);
  const { data: row, error } = await supabase
    .from('agent_jobs')
    .insert({
      user_email: normalizeEmail(userEmail),
      project_id: data.id,
      video_id: video.id,
      stage: 'full',
      preferred_kind: kind,
      payload,
      max_attempts: 1,
    })
    .select('id,status')
    .single();
  if (error) {
    log('⚠️', `Não consegui enfileirar o vídeo para ${kind}: ${error.message}`);
    return null;
  }
  return row;
}

async function waitAgentVideoJob(jobId, projectId, timeoutMs = AGENT_VIDEO_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastLockRenew = Date.now();
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, AGENT_POLL_MS));
    if (Date.now() - lastLockRenew > 5 * 60_000) {
      await renewLock(projectId);
      lastLockRenew = Date.now();
    }
    const job = await readAgentJob(jobId);
    if (!job) return { status: 'missing' };
    if (job.status === 'succeeded' || job.status === 'failed' || job.status === 'canceled') return job;
  }
  return { status: 'timeout' };
}

/**
 * Tenta entregar o video ao agente escolhido. Retorna `handled: true` quando o
 * agent-publish vai publicar (nada mais a fazer aqui) e `handled: false` quando
 * o pipeline da nuvem deve continuar.
 */
async function delegateVideoToAgent({ data, videoId, script, metadata, provider, userEmail, resumeVideo }) {
  const video = (data.videos || []).find((v) => v.id === videoId);
  if (!video) return { handled: false };

  // Ja existe job deste video: nao reenfileira (evita render duplicado).
  if (resumeVideo?.agentJobId) {
    const existing = await readAgentJob(resumeVideo.agentJobId);
    if (existing && ['queued', 'claimed', 'running', 'succeeded'].includes(existing.status)) {
      log('🤖', `Vídeo já está com o agente ${resumeVideo.agentKind || provider} (job ${existing.id.slice(0, 8)}, ${existing.status}). Publicação fica com o agent-publish.`);
      return { handled: true };
    }
    if (existing && (existing.status === 'failed' || existing.status === 'canceled')) {
      log('🤖', `Job anterior do agente ${existing.status}; tentando novamente ou caindo no padrão.`);
    }
  }

  if (!SCHEMA.agent_jobs || !SCHEMA.agent_api_keys) {
    log('⚠️', 'Fila de agentes não instalada no Supabase — seguindo no pipeline padrão.');
    return { handled: false };
  }

  if (!(await agentKindIsOnline(provider, userEmail))) {
    log('🤖', `Nenhum agente ${provider} online nos últimos 2 min — seguindo no Gemini/Pexels/ffmpeg (fallback).`);
    return { handled: false };
  }

  // Descricao SEO do Gemini antes de entregar: o agent-publish publica com
  // video.videoMetadata, entao ela ja precisa existir.
  let seo = metadata || null;
  if (!seo || !(seo.youtubeDescription || seo.description)) {
    try {
      seo = await stepMetadata(video.title || data.channelTheme, script, data);
    } catch (err) {
      log('⚠️', `Descrição SEO falhou (${err.message}); o agente publica com o texto do roteiro.`);
    }
  }
  const normalized = seo ? {
    youtubeTitle: seo.youtubeTitle || seo.title || video.title,
    youtubeDescription: seo.youtubeDescription || seo.description || '',
    tags: seo.tags || [],
    categoryId: seo.categoryId || '22',
    visibility: seo.visibility || 'public',
  } : null;

  const job = await enqueueAgentVideo(data, video, script, normalized, provider, userEmail);
  if (!job) return { handled: false, metadata: seo };

  await updateRunnerVideo(data.id, data, videoId, {
    agentJobId: job.id,
    agentKind: provider,
    videoMetadata: normalized || undefined,
    title: normalized?.youtubeTitle || video.title,
    status: 'SCRIPTING',
    lastError: undefined,
    standbyInfo: undefined,
  }, 'Vídeo enviado ao agente local');

  await safeInsertAutopilotLog({
    project_id: data.id,
    status: 'running',
    message: `Vídeo enviado para o agente ${provider} (job ${job.id.slice(0, 8)}). O agente monta imagens, vídeo e thumbnail; a publicação fica com o agent-publish.`,
    step: 'render',
    video_title: normalized?.youtubeTitle || video.title,
    runner: 'github-actions',
  });
  log('🤖', `Aguardando ${provider} renderizar o vídeo (job ${job.id.slice(0, 8)})...`);

  const finished = await waitAgentVideoJob(job.id, data.id);
  if (finished?.status === 'succeeded') {
    // O agent-publish roda a cada 10 min e pode ter publicado enquanto
    // esperávamos. Nesse caso não regravar o vídeo por cima do PUBLISHED.
    const { data: freshRow } = await supabase.from('projects').select('data').eq('id', data.id).maybeSingle();
    const freshVideo = (freshRow?.data?.videos || []).find((v) => v.id === videoId);
    if (freshVideo?.status === 'PUBLISHED' || freshVideo?.youtubeUrl) {
      log('✅', 'O agent-publish já publicou este vídeo no YouTube.');
      return { handled: true, metadata: seo };
    }
    await updateRunnerVideo(data.id, data, videoId, {
      status: 'VIDEO_GENERATED',
      agentJobId: job.id,
      agentKind: provider,
      videoMetadata: normalized || undefined,
      lastError: undefined,
      standbyInfo: undefined,
    }, 'Vídeo renderizado pelo agente');
    log('✅', `Vídeo pronto pelo agente ${provider}. A publicação no YouTube será feita pelo agent-publish.`);
    await safeInsertAutopilotLog({
      project_id: data.id,
      status: 'success',
      message: `Agente ${provider} entregou o vídeo. A descrição SEO e a publicação no YouTube são feitas pelo agent-publish.`,
      step: 'render',
      video_title: normalized?.youtubeTitle || video.title,
      runner: 'github-actions',
    });
    return { handled: true, metadata: seo };
  }

  // Falhou/estourou: cancela o job e libera o pipeline da nuvem.
  if (finished && ['queued', 'claimed', 'running'].includes(finished.status)) {
    await supabase
      .from('agent_jobs')
      .update({ status: 'canceled', error: 'Runner seguiu no fallback da nuvem', finished_at: new Date().toISOString() })
      .eq('id', job.id)
      .in('status', ['queued', 'claimed', 'running']);
  }
  log('⚠️', `Agente ${provider} não concluiu (${finished?.status || 'timeout'}); seguindo no pipeline padrão.`);
  await updateRunnerVideo(data.id, data, videoId, {
    agentJobId: undefined,
    agentKind: undefined,
    status: 'SCRIPTING',
    lastError: `Agente ${provider} não concluiu; renderizado na nuvem.`,
  }, 'Fallback para a nuvem');
  return { handled: false, metadata: seo };
}

// --- THUMBNAIL PELO AGENTE LOCAL (OpenCode/Hermes) ---
// O vídeo pode ser renderizado na nuvem (Gemini/Pexels/ffmpeg) e ainda assim a
// capa ser feita pelo agente local. Tentamos opencode e depois hermes; se
// nenhum estiver online (ou não entregar em alguns minutos), o pipeline segue
// com o corte do vídeo + texto (sem gastar cota de imagem do Gemini).
const AGENT_THUMB_TIMEOUT_MS = Math.max(90_000, Number(process.env.AGENT_THUMB_TIMEOUT_MS) || 4 * 60_000);

function buildAgentThumbnailPayload(data, videoId, videoTitle, script) {
  const video = (data.videos || []).find((v) => v.id === videoId) || {};
  return {
    source: 'darkstream-runner',
    requested_at: new Date().toISOString(),
    stage: 'thumbnail',
    project: {
      id: data.id,
      title: data.title,
      description: data.description || null,
      channel_theme: data.channelTheme,
      language: data.language || 'pt-BR',
      default_tone: data.defaultTone || null,
      format: data.defaultFormat || null,
      generation_priority: data.generationPriority || null,
      hermes_model: data.hermesModel || null,
      hermes_skill: data.hermesSkill || null,
    },
    video: {
      id: videoId,
      title: videoTitle,
      format: video.format || null,
      specific_context: video.specificContext || null,
    },
    script,
    instructions: {
      goal: `Gerar a thumbnail (capa) 1280x720, 16:9, do vídeo "${videoTitle}". Use texto curto e legível (gancho + linha de apoio), alto contraste e estilo clickbait do canal.`,
      output_file: 'thumbnail.jpg',
      mime_type: 'image/jpeg',
      thumbnail_size: '1280x720',
      output: 'Envie thumbnail.jpg (image/jpeg) pelo agent_upload_url e complete o job com agent_complete.',
      keep_platform_pipeline: true,
    },
  };
}

async function enqueueAgentThumbnail(data, videoId, videoTitle, script, kind, userEmail) {
  if (!SCHEMA.agent_jobs) return null;
  const payload = buildAgentThumbnailPayload(data, videoId, videoTitle, script);
  const { data: row, error } = await supabase
    .from('agent_jobs')
    .insert({
      user_email: normalizeEmail(userEmail),
      project_id: data.id,
      video_id: videoId,
      stage: 'thumbnail',
      preferred_kind: kind,
      payload,
      max_attempts: 1,
    })
    .select('id,status')
    .single();
  if (error) {
    log('⚠️', `Não consegui enfileirar a thumbnail para ${kind}: ${error.message}`);
    return null;
  }
  return row;
}

/**
 * Pede a thumbnail ao agente local. Devolve { thumbnailBase64, provider } ou
 * null quando nenhum agente está online/entregou — aí o chamador usa o corte
 * do vídeo. Nunca lança: a thumbnail não pode travar a publicação.
 */
async function delegateThumbnailToAgent({ data, videoId, videoTitle, script, userEmail }) {
  if (!SCHEMA.agent_jobs || !SCHEMA.agent_api_keys) return null;

  const preferred = resolveGenerationProvider(data.generationPriority, 'thumbnail');
  const providers = preferred !== 'auto' && preferred
    ? [preferred, ...['opencode', 'hermes'].filter((p) => p !== preferred)]
    : ['opencode', 'hermes'];

  for (const provider of providers) {
    if (!(await agentKindIsOnline(provider, userEmail))) {
      log('🤖', `Agente ${provider} offline para a thumbnail.`);
      continue;
    }

    const job = await enqueueAgentThumbnail(data, videoId, videoTitle, script, provider, userEmail);
    if (!job) continue;

    log('🤖', `Thumbnail enviada para o agente ${provider} (job ${job.id.slice(0, 8)})...`);
    const finished = await waitAgentVideoJob(job.id, data.id, AGENT_THUMB_TIMEOUT_MS);

    if (finished?.status === 'succeeded') {
      const path = String(
        finished.result?.thumbnail_path || finished.result?.asset_path || finished.result?.video_path || '',
      );
      if (path) {
        const { data: blob, error: dlErr } = await supabase.storage.from('agent-renders').download(path);
        if (!dlErr && blob) {
          const base64 = await normalizeThumbnailImage(Buffer.from(await blob.arrayBuffer()).toString('base64'));
          log('✅', `Thumbnail gerada pelo agente ${provider}.`);
          return { thumbnailBase64: base64, provider };
        }
        log('⚠️', `Thumbnail do agente ${provider} não pôde ser baixada (${dlErr?.message || 'arquivo vazio'}).`);
      }
    } else {
      if (finished && ['queued', 'claimed', 'running'].includes(finished.status)) {
        await supabase
          .from('agent_jobs')
          .update({ status: 'canceled', error: 'Runner seguiu para a thumbnail padrão', finished_at: new Date().toISOString() })
          .eq('id', job.id)
          .in('status', ['queued', 'claimed', 'running']);
      }
      log('⚠️', `Agente ${provider} não entregou a thumbnail (${finished?.status || 'timeout'}).`);
    }
  }

  return null;
}

// --- YOUTUBE TOKEN HEALTH ---
// Checked BEFORE generating anything, so we never burn 10 minutes of compute
// only to discover the channel is disconnected.
async function checkYoutubeTokenHealth(projectId, userEmail) {
  if (!SCHEMA.project_auth || !projectId || !userEmail) {
    return { ok: false, reason: 'missing', message: 'Tabela project_auth indisponível.' };
  }
  if (!YOUTUBE_CLIENT_ID || !YOUTUBE_CLIENT_SECRET) {
    return { ok: false, reason: 'missing', message: 'GOOGLE_CLIENT_ID/YOUTUBE_CLIENT_SECRET não configurados nos secrets.' };
  }

  const { data: authRows } = await supabase
    .from('project_auth')
    .select('youtube_refresh_token, youtube_access_token, token_expires_at')
    .eq('project_id', projectId)
    .eq('user_email', userEmail)
    .order('updated_at', { ascending: false })
    .limit(1);
  const authRow = authRows?.[0] || null;


  const persist = async (status, message) => {
    try {
      await supabase.from('project_auth').update({
        token_status: status,
        token_checked_at: new Date().toISOString(),
        token_error: message || null,
      }).eq('project_id', projectId).eq('user_email', userEmail);
    } catch { /* coluna pode não existir em bancos antigos */ }
  };

  if (!authRow?.youtube_refresh_token) {
    await persist('missing', 'Canal do YouTube não conectado neste projeto.');
    return { ok: false, reason: 'missing', message: 'Canal do YouTube não conectado neste projeto.' };
  }

  // A cached access token with >5 min of life proves the credential chain works.
  if (authRow.youtube_access_token && authRow.token_expires_at) {
    const msLeft = new Date(authRow.token_expires_at).getTime() - Date.now();
    if (msLeft > 5 * 60 * 1000) {
      await persist('ok', null);
      return { ok: true, reason: 'cached', accessToken: authRow.youtube_access_token };
    }
  }

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: YOUTUBE_CLIENT_ID,
        client_secret: YOUTUBE_CLIENT_SECRET,
        refresh_token: authRow.youtube_refresh_token,
        grant_type: 'refresh_token',
      }),
    });
    const tokens = await res.json();
    if (!tokens.access_token) {
      const revoked = tokens.error === 'invalid_grant';
      const message = revoked
        ? 'Refresh token revogado pelo Google. Reconecte o canal no app (e publique o app OAuth no Google Cloud).'
        : 'Falha ao validar a autorização do YouTube.';
      await persist(revoked ? 'revoked' : 'unknown', message);
      return { ok: false, reason: revoked ? 'revoked' : 'unknown', message };
    }
    const expiresAt = new Date(Date.now() + (tokens.expires_in || 3600) * 1000).toISOString();
    await supabase.from('project_auth').update({
      youtube_access_token: tokens.access_token,
      token_expires_at: expiresAt,
      updated_at: new Date().toISOString(),
    }).eq('project_id', projectId).eq('user_email', userEmail);
    await persist('ok', null);
    return { ok: true, reason: 'refreshed', accessToken: tokens.access_token };
  } catch (e) {
    await persist('unknown', e.message);
    return { ok: false, reason: 'unknown', message: `Erro de rede ao validar token: ${e.message}` };
  }
}

/**
 * Checks whether we already KNOW (from a persisted event, possibly written
 * by a PREVIOUS, separate process) that this user's Gemini key was rate
 * limited very recently. The in-memory `keyCooldowns` map only lives for the
 * duration of a single process — each GitHub Actions run starts a fresh
 * Node process, so without this check a run has no memory of a 429 that
 * happened 2 minutes ago in the *previous* run, and burns another request
 * just to rediscover the same rate limit. This is the cross-run memory.
 */
async function recentQuotaExhaustion(userEmail) {
  if (!SCHEMA.automation_quota_events || !userEmail) return null;
  try {
    const { data, error } = await supabase
      .from('automation_quota_events')
      .select('created_at, reason, cooldown_ms')
      .eq('user_email', userEmail)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error || !data?.length) return null;

    const last = data[0];
    const elapsedMs = Date.now() - new Date(last.created_at).getTime();
    // Respects the cooldown computed for that event, capped to a sane range:
    // long enough to actually avoid re-hammering a per-minute limit, short
    // enough that a transient blip doesn't stall the project for hours.
    const windowMs = Math.min(Math.max(last.cooldown_ms || 65_000, 60_000), 30 * 60 * 1000);
    return elapsedMs < windowMs ? { ...last, remainingMs: windowMs - elapsedMs } : null;
  } catch {
    return null;
  }
}

async function processProject(projectRow) {
  const projectId = projectRow.id;
  const data = projectRow.data || {};
  const startTime = Date.now();
  let videoTitle = data.channelTheme || projectId;

  // Base do merge = linha como foi lida AGORA (antes de qualquer alteração deste processamento).
  const persistState = createPersistState(projectRow.data);
  persistStates.set(projectId, persistState);

  // Gestão de conhecimento: restaura o vínculo ideia → vídeo das ideias usadas por vídeos
  // antigos da automação (casamento exato pelo contexto; só quando é inequívoco).
  const backfill = backfillIdeaVideoLinks(data.ideas, data.videos);
  if (backfill.linked > 0) {
    data.ideas = backfill.ideas;
    log('🔗', `Vínculos ideia → vídeo restaurados em ${backfill.linked} ideia(s) usada(s) antes desta versão.`);
  }

  // Acquire distributed lock — prevents browser scheduler from running
  // the same project at the same time as this GitHub Actions runner.
  const { acquired: lockAcquired } = await acquireLock(projectId, 90);

  if (!lockAcquired) {
    log('⏭️', `Lock não adquirido para "${data.channelTheme}" — já rodando em outro lugar`);
    await safeInsertAutopilotLog({
      project_id: projectId,
      status: 'retrying',
      message: 'Lock não obtido: outro runner está processando este projeto',
      step: 'idea',
      runner: 'github-actions',
    });
    return false;
  }

  // Load per-user API keys (Gemini/Pexels) — owner of this project
  CURRENT_USER_EMAIL = normalizeEmail(projectRow.user_email);
  await loadUserKeys(projectRow.user_email);
  if (!GEMINI_API_KEY) {
    log('❌', `Nenhuma chave Gemini disponível para ${CURRENT_USER_EMAIL}. Nuvem: 0 chaves. Secret GEMINI_API_KEY do GitHub: NÃO configurado. SOLUÇÃO DEFINITIVA: GitHub → Settings → Secrets and variables → Actions → New repository secret → GEMINI_API_KEY (e PEXELS_API_KEY). Pulando.`);
    if (!data.scheduleSettings) data.scheduleSettings = {};
    if (data.scheduleSettings.autoGenerate) {
      // Retry curto: não perder o dia inteiro por um problema de leitura de chave.
      data.scheduleSettings.nextScheduledRun = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      await persistProjectData(projectId, data, 'Retry em 30 min — chave Gemini indisponível');
    }
    await safeInsertAutopilotLog({
      project_id: projectId,
      status: 'error',
      message: 'Chave Gemini indisponível. Verifique Configurações (user_settings) — se o log acima mostrar "Falha ao ler user_settings", rode supabase/bootstrap.sql.',
      step: 'idea',
      runner: 'github-actions',
    });
    await releaseLock(projectId);
    return false;
  }

  // Claim do slot: avança o agendamento ANTES de gerar. Se o job morrer no
  // meio, o próximo tick não cria um vídeo novo — retoma o órfão.
  if (!PROJECT_ID && data.scheduleSettings?.autoGenerate) {
    data.scheduleSettings.nextScheduledRun = calculateNextRunIso(data.scheduleSettings);
    await persistProjectData(projectId, data, 'Slot do agendamento reservado');
  }

  // Cross-run circuit breaker (see recentQuotaExhaustion) — a persisted
  // 429/quota event from moments ago (even from a *previous*, already-
  // finished process) means this key almost certainly still has no
  // headroom; skip this project now rather than pay for rediscovering that.
  const recentExhaustion = await recentQuotaExhaustion(CURRENT_USER_EMAIL);
  if (recentExhaustion) {
    const secondsAgo = Math.round((Date.now() - new Date(recentExhaustion.created_at).getTime()) / 1000);
    const waitMin = Math.ceil(recentExhaustion.remainingMs / 60_000);
    log('🧊', `Pulando "${data.channelTheme}" — cota Gemini reportada esgotada há ${secondsAgo}s (${recentExhaustion.reason}). Evitando bater na mesma chave de novo; próxima janela em ~${waitMin} min.`);
    await safeInsertAutopilotLog({
      project_id: projectId,
      status: 'retrying',
      message: `Pulado nesta execução: cota Gemini esgotada recentemente (${recentExhaustion.reason}) — evitando nova tentativa imediata`,
      step: 'idea',
      runner: 'github-actions',
    });
    await releaseLock(projectId);
    return false;
  }


  data.id = projectId;

  // Proactive YouTube check — decides upfront whether this run can publish and
  // whether a video parked as "upload pendente" can now be finished.
  const tokenHealth = await checkYoutubeTokenHealth(projectId, projectRow.user_email);
  if (!tokenHealth.ok) {
    log('⚠️', `YouTube indisponível (${tokenHealth.reason}): ${tokenHealth.message} — o vídeo será gerado e ficará agendado.`);
    await safeInsertAutopilotLog({
      project_id: projectId,
      status: 'retrying',
      message: `YouTube não conectado (${tokenHealth.reason}): o vídeo será gerado e publicado automaticamente após a reconexão. ${tokenHealth.message}`,
      step: 'upload',
      runner: 'github-actions',
    });
  }

  // Resume mode: a previous run failed (backoff elapsed) or a finished video is
  // waiting for the channel to come back.
  const resumeVideo = findRetryableVideo(data, Date.now(), tokenHealth.ok)
    // Execução forçada (workflow_dispatch com project_id): retoma o vídeo em
    // STANDBY mesmo antes do backoff, em vez de criar um segundo vídeo. Era o
    // que causava duplicata quando o usuário clicava em "Forçar execução".
    || (PROJECT_ID
      ? (data.videos || []).find((v) => v?.status === 'STANDBY'
          && (v.standbyInfo?.failedStep || v.lastError))
      : null);
  const isResume = !!resumeVideo;
  let videoId = resumeVideo?.id || null;
  let ideaId = resumeVideo?.ideaId || null;
  if (videoId) persistState.ownedVideoIds.add(videoId);
  if (ideaId) persistState.ownedIdeaIds.add(ideaId);

  log('🚀', isResume
    ? `Retomando "${resumeVideo.title}" (tentativa ${(resumeVideo.retryCount || 0) + 1}/${MAX_AUTO_RETRIES})`
    : `Processing project: "${data.channelTheme}" (${projectId})`);

  await safeInsertAutopilotLog({
    project_id: projectId,
    status: 'running',
    message: isResume
      ? `Retomando do passo "${resumeVideo.standbyInfo?.failedStep || 'upload'}" (tentativa ${(resumeVideo.retryCount || 0) + 1}/${MAX_AUTO_RETRIES})`
      : 'Runner headless iniciou o pipeline',
    step: resumeVideo?.standbyInfo?.failedStep || 'idea',
    video_title: isResume ? resumeVideo.title : undefined,
    runner: 'github-actions',
  });


  let currentStep = 'idea';
  try {
    let idea;

    if (isResume) {
      // Reuse the existing draft instead of consuming a new brainstorm idea.
      currentStep = 'idea';
      idea = {
        topic: resumeVideo.title,
        context: resumeVideo.specificContext || '',
        specificContext: resumeVideo.specificContext || '',
      };
      videoTitle = resumeVideo.title;
      await updateRunnerVideo(projectId, data, videoId, {
        status: 'DRAFT',
        standbyInfo: undefined,
      }, 'Retry started');
    } else {
      // Step 1: Idea
      currentStep = 'idea';
      await safeInsertAutopilotLog({ project_id: projectId, status: 'running', message: 'Buscando/criando ideia no Brainstorm', step: currentStep, runner: 'github-actions' });
      idea = await stepIdea(data);

      // Ideias que este runner criou/consumiu: a versão dele prevalece no merge.
      ideaId = idea.ideaId || null;
      if (ideaId) persistState.ownedIdeaIds.add(ideaId);
      (idea.newIdeaIds || []).forEach((id) => persistState.ownedIdeaIds.add(id));

      // Update ideas in Supabase
      if (idea.updatedIdeas) {
        data.ideas = idea.updatedIdeas;
        await persistProjectData(projectId, data, 'Brainstorm saved');
      }

      videoTitle = idea.topic;
      videoId = `auto_${Date.now()}`;
      persistState.ownedVideoIds.add(videoId);
      if (!data.videos) data.videos = [];
      data.videos.unshift({
        id: videoId,
        projectId,
        ideaId: ideaId || undefined, // vínculo vídeo → ideia do Brainstorm
        title: idea.topic,
        status: 'DRAFT',
        targetDuration: data.defaultDuration || 'Standard (5-8 min)',
        format: data.defaultFormat || 'Landscape 16:9',
        specificContext: idea.specificContext || idea.context || '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await persistProjectData(projectId, data, 'Draft video saved');
    }

    // Step 2: Script — reused on resume (already persisted, no need to pay again)
    currentStep = 'script';
    let script = isResume && resumeVideo.script?.segments?.length ? resumeVideo.script : null;
    if (script) {
      log('♻️', 'Roteiro reaproveitado do vídeo em standby');
    } else {
      await safeInsertAutopilotLog({ project_id: projectId, status: 'running', message: 'Gerando roteiro', step: currentStep, video_title: videoTitle, runner: 'github-actions' });
      script = await stepScript(idea.topic, data, idea.specificContext || idea.context || '');
    }
    // O roteiro precisa caber no alvo ANTES de narrar (senão a narração passa do vídeo e seria cortada).
    script = await enforceScriptBudget(script, idea.topic, data);
    await updateRunnerVideo(projectId, data, videoId, { script, status: 'SCRIPTING' }, 'Script saved');


    // Step 2.5: fluxo "OpenCode/Hermes monta o vídeo".
    // O Gemini já escreveu o roteiro; se o projeto escolheu um agente para o
    // vídeo, ele recebe imagens+montagem+thumbnail e devolve o MP4. A
    // descrição SEO é gerada aqui e o agent-publish publica no YouTube.
    let delegatedMetadata = null;
    const explicitVideoProvider = data.generationPriority?.video;
    let videoProvider = resolveGenerationProvider(data.generationPriority, 'video');
    if (videoProvider === 'auto' && explicitVideoProvider === undefined) {
      const imagesProvider = resolveGenerationProvider(data.generationPriority, 'images');
      if (imagesProvider !== 'auto') videoProvider = imagesProvider;
    }
    if (videoProvider !== 'auto') {
      currentStep = 'render';
      const delegated = await delegateVideoToAgent({
        data,
        videoId,
        script,
        metadata: resumeVideo?.videoMetadata || null,
        provider: videoProvider,
        userEmail: projectRow.user_email,
        resumeVideo,
      });
      if (delegated.handled) {
        log('🎉', 'Vídeo entregue ao fluxo do agente local. Encerrando este projeto por aqui (agent-publish assume).');
        return true;
      }
      delegatedMetadata = delegated.metadata || null;
    }

    // Step 3: Voice/Narration
    currentStep = 'voice';
    await safeInsertAutopilotLog({ project_id: projectId, status: 'running', message: 'Gerando narração', step: currentStep, video_title: videoTitle, runner: 'github-actions' });
    const voiceResult = await stepVoice(script, data);
    const audioBase64 = voiceResult.audioBase64;
    const audioMimeType = voiceResult.mimeType;
    const narrationSeconds = voiceResult.totalSeconds || 0;
    log('⏱️', `Narração real: ${Math.floor(narrationSeconds / 60)}m${String(Math.round(narrationSeconds % 60)).padStart(2, '0')}s (alvo: ${data.defaultDuration || 'Standard (5-8 min)'})`);
    await updateRunnerVideo(projectId, data, videoId, { audioUrl: '__runner_audio__', status: 'AUDIO_GENERATED' }, 'Voice state saved');

    // Step 4: Visuals — existing scenes from a resumed video are reused
    // per-slot by the shared engine wherever still valid (finer-grained
    // than before: a video that had 18/20 good scenes only redoes the 2
    // that failed, instead of all-or-nothing).
    currentStep = 'visuals';
    await safeInsertAutopilotLog({ project_id: projectId, status: 'running', message: 'Buscando/gerando visuais', step: currentStep, video_title: videoTitle, runner: 'github-actions' });
    const scenes = await stepVisuals(script, data, isResume ? resumeVideo?.visualScenes : undefined, voiceResult.segmentSeconds, voiceResult.segmentStarts);
    await updateRunnerVideo(projectId, data, videoId, { visualScenes: scenes, status: 'VIDEO_GENERATED' }, 'Visuals saved');

    // Step 5 (thumbnail) agora vem DEPOIS do render — a thumbnail é feita de um
    // corte do vídeo renderizado. Ver bloco pós-render.

    // Step 6: Metadata — reused on resume (ou já gerada antes de entregar ao agente)
    currentStep = 'metadata';
    let metadata;
    if (delegatedMetadata) {
      metadata = {
        ...delegatedMetadata,
        youtubeTitle: delegatedMetadata.youtubeTitle || delegatedMetadata.title || videoTitle,
        youtubeDescription: delegatedMetadata.youtubeDescription || delegatedMetadata.description || '',
        tags: delegatedMetadata.tags || [],
        categoryId: delegatedMetadata.categoryId || '22',
        visibility: delegatedMetadata.visibility || 'public',
      };
      log('♻️', 'Metadados SEO reaproveitados (gerados antes da renderização)');
    } else if (isResume && resumeVideo.videoMetadata?.youtubeTitle) {
      metadata = { ...resumeVideo.videoMetadata, title: resumeVideo.videoMetadata.youtubeTitle };
      log('♻️', 'Metadados reaproveitados do vídeo em standby');
    } else {
      await safeInsertAutopilotLog({ project_id: projectId, status: 'running', message: 'Gerando título, descrição e tags', step: currentStep, video_title: videoTitle, runner: 'github-actions' });
      metadata = await stepMetadata(idea.topic, script, data);
    }
    videoTitle = metadata.youtubeTitle || metadata.title || idea.topic;
    await updateRunnerVideo(projectId, data, videoId, { title: videoTitle, videoMetadata: {
      youtubeTitle: metadata.youtubeTitle || metadata.title || idea.topic,
      youtubeDescription: metadata.youtubeDescription || metadata.description || '',
      tags: metadata.tags || [],
      categoryId: metadata.categoryId || '22',
      visibility: metadata.visibility || 'public',
    } }, 'Metadata saved');

    // Step 7: Render Video (now receives audio!)
    currentStep = 'render';
    await safeInsertAutopilotLog({ project_id: projectId, status: 'running', message: 'Renderizando vídeo no runner headless', step: currentStep, video_title: videoTitle, runner: 'github-actions' });
    const renderResult = await stepRenderVideo(scenes, script, audioBase64, null, data, audioMimeType, narrationSeconds, voiceResult);

    // Step 7.5: Thumbnail a partir de um CORTE do vídeo renderizado — sem
    // geração de imagem do Gemini (cota de imagem minúscula não trava mais).
    // Fallback: método antigo (imagem do Gemini) só se o corte falhar.
    currentStep = 'thumbnail';
    await safeInsertAutopilotLog({ project_id: projectId, status: 'running', message: 'Gerando thumbnail a partir do vídeo', step: currentStep, video_title: videoTitle, runner: 'github-actions' });
    let thumbnailBase64 = null;

    // 1º: agente local (OpenCode/Hermes) — quando online, é ele quem desenha a capa.
    try {
      const agentThumb = await delegateThumbnailToAgent({
        data,
        videoId,
        videoTitle,
        script,
        userEmail: projectRow.user_email,
      });
      if (agentThumb?.thumbnailBase64) {
        thumbnailBase64 = agentThumb.thumbnailBase64;
        log('🖼️', `Thumbnail gerada pelo agente ${agentThumb.provider}.`);
      }
    } catch (err) {
      log('⚠️', `Thumbnail pelo agente falhou (${err.message}) — seguindo para o corte do vídeo.`);
    }

    // 2º: corte do vídeo renderizado (sem cota de imagem).
    if (!thumbnailBase64) {
      try {
        const frameThumb = await withStepTimeout(
          buildThumbnailFromFrame(renderResult.videoPath, videoTitle, data, script, renderResult.tmpDir),
          90_000,
          'thumbnail_from_frame',
        );
        thumbnailBase64 = frameThumb.thumbnailBase64 || null;
        log('🖼️', `Thumbnail de corte do vídeo pronta: "${frameThumb.clickbaitText}"`);
      } catch (err) {
        log('⚠️', `Thumbnail de corte do vídeo falhou (${err.message}) — tentando o método antigo (imagem do Gemini)`);
        try {
          const thumbResult = await stepThumbnail(idea.topic, script, data);
          thumbnailBase64 = thumbResult?.thumbnailBase64 || null;
        } catch {
          log('⚠️', 'Thumbnail não gerada — o YouTube usará um quadro do vídeo');
        }
      }
    }
    if (thumbnailBase64) {
      await updateRunnerVideo(projectId, data, videoId, { thumbnailUrl: `data:image/jpeg;base64,${thumbnailBase64}` }, 'Thumbnail saved');
    } else {
      log('⚠️', 'Continuando sem thumbnail');
    }

    if (!data.scheduleSettings) data.scheduleSettings = {};
    data.scheduleSettings.nextScheduledRun = calculateNextRunIso(data.scheduleSettings);

    // Step 8: Upload — skipped (not failed!) when the channel is disconnected.
    // The video stays SCHEDULED and publishes automatically after reconnection.
    if (!tokenHealth.ok) {
      currentStep = 'upload';
      cleanupTmp(renderResult.tmpDir);
      data.ideas = linkIdeaToVideo(data.ideas, ideaId, { videoId, videoTitle });
      await updateRunnerVideo(projectId, data, videoId, {
        status: 'SCHEDULED',
        scheduledDate: new Date().toISOString(),
        retryCount: 0,
        nextRetryAt: undefined,
        standbyInfo: undefined,
        lastError: `Upload pendente: ${tokenHealth.message}`,
      }, 'Scheduled video saved (YouTube desconectado)');

      const waitDuration = Math.round((Date.now() - startTime) / 1000);
      await safeInsertAutopilotLog({
        project_id: projectId,
        status: 'success',
        message: `Vídeo pronto e agendado. Publicação automática assim que o canal for reconectado. (${tokenHealth.message})`,
        step: 'render',
        video_title: videoTitle,
        elapsed_ms: waitDuration * 1000,
        runner: 'github-actions',
      });
      log('🕒', `Vídeo pronto em ${waitDuration}s, aguardando reconexão do YouTube.`);
      await topUpBrainstorm(projectId, data, persistState);
      return true;
    }

    currentStep = 'upload';
    await safeInsertAutopilotLog({ project_id: projectId, status: 'running', message: 'Enviando vídeo para o YouTube', step: currentStep, video_title: videoTitle, runner: 'github-actions' });
    const uploadResult = await stepUploadYouTube(data, metadata, renderResult, thumbnailBase64, projectRow.user_email);

    // Gestão de conhecimento: a ideia usada passa a apontar para o vídeo publicado.
    data.ideas = linkIdeaToVideo(data.ideas, ideaId, { videoId, videoTitle, youtubeUrl: uploadResult?.videoUrl });
    await updateRunnerVideo(projectId, data, videoId, {
      status: 'PUBLISHED',
      youtubeUrl: uploadResult?.videoUrl || null,
      retryCount: 0,
      nextRetryAt: undefined,
      standbyInfo: undefined,
      lastError: undefined,
    }, 'Published video saved');

    // Log success
    const duration = Math.round((Date.now() - startTime) / 1000);
    await safeInsertAutopilotLog({
      project_id: projectId,
      status: 'success',
      message: `Publicado: ${uploadResult?.videoUrl || 'sem URL'}`,
      step: 'upload',
      video_title: videoTitle,
      elapsed_ms: duration * 1000,
      runner: 'github-actions',
    });

    // Repõe o estoque de ideias novas do Brainstorm (melhor esforço — o vídeo já está salvo).
    await topUpBrainstorm(projectId, data, persistState);

    log('🎉', `Project complete! Duration: ${duration}s. Next run: ${data.scheduleSettings.nextScheduledRun}`);
    return true;
  } catch (err) {
    const duration = Math.round((Date.now() - startTime) / 1000);
    log('❌', `Failed at step "${currentStep}": ${err.message}`);

    const standbyInfo = {
      failedStep: currentStep,
      errorMessage: err.message,
      failedAt: new Date().toISOString(),
    };
    data.standbyInfo = standbyInfo;
    if (data.scheduleSettings?.autoGenerate) {
      data.scheduleSettings.nextScheduledRun = calculateNextRunIso(data.scheduleSettings);
      if (!videoId && err.isQuotaExhausted) {
        // Cota esgotada ANTES de existir vídeo (etapa de ideia): não perde o dia — tenta de
        // novo quando a cota voltar (antes, uma ideia genérica em inglês mascarava isso).
        const waitMs = Math.min(Math.max(err.waitMs || 65_000, 5 * 60_000), 2 * 60 * 60 * 1000);
        data.scheduleSettings.nextScheduledRun = new Date(Date.now() + waitMs).toISOString();
      }
    }

    if (videoId) {
      // Falha exclusivamente por cota do Gemini NÃO gasta tentativa — o vídeo é
      // reagendado para quando a cota virar. Teto de segurança: no máximo
      // MAX_QUOTA_SKIPS reagendamentos ou QUOTA_SKIP_WINDOW_MS desde o 1º 429;
      // depois disso volta ao fluxo normal de falha (cota insuficiente de fato).
      const prevSkips = resumeVideo?.quotaSkips || 0;
      const firstQuotaAt = resumeVideo?.firstQuotaAt || new Date().toISOString();
      const withinWindow = Date.now() - new Date(firstQuotaAt).getTime() < QUOTA_SKIP_WINDOW_MS;
      const isQuotaStall = !!err.isQuotaExhausted && prevSkips < MAX_QUOTA_SKIPS && withinWindow;

      if (isQuotaStall) {
        const waitMs = Math.min(Math.max(err.waitMs || 65_000, 60_000), 6 * 60 * 60 * 1000);
        const nextRetryAt = new Date(Date.now() + waitMs).toISOString();
        await updateRunnerVideo(projectId, data, videoId, {
          status: 'STANDBY',
          standbyInfo,
          retryCount: resumeVideo?.retryCount || 0, // tentativa preservada
          quotaSkips: prevSkips + 1,
          firstQuotaAt,
          nextRetryAt,
          lastError: `Cota Gemini esgotada — retomando às ${new Date(nextRetryAt).toLocaleString('pt-BR')}`,
        }, 'Quota standby saved');

        await safeInsertAutopilotLog({
          project_id: projectId,
          status: 'retrying',
          message: `Cota do Gemini esgotada em "${currentStep}" (${err.reason || 'cota'}). Retomando às ${new Date(nextRetryAt).toLocaleString('pt-BR')} sem gastar tentativa (${prevSkips + 1}/${MAX_QUOTA_SKIPS}).`,
          step: currentStep,
          video_title: videoTitle,
          elapsed_ms: duration * 1000,
          runner: 'github-actions',
        });

        log('🧊', `Cota esgotada — retomada agendada para ${nextRetryAt} (skip ${prevSkips + 1}/${MAX_QUOTA_SKIPS})`);
        return false;
      }

      // Auto-retry with backoff instead of waiting for a human click.
      // Execução forçada = tentativas novas (o usuário agiu de propósito).
      const previousRetries = PROJECT_ID ? 0 : (resumeVideo?.retryCount || 0);
      const retryCount = previousRetries + 1;
      const exhausted = retryCount >= MAX_AUTO_RETRIES;
      const nextRetryAt = exhausted ? null : new Date(Date.now() + retryBackoffMs(previousRetries)).toISOString();
      const quotaCapped = !!err.isQuotaExhausted;

      await updateRunnerVideo(projectId, data, videoId, {
        status: 'STANDBY',
        standbyInfo,
        retryCount,
        nextRetryAt: nextRetryAt || undefined,
        quotaSkips: prevSkips,
        firstQuotaAt: resumeVideo?.firstQuotaAt,
        lastError: quotaCapped
          ? `Cota do Gemini insuficiente há mais de ${Math.round(QUOTA_SKIP_WINDOW_MS / 3600000)}h — aumente o limite ou adicione outra chave. ${err.message}`
          : err.message,
      }, 'Standby video saved');

      await safeInsertAutopilotLog({
        project_id: projectId,
        status: exhausted ? 'error' : 'retrying',
        message: quotaCapped
          ? `Cota do Gemini insuficiente de forma persistente (${prevSkips} reagendamentos em até ${Math.round(QUOTA_SKIP_WINDOW_MS / 3600000)}h). Adicione outra chave em Configurações ou aumente o limite no Google AI Studio.`
          : exhausted
            ? `Falhou ${retryCount}x em "${currentStep}" — aguardando ação manual. Último erro: ${err.message}`
            : `Falhou em "${currentStep}" (tentativa ${retryCount}/${MAX_AUTO_RETRIES}). Nova tentativa automática em ${new Date(nextRetryAt).toLocaleString('pt-BR')}. Erro: ${err.message}`,
        step: currentStep,
        video_title: videoTitle,
        elapsed_ms: duration * 1000,
        runner: 'github-actions',
      });

      log(exhausted ? '🛑' : '🔁', exhausted
        ? `Tentativas esgotadas para "${videoTitle}"`
        : `Retry agendado para ${nextRetryAt}`);
      return false;
    }


    await persistProjectData(projectId, data, 'Standby project saved');
    await safeInsertAutopilotLog({
      project_id: projectId,
      status: 'error',
      message: err.message,
      step: currentStep,
      video_title: videoTitle,
      elapsed_ms: duration * 1000,
      runner: 'github-actions',
    });

    return false;
  } finally {
    if (data.scheduleSettings?.autoGenerate && !data.scheduleSettings.nextScheduledRun) {
      data.scheduleSettings.nextScheduledRun = calculateNextRunIso(data.scheduleSettings);
      await persistProjectData(projectId, data, 'Next run saved');
    }
    // Always release the lock — even on crash — so the project isn't
    // permanently blocked from future runs.
    await releaseLock(projectId);
    persistStates.delete(projectId);
  }
}


// --- ENTRY POINT ---

async function main() {
  log('🤖', '=== Automation Runner Started ===');

  const ready = await preflight();
  await writeHeartbeat(ready ? 'ciclo iniciado' : 'ciclo iniciado com schema incompleto');
  if (!ready) {
    process.exit(1);
  }

  // Antes de tudo: aplica chaves que o app enviou desde a última execução.
  await consumeKeyDrops(await ensureRunnerKeypair());

  let query = supabase.from('projects').select('*');

  // If specific project ID provided, only process that one
  if (PROJECT_ID) {
    log('🎯', `Execução forçada para o projeto: ${PROJECT_ID} (ignora autoGenerate e nextRun)`);
    query = query.eq('id', PROJECT_ID);
  } else {
    log('🗓️', 'Nenhum project_id informado — rodando apenas projetos com Auto-Pilot ligado e agendamento vencido. Para forçar um projeto, informe project_id no workflow_dispatch.');
  }

  const { data: projects, error } = await query;

  if (error) {
    log('❌', `Failed to fetch projects: ${error.message}`);
    await writeHeartbeat(`erro ao buscar projetos: ${error.message}`);
    process.exit(1);
  }

  if (!projects?.length) {
    // "encontrados=0" ≠ "elegíveis=0": aqui a QUERY não achou nada.
    log('📭', PROJECT_ID
      ? `Nenhum projeto com id="${PROJECT_ID}" (0 encontrados). Confira o id exato em projects.id — não é problema de agendamento.`
      : 'Nenhum projeto na tabela projects (0 encontrados).');
    await writeHeartbeat(PROJECT_ID ? `id não encontrado: ${PROJECT_ID}` : 'nenhum projeto encontrado');
    process.exit(0);
  }


  // Filter eligible projects
  const now = new Date();
  const nowMs = now.getTime();

  log('🔍', `Verificando ${projects.length} projeto(s):`);
  for (const p of projects) {
    const d = p.data;
    const autoGen = d?.scheduleSettings?.autoGenerate;
    const nextRun = d?.scheduleSettings?.nextScheduledRun || 'nunca definido';
    log('   ', `"${d?.channelTheme || p.id}": autoGenerate=${autoGen}, nextRun=${nextRun}`);
  }

  const skippedOff = [];
  const eligible = projects.filter((p) => {
    const d = p.data;
    if (PROJECT_ID) return true;
    if (!d?.scheduleSettings?.autoGenerate) {
      skippedOff.push(d?.channelTheme || p.id);
      return false;
    }
    // A failed video whose backoff elapsed makes the project eligible right
    // away, independent of the normal publishing schedule.
    if (findRetryableVideo(d, nowMs, true)) return true;

    const nextRun = d.scheduleSettings?.nextScheduledRun
      ? new Date(d.scheduleSettings.nextScheduledRun)
      : new Date(0);
    return nextRun <= now;
  });

  if (skippedOff.length) {
    log('⏭️', `${skippedOff.length} projeto(s) com Auto-Pilot desligado: ${skippedOff.join(', ')}`);
  }

  log('📋', `${projects.length} projeto(s) encontrados (query OK), ${eligible.length} elegível(is) (após filtro de agendamento)`);
  if (projects.length > 0 && eligible.length === 0) {
    log('ℹ️', 'Encontrou projeto(s) mas nenhum elegível: é agendamento/Auto-Pilot, não a query. Rode o workflow com project_id para forçar.');
  }


  let successCount = 0;
  let errorCount = 0;

  for (const project of eligible) {
    const ok = await processProject(project);
    if (ok) successCount++;
    else errorCount++;
  }

  await writeHeartbeat(`ciclo concluído: ${successCount} ok, ${errorCount} falha(s), ${eligible.length} elegível(is)`);
  log('📊', `Chamadas ao Gemini nesta execução: ${geminiRequestCount}`);
  log('🏁', `=== Done! ✅ ${successCount} success, ❌ ${errorCount} errors ===`);
}

main().catch(async (err) => {
  log('💀', `Fatal error: ${err.message}`);
  await writeHeartbeat(`erro fatal: ${err.message}`);
  process.exit(1);
});
