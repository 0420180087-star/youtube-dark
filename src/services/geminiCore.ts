// Core Gemini infrastructure: API key management, rotation engine,
// sequential request queue, and session-based cancellation.
// Extracted from geminiService.ts (phase 5 refactor).
//
// All other gemini* modules import { executeGeminiRequest } from here.

import { GoogleGenAI, Type, Modality, HarmCategory, HarmBlockThreshold, ThinkingLevel } from "@google/genai";
import { ScriptData, GenerateScriptParams, VideoMetadata, ScriptSegment } from "../types";
import { decryptData } from "./securityService";
import { getTextModel, getTtsModel, isModelUnavailableError, extractModelNameFromError, markModelUnavailable, setKeyProvider } from "./geminiModelResolver";
import { buildIdeasPrompt } from "./ideaEngine";
import { getConversationalScriptGuidance, getNarrationDeliveryNotes, getScriptVisualGuidance, normalizeConceptCards } from "./videoCraft";

// =============================================
// HELPERS
// =============================================

export const delay = (ms: number) => new Promise(r => setTimeout(r, ms));

// =============================================
// KEY LOADER — Collects all API keys from storage + env
// =============================================

// Non-browser callers (the Node automation runner, where localStorage
// doesn't exist) call this once instead of relying on browser storage.
// Left null, behavior is 100% unchanged from before this existed.
let injectedGeminiKeys: string[] | null = null;
export function setInjectedGeminiKeys(keys: string[]): void {
  injectedGeminiKeys = keys.filter(Boolean);
}

let lastLoggedKeyCount = -1;
const loadAllKeys = async (): Promise<string[]> => {
    const raw: string[] = [...(injectedGeminiKeys || [])];

    if (!injectedGeminiKeys) {
    // 1. Identify user email for user-scoped keys
    let email = '';
    try {
        const enc = localStorage.getItem('ds_user_profile');
        if (enc) { email = JSON.parse(await decryptData(enc)).email || ''; }
    } catch {}

    // 2. Scan localStorage slots (user-scoped first, then generic)
    const slots = [
        ...(email ? [`ds_api_keys_list_${email}`, `ds_api_key_${email}`] : []),
        'ds_api_keys_list',
        'ds_api_key',
    ];

    for (const slot of slots) {
        const val = localStorage.getItem(slot);
        if (!val) continue;
        try {
            const dec = (await decryptData(val)).trim();
            if (dec.startsWith('[')) {
                const arr = JSON.parse(dec);
                if (Array.isArray(arr)) arr.forEach((k: any) => typeof k === 'string' && raw.push(k));
            } else {
                raw.push(dec);
            }
        } catch {}
    }

    // 3. Env vars
    try {
        const e1 = import.meta.env?.VITE_GEMINI_API_KEY;
        const e2 = import.meta.env?.VITE_API_KEY;
        if (e1 && typeof e1 === 'string') raw.push(e1);
        if (e2 && typeof e2 === 'string') raw.push(e2);
    } catch {}
    }

    // 4. Deduplicate & validate
    const valid = [...new Set(raw.map(k => k.trim()))]
        .filter(k => k.length > 20 && !['undefined', 'null', '[object Object]'].includes(k));

    // Só loga quando a quantidade muda — antes repetia a cada chamada e
    // poluía o log da automação.
    if (valid.length !== lastLoggedKeyCount) {
        lastLoggedKeyCount = valid.length;
        if (valid.length > 0) {
            console.log(`[DarkStream AI] 🔑 ${valid.length} chave(s) API carregada(s).`);
        } else {
            console.warn("[DarkStream AI] ⚠️ Nenhuma chave API encontrada.");
        }
    }
    return valid;
};

// Provedor de chaves para o resolvedor dinâmico de modelos (ListModels).
setKeyProvider(loadAllKeys);

// =============================================
// KEY ROTATION ENGINE — Simple, reliable, no over-engineering
// =============================================

/**
 * Each key tracks when it can be used again.
 * If a key hits a rate limit, we set a cooldown and move to the next.
 * If ALL keys are on cooldown, we wait for the shortest one.
 */
interface KeyCooldown {
    /** Timestamp when this key becomes available again */
    availableAt: number;
    /** Why it was put on cooldown */
    reason: string;
}

const keyCooldowns = new Map<string, KeyCooldown>();
let roundRobinIndex = 0;

/** Check if an error is a rate/quota limit */
export const isQuotaError = (err: any): boolean => {
    if (!err) return false;

    // 1. Check direct status fields
    const status = err.status || err.response?.status || err.error?.code || err.code;
    if (status === 429 || status === '429') return true;
    if (status === 503 || status === '503') return true;

    // 2. Check error.status string (e.g. "UNAVAILABLE", "RESOURCE_EXHAUSTED")
    const errStatus = (err.error?.status || '').toUpperCase();
    if (errStatus === 'RESOURCE_EXHAUSTED' || errStatus === 'TOO_MANY_REQUESTS' || errStatus === 'UNAVAILABLE') return true;

    // 3. Check message string — including when Google embeds JSON inside err.message
    const rawMsg = err.message || err.toString() || '';
    const msg = rawMsg.toLowerCase();

    // Try to parse embedded JSON in the message (Google sometimes wraps errors as JSON strings)
    try {
        const jsonMatch = rawMsg.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            const embeddedCode = parsed?.error?.code || parsed?.code;
            const embeddedStatus = (parsed?.error?.status || parsed?.status || '').toUpperCase();
            if (embeddedCode === 429 || embeddedCode === 503) return true;
            if (embeddedStatus === 'UNAVAILABLE' || embeddedStatus === 'RESOURCE_EXHAUSTED' || embeddedStatus === 'TOO_MANY_REQUESTS') return true;
        }
    } catch {
        // JSON parse failed — fall through to keyword check
    }

    const keywords = [
        'quota', 'rate_limit', 'rate limit', 'too many requests',
        'resource_exhausted', 'requests per', 'limit exceeded',
        'exceeded your current quota', '429', '503', 'unavailable',
        'high demand', 'overloaded', 'try again later',
    ];
    return keywords.some(kw => msg.includes(kw));
};

/** Determine cooldown duration for a quota error */
const getCooldownMs = (err: any): number => {
    const rawMsg = err?.message || '';
    const msg = rawMsg.toLowerCase();
    const status = err?.status || err?.response?.status || err?.error?.code || err?.code;

    // Check for explicit retry-after
    const retryAfter = err?.headers?.get?.('retry-after') || err?.response?.headers?.['retry-after'];
    if (retryAfter) { const s = parseInt(retryAfter, 10); if (!isNaN(s)) return s * 1000; }

    // Try to extract code from embedded JSON in message
    let embeddedCode: number | null = null;
    let embeddedStatus = '';
    try {
        const jsonMatch = rawMsg.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            embeddedCode = parsed?.error?.code || parsed?.code || null;
            embeddedStatus = (parsed?.error?.status || parsed?.status || '').toUpperCase();
        }
    } catch { /* ignore */ }

    // 503 UNAVAILABLE (server overloaded) → short cooldown 15s
    if (status === 503 || status === '503' || embeddedCode === 503 ||
        embeddedStatus === 'UNAVAILABLE' ||
        msg.includes('unavailable') || msg.includes('high demand') || msg.includes('try again later')) {
        return 15_000;
    }

    // Daily limit → 30 min cooldown
    if (msg.includes('per-day') || msg.includes('per_day') || msg.includes('rpd') || msg.includes('daily')) {
        return 30 * 60 * 1000;
    }
    // Per-minute → 65s cooldown
    return 65_000;
};

/** Check if a key is currently usable */
const isKeyReady = (key: string): boolean => {
    const cd = keyCooldowns.get(key);
    if (!cd) return true;
    if (Date.now() >= cd.availableAt) {
        keyCooldowns.delete(key);
        return true;
    }
    return false;
};

/** Put a key on cooldown */
const cooldownKey = (key: string, err: any) => {
    const ms = getCooldownMs(err);

    // Normalize reason: try to extract status from embedded JSON, else use raw message
    let reason = 'unknown';
    const rawMsg = err?.message || '';
    try {
        const jsonMatch = rawMsg.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            const embeddedStatus = parsed?.error?.status || parsed?.status || '';
            const embeddedCode = parsed?.error?.code || parsed?.code || '';
            if (embeddedStatus) reason = `${embeddedCode} ${embeddedStatus}`.trim().toLowerCase();
            else reason = rawMsg.substring(0, 100);
        } else {
            reason = rawMsg.substring(0, 100);
        }
    } catch {
        reason = rawMsg.substring(0, 100);
    }

    keyCooldowns.set(key, { availableAt: Date.now() + ms, reason });
    const masked = key.length > 8 ? `...${key.slice(-6)}` : '***';
    console.warn(`[DarkStream AI] ⏸️ Chave ${masked} em cooldown por ${Math.round(ms / 1000)}s — ${reason}`);
    // Persistência best-effort: o painel de Saúde precisa ver eventos de cota de
    // TODOS os runners (aba atual + GitHub Actions), não só o estado em memória.
    void recordQuotaEvent(masked, reason, ms);
};

/** Grava o evento de cota no Supabase (best-effort, nunca lança). */
const recordQuotaEvent = async (keyMasked: string, reason: string, cooldownMs: number) => {
    try {
        const { supabase } = await import('../lib/supabaseClient');
        if (!supabase) return;
        let email = '';
        try {
            const enc = localStorage.getItem('ds_user_profile');
            if (enc) email = (JSON.parse(await decryptData(enc)).email || '').trim().toLowerCase();
        } catch {}
        await supabase.from('automation_quota_events').insert({
            user_email: email || null,
            runner: 'browser',
            key_masked: keyMasked,
            reason,
            cooldown_ms: cooldownMs,
        });
    } catch {
        // Tabela ausente ou sem permissão — observabilidade não pode quebrar o pipeline.
    }
};


/** Public: clear all cooldowns */
export const clearExhaustedKeys = () => {
    keyCooldowns.clear();
    console.log("[DarkStream AI] ✅ Todos os cooldowns de chaves foram limpos.");
};

/** Public: get status summary for UI */
export const getKeysStatusSummary = async () => {
    const keys = await loadAllKeys();
    const details = keys.map(k => {
        const masked = k.length > 8 ? `...${k.slice(-6)}` : '***';
        const cd = keyCooldowns.get(k);
        if (!cd || Date.now() >= cd.availableAt) {
            return { masked, status: 'ready' as const };
        }
        return { masked, status: 'exhausted' as const, reason: cd.reason, remainingMs: cd.availableAt - Date.now() };
    });
    return {
        total: keys.length,
        ready: details.filter(d => d.status === 'ready').length,
        exhausted: details.filter(d => d.status === 'exhausted').length,
        details,
    };
};

export const getKeyStatus = (key: string) => {
    const cd = keyCooldowns.get(key.trim());
    if (!cd || Date.now() >= cd.availableAt) return { status: 'ready' as const };
    return { status: 'exhausted' as const, reason: cd.reason, remainingMs: cd.availableAt - Date.now() };
};

// =============================================
// REQUEST EXECUTOR — Sequential queue + key rotation
// =============================================
//
// CANCELLATION MODEL:
// Each caller can tag its operations with a `sessionId` string.
// Calling `cancelGeminiSession(sessionId)` immediately rejects all pending
// operations for that session that are still in the queue (not yet running).
// Operations that are already executing are not interrupted — they run to
// completion but their result is discarded (the promise is already rejected).
//
// Usage in components:
//   const SESSION = 'editor-audio-gen'; // unique per generation type
//   await executeGeminiRequest(op, SESSION);
//   // on unmount or cancel:
//   cancelGeminiSession(SESSION);

interface QueueEntry {
    op: (ai: GoogleGenAI) => Promise<any>;
    res: (v: any) => void;
    rej: (e: any) => void;
    sessionId?: string;
}

const CANCELLED_ERROR = new DOMException('Gemini request cancelled', 'AbortError');

let queueBusy = false;
const queue: QueueEntry[] = [];

/**
 * Cancels all pending (not yet executing) queue entries for a given sessionId.
 * Safe to call even if the session has no entries.
 */
export const cancelGeminiSession = (sessionId: string): void => {
    let removed = 0;
    for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].sessionId === sessionId) {
            queue[i].rej(CANCELLED_ERROR);
            queue.splice(i, 1);
            removed++;
        }
    }
    if (removed > 0) {
        console.debug(`[Gemini] Cancelled ${removed} queued request(s) for session "${sessionId}"`);
    }
};

const processQueue = async () => {
    if (queueBusy || queue.length === 0) return;
    queueBusy = true;

    while (queue.length > 0) {
        const { op, res, rej } = queue.shift()!;
        try {
            const result = await runWithRotation(op);
            res(result);
        } catch (e) {
            rej(e);
        }
        // Small gap between requests to be kind to rate limits
        await delay(500);
    }
    queueBusy = false;
};

/**
 * Public entry point: queues a Gemini operation for execution with automatic key rotation.
 * @param op      The operation to execute, receiving a configured GoogleGenAI instance.
 * @param sessionId Optional tag — use `cancelGeminiSession(sessionId)` to cancel all
 *                  pending ops with this tag when the caller unmounts or navigates away.
 */
export const executeGeminiRequest = <T>(
    op: (ai: GoogleGenAI) => Promise<T>,
    sessionId?: string,
): Promise<T> => {
    return new Promise((res, rej) => {
        queue.push({ op, res, rej, sessionId });
        processQueue();
    });
};

/** Máximo de rodadas (todas as chaves tentadas) antes de desistir. */
export const MAX_ROTATION_ROUNDS = 3;
/** Espera automática máxima entre rodadas; acima disso, desiste na hora. */
const MAX_AUTO_WAIT_MS = 70_000;

/**
 * Erro "todas as chaves sem cota". Tem `isQuotaExhausted`/`waitMs` para o
 * runner do GitHub reagendar o vídeo (sem gastar tentativa) em vez de travar.
 */
export class GeminiQuotaExhaustedError extends Error {
    isQuotaExhausted = true;
    waitMs: number;
    reason: string;
    constructor(keyCount: number, waitMs: number, reason: string) {
        super(`Cota Gemini esgotada em todas as ${keyCount} chave(s) — ${reason}. Tente de novo em ${Math.max(1, Math.ceil(waitMs / 60000))} min.`);
        this.name = 'GeminiQuotaExhaustedError';
        this.waitMs = waitMs;
        this.reason = reason;
    }
}

/**
 * Retry para modelo desligado: quando o Google remove um modelo (404 "no
 * longer available"/"not found"), descarta-o do cache e re-resolve o próximo
 * disponível, repetindo a operação até 2 vezes. Não trata a chave como ruim —
 * a chave está correta; é o NOME do modelo que venceu.
 */
const runOpWithModelFallback = async <T>(ai: GoogleGenAI, op: (ai: GoogleGenAI) => Promise<T>, depth = 0): Promise<T> => {
    try {
        return await op(ai);
    } catch (err: any) {
        if (!isModelUnavailableError(err) || depth >= 2) throw err;
        const failed = extractModelNameFromError(err);
        if (failed) markModelUnavailable(failed);
        console.warn(`[DarkStream AI] 🔁 Modelo ${failed || 'atual'} indisponível (desligado pelo Google). Re-resolvendo modelo e tentando de novo...`);
        return runOpWithModelFallback(ai, op, depth + 1);
    }
};

/**
 * Core rotation logic (sempre termina):
 * 1. Tenta cada chave pronta, em round-robin
 * 2. Erro de cota → cooldown na chave e passa para a próxima
 * 3. Nenhuma chave conseguiu → espera o menor cooldown (até 70s) e repete,
 *    no máximo MAX_ROTATION_ROUNDS rodadas
 * 4. Esgotou as rodadas ou cooldown longo → lança GeminiQuotaExhaustedError
 *
 * Antes havia um "forçar limpeza de cooldowns" que reiniciava o contador de
 * tentativas, criando um loop infinito sem espera quando a cota estava
 * realmente esgotada.
 */
const runWithRotation = async <T>(op: (ai: GoogleGenAI) => Promise<T>, round = 1): Promise<T> => {
    const allKeys = await loadAllKeys();
    if (allKeys.length === 0) {
        throw new Error("Nenhuma chave API encontrada. Vá em Configurações e adicione suas chaves do Google AI Studio.");
    }

    // Clean expired cooldowns
    for (const [k, cd] of keyCooldowns) { if (Date.now() >= cd.availableAt) keyCooldowns.delete(k); }

    // 503 (servidor sobrecarregado) não é cota: libera as chaves na hora.
    // Seguro porque o número de rodadas é limitado.
    if (keyCooldowns.size > 0 && keyCooldowns.size >= allKeys.length) {
        const allTemporary = [...keyCooldowns.values()].every(cd => {
            const r = (cd.reason || '').toLowerCase();
            return r.includes('unavailable') || r.includes('high demand') ||
                r.includes('503') || r.includes('try again') || r.includes('overload');
        });
        if (allTemporary) {
            console.log('[DarkStream AI] 🔄 Servidor sobrecarregado (503). Tentando de novo...');
            keyCooldowns.clear();
        }
    }

    const readyKeys = allKeys.filter(isKeyReady);

    let lastError: any = null;
    for (let i = 0; i < readyKeys.length; i++) {
        const idx = (roundRobinIndex + i) % readyKeys.length;
        const key = readyKeys[idx];
        const masked = key.length > 8 ? `...${key.slice(-6)}` : '***';

        console.log(`[DarkStream AI] 🔄 Usando chave ${masked} [${i + 1}/${readyKeys.length}]`);

        try {
            const ai = new GoogleGenAI({ apiKey: key });
            const result = await runOpWithModelFallback(ai, op);
            roundRobinIndex = (roundRobinIndex + i + 1) % allKeys.length;
            console.log(`[DarkStream AI] ✅ Sucesso com chave ${masked}`);
            return result;
        } catch (err: any) {
            lastError = err;

            if (isQuotaError(err)) {
                cooldownKey(key, err);
                continue; // try next key
            }

            // Auth/invalid key errors — longer cooldown
            const errMsg = (err.message || '').toLowerCase();
            const errStatus = err.status || err.response?.status || 0;
            if ((errStatus === 400 || errStatus === 401 || errStatus === 403) &&
                (errMsg.includes('key') || errMsg.includes('invalid') || errMsg.includes('permission'))) {
                keyCooldowns.set(key, { availableAt: Date.now() + 10 * 60 * 1000, reason: 'Chave inválida/sem permissão' });
                console.warn(`[DarkStream AI] 🔑 Chave ${masked} inválida. Pulando...`);
                continue;
            }

            // Non-quota error — don't retry other keys, just throw
            throw err;
        }
    }

    // Nenhuma chave conseguiu nesta rodada.
    let minWait = Infinity;
    let reason = '';
    for (const [, cd] of keyCooldowns) {
        const remaining = cd.availableAt - Date.now();
        if (remaining > 0 && remaining < minWait) { minWait = remaining; reason = cd.reason; }
    }
    if (!Number.isFinite(minWait)) {
        if (lastError) throw lastError;
        minWait = 65_000;
    }

    if (round >= MAX_ROTATION_ROUNDS || minWait > MAX_AUTO_WAIT_MS) {
        console.warn(`[DarkStream AI] 🛑 Todas as chaves sem cota após ${round} rodada(s). Parando esta etapa.`);
        throw new GeminiQuotaExhaustedError(allKeys.length, minWait, reason || 'cota esgotada');
    }

    console.log(`[DarkStream AI] ⏳ Todas as chaves no limite. Aguardando ${Math.ceil(minWait / 1000)}s (rodada ${round + 1}/${MAX_ROTATION_ROUNDS})...`);
    await delay(minWait + 500);
    return runWithRotation(op, round + 1);
};

// Robust JSON repair function
function repairJson(jsonStr: string): string {
  let inString = false;
  let isEscaped = false;
  const stack: string[] = [];
  
  // BUG FIX: support both object and array JSON
  const firstBrace = jsonStr.indexOf('{');
  const firstBracket = jsonStr.indexOf('[');
  
  let startIndex: number;
  if (firstBrace === -1 && firstBracket === -1) return "{}";
  else if (firstBrace === -1) startIndex = firstBracket;
  else if (firstBracket === -1) startIndex = firstBrace;
  else startIndex = Math.min(firstBrace, firstBracket);
  
  let processed = jsonStr.substring(startIndex);
  
  for (let i = 0; i < processed.length; i++) {
    const char = processed[i];
    if (isEscaped) { isEscaped = false; continue; }
    if (char === '\\') { isEscaped = true; continue; }
    if (char === '"') { inString = !inString; continue; }
    if (!inString) {
      if (char === '{') stack.push('}');
      else if (char === '[') stack.push(']');
      else if (char === '}' || char === ']') {
        if (stack.length > 0 && stack[stack.length - 1] === char) stack.pop();
      }
    }
  }
  if (inString) processed += '"';
  while (stack.length > 0) processed += stack.pop();
  return processed;
}

export interface VideoIdea { topic: string; context: string; specificContext?: string; }

export const generateVideoIdeas = async (channelTheme: string, description: string, tone: string = 'Engaging', language: string = 'English', excludeTopics: string[] = [], libraryContext: string = '', freshAngle: string = '', channelMemory: string = ''): Promise<VideoIdea[]> => {
    return executeGeminiRequest(async (ai) => {
        // Prompt montado em ideaEngine.ts (fonte única, compartilhada com o runner
        // headless). `channelMemory` é opcional: sem ele o prompt é o mesmo de sempre.
        const prompt = buildIdeasPrompt({
            channelTheme, description, tone, language, excludeTopics,
            libraryContext, freshAngle, channelMemory,
        });
        
        const response = await ai.models.generateContent({ 
            model: await getTextModel(), 
            contents: prompt, 
            config: { 
                responseMimeType: "application/json", 
                responseSchema: { 
                    type: Type.OBJECT, 
                    properties: { 
                        ideas: { 
                            type: Type.ARRAY, 
                            items: { 
                                type: Type.OBJECT, 
                                properties: { 
                                    topic: { type: Type.STRING, description: "Catchy video title" }, 
                                    context: { type: Type.STRING, description: "Brief summary for the card" },
                                    specificContext: { type: Type.STRING, description: "Detailed context and angle for the video script generator" } 
                                },
                                required: ["topic", "context", "specificContext"]
                            } 
                        } 
                    },
                    required: ["ideas"]
                } 
            } 
        }); 
        
        try {
            const jsonStr = response.text || "{}"; 
            const data = JSON.parse(jsonStr); 
            const ideas = data.ideas || [];
            if (ideas.length === 0) {
                console.warn("[DarkStream AI] AI returned empty ideas array");
            }
            return ideas;
        } catch (e) {
            console.error("Failed to parse ideas JSON", e);
            throw new Error("Failed to generate valid ideas JSON");
        }
    });
};

const getToneInstruction = (tone: string): string => {
    const t = tone.toLowerCase();
    if (t.includes('child') || t.includes('kid')) { return `STYLE GUIDE: CHILDREN'S STORYTELLER / INFANTIL. MANDATORY: Write the full word-for-word narrator script for every segment.`; }
    if (t.includes('historical') || t.includes('formal') || t.includes('documentary')) { return `STYLE GUIDE: DOCUMENTARY NARRATOR. MANDATORY: Write the full word-for-word narrator script for every segment.`; }
    if (t.includes('suspense') || t.includes('dark') || t.includes('horror')) { return `STYLE GUIDE: PSYCHOLOGICAL THRILLER / HORROR. MANDATORY: Write the full word-for-word narrator script for every segment.`; }
    if (t.includes('wendover') || t.includes('logistics') || t.includes('explainer')) { 
        return `STYLE GUIDE: WENDOVER PRODUCTIONS / EDUCATIONAL EXPLAINER.`; 
    }
    return `STYLE GUIDE: ${tone}. Ensure the script perfectly matches this specific mood, pacing, and vocabulary.`;
};

const getStyleInstruction = (style: string): string => {
    const s = style.toLowerCase();
    switch (s) {
        case 'static': return "STATIC STYLE: Focus on long, stable, and highly detailed shots.";
        case 'dynamic': return "DYNAMIC STYLE: A balanced mix of movement and stability.";
        case 'fast-cuts': return "FAST-CUTS STYLE: High-energy, rapid transitions.";
        case 'cinematic': return "CINEMATIC STYLE: Focus on artistic composition, mood, and lighting.";
        case 'minimalist': return "MINIMALIST STYLE: Clean, simple, and uncluttered compositions.";
        case 'surreal': return "SURREAL STYLE: Dreamy, abstract, and unconventional visuals.";
        case 'vintage': return "VINTAGE STYLE: Old film look with grain and warm tones.";
        case 'cyberpunk': return "CYBERPUNK STYLE: Neon-drenched, dark, and futuristic.";
        default: return "DYNAMIC STYLE: A balanced mix of movement and stability.";
    }
};

// =============================================
// PHASE 2 — Duration-aware script generation
// =============================================

interface DurationSpec {
  minWords: number;
  maxWords: number;
  segments: number;
  minMinutes: number;
  maxMinutes: number;
}

function durationToWordCount(targetDuration: string): DurationSpec {
  const d = targetDuration.toLowerCase();

  // Exact matches for app's VideoDuration type values:
  // 'Short (< 3 min)' | 'Standard (5-8 min)' | 'Long (10-15 min)' | 'Deep Dive (20+ min)'
  if (d.includes('short') || d.includes('< 3') || d.includes('60s') || d.includes('shorts') || d.includes('portrait'))
    return { minWords: 120, maxWords: 450, segments: 4, minMinutes: 1, maxMinutes: 3 };
  if (d.includes('standard') || d.includes('5-8') || d.includes('5-7'))
    return { minWords: 750, maxWords: 1200, segments: 8, minMinutes: 5, maxMinutes: 8 };
  if (d.includes('long') || d.includes('10-15'))
    // 10-15 min = 1500-2250 words at 150wpm — this was the broken case
    return { minWords: 1500, maxWords: 2250, segments: 13, minMinutes: 10, maxMinutes: 15 };
  if (d.includes('deep') || d.includes('20+') || d.includes('15-20'))
    return { minWords: 3000, maxWords: 4500, segments: 18, minMinutes: 20, maxMinutes: 30 };
  // fallback: standard
  return { minWords: 750, maxWords: 1200, segments: 8, minMinutes: 5, maxMinutes: 8 };
}

function validateScriptDuration(script: ScriptData, targetDuration: string): { totalWords: number; estimatedMinutes: number; warning?: string } {
  const totalWords = script.segments.reduce((sum, seg) => {
    return sum + (seg.narratorText || '').split(/\s+/).filter(Boolean).length;
  }, 0);
  const estimatedMinutes = totalWords / 150;
  const spec = durationToWordCount(targetDuration);

  let warning: string | undefined;
  if (estimatedMinutes < spec.minMinutes * 0.7) {
    warning = `⚠️ Script muito curto: ~${estimatedMinutes.toFixed(1)} min (alvo: ${spec.minMinutes}-${spec.maxMinutes} min, ${totalWords} palavras)`;
    console.warn(`[DarkStream AI] ${warning}`);
  } else if (estimatedMinutes > spec.maxMinutes * 1.3) {
    warning = `⚠️ Script muito longo: ~${estimatedMinutes.toFixed(1)} min (alvo: ${spec.minMinutes}-${spec.maxMinutes} min, ${totalWords} palavras)`;
    console.warn(`[DarkStream AI] ${warning}`);
  } else {
    console.log(`[DarkStream AI] ✅ Script dentro do alvo: ~${estimatedMinutes.toFixed(1)} min (${totalWords} palavras)`);
  }

  return { totalWords, estimatedMinutes, warning };
}

export const generateVideoScript = async (params: GenerateScriptParams): Promise<ScriptData> => {
  return executeGeminiRequest(async (ai) => {
      const languagePrompt = params.language
        ? `CRITICAL: Write the ENTIRE script exclusively in ${params.language}. Every word of narratorText must be in ${params.language}.`
        : "Write the script in English.";
      const toneInstruction = getToneInstruction(params.tone);
      const spec = durationToWordCount(params.targetDuration);
      const minWordsPerSegment = Math.round(spec.minWords / spec.segments);

      // For longer videos skip responseSchema — it truncates long narratorText fields
      const isLongVideo = spec.minWords >= 750;

      const systemInstruction = `You are a world-class YouTube scriptwriter. Write complete, engaging, word-for-word narrator scripts.
Channel Theme: "${params.channelTheme}". Target Tone: "${params.tone}".
${languagePrompt}
${toneInstruction}
${getConversationalScriptGuidance(params.language || 'the requested language')}
${getScriptVisualGuidance()}

TARGET: ${params.targetDuration}
Total words needed: ${spec.minWords}–${spec.maxWords} words across ALL segments
Number of segments: EXACTLY ${spec.segments}
Words per segment: minimum ${minWordsPerSegment} words each
Speaking rate: 150 words/minute

RULES for narratorText (MOST IMPORTANT):
- Write the COMPLETE spoken script word for word
- Each segment: ${minWordsPerSegment}–${Math.round(spec.maxWords / spec.segments)} words of dense narrative
- Multiple paragraphs — NO bullet points, NO summaries
- Full storytelling sentences like a documentary voiceover
- estimatedDuration per segment = (word count / 150) * 60 seconds

OUTPUT: Valid JSON only with fields: title, description, brainstorming[], narrativeOutline[], segments[], conceptCards[]
Each segment: sectionTitle, visualDescriptions[], narratorText, estimatedDuration
conceptCards: zero to three concise on-screen diagrams. Each has segmentIndex, title, items (2-3 terms), and relationship. Include only where a real relationship is explained in the script; do not add facts absent from it.`;

      let prompt = `Topic: "${params.topic}".\n`;
      if (params.additionalContext) { prompt += `Context: ${params.additionalContext}\n`; }
      if (params.libraryContext) {
          prompt += `\nLIBRARY CONTEXT:\n${params.libraryContext.substring(0, 20000)}\n`;
      }
      prompt += `\nGenerate EXACTLY ${spec.segments} segments with at least ${minWordsPerSegment} words per narratorText. Total: ${spec.minWords}–${spec.maxWords} words.`;

      const scriptConfig: any = {
          systemInstruction,
          maxOutputTokens: 65536,
          responseMimeType: "application/json",
      };

      // Only use responseSchema for short videos — it truncates long narratorText
      if (!isLongVideo) {
          scriptConfig.responseSchema = {
              type: Type.OBJECT,
              properties: {
                  title: { type: Type.STRING },
                  description: { type: Type.STRING },
                  brainstorming: { type: Type.ARRAY, items: { type: Type.STRING } },
                  narrativeOutline: { type: Type.ARRAY, items: { type: Type.STRING } },
                  segments: {
                      type: Type.ARRAY,
                      items: {
                          type: Type.OBJECT,
                          properties: {
                              sectionTitle: { type: Type.STRING },
                              visualDescriptions: { type: Type.ARRAY, items: { type: Type.STRING } },
                              narratorText: { type: Type.STRING },
                              estimatedDuration: { type: Type.NUMBER }
                          }
                      }
                  },
                  conceptCards: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        segmentIndex: { type: Type.INTEGER },
                        title: { type: Type.STRING },
                        items: { type: Type.ARRAY, items: { type: Type.STRING } },
                        relationship: { type: Type.STRING },
                      },
                    },
                  }
              },
              propertyOrdering: ["brainstorming", "narrativeOutline", "title", "description", "segments", "conceptCards"]
          };
      }

      let fullText = '';
      const timeoutMs = isLongVideo ? 120_000 : 90_000;

      try {
          const streamResult = await Promise.race([
              (async () => {
                  const responseStream = await ai.models.generateContentStream({
                      model: await getTextModel(),
                      contents: prompt,
                      config: scriptConfig,
                  });
                  let text = '';
                  for await (const chunk of responseStream) {
                      if (chunk.text) {
                          text += chunk.text;
                          if (params.onProgress) params.onProgress(text);
                      }
                  }
                  return text;
              })(),
              new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new Error('stream_timeout')), timeoutMs)
              ),
          ]);
          fullText = streamResult as string;
      } catch (streamErr: any) {
          if (streamErr.message === 'stream_timeout' || !fullText) {
              console.warn('[DarkStream AI] Stream travou. Usando fallback...');
              if (params.onProgress) params.onProgress('__fallback__');
              const fallbackResponse = await ai.models.generateContent({
                  model: await getTextModel(),
                  contents: prompt,
                  config: scriptConfig,
              });
              fullText = fallbackResponse.text || '';
          } else {
              throw streamErr;
          }
      }

      if (!fullText) throw new Error("No script generated");
      let jsonString = fullText.replace(/```json/g, '').replace(/```/g, '').trim();
      let script: ScriptData;
      try {
          script = JSON.parse(jsonString) as ScriptData;
      } catch {
          try {
              script = JSON.parse(repairJson(jsonString)) as ScriptData;
          } catch {
              throw new Error("Generated script was incomplete. Please try again.");
          }
      }

      script.conceptCards = normalizeConceptCards(script.conceptCards, script.segments?.length || 24);

      // Recalculate estimatedDuration from real word count — never trust the model's guess
      if (script.segments?.length > 0) {
          script.segments = script.segments.map(seg => {
              const wc = (seg.narratorText || '').split(/\s+/).filter(w => w.length > 0).length;
              return { ...seg, estimatedDuration: Math.max(Math.round((wc / 150) * 60), 3) };
          });
      }

      const validation = validateScriptDuration(script, params.targetDuration);
      (script as any).estimatedDurationMinutes = validation.estimatedMinutes;
      (script as any).totalWords = validation.totalWords;
      if (validation.warning) {
          (script as any).durationWarning = validation.warning;
          console.warn('[DarkStream AI]', validation.warning);
      }

      // If script too short (<65% of target), expand with a second call
      const specCheck = durationToWordCount(params.targetDuration);
      if (validation.totalWords < specCheck.minWords * 0.65 && script.segments?.length > 0) {
          console.warn(`[DarkStream AI] Script curto (${validation.totalWords}/${specCheck.minWords}w). Expandindo...`);
          try {
              const expandPrompt = `This YouTube script is too short (${validation.totalWords} words, need ${specCheck.minWords}). Expand EACH segment's narratorText to reach the target. Keep the same JSON structure, sectionTitle, and visualDescriptions. Only expand narratorText with more detailed storytelling. ${languagePrompt}

SCRIPT TO EXPAND:
${JSON.stringify({ segments: script.segments })}

Return complete JSON with same structure but longer narratorText in each segment.`;

              const expandRes = await ai.models.generateContent({
                  model: await getTextModel(),
                  contents: expandPrompt,
                  config: { maxOutputTokens: 65536, responseMimeType: "application/json" },
              });
              const expandedJson = (expandRes.text || '').replace(/```json/g, '').replace(/```/g, '').trim();
              const expanded = JSON.parse(repairJson(expandedJson));

              const expandedSegments = expanded.segments || expanded;
              if (Array.isArray(expandedSegments) && expandedSegments.length === script.segments.length) {
                  script.segments = expandedSegments.map((seg: any) => {
                      const wc = (seg.narratorText || '').split(/\s+/).filter((w: string) => w.length > 0).length;
                      return { ...seg, estimatedDuration: Math.max(Math.round((wc / 150) * 60), 3) };
                  });
                  const ev = validateScriptDuration(script, params.targetDuration);
                  (script as any).estimatedDurationMinutes = ev.estimatedMinutes;
                  (script as any).totalWords = ev.totalWords;
                  console.log(`[DarkStream AI] ✅ Expansão: ${validation.totalWords} → ${ev.totalWords} palavras`);
              }
          } catch (expandErr) {
              console.warn('[DarkStream AI] Expansão falhou, mantendo script original');
          }
      }

      return script;
  });
};


export const generateMissingNarratorTexts = async (topic: string, segments: ScriptSegment[], tone: string, language: string = 'English'): Promise<ScriptSegment[]> => {
    return executeGeminiRequest(async (ai) => {
        const segmentsContext = segments.map((s, i) => `Segment #${i+1}: ${s.sectionTitle}\nVisuals: ${s.visualDescriptions.join(', ')}`).join('\n\n');
        
        const prompt = `Topic: "${topic}"\nTone: ${tone}\nLanguage: ${language}\n${getConversationalScriptGuidance(language)}\n\nSEGMENTS:\n${segmentsContext}\n\nWrite spoken narrator text for each segment. Keep a natural conversational voice; don't invent personal experiences. Return JSON array of strings.`;

        const response = await ai.models.generateContent({
            model: await getTextModel(),
            contents: prompt,
            config: {
                systemInstruction: `You are a professional YouTube storyteller. Return ONLY a JSON array of spoken narration. ${getConversationalScriptGuidance(language)}`,
                responseMimeType: "application/json",
                responseSchema: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING }
                }
            }
        });

        const newTexts: string[] = JSON.parse(response.text || "[]");
        return segments.map((s, i) => ({
            ...s,
            narratorText: s.narratorText || newTexts[i] || ""
        }));
    });
};

export const generateSingleNarratorText = async (topic: string, sectionTitle: string, visualDescriptions: string[], tone: string, language: string = 'English'): Promise<string> => {
    return executeGeminiRequest(async (ai) => {
        const prompt = `Topic: "${topic}"\nSection: "${sectionTitle}"\nVisuals: ${visualDescriptions.join(', ')}\nTone: ${tone}\nLanguage: ${language}\n\n${getConversationalScriptGuidance(language)}\nWrite only the spoken narrator text for this section, with an engaging opening beat and a natural transition from the surrounding ideas.`;

        const response = await ai.models.generateContent({
            model: await getTextModel(),
            contents: prompt,
            config: {
                systemInstruction: `You are a professional YouTube storyteller. Write only spoken narrator text. ${getConversationalScriptGuidance(language)}`,
            }
        });

        return response.text || "";
    });
};

const formatTimestamp = (seconds: number): string => { const mins = Math.floor(seconds / 60); const secs = Math.floor(seconds % 60); return `${mins}:${secs.toString().padStart(2, '0')}`; };

/** Falha rápido se a chamada travar — sem isso o pipeline ficava pendurado. */
const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
        promise.finally(() => clearTimeout(timer)),
        new Promise<T>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${label}_timeout (${ms}ms)`)), ms);
        }),
    ]);
};

/** Metadados são texto curto: se passar disso, a chamada travou. */
const METADATA_TIMEOUT_MS = 45_000;

export const generateVideoMetadata = async (
  topic: string, 
  scriptSummary: string, 
  tone: string = 'Viral', 
  language: string = 'English', 
  segments: ScriptSegment[] = [],
  script?: ScriptData,
  niche?: string,
  format?: string,
): Promise<VideoMetadata> => {
  // Auto-detect Shorts from format — never rely on AI to guess this
  const isShortsByFormat = !!(format?.includes('9:16') || format?.toLowerCase().includes('shorts'));

  // If we have full script data, use the new intelligent description builder
  if (script && script.segments.length > 0) {
    const { buildVideoDescription, buildTimestamps } = await import('./thumbnailDescriptionService');
    const descResult = buildVideoDescription({
      title: topic, script, narrativeTone: tone, niche: niche || '', language,
    });
    const timestamps = buildTimestamps(script.segments);
    const fullDesc = descResult.fullDescription + '\n\n📋 CAPÍTULOS:\n' + timestamps;
    
    // Still use AI for the optimized title and tags
    try {
      return await executeGeminiRequest(async (ai) => {
        const prompt = `Generate an SEO-optimized YouTube title and tags for: "${topic}".
Context: ${scriptSummary.substring(0, 500)}
Tone: ${tone}
Language: ${language}

RULES:
- youtubeTitle: Clickbait-optimized, max 70 chars, in ${language}
- tags: 15-20 relevant SEO tags in ${language}
- The title must generate curiosity and urgency`;
        
        const response = await withTimeout(ai.models.generateContent({
          model: await getTextModel(), 
          contents: prompt, 
          config: { 
            responseMimeType: "application/json", 
            responseSchema: { 
              type: Type.OBJECT, 
              properties: { 
                youtubeTitle: { type: Type.STRING }, 
                tags: { type: Type.ARRAY, items: { type: Type.STRING } },
                categoryId: { type: Type.STRING },
                isShorts: { type: Type.BOOLEAN }
              },
              required: ["youtubeTitle", "tags"]
            } 
          } 
        }), METADATA_TIMEOUT_MS, 'metadata_title_tags');
        
        const data = JSON.parse(response.text || "{}");
        const detectedIsShorts = isShortsByFormat || data.isShorts || false;
        return {
          youtubeTitle: data.youtubeTitle || topic,
          youtubeDescription: fullDesc,
          tags: data.tags || [],
          categoryId: detectedIsShorts ? "22" : (data.categoryId || "24"),
          visibility: "public" as const,
          isShorts: detectedIsShorts,
        };
      });
    } catch {
      // If AI fails, still return the intelligent description
      return {
        youtubeTitle: topic,
        youtubeDescription: fullDesc,
        tags: [],
        categoryId: isShortsByFormat ? "22" : "24",
        visibility: "public",
        isShorts: isShortsByFormat,
      };
    }
  }
  
  // Fallback: original AI-only approach
  return executeGeminiRequest(async (ai) => {
      let timestampsContext = ""; 
      if (segments.length > 0) { 
          let currentTime = 0; 
          timestampsContext = "TIMESTAMPS:\n"; 
          segments.forEach((seg) => { 
              timestampsContext += `- ${formatTimestamp(currentTime)} : ${seg.sectionTitle}\n`; 
              currentTime += seg.estimatedDuration; 
          }); 
      }
      
      const prompt = `Generate optimized YouTube metadata for: "${topic}". Context: ${scriptSummary.substring(0, 1000)} ${timestampsContext} Tone: ${tone} Language: ${language}`;
      const response = await withTimeout(ai.models.generateContent({
          model: await getTextModel(), 
          contents: prompt, 
          config: { 
              responseMimeType: "application/json", 
              responseSchema: { 
                  type: Type.OBJECT, 
                  properties: { 
                      youtubeTitle: { type: Type.STRING }, 
                      youtubeDescription: { type: Type.STRING }, 
                      tags: { type: Type.ARRAY, items: { type: Type.STRING } }, 
                      visibility: { type: Type.STRING, enum: ["public", "private", "unlisted"] },
                      categoryId: { type: Type.STRING },
                      isShorts: { type: Type.BOOLEAN }
                  },
                  required: ["youtubeTitle", "youtubeDescription", "tags", "visibility"]
              } 
          } 
      }), METADATA_TIMEOUT_MS, 'metadata_full');
      
      try {
          const data = JSON.parse(response.text || "{}");
          return {
              youtubeTitle: data.youtubeTitle || topic,
              youtubeDescription: data.youtubeDescription || "",
              tags: data.tags || [],
              categoryId: data.categoryId || "24",
              visibility: data.visibility || "public",
              isShorts: data.isShorts || false
          };
      } catch (e) {
          return { youtubeTitle: topic, youtubeDescription: scriptSummary, tags: [], categoryId: "24", visibility: "public", isShorts: false };
      }
  });
};

// ─── Voice style instructions per tone ──────────────────────────────────────
const getVoiceStyleInstruction = (tone: string): string => {
    const t = tone.toLowerCase();

    if (t.includes('horror') || t.includes('dark') || t.includes('suspense') || t.includes('thriller')) {
        return `You are a master horror narrator. Speak in a slow, deep, gravelly voice with deliberate dramatic pauses between key phrases. Let tension build gradually. Breathe between sentences. Lower your pitch on shocking reveals. Never rush. Make the listener feel dread.`;
    }
    if (t.includes('child') || t.includes('kid') || t.includes('fairy')) {
        return `You are a warm, engaging children's storyteller. Speak with enthusiasm and playful energy. Vary your pitch — go higher for exciting moments, softer for gentle ones. Add wonder to your voice. Pause briefly after questions to let imagination work.`;
    }
    if (t.includes('documentary') || t.includes('historical') || t.includes('formal')) {
        return `You are a seasoned documentary narrator in the style of David Attenborough. Speak with calm authority and gravitas. Use measured pacing with natural breathing pauses. Emphasize key facts with slight pitch drops. Sound thoughtful and wise.`;
    }
    if (t.includes('motivat') || t.includes('energetic') || t.includes('coach')) {
        return `You are an inspiring motivational speaker. Speak with conviction and rising energy. Build momentum through each sentence. Use punchy pacing on action phrases. Sound like you genuinely believe every word. Pause powerfully before key statements.`;
    }
    if (t.includes('crime') || t.includes('true crime') || t.includes('investigat')) {
        return `You are a true crime podcast narrator. Speak in a measured, slightly hushed tone as if sharing a secret. Build tension with pacing. Drop your voice on disturbing details. Sound investigative and compelling, never sensational.`;
    }
    if (t.includes('tech') || t.includes('science') || t.includes('explainer') || t.includes('wendover')) {
        return `You are a confident, clear educational narrator. Speak at a comfortable pace — not too fast, not too slow. Sound genuinely excited about the subject. Use natural emphasis on technical terms. Be authoritative but approachable.`;
    }
    // Default: engaging, natural, broadcast quality
    return `You are a professional YouTube narrator with a warm, engaging broadcast voice. Speak naturally with varied pacing — faster for exciting moments, slower for important points. Use natural emphasis and pauses. Sound like a real person telling a story, not reading a script. Breathe naturally between paragraphs.`;
};

// ─── Pre-process text to help TTS sound more natural ─────────────────────────
const preprocessTextForTTS = (text: string): string => {
    return text
        // Remove emojis and other symbol/pictographic characters that Gemini TTS often rejects with finishReason=OTHER
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/gu, '')
        // Strip control chars
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        // Normalize curly quotes to straight quotes
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        // Replace ellipsis with pause markers the TTS understands
        .replace(/\.\.\./g, '...')
        // Ensure em-dashes create pauses
        .replace(/—/g, ' — ')
        // Add slight pause after colons in narrative context
        .replace(/: /g, ': ')
        // Clean up multiple spaces
        .replace(/\s+/g, ' ')
        .trim();
};

const jitterDelay = (baseMs: number) => delay(baseMs + Math.floor(Math.random() * 400));

// Split text into halves at the nearest sentence boundary near the middle
const splitTextAtSentence = (text: string): [string, string] | null => {
    if (text.length < 40) return null;
    const mid = Math.floor(text.length / 2);
    const terminators = ['. ', '! ', '? ', '; '];
    let bestIdx = -1;
    for (let offset = 0; offset < text.length / 2; offset++) {
        for (const t of terminators) {
            if (text.substr(mid - offset, t.length) === t) { bestIdx = mid - offset + t.length; break; }
            if (text.substr(mid + offset, t.length) === t) { bestIdx = mid + offset + t.length; break; }
        }
        if (bestIdx !== -1) break;
    }
    if (bestIdx === -1) {
        const spaceIdx = text.lastIndexOf(' ', mid);
        if (spaceIdx <= 0) return null;
        bestIdx = spaceIdx + 1;
    }
    return [text.slice(0, bestIdx).trim(), text.slice(bestIdx).trim()];
};

const concatArrayBuffers = (buffers: ArrayBuffer[]): ArrayBuffer => {
    const total = buffers.reduce((a, b) => a + b.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const b of buffers) {
        out.set(new Uint8Array(b), offset);
        offset += b.byteLength;
    }
    return out.buffer;
};

// withTimeout está definido acima (antes de generateVideoMetadata).


const TTS_TIMEOUT_MS = 60_000;

const ttsOnce = async (
    text: string,
    voiceName: string,
    styleInstruction: string,
    sessionId?: string,
): Promise<ArrayBuffer> => {
    return executeGeminiRequest(async (ai) => {

        const ttsPrompt = `${styleInstruction}

Now narrate the following passage with full expression and natural rhythm:

${text}`;

        const response = await withTimeout(
            ai.models.generateContent({
                model: await getTtsModel(),
                contents: [{ parts: [{ text: ttsPrompt }] }],
                config: {
                    responseModalities: [Modality.AUDIO],
                    speechConfig: {
                        voiceConfig: {
                            prebuiltVoiceConfig: { voiceName: voiceName as any },
                        },
                    },
                },
            }),
            TTS_TIMEOUT_MS,
            'tts',
        );


        const audioPart = response.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData?.data);
        const base64Audio = audioPart?.inlineData?.data;

        if (!base64Audio) {
            const textRefusal = response.candidates?.[0]?.content?.parts?.find((p: any) => p.text)?.text;
            if (textRefusal) {
                const err = new Error(`Model Refusal: ${textRefusal}`);
                (err as any).ttsReason = 'REFUSAL';
                throw err;
            }

            const finishReason = response.candidates?.[0]?.finishReason || 'EMPTY';
            const preview = text.slice(0, 80).replace(/\s+/g, ' ');
            console.warn(`[TTS] finishReason=${finishReason} voice=${voiceName} text="${preview}..."`);

            if (finishReason === 'SAFETY') {
                const err = new Error(`Bloqueado por filtro de segurança do TTS neste trecho (edite o texto: "${preview}...")`);
                (err as any).ttsReason = 'SAFETY';
                (err as any).status = 500;
                throw err;
            }

            const err = new Error(`Audio generation failed: ${finishReason}`);
            (err as any).ttsReason = finishReason;
            (err as any).status = 500;
            throw err;
        }

        const binaryString = atob(base64Audio);
        const len = binaryString.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) { bytes[i] = binaryString.charCodeAt(i); }
        return bytes.buffer;
    }, sessionId);
};

export const generateVoiceover = async (
    text: string,
    voiceName: string = 'Fenrir',
    tone: string = 'Cinematic',
    sessionId?: string,
    language: string = 'Portuguese (BR)',
): Promise<ArrayBuffer> => {
    if (!text || !text.trim()) return new ArrayBuffer(0);

    const SUPPORTED_VOICES = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr', 'Aoede', 'Leda', 'Orus', 'Schedar'];
    const VOICE_MAPPING: Record<string, string> = { 'Default': 'Fenrir' };

    let finalVoice = voiceName;
    if (!SUPPORTED_VOICES.includes(voiceName)) {
        finalVoice = VOICE_MAPPING[voiceName] || 'Fenrir';
    }

    const styleInstruction = getVoiceStyleInstruction(tone);
    const cleanText = preprocessTextForTTS(text);

    // Retry against transient OTHER / MAX_TOKENS / EMPTY failures
    const MAX_ATTEMPTS = 3;
    let lastErr: any = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
            return await ttsOnce(cleanText, finalVoice, `${styleInstruction}\n${getNarrationDeliveryNotes(cleanText, language)}`, sessionId);
        } catch (err: any) {
            lastErr = err;
            const reason = err?.ttsReason;
            if (reason === 'SAFETY' || reason === 'REFUSAL') throw err;
            // Sem cota: repetir só multiplicaria a espera — sobe direto.
            if (err?.isQuotaExhausted) throw err;
            if (attempt < MAX_ATTEMPTS) {
                await jitterDelay(800 * Math.pow(2, attempt - 1));
                continue;
            }
        }
    }

    // Still failing → try splitting long text recursively
    if (cleanText.length > 1200) {
        const parts = splitTextAtSentence(cleanText);
        if (parts) {
            console.warn(`[TTS] Split recursivo (${cleanText.length} chars → ${parts[0].length} + ${parts[1].length})`);
            const a = await generateVoiceover(parts[0], finalVoice, tone, sessionId, language);
            const b = await generateVoiceover(parts[1], finalVoice, tone, sessionId, language);
            return concatArrayBuffers([a, b]);
        }
    }

    throw lastErr || new Error('Audio generation failed after retries');
};
