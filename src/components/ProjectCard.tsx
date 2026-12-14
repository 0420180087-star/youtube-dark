import React from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, Film, Settings2, Youtube } from 'lucide-react';
import { Project } from '../types';
import { isUsableImageUrl } from '../services/projectSync';
import { formatDateTime } from '../lib/datetime';
import { strings } from '../lib/strings';

export function ProjectCard({ project }: { project: Project }) {
  const { title, id, videos = [], youtubeChannelData: channel, scheduleSettings: schedule } = project;
  const latest = [...videos].sort((a,b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const image = latest.map(video => isUsableImageUrl(video.thumbnailUrl) ? video.thumbnailUrl :
    video.visualScenes?.find(scene => isUsableImageUrl(scene.imageUrl))?.imageUrl).find(Boolean);
  const url = `/project/${id}`;
  const copy = strings.projects;
  const active = schedule?.autoGenerate;
  const seed = [...title].reduce((n,c) => n + c.charCodeAt(0), 0);
  return <article className="ds-card">
    <Link to={url} className="block" aria-label={`${copy.open} ${title}`}>
      <div className={`ds-cover ${['tone-0', 'tone-1', 'tone-2', 'tone-3'][seed % 4]}`}>
        {image ? <img src={image} alt="" loading="lazy" /> :
          <svg aria-hidden="true" viewBox="0 0 360 140" preserveAspectRatio="none">
            {Array.from({ length: 28 }, (_, i) =>
              <path key={i} d={`M-10 ${110 + i*2} C110 ${40-i*4}, 195 ${196-i*2}, 380 ${seed%45+i*3-25}`} />)}
          </svg>}
        <span><Film size={14} aria-hidden="true" />{videos.length} {videos.length === 1 ? copy.video : copy.videos}</span>
      </div>
      <h2 className="truncate px-5 pt-4 text-lg font-semibold">{title}</h2>
    </Link>
    <div className="px-5 pb-4">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Youtube size={17} aria-hidden="true" />
        {channel?.id ? <span className="truncate">{channel.title}</span> :
          <Link className="action-link" to={`${url}?tab=settings&section=channel`}>{copy.channelMissing}</Link>}
        <Link aria-label={`${copy.adjust}: ${title}`} className="ml-auto grid size-11 shrink-0 place-items-center rounded-lg hover:bg-secondary" to={`${url}?tab=settings`}><Settings2 size={17}/></Link>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
        <span className="flex items-center gap-2"><i className={`size-2 rounded-full ${active ? 'bg-success' : 'bg-subtle'}`} />{active ? copy.automate : copy.paused}</span>
        {active && schedule.nextScheduledRun && <span className="inline-flex items-center gap-1" title={copy.next}>
          <CalendarClock size={14} /> {formatDateTime(schedule.nextScheduledRun)}
        </span>}
      </div>
    </div>
  </article>;
}
