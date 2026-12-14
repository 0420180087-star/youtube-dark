import { expect, it } from 'vitest';
import { isFutureSchedule, publicationResult, scheduleInput, scopedChannelToken } from './publication';

it('bloqueia horários passados, vazios ou que venceram durante a renderização', () => {
  const now = Date.parse('2026-12-10T17:00:00Z');
  expect(isFutureSchedule('', now)).toBe(false);
  expect(isFutureSchedule('2026-12-10T13:59', now)).toBe(false);
  expect(isFutureSchedule('2026-12-10T14:00', now)).toBe(false);
  expect(isFutureSchedule('2026-12-10T14:01', now)).toBe(true);
});

it('recupera a data de Brasília mesmo quando já é outro dia em UTC', () => {
  const result = publicationResult('url', '2026-12-31T23:30');
  expect(result).toEqual({ status: 'SCHEDULED', youtubeUrl: 'url', scheduledDate: '2027-01-01T02:30:00.000Z' });
  expect(scheduleInput(result.scheduledDate)).toBe('2026-12-31T23:30');
  expect(publicationResult('url', '').scheduledDate).toBeUndefined();
  expect(() => publicationResult('url', '2026-02-31T09:00')).toThrow();
});

it('recusa token de outro canal, projeto ou destino desconhecido', () => {
  const result = { project_id: 'a', youtube_channel_id: 'canal', access_token: 'exemplo' };
  expect(scopedChannelToken(result, 'a', 'canal')).toBe('exemplo');
  expect(scopedChannelToken(result, 'a', 'outro')).toBeNull();
  expect(scopedChannelToken(result, 'b', 'canal')).toBeNull();
  expect(scopedChannelToken({ access_token: 'x' }, '', '')).toBeNull();
});
