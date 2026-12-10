import { describe, it, expect } from 'vitest';
import {
  APP_TIME_ZONE,
  dateKey,
  formatDate,
  formatDateTime,
  formatTime,
  parseLocalDateTime,
  sameDayInTimeZone,
  zonedDateTimeToUtc,
} from './datetime';

describe('fuso de São Paulo', () => {
  it('converte 14:00 de Brasília para 17:00 UTC', () => {
    const date = zonedDateTimeToUtc('2026-12-15T14:00');
    expect(date?.toISOString()).toBe('2026-12-15T17:00:00.000Z');
  });

  it('lida com a virada do ano', () => {
    const date = zonedDateTimeToUtc('2026-01-01T00:30');
    expect(date?.toISOString()).toBe('2026-01-01T03:30:00.000Z');
  });

  it('rejeita data/hora inválida', () => {
    expect(zonedDateTimeToUtc('não é data')).toBeNull();
    expect(zonedDateTimeToUtc('2026-13-01T10:00')).toBeNull();
    expect(parseLocalDateTime('2026-12-15')).toBeNull();
  });

  it('formata em pt-BR no fuso, independente do dispositivo', () => {
    const utc = '2026-12-15T17:00:00.000Z';
    expect(formatDate(utc)).toBe('15/12/2026');
    expect(formatTime(utc)).toBe('14:00');
    expect(formatDateTime(utc)).toBe('15/12/2026, 14:00');
  });

  it('compara dias no fuso (23:30 UTC já é o dia seguinte em Brasília)', () => {
    const before = '2026-12-16T02:30:00.000Z'; // 15/12 23:30 BRT
    const after = '2026-12-16T03:30:00.000Z'; // 16/12 00:30 BRT
    expect(sameDayInTimeZone(before, after)).toBe(false);
    expect(dateKey(new Date(before))).toBe('2026-12-15');
    expect(dateKey(new Date(after))).toBe('2026-12-16');
  });

  it('expõe o fuso padrão do app', () => {
    expect(APP_TIME_ZONE).toBe('America/Sao_Paulo');
  });
});
