export enum ProjectStatus {
  DRAFT = 'DRAFT',
  SCRIPTING = 'SCRIPTING',
  AUDIO_GENERATED = 'AUDIO_GENERATED',
  VIDEO_GENERATED = 'VIDEO_GENERATED',
  SCHEDULED = 'SCHEDULED',
  PUBLISHED = 'PUBLISHED',
  STANDBY = 'STANDBY',
}

export type AutoPilotStep = 
  | 'idea' | 'script' | 'voice' | 'visuals' | 'studio' | 'thumbnail' | 'metadata' | 'render' | 'upload' | 'shorts';

export interface StandbyInfo {
  failedStep: AutoPilotStep;
  errorMessage: string;
  failedAt: string;
}

export type VideoDuration = 'Short (< 3 min)' | 'Standard (5-8 min)' | 'Long (10-15 min)' | 'Deep Dive (20+ min)';

export type VideoFormat = 'Landscape 16:9' | 'Portrait 9:16 (Shorts)' | 'Square 1:1';

export interface ScriptSegment {
  sectionTitle: string;
  visualDescriptions: string[];
  narratorText: string;
  soundEffects?: string[];
  estimatedDuration: number;
}

export interface ConceptCard {
  id: string;
  segmentIndex: number;
  title: string;
  items: string[];
  relationship?: string;
}

export interface CaptionCue {
  text: string;
  start: number;
  end: number;
  segmentIndex: number;
}

export interface ScriptData {
  title: string;
  description: string;
  brainstorming: string[];
  narrativeOutline: string[];
  coreThemes: string[];
  ambientMusicDescription?: string;
  segments: ScriptSegment[];
  estimatedDurationMinutes?: number;
  totalWords?: number;
  durationWarning?: string;
  conceptCards?: ConceptCard[];
}

export type VisualEffect = 
  'zoom-in' | 'zoom-out' | 'pan-left' | 'pan-right' | 
  'zoom-in-fast' | 'crash-zoom' | 'ken-burns-extreme' | 
  'handheld' | 'vertigo' | 'pulse-beat' |
  'whip-pan-left' | 'whip-pan-right' | 'zoom-punch' | 'speed-ramp' |
  'hyperlapse' | 'slow-motion';

export interface VisualScene {
  segmentIndex: number;
  imageUrl: string;
  videoUrl?: string;
  pexelsId?: number;
  videoOffset?: number;
  prompt: string;
  effect: VisualEffect;
  startTime: number;
  duration: number;
}

export interface VideoMetadata {
  youtubeTitle: string;
  youtubeDescription: string;
  tags: string[];
  categoryId?: string;
  visibility: 'public' | 'private' | 'unlisted';
  isShorts?: boolean;
}

export interface UserProfile {
  name: string;
  email: string;
  picture: string;
}

export interface YouTubeChannel {
  id: string;
  title: string;
  thumbnailUrl: string;
  subscriberCount: string;
}

export interface ProjectIdea {
  id: string;
  topic: string;
  context: string;
  specificContext?: string;
  status: 'new' | 'used' | 'dismissed';
  createdAt: string;

  // Gestão de conhecimento — vínculo ideia → vídeo (gravado pela automação).
  // Permite ver, no histórico do Brainstorm, em qual vídeo cada ideia virou.
  usedAt?: string;
  videoId?: string;
  videoTitle?: string;
  youtubeUrl?: string;
}

export type LibraryItemType = 'text' | 'link' | 'reference' | 'book' | 'file' | 'youtube_channel';

export interface LibraryItem {
  id: string;
  type: LibraryItemType;
  title: string;
  content: string;
  createdAt: string;
}

export interface Video {
  id: string;
  projectId: string;
  title: string;
  status: ProjectStatus;
  targetDuration: VideoDuration;
  format?: VideoFormat;
  createdAt: string;
  updatedAt: string;
  scheduledDate?: string;
  
  specificContext?: string;
  script?: ScriptData;
  audioUrl?: string;
  backgroundMusicUrl?: string;
  segmentTimestamps?: number[];
  /** Measured spoken duration per narration segment, excluding the breath gap. */
  segmentAudioDurations?: number[];
  visualScenes?: VisualScene[];
  
  thumbnailUrl?: string;
  videoMetadata?: VideoMetadata;
  youtubeUrl?: string;
  standbyInfo?: StandbyInfo;

  /** Job do agente local que está renderizando/entregou este vídeo. */
  agentJobId?: string;
  agentKind?: 'opencode' | 'hermes' | 'custom';

  // Auto-retry bookkeeping written by the automation runner.
  // retryCount = tentativas automáticas já feitas (máx. 4)
  // nextRetryAt = quando o runner tentará de novo (backoff)
  // lastError = último erro legível; "Upload pendente: ..." significa
  //             vídeo pronto aguardando reconexão do canal do YouTube.
  retryCount?: number;
  nextRetryAt?: string;
  lastError?: string;

  // Ideia do Brainstorm que originou este vídeo (vínculo gravado pela automação).
  ideaId?: string;
}


export interface ScheduleSettings {
  frequencyDays: number;
  timeWindowStart: string;
  timeWindowEnd: string;
  autoGenerate?: boolean;
  nextScheduledRun?: string; // ISO date persisted for reload survival
}

export type VisualPacingStyle = 'static' | 'dynamic' | 'fast-cuts' | 'cinematic' | 'minimalist' | 'surreal' | 'vintage' | 'cyberpunk';

/**
 * Quem gera a midia do projeto.
 *  - 'auto'     = padrao da plataforma (imagens: Pexels/Gemini; audio: Gemini TTS)
 *  - 'opencode' / 'hermes' = agentes locais, via fila (agent-gateway), com
 *    fallback automatico para o padrao quando nenhum agente assume o job.
 */
export type GenerationProvider = 'auto' | 'opencode' | 'hermes';

export interface GenerationPriority {
  images: GenerationProvider;
  audio: GenerationProvider;
  /** Quem monta o video final + thumbnail. Ausente = 'auto' (nuvem). */
  video?: GenerationProvider;
}

/** Presets de entrega de voz/musica. 'project' = usa os campos do projeto. */
export type AudioStyleId = 'project' | 'cinematic-dark' | 'documentary' | 'energetic' | 'warm-story' | 'suspense';

export interface VisualPacingSettings {
  minImagesPer5Sec: number;
  maxImagesPer5Sec: number;
  style: VisualPacingStyle;
}

export interface VisualSourceMix {
  geminiPercentage: number;
  pexelsPercentage: number;
}

export interface Project {
  id: string;
  title: string;
  description?: string;
  channelTheme: string;
  createdAt: string;
  
  defaultTone?: string;
  defaultVoice?: string;
  /** Fator de velocidade da narração (1.0 = normal, padrão 1.15). */
  narrationSpeed?: number;
  language?: string;
  defaultDuration?: VideoDuration;
  defaultFormat?: VideoFormat;
  // Max seconds a single image/video can stay on screen before being swapped.
  // The visuals pipeline splits long segments into chunks of this length.
  maxMediaDurationSeconds?: number;
  visualSourceMix?: VisualSourceMix;
  visualPacing?: VisualPacingSettings;

  /** Prioridade de geracao por etapa. Ausente = 'auto' (padrao da plataforma). */
  generationPriority?: GenerationPriority;
  /**
   * Modelo do Hermes para este projeto, no formato "provider|modelo"
   * (ex.: "gemini|gemini-2.5-pro"). Ausente = usa o padrao do painel.
   * So vale quando alguma etapa estiver em Hermes.
   */
  hermesModel?: string | null;
  /**
   * Skill do Hermes para este projeto (ex.: "video-blender"). Ausente = usa o
   * padrao do painel. So vale quando alguma etapa estiver em Hermes.
   */
  hermesSkill?: string | null;
  /** Preset de voz/trilha. Ausente ou 'project' = usa defaultVoice/defaultTone. */
  audioStyle?: AudioStyleId;

  usedIdeas?: string[];
  ideas?: ProjectIdea[];

  library?: LibraryItem[];

  scheduleSettings?: ScheduleSettings;

  // Auto-Shorts: generate and post a Short after each full video
  autoGenerateShorts?: boolean;

  videos: Video[];
  
  isYoutubeConnected?: boolean;
  youtubeChannelData?: YouTubeChannel;
  autopilotLockedUntil?: string | null;
  autopilotLockedBy?: string | null;
  // NOTE: youtubeAccessToken was removed from Project.
  // OAuth tokens are NOT domain data — they live exclusively in AuthContext
  // and are never serialized into projects or synced to Supabase.
}

export interface GenerateScriptParams {
  channelTheme: string;
  topic: string;
  tone: string;
  targetDuration: VideoDuration;
  language?: string; 
  additionalContext?: string;
  libraryContext?: string;
  visualPacing?: VisualPacingSettings;
  onProgress?: (text: string) => void;
}
