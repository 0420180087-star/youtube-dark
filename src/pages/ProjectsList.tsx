import React, { useState } from 'react';
import { useProjects } from '../context/ProjectContext';
import { ProjectCard } from '../components/ProjectCard';
import { CreateProjectModal } from '../components/CreateProjectModal';
import { PageHeader } from '../components/PageHeader';
import { EmptyState } from '../components/EmptyState';
import { LoadingState } from '../components/LoadingState';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Project } from '../types';
import { Search, Plus, X, Layers } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from '../hooks/use-toast';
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
  const { projects, addProject, deleteProject, isLoading } = useProjects();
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
  const [projectToDelete, setProjectToDelete] = useState<Project | null>(null);

  const normalizedQuery = normalizeText(searchQuery.trim());
  const filteredProjects = projects.filter((p) =>
    !normalizedQuery ||
    normalizeText(p.title).includes(normalizedQuery) ||
    (p.description ? normalizeText(p.description).includes(normalizedQuery) : false),
  );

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

  const handleDeleteClick = (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const project = projects.find((p) => p.id === id);
    if (project) setProjectToDelete(project);
  };

  const confirmDelete = () => {
    if (!projectToDelete) return;
    const title = projectToDelete.title;
    deleteProject(projectToDelete.id);
    setProjectToDelete(null);
    toast({ title: 'Projeto excluído', description: strings.feedback.projectDeleted(title) });
  };

  if (isLoading) {
    return <LoadingState message={strings.projects.loading} />;
  }

  return (
    <div className="flex min-h-full flex-col space-y-8">
      <PageHeader
        icon={Layers}
        title={strings.projects.title}
        description={strings.projects.description}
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

      {/* Busca e ordenação */}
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

      <p aria-live="polite" className="-mt-4 text-sm text-muted-foreground">
        {projects.length === 0
          ? strings.projects.count(0)
          : searchQuery.trim()
            ? strings.projects.countFiltered(sortedProjects.length, projects.length, searchQuery.trim())
            : strings.projects.count(projects.length)}
      </p>

      {/* Grade de projetos */}
      {sortedProjects.length === 0 ? (
        projects.length === 0 ? (
          <EmptyState
            icon={Layers}
            title={strings.projects.emptyTitle}
            description={strings.projects.emptyBody}
            action={
              <button
                type="button"
                onClick={() => setIsModalOpen(true)}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-brand px-5 py-3 font-bold text-brand-foreground transition-colors hover:bg-brand-strong"
              >
                <Plus aria-hidden="true" className="h-4 w-4" />
                {strings.projects.newProject}
              </button>
            }
          />
        ) : (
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
        )
      ) : (
        <div className="grid grid-cols-1 gap-6 pb-10 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {sortedProjects.map((project) => (
            <ProjectCard key={project.id} project={project} onDelete={handleDeleteClick} />
          ))}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(projectToDelete)}
        onOpenChange={(open) => { if (!open) setProjectToDelete(null); }}
        title={strings.projects.deleteTitle}
        description={projectToDelete ? strings.projects.deleteBody(projectToDelete.title) : ''}
        confirmLabel={strings.projects.deleteConfirm}
        onConfirm={confirmDelete}
        destructive
      />

      <CreateProjectModal open={isModalOpen} onClose={() => setIsModalOpen(false)} onCreate={handleCreate} />
    </div>
  );
};
