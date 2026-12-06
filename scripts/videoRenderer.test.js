import { describe, expect, it } from 'vitest';
import { getClipDuration } from './videoRenderer.js';

describe('FFmpeg visual slot duration', () => {
  it('preserves fast-cut slots shorter than two seconds instead of stretching them', () => {
    expect(getClipDuration({ duration: 0.5 }, { estimatedDuration: 5 })).toBe(0.5);
    expect(getClipDuration({ duration: 2.5 }, { estimatedDuration: 5 })).toBe(2.5);
  });
});