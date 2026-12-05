import { describe, expect, it } from 'vitest';
import { buildQueryVariants } from './pexelsService';

describe('contextual stock-media search queries', () => {
  it('puts named historical subjects ahead of emotional stock metaphors', () => {
    const queries = buildQueryVariants(
      'Descartes escreveu sobre a dúvida e a razão no século XVII.',
      'Descartes e a dúvida',
      'Documentary Style',
      'filosofia',
    );

    expect(queries[0]).toContain('Descartes');
    expect(queries.some((query) => query.includes('historical portrait'))).toBe(true);
    expect(queries.some((query) => query.includes('manuscript'))).toBe(true);
  });
});