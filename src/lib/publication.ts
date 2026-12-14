import { ProjectStatus } from '../types';
import { dateKey, formatTime, zonedDateTimeToUtc } from './datetime';

export function scheduleInput(instant?: string) {
  if (!instant) return '';
  const date = new Date(instant);
  return Number.isFinite(date.getTime()) ? `${dateKey(date)}T${formatTime(date)}` : '';
}

export function isFutureSchedule(localTime: string, now = Date.now()) {
  const date = zonedDateTimeToUtc(localTime);
  return !!date && date.getTime() > now && scheduleInput(date.toISOString()) === localTime;
}

export function publicationResult(url: string, localTime: string) {
  const date = localTime ? zonedDateTimeToUtc(localTime) : null;
  if (localTime && (!date || scheduleInput(date.toISOString()) !== localTime)) {
    throw new Error('Data de agendamento inválida.');
  }
  return {
    youtubeUrl: url,
    status: date ? ProjectStatus.SCHEDULED : ProjectStatus.PUBLISHED,
    scheduledDate: date?.toISOString(),
  };
}

export function scopedChannelToken(result: { project_id?: string; youtube_channel_id?: string; access_token?: string },
  projectId: string, channelId: string) {
  return projectId && channelId && result.project_id === projectId && result.youtube_channel_id === channelId
    ? result.access_token || null : null;
}
