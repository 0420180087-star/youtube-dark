/**
 * Preferencias de geracao POR PROJETO.
 *
 * Duas coisas independentes:
 *  1. Quem gera (generationPriority): padrao da plataforma (Pexels/Gemini para
 *     imagem, Gemini TTS para voz) ou um agente local (OpenCode/Hermes) na
 *     fila do agent-gateway. O pipeline SEMPRE tenta o agente escolhido
 *     primeiro e, se ele nao assumir/entregar dentro do prazo, cai sozinho no
 *     padrao — video nenhum fica parado.
 *  2. Como soa (audioStyle): presets de voz + tom + trilha. 'project' mantem
 *     defaultVoice/defaultTone exatamente como estavam.
 */
import { AudioStyleId, GenerationPriority, GenerationProvider, Project } from '../types';

export const GENERATION_PROVIDER_LABELS: Record<GenerationProvider, string> = {
  auto: 'Padrao do projeto (Gemini/Pexels)',
  opencode: 'OpenCode',
  hermes: 'Hermes',
};

/** Prioridade efetiva de uma etapa; ausente/invalida = 'auto'. */
export function resolveGenerationProvider(
  priority: Partial<GenerationPriority> | null | undefined,
  stage: keyof GenerationPriority = 'images',
): GenerationProvider {
  const value = priority?.[stage];
  return value === 'opencode' || value === 'hermes' ? value : 'auto';
}

export interface AudioStylePreset {
  id: AudioStyleId;
  label: string;
  description: string;
  /** Voz do Gemini TTS (mesmo conjunto aceito por generateVoiceover). */
  voice?: string;
  /** Tom que o TTS usa para escolher a interpretacao. */
  tone?: string;
  /** Tom usado SO na trilha procedural (nao muda o roteiro). */
  musicTone?: string;
}

export const AUDIO_STYLES: AudioStylePreset[] = [
  {
    id: 'project',
    label: 'Do projeto',
    description: 'Usa a voz e o tom definidos no projeto, sem preset.',
  },
  {
    id: 'cinematic-dark',
    label: 'Cinematografico sombrio',
    description: 'Voz grave e pausada, tensao crescente, trilha escura.',
    voice: 'Fenrir',
    tone: 'Suspenseful and Dark',
    musicTone: 'Dark',
  },
  {
    id: 'suspense',
    label: 'Suspense / true crime',
    description: 'Narracao quase sussurrada, ritmo investigativo, clima de mistério.',
    voice: 'Charon',
    tone: 'Suspenseful and Dark',
    musicTone: 'Suspense',
  },
  {
    id: 'documentary',
    label: 'Documentario',
    description: 'Voz calma e autoritaria, ritmo medido, trilha ambiente.',
    voice: 'Charon',
    tone: 'Documentary and Historical',
    musicTone: 'Documentary',
  },
  {
    id: 'energetic',
    label: 'Energetico',
    description: 'Voz inspiradora e acelerada, boa para retencao e shorts.',
    voice: 'Puck',
    tone: 'Energetic and Motivating',
    musicTone: 'Energetic',
  },
  {
    id: 'warm-story',
    label: 'Narrativa calorosa',
    description: 'Voz acolhedora e emocional, boa para historias e explicacoes.',
    voice: 'Aoede',
    tone: 'Warm and Emotional',
    musicTone: 'Warm',
  },
];

const AUDIO_STYLE_BY_ID = new Map(AUDIO_STYLES.map((s) => [s.id, s]));

export function getAudioStylePreset(id?: AudioStyleId | null): AudioStylePreset | null {
  if (!id || id === 'project') return null;
  return AUDIO_STYLE_BY_ID.get(id) || null;
}

/** Voz + tom + trilha efetivos, ja considerando o preset escolhido. */
export function resolveAudioProfile(project?: Pick<Project, 'audioStyle' | 'defaultVoice' | 'defaultTone'> | null): {
  voice: string;
  tone: string;
  musicTone: string;
} {
  const preset = getAudioStylePreset(project?.audioStyle);
  return {
    voice: preset?.voice || project?.defaultVoice || 'Fenrir',
    tone: preset?.tone || project?.defaultTone || 'Cinematic',
    musicTone: preset?.musicTone || project?.defaultTone || 'Dark',
  };
}

/** Prioridade efetiva de uma etapa ('auto' quando nada foi escolhido). */
export function providerForProject(
  project?: { generationPriority?: Partial<GenerationPriority> } | null,
  stage: keyof GenerationPriority = 'images',
): GenerationProvider {
  return resolveGenerationProvider(project?.generationPriority, stage);
}

/** true quando o projeto pediu um agente local para esta etapa. */
export function wantsAgent(
  project?: Pick<Project, 'generationPriority'> | null,
  stage: keyof GenerationPriority = 'images',
): boolean {
  return providerForProject(project, stage) !== 'auto';
}
