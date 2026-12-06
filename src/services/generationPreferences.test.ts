import { describe, expect, it } from 'vitest';
import { AUDIO_STYLES, getAudioStylePreset, providerForProject, resolveAudioProfile } from './generationPreferences';

describe('generationPreferences', () => {
  it('mantem voz e tom do projeto quando o estilo e "project"', () => {
    const profile = resolveAudioProfile({
      audioStyle: 'project',
      defaultVoice: 'Kore',
      defaultTone: 'Documentary',
    });
    expect(profile).toEqual({ voice: 'Kore', tone: 'Documentary', musicTone: 'Documentary' });
  });

  it('sem estilo definido tambem preserva o projeto (compatibilidade)', () => {
    const profile = resolveAudioProfile({ defaultVoice: 'Zephyr' });
    expect(profile.voice).toBe('Zephyr');
    expect(profile.tone).toBe('Cinematic');
    expect(profile.musicTone).toBe('Dark');
  });

  it('aplica o preset escolhido em voz, tom e trilha', () => {
    const profile = resolveAudioProfile({ audioStyle: 'energetic', defaultVoice: 'Fenrir', defaultTone: 'Dark' });
    const preset = getAudioStylePreset('energetic')!;
    expect(profile.voice).toBe(preset.voice);
    expect(profile.tone).toBe(preset.tone);
    expect(profile.musicTone).toBe(preset.musicTone);
  });

  it('todos os presets definem voz, tom e trilha', () => {
    for (const style of AUDIO_STYLES.filter((s) => s.id !== 'project')) {
      expect(style.voice, style.id).toBeTruthy();
      expect(style.tone, style.id).toBeTruthy();
      expect(style.musicTone, style.id).toBeTruthy();
    }
  });

  it('resolve a prioridade por etapa e cai em "auto" no que faltar', () => {
    const priority = { images: 'hermes' as const };
    expect(providerForProject({ generationPriority: priority }, 'images')).toBe('hermes');
    expect(providerForProject({ generationPriority: priority }, 'audio')).toBe('auto');
    expect(providerForProject(null, 'images')).toBe('auto');
    expect(providerForProject({ generationPriority: { images: 'auto', audio: 'opencode' } }, 'audio')).toBe('opencode');
  });
});
