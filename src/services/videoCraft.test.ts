import { describe, expect, it } from 'vitest';
import {
  buildAssSubtitleScript,
  buildSegmentStarts,
  buildVideoCaptionCues,
  getCaptionWindow,
  normalizeConceptCards,
  normalizeNarrationSpeed,
} from './videoCraft';

describe('shared video craft rules', () => {
  it('keeps narration speed in the supported 1.0x–1.4x range and defaults to 1.15x', () => {
    expect(normalizeNarrationSpeed(undefined)).toBe(1.15);
    expect(normalizeNarrationSpeed(0.7)).toBe(1);
    expect(normalizeNarrationSpeed(1.8)).toBe(1.4);
  });

  it('places each segment after its measured speech and breathing gap', () => {
    expect(buildSegmentStarts([3, 5, 2], 0.4)).toEqual([0, 3.4, 8.8]);
  });

  it('builds word cues inside each segment and highlights the active word', () => {
    const segments = [{ narratorText: 'A dúvida muda tudo.' }, { narratorText: 'A razão vem depois.' }];
    const cues = buildVideoCaptionCues(segments, [0, 2.4], [2, 2]);
    expect(cues).toHaveLength(8);
    expect(cues[0]?.start).toBe(0);
    expect(cues[3]?.end).toBe(2);
    expect(getCaptionWindow(cues, 0.1).filter((cue) => cue.active).map((cue) => cue.text)).toEqual(['A']);
  });

  it('emits timed karaoke captions and only valid concept cards', () => {
    const cards = normalizeConceptCards([
      { segmentIndex: 0, title: 'Dualismo', items: ['mente', 'corpo'], relationship: '↔' },
      { segmentIndex: 9, title: 'Fora do roteiro', items: ['x', 'y'] },
    ], 1);
    const cues = buildVideoCaptionCues([{ narratorText: 'Mente e corpo.' }], [0], [3]);
    const ass = buildAssSubtitleScript(cues, cards, 1080, 1920);
    expect(cards).toHaveLength(1);
    expect(ass).toContain('PlayResX: 1080');
    expect(ass).toContain('Dialogue: 0');
    expect(ass).toContain('\\k');
    expect(ass).toContain('Dialogue: 1');
  });
});