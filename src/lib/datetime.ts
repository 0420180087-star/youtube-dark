/**
 * datetime.ts — datas e horas do app no fuso de São Paulo.
 *
 * Regras:
 *  - a UI sempre mostra o horário de Brasília, mesmo que o dispositivo esteja
 *    em outro fuso (o dono agenda pensando no horário local dele);
 *  - `datetime-local` continua sendo a hora de parede digitada pelo dono;
 *    `zonedDateTimeToUtc` converte essa hora de São Paulo para o instante UTC
 *    enviado ao YouTube;
 *  - tudo é função pura (Intl), sem dependências novas.
 */

export const APP_TIME_ZONE = 'America/Sao_Paulo';

const partsFormatter = (timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const readParts = (date: Date, timeZone: string): ZonedParts => {
  const map: Record<string, string> = {};
  for (const part of partsFormatter(timeZone).formatToParts(date)) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
};

/** Partes da data/hora no fuso informado (padrão: São Paulo). */
export const getZonedParts = (date: Date, timeZone: string = APP_TIME_ZONE): ZonedParts =>
  readParts(date, timeZone);

/** Chave estável YYYY-MM-DD no fuso (para comparar dias sem hora). */
export const dateKey = (date: Date, timeZone: string = APP_TIME_ZONE): string => {
  const { year, month, day } = readParts(date, timeZone);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

/** Lê "YYYY-MM-DDTHH:mm" (datetime-local). Devolve null se não casar. */
export const parseLocalDateTime = (value: string): ZonedParts | null => {
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return { year, month, day, hour, minute, second: 0 };
};

const offsetMs = (date: Date, timeZone: string): number => {
  const { year, month, day, hour, minute, second } = readParts(date, timeZone);
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  return asUtc - date.getTime();
};

/**
 * Converte uma hora de parede (São Paulo) em Date/UTC.
 * Ex.: "2026-12-15T14:00" em America/Sao_Paulo → 2026-12-15T17:00:00.000Z.
 */
export const zonedDateTimeToUtc = (
  value: string,
  timeZone: string = APP_TIME_ZONE,
): Date | null => {
  const parts = parseLocalDateTime(value);
  if (!parts) return null;

  const guess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0);
  const first = new Date(guess);
  const firstOffset = offsetMs(first, timeZone);
  let timestamp = guess - firstOffset;

  // Perto de mudanças de horário de verão o offset pode mudar; reavalia.
  const secondOffset = offsetMs(new Date(timestamp), timeZone);
  if (secondOffset !== firstOffset) timestamp = guess - secondOffset;

  const result = new Date(timestamp);
  return Number.isNaN(result.getTime()) ? null : result;
};

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatter = (timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
  const key = `${timeZone}|${JSON.stringify(options)}`;
  const cached = formatters.get(key);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat('pt-BR', { timeZone, ...options });
  formatters.set(key, created);
  return created;
};

const toDate = (value: string | Date): Date | null => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** 15/12/2026 */
export const formatDate = (value: string | Date, timeZone: string = APP_TIME_ZONE): string => {
  const date = toDate(value);
  return date ? formatter(timeZone, { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date) : '—';
};

/** 15 de dez. de 2026 */
export const formatDateLong = (value: string | Date, timeZone: string = APP_TIME_ZONE): string => {
  const date = toDate(value);
  return date ? formatter(timeZone, { day: '2-digit', month: 'short', year: 'numeric' }).format(date) : '—';
};

/** 14:00 */
export const formatTime = (value: string | Date, timeZone: string = APP_TIME_ZONE): string => {
  const date = toDate(value);
  return date ? formatter(timeZone, { hour: '2-digit', minute: '2-digit' }).format(date) : '—';
};

/** 15/12/2026, 14:00 */
export const formatDateTime = (value: string | Date, timeZone: string = APP_TIME_ZONE): string => {
  const date = toDate(value);
  return date
    ? formatter(timeZone, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
    : '—';
};

/** 15/12 */
export const formatDayMonth = (value: string | Date, timeZone: string = APP_TIME_ZONE): string => {
  const date = toDate(value);
  return date ? formatter(timeZone, { day: '2-digit', month: '2-digit' }).format(date) : '—';
};

/** 15 de dez. */
export const formatMonthDayShort = (value: string | Date, timeZone: string = APP_TIME_ZONE): string => {
  const date = toDate(value);
  return date ? formatter(timeZone, { day: 'numeric', month: 'short' }).format(date) : '—';
};

/** seg., ter., … (com ponto, como o pt-BR usa) */
export const formatWeekdayShort = (value: string | Date, timeZone: string = APP_TIME_ZONE): string => {
  const date = toDate(value);
  return date ? formatter(timeZone, { weekday: 'short' }).format(date) : '—';
};

/** Mesmo dia no fuso informado? */
export const sameDayInTimeZone = (
  a: string | Date,
  b: string | Date,
  timeZone: string = APP_TIME_ZONE,
): boolean => {
  const first = toDate(a);
  const second = toDate(b);
  return Boolean(first && second && dateKey(first, timeZone) === dateKey(second, timeZone));
};
