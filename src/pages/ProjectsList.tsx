import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useProjects } from '../context/ProjectContext';
import { ProjectCard } from '../components/ProjectCard';
import { CreateProjectModal } from '../components/CreateProjectModal';
import { Project } from '../types';
import { Search, Plus, X, SlidersHorizontal, Layers, CheckCircle2 } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';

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
  const [deletedTitle, setDeletedTitle] = useState('');
  const toastTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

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
    if (projectToDelete) {
      deleteProject(projectToDelete.id);
      setDeletedTitle(projectToDelete.title);
      setProjectToDelete(null);
      window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setDeletedTitle(''), 5000);
    }
  };

  if (isLoading) {
    return (
      <div role="status" aria-live="polite" className="flex flex-col items-center justify-center h-full gap-4 text-slate-300" style={{ minHeight: '60vh' }}>
        <div aria-hidden="true" className="w-8 h-8 border-2 border-orange-500 border-t-transparent rounded-full animate-spin" />
        <span className="text-sm">Carregando projetos...</span>
      </div>
    );
  }

  return (
    <div className="space-y-8 min-h-full flex flex-col">
      {/* Cabeçalho */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-slate-900/30 p-6 rounded-2xl border border-slate-800/50 backdrop-blur-sm">
        <div>
          <h1 className="text-3xl font-bold text-white flex items-center gap-3">
            <Layers aria-hidden="true" className="w-8 h-8 text-orange-400" />
            Projetos
          </h1>
          <p className="text-slate-300 mt-1">Seus canais e temas de conteúdo, um projeto para cada um.</p>
        </div>
        <button
          type="button"
          onClick={() => setIsModalOpen(true)}
          className="w-full md:w-auto min-h-[48px] justify-center bg-orange-600 hover:bg-orange-500 text-white px-5 py-3 rounded-xl font-bold flex items-center gap-2 shadow-lg shadow-orange-600/20 transition-all hover:scale-105 active:scale-95"
        >
          <Plus aria-hidden="true" className="w-5 h-5" />
          Novo projeto
        </button>
      </div>

      {/* Busca e ordenação */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search aria-hidden="true" className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400 pointer-events-none" />
          <label htmlFor="projects-search" className="sr-only">Buscar projetos</label>
          <input
            id="projects-search"
            type="search"
            placeholder="Buscar projeto pelo nome ou descrição..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full min-h-[48px] bg-slate-950 border border-slate-800 rounded-xl pl-12 pr-12 py-3 text-white focus:ring-2 focus:ring-orange-500/50 focus:border-orange-500 outline-none transition-all placeholder-slate-400"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Limpar busca"
              className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-300 hover:text-white rounded-lg"
            >
              <X aria-hidden="true" className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="projects-sort" className="text-sm text-slate-300 whitespace-nowrap">Ordenar por</label>
          <select
            id="projects-sort"
            value={sortBy}
            onChange={(e) => updateParams({ sort: e.target.value as SortBy })}
            className="min-h-[48px] bg-slate-950 border border-slate-800 rounded-xl px-3 py-3 text-sm text-white focus:ring-2 focus:ring-orange-500/50 focus:border-orange-500 outline-none"
          >
            <option value="recent">Atividade recente</option>
            <option value="name">Nome (A–Z)</option>
            <option value="videos">Mais vídeos</option>
          </select>
        </div>
      </div>

      <p aria-live="polite" className="text-sm text-slate-300 -mt-4">
        {projects.length === 0
          ? 'Nenhum projeto ainda.'
          : searchQuery.trim()
            ? `${sortedProjects.length} de ${projects.length} projeto(s) para “${searchQuery.trim()}”`
            : `${projects.length} projeto(s)`}
      </p>

      {/* Grade de projetos */}
      {sortedProjects.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center py-20 px-4 border-2 border-dashed border-slate-800 rounded-3xl bg-slate-900/10 text-center">
          <div className="w-16 h-16 bg-slate-800/50 rounded-full flex items-center justify-center mb-4">
            <SlidersHorizontal aria-hidden="true" className="w-8 h-8 text-slate-400" />
          </div>
          {projects.length === 0 ? (
            <>
              <h2 className="text-xl font-bold text-slate-200 mb-2">Nenhum projeto ainda</h2>
              <p className="text-slate-300 max-w-sm">Crie seu primeiro projeto (tema do canal) para começar a organizar e gerar vídeos.</p>
              <button type="button" onClick={() => setIsModalOpen(true)} className="mt-5 min-h-[48px] inline-flex items-center gap-2 bg-orange-600 hover:bg-orange-500 text-white font-bold px-5 py-3 rounded-xl transition-colors">
                <Plus aria-hidden="true" className="w-4 h-4" /> Novo projeto
              </button>
            </>
          ) : (
            <>
              <h2 className="text-xl font-bold text-slate-200 mb-2">Nada encontrado para “{searchQuery.trim()}”</h2>
              <p className="text-slate-300 max-w-sm">Confira a escrita ou limpe a busca para ver todos os projetos.</p>
              <button type="button" onClick={() => setSearchQuery('')} className="mt-5 min-h-[48px] inline-flex items-center gap-2 border border-slate-700 hover:bg-slate-800 text-slate-200 font-bold px-5 py-3 rounded-xl transition-colors">
                <X aria-hidden="true" className="w-4 h-4" /> Limpar busca
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 pb-10">
          {sortedProjects.map((project) => (
            <ProjectCard key={project.id} project={project} onDelete={handleDeleteClick} />
          ))}
        </div>
      )}

      {deletedTitle && (
        <div role="status" aria-live="polite" className="fixed bottom-5 left-1/2 z-[120] flex -translate-x-1/2 items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-5 py-3 text-sm font-medium text-slate-100 shadow-2xl shadow-black/50">
          <CheckCircle2 aria-hidden="true" className="w-5 h-5 text-emerald-400" />
          Projeto “{deletedTitle}” excluído.
        </div>
      )}

      {/* Confirmação de exclusão */}
      {projectToDelete && createPortal(
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={() => setProjectToDelete(null)}></div>
          <div role="alertdialog" aria-modal="true" aria-label="Confirmar exclusão do projeto" className="relative bg-[#0B1121] border border-red-500/20 rounded-2xl w-full max-w-md shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200">
            <div className="p-6 text-center">
              <h2 className="text-xl font-bold text-white mb-2">Excluir projeto?</h2>
              <p className="text-slate-300 text-sm mb-6">
                Tem certeza que deseja excluir o projeto <span className="text-white font-bold">“{projectToDelete.title}”</span>? Esta ação é irreversível e excluirá permanentemente todos os vídeos e dados associados.
              </p>
              <div className="flex gap-3">
                <button type="button" onClick={() => setProjectToDelete(null)} className="flex-1 min-h-[48px] px-4 py-3 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors font-medium">
                  Cancelar
                </button>
                <button type="button" onClick={confirmDelete} className="flex-1 min-h-[48px] bg-red-600 hover:bg-red-500 text-white px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95">
                  Excluir projeto
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      <CreateProjectModal open={isModalOpen} onClose={() => setIsModalOpen(false)} onCreate={handleCreate} />
    </div>
  );
};
