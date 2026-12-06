import { describe, expect, it } from 'vitest';
import { buildVisualSlotPlan, buildSlotVisualPrompt } from './visualSceneService';

describe('shared visual slot planning', () => {
  it('keeps every media slot within the configured maximum and preserves exact segment indices', () => {
    const segments = [{
      sectionTitle: 'A filosofia de Descartes',
      narratorText: 'No século XVII, Descartes questionou as certezas de sua época.',
      visualDescriptions: ['René Descartes in a 17th-century study', 'Handwritten philosophical manuscript', 'Antique map and open book'],
      estimatedDuration: 12,
    }];
    const slots = buildVisualSlotPlan(segments, [4], [12], 6, 'filosofia', 3);

    expect(slots).toHaveLength(3);
    expect(slots.map((slot) => slot.segmentIndex)).toEqual([3, 3, 3]);
    expect(slots.map((slot) => slot.startTime)).toEqual([4, 8, 12]);
    expect(slots.every((slot) => slot.duration <= 6)).toBe(true);
    expect(slots[0]?.prompt).toContain('period-appropriate portrait');
  });

  it('adds period-specific search context for historical narration', () => {
    const prompt = buildSlotVisualPrompt(
      { sectionTitle: 'Descartes', narratorText: 'O filósofo francês viveu no século XVII.' },
      'Descartes portrait', 0, 0, 1, 'filosofia',
    );
    expect(prompt).toContain('archival engraving');
    expect(prompt).toContain('avoid modern luxury interiors');
  });

  it('uses the configured image-rate range and style to change pacing consistently', () => {
    const segments = [{
      sectionTitle: 'A new idea', narratorText: 'A clear explanation.', visualDescriptions: ['A person opening an old book'], estimatedDuration: 10,
    }];
    const staticSlots = buildVisualSlotPlan(segments, [0], [10], 6, 'education', 0, 500, {
      minImagesPer5Sec: 1, maxImagesPer5Sec: 2, style: 'static',
    });
    const fastSlots = buildVisualSlotPlan(segments, [0], [10], 6, 'education', 0, 500, {
      minImagesPer5Sec: 1, maxImagesPer5Sec: 2, style: 'fast-cuts',
    });
    const timeLimitedSlots = buildVisualSlotPlan(segments, [0], [10], 2, 'education', 0, 500, {
      minImagesPer5Sec: 1, maxImagesPer5Sec: 2, style: 'static',
    });

    expect(staticSlots).toHaveLength(2);
    expect(fastSlots).toHaveLength(4);
    expect(fastSlots[0]?.prompt).toContain('energetic, clearly distinct shots');
    expect(fastSlots.every((slot) => slot.duration <= 2.5)).toBe(true);
    expect(timeLimitedSlots).toHaveLength(5);
    expect(timeLimitedSlots.every((slot) => slot.duration <= 2)).toBe(true);
  });
});