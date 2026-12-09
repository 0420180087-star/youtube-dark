import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { useProjects } from '../context/ProjectContext';
import { ProjectCard } from '../components/ProjectCard';
import { Project, ProjectStatus } from '../types';
import { Search, Filter, Plus, Film, X, Youtube, SlidersHorizontal, Layers, AlertOctagon, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

export const ProjectsList: React.FC = () => {
  const { projects, addProject, deleteProject, isLoading } = useProjects();
  const navigate = useNavigate();
  
  // UI State
  const [searchQuery, setSearchQuery] = useState('');
  // Ordenação só visual, sobre os projetos já carregados (sem mudar dados).
  const [sortBy, setSortBy] = useState<'recent' | 'name' | 'videos'>('recent');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [projectToDelete, setProjectToDelete] = useState<Project | null>(null);

  // New Project State
  const [channelTheme, setChannelTheme] = useState('');
  const [description, setDescription] = useState('');

  // Filter Logic
  const filteredProjects = projects.filter(p => {
    return p.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
           (p.description && p.description.toLowerCase().includes(searchQuery.toLowerCase()));
  });

  const sortedProjects = [...filteredProjects].sort((a, b) => {
    if (sortBy === 'name') return a.title.localeCompare(b.title, 'pt-BR');
    if (sortBy === 'videos') return (b.videos?.length || 0) - (a.videos?.length || 0);
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!channelTheme) return;
    const project = addProject(channelTheme, description);
    setIsModalOpen(false);
    navigate(`/project/${project.id}`);
  };

  const handleDeleteClick = (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const project = projects.find(p => p.id === id);
    if (project) setProjectToDelete(project);
  };

  const confirmDelete = () => {
    if (projectToDelete) {
      deleteProject(projectToDelete.id);
      setProjectToDelete(null);
    }
  };

  if (isLoading) {
    return (
      <div role="status" aria-live="polite" className="flex flex-col items-center justify-center h-full gap-4 text-slate-400" style={{ minHeight: '60vh' }}>
        <div aria-hidden="true" className="w-8 h-8 border-2 border-orange-500 border-t-transparent rounded-full animate-spin" />
        <span className="text-sm">Carregando projetos...</span>
      </div>
    );
  }

  return (
    <div className="space-y-8 min-h-full flex flex-col">
      {/* Header & Controls */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-slate-900/30 p-6 rounded-2xl border border-slate-800/50 backdrop-blur-sm">
        <div>
          <h1 className="text-3xl font-bold text-white flex items-center gap-3">
            <Layers className="w-8 h-8 text-orange-400" />
            Niche Library
          </h1>
          <p className="text-slate-400 mt-1">Manage your different YouTube channels and content themes.</p>
        </div>

        <button
          type="button"
          onClick={() => setIsModalOpen(true)}
          className="w-full md:w-auto min-h-[48px] justify-center bg-orange-600 hover:bg-orange-500 text-white px-5 py-3 rounded-xl font-bold flex items-center gap-2 shadow-lg shadow-orange-600/20 transition-all hover:scale-105 active:scale-95"
        >
          <Plus className="w-5 h-5" />
          New Channel Theme
        </button>
      </div>

      {/* Filters Bar */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search aria-hidden="true" className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400 pointer-events-none" />
          <label htmlFor="projects-search" className="sr-only">Buscar projetos</label>
          <input
            id="projects-search"
            type="search"
            placeholder="Search niches..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full min-h-[48px] bg-slate-950 border border-slate-800 rounded-xl pl-12 pr-12 py-3 text-white focus:ring-2 focus:ring-orange-500/50 focus:border-orange-500 outline-none transition-all placeholder-slate-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Limpar busca"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-white rounded-lg"
            >
              <X aria-hidden="true" className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="projects-sort" className="text-sm text-slate-400 whitespace-nowrap flex items-center gap-1.5">
            <Filter aria-hidden="true" className="w-4 h-4" /> Ordenar
          </label>
          <select
            id="projects-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'recent' | 'name' | 'videos')}
            className="min-h-[48px] bg-slate-950 border border-slate-800 rounded-xl px-3 py-3 text-sm text-white focus:ring-2 focus:ring-orange-500/50 focus:border-orange-500 outline-none"
          >
            <option value="recent">Mais recentes</option>
            <option value="name">Nome (A–Z)</option>
            <option value="videos">Mais vídeos</option>
          </select>
        </div>
      </div>

      <p aria-live="polite" className="text-sm text-slate-400 -mt-4">
        {projects.length === 0
          ? 'Nenhum projeto ainda.'
          : searchQuery
            ? `${sortedProjects.length} de ${projects.length} projeto(s) para “${searchQuery}”`
            : `${projects.length} projeto(s)`}
      </p>

      {/* Projects Grid */}
      {sortedProjects.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center py-20 px-4 border-2 border-dashed border-slate-800 rounded-3xl bg-slate-900/10 text-center">
           <div className="w-16 h-16 bg-slate-800/50 rounded-full flex items-center justify-center mb-4">
              <SlidersHorizontal aria-hidden="true" className="w-8 h-8 text-slate-400" />
           </div>
           {projects.length === 0 ? (
             <>
               <h3 className="text-xl font-bold text-slate-200 mb-2">Nenhum projeto ainda</h3>
               <p className="text-slate-400 max-w-sm">Crie seu primeiro canal/nicho para começar a organizar e gerar vídeos.</p>
               <button type="button" onClick={() => setIsModalOpen(true)} className="mt-5 min-h-[48px] inline-flex items-center gap-2 bg-orange-600 hover:bg-orange-500 text-white font-bold px-5 py-3 rounded-xl transition-colors">
                 <Plus aria-hidden="true" className="w-4 h-4" /> New Channel Theme
               </button>
             </>
           ) : (
             <>
               <h3 className="text-xl font-bold text-slate-200 mb-2">Nada encontrado para “{searchQuery}”</h3>
               <p className="text-slate-400 max-w-sm">Confira a escrita ou limpe a busca para ver todos os projetos.</p>
               <button type="button" onClick={() => setSearchQuery('')} className="mt-5 min-h-[48px] inline-flex items-center gap-2 border border-slate-700 hover:bg-slate-800 text-slate-200 font-bold px-5 py-3 rounded-xl transition-colors">
                 <X aria-hidden="true" className="w-4 h-4" /> Limpar busca
               </button>
             </>
           )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 pb-10">
          {sortedProjects.map(project => (
            <ProjectCard key={project.id} project={project} onDelete={handleDeleteClick} />
          ))}
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {projectToDelete && createPortal(
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={() => setProjectToDelete(null)}></div>
          <div role="alertdialog" aria-modal="true" aria-label="Confirmar exclusão do projeto" className="relative bg-[#0B1121] border border-red-500/20 rounded-2xl w-full max-w-md shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200">
            <div className="p-6 text-center">
              <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-4 border border-red-500/20">
                <AlertOctagon className="w-8 h-8 text-red-500" />
              </div>
              <h2 className="text-xl font-bold text-white mb-2">Excluir Projeto?</h2>
              <p className="text-slate-400 text-sm mb-6">
                Tem certeza que deseja excluir o projeto <span className="text-white font-bold">"{projectToDelete.title}"</span>? Esta ação é irreversível e excluirá permanentemente todos os vídeos e dados associados.
              </p>
              <div className="flex gap-3">
                <button 
                  onClick={() => setProjectToDelete(null)} 
                  className="flex-1 px-4 py-3 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors font-medium"
                >
                  Cancelar
                </button>
                <button 
                  onClick={confirmDelete} 
                  className="flex-1 bg-red-600 hover:bg-red-500 text-white px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95"
                >
                  Excluir Projeto
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Creation Modal (Portal) */}
      {isModalOpen && createPortal(
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-md" onClick={() => setIsModalOpen(false)}></div>
          
          <div role="dialog" aria-modal="true" aria-label="New Channel Theme" className="relative bg-[#0B1121] border border-slate-800 rounded-2xl w-full max-w-lg shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200">
            <div className="bg-slate-900/50 p-6 border-b border-slate-800 flex justify-between items-center">
                <div className="flex items-center gap-3">
                    <div className="p-2 bg-orange-500/10 rounded-lg">
                        <Youtube className="w-5 h-5 text-orange-400" />
                    </div>
                    <h2 className="text-xl font-bold text-white">New Channel Theme</h2>
                </div>
                <button type="button" aria-label="Fechar" onClick={() => setIsModalOpen(false)} className="min-h-[44px] min-w-[44px] flex items-center justify-center -mr-2 text-slate-400 hover:text-white transition-colors rounded-lg">
                    <X aria-hidden="true" className="w-6 h-6" />
                </button>
            </div>

            <form onSubmit={handleCreate} className="p-6 space-y-6">
              <div className="space-y-2">
                <label htmlFor="projects-channel-theme" className="text-sm font-semibold text-slate-300 ml-1">Channel Theme / Niche</label>
                <input
                  id="projects-channel-theme"
                  type="text"
                  value={channelTheme}
                  onChange={e => setChannelTheme(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 outline-none transition-all placeholder-slate-600"
                  placeholder="e.g., True Crime, Cosmic Horror"
                  autoFocus
                />
              </div>
              
              <div className="space-y-2">
                <label htmlFor="projects-channel-description" className="text-sm font-semibold text-slate-300 ml-1">Description (Optional)</label>
                <textarea
                  id="projects-channel-description"
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 outline-none transition-all h-24 resize-none placeholder-slate-600"
                  placeholder="What is this channel about?"
                />
              </div>
              
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setIsModalOpen(false)} className="flex-1 px-4 py-3 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 transition-colors">Cancel</button>
                <button type="submit" disabled={!channelTheme} className="flex-1 bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95">Create Niche</button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};
