/**
 * PEXELS CONTEXTUAL SEARCH SERVICE
 * 
 * Intelligent, contextual, non-repeating media search for automated video generation.
 * Rules: Contextual queries per script section, tone-aware, zero repetition, fallback chain.
 */

import { decryptData } from "./securityService";

// =============================================
// TYPES
// =============================================

export interface PexelsMedia {
  id: number;
  videoUrl: string;
  thumbnailUrl: string;
  source: 'pexels';
}

export interface PexelsSearchParams {
  sectionText: string;
  sectionTitle: string;
  narrativeTone: string;
  niche: string;
  usedIds: Set<number>;
  format?: string;
}

// =============================================
// TONE → VISUAL MODIFIER MAP (Rule 2)
// =============================================

const TONE_VISUAL_MODIFIERS: Record<string, string[]> = {
  // Suspenseful & Dark (Horror)
  'dark':       ['dark', 'shadows', 'fog', 'abandoned', 'night'],
  'horror':     ['dark', 'eerie', 'fog', 'ruins', 'storm'],
  'suspens':    ['dark', 'mysterious', 'shadows', 'moody', 'night'],
  'thriller':   ['dark', 'urban night', 'tension', 'shadows'],
  
  // Children's Story
  'child':      ['colorful', 'nature', 'animals', 'playful', 'bright'],
  'kid':        ['colorful', 'cartoon', 'cute', 'garden', 'sunshine'],
  'fairy':      ['magical', 'forest', 'sparkle', 'flowers', 'rainbow'],
  
  // True Crime
  'crime':      ['urban', 'noir', 'police', 'city night', 'documentary'],
  'serious':    ['urban', 'black white', 'formal', 'documentary'],
  
  // Educational
  'education':  ['clean', 'office', 'whiteboard', 'modern', 'minimal'],
  'explanat':   ['clean', 'diagram', 'studio', 'bright', 'professional'],
  'clear':      ['minimal', 'bright', 'modern', 'organized'],
  'wendover':   ['aerial', 'infrastructure', 'map', 'transport', 'logistics'],
  'explainer':  ['clean', 'diagram', 'studio', 'modern'],
  
  // Documentary
  'documentary':['landscape', 'nature', 'journalism', 'formal', 'aerial'],
  'formal':     ['corporate', 'city', 'professional', 'clean'],
  
  // Fast-paced / Viral
  'fast':       ['dynamic', 'colorful', 'impact', 'speed', 'energy'],
  'viral':      ['trending', 'colorful', 'fast', 'energy', 'bold'],
  'shorts':     ['vertical', 'dynamic', 'bold', 'colorful'],
  
  // Vlog
  'vlog':       ['people', 'everyday', 'street', 'energy', 'casual'],
  'personal':   ['people', 'lifestyle', 'casual', 'warm'],
  'enthusiast': ['energy', 'people', 'action', 'outdoors'],
  
  // Calm / ASMR
  'calm':       ['nature', 'soft light', 'cozy', 'interior', 'peaceful'],
  'asmr':       ['close up', 'texture', 'soft', 'warm light', 'detail'],
  'relax':      ['nature', 'water', 'sunset', 'peaceful', 'slow'],
  'cozy':       ['interior', 'warm', 'candle', 'book', 'rain window'],
  
  // Motivational
  'motivat':    ['sunset', 'running', 'mountain', 'success', 'sunrise'],
  'energetic':  ['workout', 'action', 'sunrise', 'determination'],
  'coach':      ['sunrise', 'road', 'athlete', 'overcome', 'sky'],
  
  // Tech
  'tech':       ['technology', 'gadget', 'studio', 'clean', 'circuit'],
  'review':     ['product', 'studio', 'close up', 'modern', 'device'],
  'science':    ['lab', 'futuristic', 'data', 'space', 'technology'],
  
  // Gaming
  'gaming':     ['neon', 'gaming setup', 'rgb lights', 'action', 'screen'],
  'loud':       ['neon', 'explosion', 'fast', 'energy', 'vibrant'],
  
  // Business / Corporate
  'business':   ['corporate', 'meeting', 'city', 'skyscraper', 'office'],
  'corporate':  ['boardroom', 'city', 'professional', 'finance'],
  'finance':    ['stock market', 'city skyline', 'numbers', 'gold'],
  
  // Urban Legend / Folklore
  'legend':     ['forest', 'mystery', 'night', 'old', 'fog'],
  'folklore':   ['ancient', 'forest', 'campfire', 'night', 'ruin'],
  'urban legend':['dark alley', 'abandoned', 'night', 'mystery'],
};

// =============================================
// EMOTION → VISUAL CONTEXT MAP (Rule 1)
// =============================================

const EMOTION_VISUAL_MAP: Record<string, string[]> = {
  // Positive emotions
  'opportunity':  ['city skyline', 'growth', 'sunrise', 'open road'],
  'success':      ['luxury', 'modern architecture', 'celebration', 'gold'],
  'hope':         ['sunrise', 'light tunnel', 'spring flowers', 'dawn'],
  'joy':          ['sunshine', 'festival', 'bright colors', 'laughter'],
  'freedom':      ['open sky', 'ocean', 'flying bird', 'highway'],
  'growth':       ['plant growing', 'city building', 'upward', 'green'],
  'wealth':       ['gold', 'luxury car', 'penthouse', 'diamond'],
  'victory':      ['trophy', 'summit mountain', 'fireworks', 'podium'],
  'innovation':   ['futuristic', 'technology', 'startup', 'creative'],
  'beginning':    ['dawn', 'first step', 'empty road', 'new day'],
  
  // Negative emotions
  'crisis':       ['storm', 'broken', 'abandoned building', 'dark clouds'],
  'failure':      ['ruins', 'empty', 'rain', 'fallen', 'shattered'],
  'danger':       ['fire', 'cliff edge', 'warning', 'dark alley'],
  'fear':         ['dark forest', 'shadows', 'fog', 'abandoned'],
  'loss':         ['empty chair', 'autumn leaves', 'rain window', 'alone'],
  'conflict':     ['chess', 'storm clouds', 'waves crashing', 'war'],
  'corruption':   ['dark city', 'smoke', 'cage', 'shadows'],
  'decline':      ['ruins', 'rust', 'decay', 'dried desert'],
  
  // Transitional emotions
  'change':       ['crossroads', 'door opening', 'butterfly', 'seasons'],
  'recovery':     ['sunrise road', 'phoenix', 'spring bloom', 'healing'],
  'mystery':      ['fog', 'closed door', 'labyrinth', 'keyhole'],
  'discovery':    ['map', 'telescope', 'cave', 'exploration'],
  'transformation':['metamorphosis', 'before after', 'construction', 'evolution'],
  'tension':      ['tightrope', 'clock ticking', 'storm approaching', 'standoff'],
  'revelation':   ['light breaking', 'curtain opening', 'magnifying glass'],
  'reflection':   ['mirror', 'still water', 'contemplation', 'journal'],
  
  // Neutral / Informational
  'explanation':  ['diagram', 'blueprint', 'library', 'classroom'],
  'comparison':   ['side by side', 'balance scale', 'contrast'],
  'history':      ['old photograph', 'museum', 'vintage', 'archive'],
  'technology':   ['circuit board', 'data center', 'hologram', 'code'],
  'nature':       ['forest', 'ocean', 'mountains', 'wildlife'],
};

// =============================================
// PEXELS KEY LOADER
// =============================================

// Non-browser callers (the Node automation runner, where localStorage
// doesn't exist) call this once instead of relying on browser storage.
// Left null, behavior is 100% unchanged from before this existed.
let injectedPexelsKey: string | null = null;
export function setInjectedPexelsKey(key: string | null): void {
  injectedPexelsKey = key;
}

export const getPexelsKey = async (): Promise<string | null> => {
  if (injectedPexelsKey !== null) return injectedPexelsKey;
  const stored = localStorage.getItem('ds_pexels_api_key');
  if (stored) {
    try { return await decryptData(stored); } catch { /* chave local inválida — cai no env */ }
  }
  const envKey = import.meta.env?.VITE_PEXELS_API_KEY;
  if (envKey && envKey.length > 10) return envKey;
  return null;
};

// =============================================
// RULE 1 & 2: QUERY BUILDER (no AI call needed)
// =============================================

/**
 * Detects the dominant emotion/context from a section's text.
 */
const detectEmotion = (text: string): string => {
  const lower = text.toLowerCase();
  
  // Score each emotion by keyword presence
  const scores: [string, number][] = [];
  
  const emotionKeywords: Record<string, string[]> = {
    'opportunity':  ['opportunity', 'invest', 'chance', 'potential', 'oportunidade', 'investir', 'chance'],
    'success':      ['success', 'win', 'profit', 'achieve', 'sucesso', 'lucro', 'vitória', 'conquist'],
    'hope':         ['hope', 'dream', 'future', 'better', 'esperança', 'sonho', 'futuro', 'melhor'],
    'joy':          ['happy', 'joy', 'fun', 'celebrate', 'feliz', 'alegria', 'divert', 'celebr'],
    'freedom':      ['freedom', 'free', 'escape', 'liberdade', 'livre', 'escapar'],
    'growth':       ['grow', 'scale', 'expand', 'develop', 'cresci', 'escala', 'expandi', 'desenvolv'],
    'wealth':       ['money', 'rich', 'wealth', 'million', 'billion', 'dinheiro', 'rico', 'riqueza', 'milhão', 'bilhão'],
    'victory':      ['victory', 'champion', 'first place', 'medal', 'campeão', 'medalha', 'primeiro lugar'],
    'innovation':   ['innovate', 'invent', 'create', 'startup', 'inovar', 'inventar', 'criar', 'startup'],
    'beginning':    ['begin', 'start', 'origin', 'birth', 'início', 'começo', 'origem', 'nasciment'],
    'crisis':       ['crisis', 'crash', 'collapse', 'disaster', 'crise', 'colapso', 'desastre', 'queda'],
    'failure':      ['fail', 'mistake', 'error', 'wrong', 'falha', 'erro', 'errado', 'fracass'],
    'danger':       ['danger', 'risk', 'threat', 'warning', 'perigo', 'risco', 'ameaça', 'alerta'],
    'fear':         ['fear', 'scared', 'terror', 'horror', 'afraid', 'medo', 'terror', 'horror', 'assust'],
    'loss':         ['loss', 'lost', 'gone', 'disappear', 'perda', 'perdeu', 'sumiu', 'desaparec'],
    'conflict':     ['war', 'fight', 'battle', 'conflict', 'guerra', 'luta', 'batalha', 'conflito'],
    'corruption':   ['corrupt', 'fraud', 'scandal', 'lie', 'corrupção', 'fraude', 'escândalo', 'mentira'],
    'decline':      ['decline', 'fall', 'decay', 'ruin', 'declínio', 'ruína', 'decadência'],
    'change':       ['change', 'transform', 'shift', 'turn', 'mudan', 'transform', 'virada'],
    'recovery':     ['recover', 'rebuild', 'comeback', 'heal', 'recuper', 'reconstrui', 'volta por cima', 'curar'],
    'mystery':      ['mystery', 'secret', 'hidden', 'unknown', 'mistério', 'segredo', 'escondido', 'desconhecido'],
    'discovery':    ['discover', 'find', 'reveal', 'uncover', 'descobr', 'encontr', 'revela'],
    'transformation':['transform', 'evolve', 'metamorphos', 'transform', 'evolu', 'metamorfos'],
    'tension':      ['tension', 'pressure', 'deadline', 'urgent', 'tensão', 'pressão', 'prazo', 'urgent'],
    'revelation':   ['reveal', 'truth', 'expose', 'uncover', 'verdade', 'expor', 'revelação'],
    'reflection':   ['reflect', 'think', 'ponder', 'review', 'reflet', 'pensar', 'revis'],
    'explanation':  ['explain', 'how', 'why', 'because', 'explic', 'como', 'por que', 'porque'],
    'comparison':   ['compare', 'versus', 'vs', 'differ', 'compar', 'diferenç'],
    'history':      ['history', 'ancient', 'century', 'era', 'história', 'antigo', 'século', 'era'],
    'technology':   ['technology', 'ai', 'computer', 'digital', 'tecnologia', 'computador', 'digital', 'artificial'],
    'nature':       ['nature', 'animal', 'forest', 'ocean', 'natureza', 'animal', 'floresta', 'oceano'],
  };
  
  for (const [emotion, keywords] of Object.entries(emotionKeywords)) {
    let score = 0;
    for (const kw of keywords) {
      if (lower.includes(kw)) score++;
    }
    if (score > 0) scores.push([emotion, score]);
  }
  
  scores.sort((a, b) => b[1] - a[1]);
  return scores[0]?.[0] || 'explanation';
};

/**
 * Gets the visual modifier words for a given narrative tone.
 */
const getToneModifiers = (tone: string): string[] => {
  const lower = tone.toLowerCase();
  for (const [key, modifiers] of Object.entries(TONE_VISUAL_MODIFIERS)) {
    if (lower.includes(key)) return modifiers;
  }
  return ['cinematic', 'professional'];
};

const QUERY_STOP_WORDS = new Set(`a an and are as at be been by for from had has have he her hers him his i in into is it its of on or our she that the their them they this to was were what when where which who will with you your de da das do dos e em na nas no nos ou para pela pelas pelo pelos que quem se sem sua suas seu seus um uma uns umas ao aos à às como por`.split(/\s+/));

const extractTopicTerms = (text: string): string[] => {
  const words = String(text || '').replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/).filter(Boolean);
  return words
    .map((word) => word.replace(/^[-']+|[-']+$/g, ''))
    .filter((word) => word.length > 2 && !QUERY_STOP_WORDS.has(word.toLocaleLowerCase()))
    .slice(0, 7);
};

const isHistoricalTopic = (text: string): boolean =>
  /\b(16th|17th|18th|19th|century|centuries|ancient|medieval|renaissance|baroque|philosoph|descartes|século|antigo|antiga|medieval|renascimento|barroco|filósofo|filosofia|manuscrito|reinado|império|monarquia|revolução)\b/i.test(text);

/**
 * RULE 1+2+4: Builds a contextual Pexels search query.
 * Combines emotion-detected visual context with tone-based modifier.
 * Returns 2-4 word English query.
 */
export const buildContextualQuery = (
  sectionText: string,
  sectionTitle: string,
  narrativeTone: string,
): string => {
  const topicTerms = extractTopicTerms(`${sectionTitle} ${sectionText}`);
  if (topicTerms.length) return topicTerms.slice(0, 4).join(' ');
  const emotion = detectEmotion(sectionText + ' ' + sectionTitle);
  const emotionVisuals = EMOTION_VISUAL_MAP[emotion] || ['landscape', 'atmosphere'];
  const toneModifiers = getToneModifiers(narrativeTone);
  
  // Pick one visual context and one tone modifier
  const visual = emotionVisuals[Math.floor(Math.random() * emotionVisuals.length)];
  const modifier = toneModifiers[Math.floor(Math.random() * toneModifiers.length)];
  
  // Build 2-4 word query
  return `${visual} ${modifier}`.trim();
};

/**
 * Generates multiple variant queries for a section to maximize coverage.
 */
export const buildQueryVariants = (
  sectionText: string,
  sectionTitle: string,
  narrativeTone: string,
  niche: string,
): string[] => {
  const emotion = detectEmotion(sectionText + ' ' + sectionTitle);
  const emotionVisuals = EMOTION_VISUAL_MAP[emotion] || ['landscape', 'atmosphere'];
  const toneModifiers = getToneModifiers(narrativeTone);

  const topicTerms = extractTopicTerms(`${sectionTitle} ${sectionText}`);
  const queries: string[] = [];
  const used = new Set<string>();
  const addQuery = (query: string) => {
    const normalized = query.replace(/\s+/g, ' ').trim();
    const key = normalized.toLocaleLowerCase();
    if (normalized && !used.has(key)) {
      used.add(key);
      queries.push(normalized);
    }
  };

  if (topicTerms.length) {
    addQuery(topicTerms.slice(0, 4).join(' '));
    if (topicTerms.length > 4) addQuery(topicTerms.slice(0, 2).join(' '));
  }

  if (isHistoricalTopic(`${sectionTitle} ${sectionText} ${niche}`)) {
    const namedEntity = topicTerms.slice(0, 2).join(' ');
    addQuery(`${namedEntity} historical portrait`);
    addQuery('historical engraving manuscript');
    addQuery('antique map old book');
  }
  
  // Generate 4-6 unique combinations
  for (let i = 0; i < Math.min(emotionVisuals.length, 3); i++) {
    for (let j = 0; j < Math.min(toneModifiers.length, 2); j++) {
      const q = `${emotionVisuals[i]} ${toneModifiers[j]}`;
      addQuery(q);
      if (queries.length >= 5) break;
    }
    if (queries.length >= 5) break;
  }
  
  // Add a niche-only fallback query
  if (niche) {
    addQuery(niche.split(' ').slice(0, 2).join(' '));
  }

  return queries.slice(0, 8);
};

// =============================================
// RULE 3: SEARCH WITH DEDUPLICATION
// =============================================

/**
 * Searches Pexels with full deduplication and fallback chain.
 * Returns media items with IDs for tracking.
 */
export const searchPexelsContextual = async (
  params: PexelsSearchParams
): Promise<PexelsMedia[]> => {
  const apiKey = await getPexelsKey();
  if (!apiKey) {
    console.warn('[Pexels] No API key configured');
    return [];
  }
  
  const { sectionText, sectionTitle, narrativeTone, niche, usedIds, format } = params;
  const orientation = format?.toLowerCase().includes('portrait') ? 'portrait' : 'landscape';
  const minWidth = orientation === 'portrait' ? 720 : 1280;
  
  // Build query variants
  const queries = buildQueryVariants(sectionText, sectionTitle, narrativeTone, niche);
  
  console.log(`[Pexels] 🔍 Searching for section "${sectionTitle}" | emotion-based queries:`, queries);
  
  const results: PexelsMedia[] = [];
  // Hard deadline for the whole search chain (queries + fallbacks).
  const deadline = Date.now() + 20_000;
  
  for (const query of queries) {
    if (Date.now() > deadline) break;
    const newResults = await executePexelsSearch(apiKey, query, orientation, minWidth, usedIds);
    results.push(...newResults);
    
    // Mark these IDs as used
    for (const r of newResults) usedIds.add(r.id);
    
    // Stop if we have enough
    if (results.length >= 5) break;
  }

  
  // RULE 5: Fallback chain
  if (results.length < 3 && Date.now() < deadline) {
    console.log(`[Pexels] ⚠️ Only ${results.length} results. Trying tone-stripped query...`);
    // Fallback 1: emotion visual only (no tone modifier)
    const emotion = detectEmotion(sectionText + ' ' + sectionTitle);
    const emotionVisuals = EMOTION_VISUAL_MAP[emotion] || ['landscape'];
    const fallbackQuery = emotionVisuals[0];
    
    const fallbackResults = await executePexelsSearch(apiKey, fallbackQuery, orientation, minWidth, usedIds);
    results.push(...fallbackResults);
    for (const r of fallbackResults) usedIds.add(r.id);
  }
  
  if (results.length < 3 && Date.now() < deadline) {
    console.log(`[Pexels] ⚠️ Still only ${results.length} results. Trying niche-only query...`);
    // Fallback 2: niche only
    const nicheQuery = niche.split(' ').slice(0, 2).join(' ') || 'cinematic';
    const nicheResults = await executePexelsSearch(apiKey, nicheQuery, orientation, minWidth, usedIds);
    results.push(...nicheResults);
    for (const r of nicheResults) usedIds.add(r.id);
  }
  
  if (results.length < 2 && Date.now() < deadline) {

    console.log(`[Pexels] ⚠️ Final fallback: generic atmospheric query`);
    // Fallback 3: completely generic
    const genericQueries = ['cinematic atmosphere', 'dramatic landscape', 'abstract motion', 'aerial city'];
    const gq = genericQueries[Math.floor(Math.random() * genericQueries.length)];
    const genericResults = await executePexelsSearch(apiKey, gq, orientation, minWidth, usedIds);
    results.push(...genericResults);
    for (const r of genericResults) usedIds.add(r.id);
  }
  
  console.log(`[Pexels] ✅ Found ${results.length} unique media items for section "${sectionTitle}"`);
  
  // Shuffle for variety
  return results.sort(() => Math.random() - 0.5);
};

// =============================================
// LOW-LEVEL PEXELS API CALL
// =============================================

// Small helpers to describe a caught `unknown` error for the console logs
// below, without resorting to `any`.
const getErrorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : (typeof e === 'string' ? e : String(e ?? 'erro desconhecido'));
const isAbortError = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && (e as { name?: string }).name === 'AbortError';

// Aborts a fetch that hangs — prevents the visuals step from stalling forever.
const fetchWithTimeout = async (url: string, init: RequestInit, timeoutMs = 12_000): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const executePexelsSearch = async (
  apiKey: string,
  query: string,
  orientation: string,
  minWidth: number,
  usedIds: Set<number>,
): Promise<PexelsMedia[]> => {
  try {
    const response = await fetchWithTimeout(
      `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=15&orientation=${orientation}&min_duration=5&max_duration=30&size=medium`,
      { headers: { Authorization: apiKey } }
    );


    if (!response.ok) {
      const label = response.status === 429
        ? 'rate limited (429) — cota da API estourada'
        : response.status === 401 || response.status === 403
        ? `auth falhou (${response.status}) — checar a API key`
        : `HTTP ${response.status}`;
      console.warn(`[Pexels] ${label} para "${query}"`);
      // Try photos fallback on hard errors
      return await executePexelsPhotoSearch(apiKey, query, orientation, minWidth, usedIds);
    }

    const data = await response.json();
    const results: PexelsMedia[] = [];

    for (const video of (data.videos || [])) {
      // RULE 3: Skip already-used IDs
      if (usedIds.has(video.id)) continue;

      const validFiles = (video.video_files || [])
        .filter((f: any) => f.width >= minWidth && f.quality === 'hd')
        .sort((a: any, b: any) => (a.width || 0) - (b.width || 0));

      const file = validFiles[0] || video.video_files?.[0];
      if (file) {
        results.push({
          id: video.id,
          videoUrl: file.link,
          thumbnailUrl: video.image,
          source: 'pexels',
        });
      }
    }

    // If no videos found, fallback to photos so the visual mix never breaks
    if (results.length === 0) {
      const photos = await executePexelsPhotoSearch(apiKey, query, orientation, minWidth, usedIds);
      return photos;
    }

    return results;
  } catch (err: unknown) {
    const label = isAbortError(err) ? 'timeout (12s)' : getErrorMessage(err);
    console.error(`[Pexels] Busca falhou para "${query}": ${label}`);
    try {
      return await executePexelsPhotoSearch(apiKey, query, orientation, minWidth, usedIds);
    } catch {
      return [];
    }
  }
};

// Photo fallback — when video search fails or returns 0 results.
// Pexels photos still give a valid visual; videoUrl is empty so the renderer
// will treat the entry as a still image (imageUrl only).
const executePexelsPhotoSearch = async (
  apiKey: string,
  query: string,
  orientation: string,
  minWidth: number,
  usedIds: Set<number>,
): Promise<PexelsMedia[]> => {
  try {
    const response = await fetchWithTimeout(
      `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=15&orientation=${orientation}&size=medium`,
      { headers: { Authorization: apiKey } }
    );

    if (!response.ok) {
      const label = response.status === 429 ? 'rate limited (429)' : `HTTP ${response.status}`;
      console.warn(`[Pexels] Fallback de fotos também falhou (${label}) para "${query}"`);
      return [];
    }
    const data = await response.json();
    const results: PexelsMedia[] = [];
    for (const photo of (data.photos || [])) {
      if (usedIds.has(photo.id)) continue;
      const url = photo.src?.large2x || photo.src?.large || photo.src?.original;
      if (!url) continue;
      results.push({
        id: photo.id,
        videoUrl: '', // signals "still image only" to consumer
        thumbnailUrl: url,
        source: 'pexels',
      });
    }
    return results;
  } catch (err: unknown) {
    const label = isAbortError(err) ? 'timeout (12s)' : getErrorMessage(err);
    console.warn(`[Pexels] Fallback de fotos falhou para "${query}": ${label}`);
    return [];
  }
};

// =============================================
// CONVENIENCE: Single-call for ProjectEditor
// =============================================

/**
 * High-level function: searches Pexels contextually for a visual scene.
 * Drop-in replacement for the old generatePexelsKeywords + searchStockVideos flow.
 */
export const searchContextualMedia = async (
  sectionNarratorText: string,
  sectionTitle: string,
  narrativeTone: string,
  channelNiche: string,
  usedIds: Set<number>,
  format?: string,
): Promise<PexelsMedia | null> => {
  const results = await searchPexelsContextual({
    sectionText: sectionNarratorText,
    sectionTitle,
    narrativeTone,
    niche: channelNiche,
    usedIds,
    format,
  });
  
  if (results.length === 0) return null;
  
  // Pick from top results
  const pick = results[Math.floor(Math.random() * Math.min(3, results.length))];
  return pick;
};
