import React, { useState, useEffect } from 'react';
import { useProjects } from '../context/ProjectContext';
import { ProjectCard } from '../components/ProjectCard';
import { CreateProjectModal } from '../components/CreateProjectModal';
import { PageHeader } from '../components/PageHeader';
import { EmptyState } from '../components/EmptyState';
import { getUserSettings } from '../services/userDataService';
import { LoadingState } from '../components/LoadingState';
import { Project, ProjectStatus } from '../types';
import { Search, Plus, X, Layers } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { strings } from '../lib/strings';

type SortBy = 'recent' | 'name' | 'videos';

/** Minúsculas sem acentos, para a busca achar "animacao" em "Animação". */
const normalizeText = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Última atividade do projeto: criação ou vídeo criado/atualizado mais recente. */
const lastActivity = (p: Project) =>
  Math.max(
    new Date(p.createdAt).getTime() || 0,
    ...(p.videos || []).map((v) => Math.max(new Date(v.updatedAt).getTime() || 0, new Date(v.createdAt).getTime() || 0)),
  );

export const ProjectsList: React.FC = () => {
  const { projects, addProject, isLoading } = useProjects();
  const navigate = useNavigate();
  // Busca e ordenação vivem na URL (?q=&sort=): sobrevivem a voltar/recarregar.
  // Atualizações usam replace para não encher o histórico a cada tecla.
  const [searchParams, setSearchParams] = useSearchParams();
  const searchQuery = searchParams.get('q') ?? '';
  const sortParam = searchParams.get('sort');
  const sortBy: SortBy = sortParam === 'name' || sortParam === 'videos' ? sortParam : 'recent';

  const updateParams = (patch: { q?: string; sort?: SortBy }) => {
    const next = new URLSearchParams(searchParams);
    if (patch.q !== undefined) {
      if (patch.q) next.set('q', patch.q); else next.delete('q');
    }
    if (patch.sort !== undefined) {
      if (patch.sort !== 'recent') next.set('sort', patch.sort); else next.delete('sort');
    }
    setSearchParams(next, { replace: true });
  };
  const setSearchQuery = (value: string) => updateParams({ q: value });

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [needsKey, setNeedsKey] = useState(false);
  useEffect(() => {
    let live = true;
    getUserSettings().then(data => {
      if (live) setNeedsKey(!data?.gemini_api_keys?.length && !import.meta.env.VITE_GEMINI_API_KEY && !import.meta.env.VITE_API_KEY);
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  const videos = projects.flatMap(p => p.videos);
  const count = (value: ProjectStatus) => videos.filter(v => v.status === value).length;
  const first = projects[0];
  const copy = strings.projects;

  const normalizedQuery = normalizeText(searchQuery.trim());
  const filteredProjects = projects.filter((p) =>
    !normalizedQuery ||
    normalizeText(p.title).includes(normalizedQuery) ||
    normalizeText(p.description || '').includes(normalizedQuery) ||
    normalizeText(p.youtubeChannelData?.title || '').includes(normalizedQuery));

  const sortedProjects = [...filteredProjects].sort((a, b) => {
    if (sortBy === 'name') return a.title.localeCompare(b.title, 'pt-BR');
    if (sortBy === 'videos') return (b.videos?.length || 0) - (a.videos?.length || 0);
    return lastActivity(b) - lastActivity(a);
  });

  const handleCreate = (title: string, description: string) => {
    const project = addProject(title, description);
    setIsModalOpen(false);
    navigate(`/project/${project.id}`);
  };

  if (isLoading) {
    return <LoadingState message={strings.projects.loading} />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Layers}
        title={strings.projects.title}
        actions={
          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-brand px-5 py-3 font-bold text-brand-foreground shadow-lg shadow-brand/20 transition-colors hover:bg-brand-strong md:w-auto"
          >
            <Plus aria-hidden="true" className="h-5 w-5" />
            {strings.projects.newProject}
          </button>
        }
      />

      {(!first || needsKey || !projects.some(p => p.youtubeChannelData?.id)) && (
        <div className="surface-card flex flex-wrap items-center gap-x-5 gap-y-2 p-4 text-sm">
          <strong>{copy.setup}</strong>
          {needsKey && <Link className="action-link" to="/settings?tab=apis">{copy.addKey}</Link>}
          {!first ? <span>{copy.emptyBody}</span> : !projects.some(p => p.youtubeChannelData?.id) &&
            <Link className="action-link" to={`/project/${first.id}?tab=settings&section=channel`}>{copy.linkChannel}</Link>}
        </div>
      )}
      {first && <>
      <div className="ds-stats">
        <span><b>{videos.length}</b> {copy.videos}</span>
        <Link to="/scheduler?view=list"><b>{count(ProjectStatus.SCHEDULED)}</b> {copy.scheduled}</Link>
        <Link to="/scheduler?view=ready"><b>{count(ProjectStatus.VIDEO_GENERATED)}</b> {copy.ready}</Link>
        <Link to="/automation?tab=runs"><b>{count(ProjectStatus.STANDBY)}</b> {copy.waiting}</Link>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
          <label htmlFor="projects-search" className="sr-only">{strings.projects.searchLabel}</label>
          <input
            id="projects-search"
            type="search"
            placeholder={strings.projects.searchPlaceholder}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="min-h-[48px] w-full rounded-xl border border-border bg-background py-3 pl-12 pr-12 text-foreground outline-none transition-all placeholder:text-subtle focus:border-brand focus:ring-2 focus:ring-brand/40"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label={strings.common.clearSearch}
              className="absolute right-1 top-1/2 flex min-h-[44px] min-w-[44px] -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="projects-sort" className="whitespace-nowrap text-sm text-muted-foreground">
            {strings.projects.sortLabel}
          </label>
          <select
            id="projects-sort"
            value={sortBy}
            onChange={(e) => updateParams({ sort: e.target.value as SortBy })}
            className="min-h-[48px] rounded-xl border border-border bg-background px-3 py-3 text-sm text-foreground outline-none focus:border-brand focus:ring-2 focus:ring-brand/40"
          >
            <option value="recent">{strings.projects.sortRecent}</option>
            <option value="name">{strings.projects.sortName}</option>
            <option value="videos">{strings.projects.sortVideos}</option>
          </select>
        </div>
      </div>

      {sortedProjects.length === 0 ? (
          <EmptyState
            icon={Search}
            title={strings.projects.emptySearchTitle(searchQuery.trim())}
            description={strings.projects.emptySearchBody}
            action={
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-border px-5 py-3 font-bold text-foreground transition-colors hover:bg-secondary"
              >
                <X aria-hidden="true" className="h-4 w-4" />
                {strings.common.clearSearch}
              </button>
            }
          />
      ) : (
        <div className="ds-project-grid" aria-live="polite">
          {sortedProjects.map((project) => (
            <ProjectCard key={project.id} project={project} />
          ))}
        </div>
      )}</> }

      <CreateProjectModal open={isModalOpen} onClose={() => setIsModalOpen(false)} onCreate={handleCreate} />
    </div>
  );
};
