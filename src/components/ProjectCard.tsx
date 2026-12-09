import React from 'react';
import { Link } from 'react-router-dom';
import { Project, ProjectStatus } from '../types';
import { Clock, Film, Layers, Trash2 } from 'lucide-react';
import { isUsableImageUrl } from '../services/projectSync';
import { CopyIdButton } from './ProjectIdTools';

interface ProjectCardProps {
  project: Project;
  onDelete?: (id: string, e: React.MouseEvent) => void;
}

export const ProjectCard: React.FC<ProjectCardProps> = ({ project, onDelete }) => {
  // Find the latest modified video to show thumbnail
  const latestVideo = project.videos && project.videos.length > 0 
    ? [...project.videos].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0]
    : null;

  const publishedCount = project.videos ? project.videos.filter(v => v.status === ProjectStatus.PUBLISHED).length : 0;
  const totalVideos = project.videos ? project.videos.length : 0;

  const hasThumbnail = latestVideo && latestVideo.visualScenes && latestVideo.visualScenes.length > 0;
  // Ignora marcadores da nuvem ("__runner_image__"): não são URLs de imagem.
  const thumbnail = hasThumbnail ? (latestVideo.visualScenes!.find(s => isUsableImageUrl(s.imageUrl))?.imageUrl ?? null) : null;
  
  // Deterministic gradient fallback - Warm Tones
  const getGradient = (id: string) => {
    const variants = [
      'from-slate-900 via-orange-950 to-slate-900',
      'from-slate-900 via-amber-950 to-slate-900',
      'from-slate-900 via-red-950 to-slate-900',
    ];
    const index = id.charCodeAt(0) % variants.length;
    return variants[index];
  };

  return (
    <div className="relative group h-full">
      <Link to={`/project/${project.id}`} aria-label={`Abrir projeto ${project.title}`} className="block h-full rounded-xl">
        <div className="relative h-full bg-[#0F1629] border border-slate-800/60 rounded-xl overflow-hidden hover:border-orange-500/40 hover:shadow-[0_0_40px_-10px_rgba(249,115,22,0.2)] transition-all duration-300 flex flex-col group-hover:-translate-y-1">
          
          {/* Cover Image / Header */}
          <div className="relative h-44 w-full overflow-hidden bg-slate-950">
              {thumbnail ? (
                  <>
                      <img
                          src={thumbnail}
                          alt=""
                          loading="lazy"
                          className="w-full h-full object-cover opacity-80 group-hover:opacity-100 group-hover:scale-105 transition-all duration-700" 
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-[#0F1629] via-transparent to-transparent opacity-90"></div>
                  </>
              ) : (
                  <div className={`w-full h-full bg-gradient-to-br ${getGradient(project.id)}`}>
                      <div aria-hidden="true" className="absolute inset-0 opacity-30" style={{ backgroundImage: 'radial-gradient(circle at 25% 20%, rgba(249,115,22,0.25) 0%, transparent 45%), radial-gradient(circle at 80% 85%, rgba(245,158,11,0.18) 0%, transparent 40%)' }}></div>
                      <div className="absolute inset-0 flex items-center justify-center">
                           <Layers className="w-12 h-12 text-white/10 group-hover:text-white/20 transition-colors" />
                      </div>
                  </div>
              )}

              {/* Video Count Badge */}
              <div className="absolute bottom-3 right-3 z-10">
                   <div className="bg-black/60 backdrop-blur-sm px-2 py-0.5 rounded text-xs text-slate-200 border border-white/10 flex items-center gap-1">
                      <Film aria-hidden="true" className="w-3.5 h-3.5" />
                      {totalVideos} {totalVideos === 1 ? 'vídeo' : 'vídeos'}
                   </div>
              </div>
          </div>

          {/* Content Body */}
          <div className="p-5 flex flex-col flex-1 relative">
            
            <h3 title={project.title} className="text-lg font-bold text-white group-hover:text-orange-400 transition-colors line-clamp-2 mb-2 leading-snug">
              {project.title}
            </h3>
            
            <p title={project.description || undefined} className="text-sm text-slate-300 line-clamp-2 mb-4 leading-relaxed">
              {project.description || 'Sem descrição.'}
            </p>

            <div className="mt-auto pt-4 flex items-center justify-between border-t border-slate-800/50">
               <div className="flex items-center gap-3 text-slate-400">
                  <div className="text-xs uppercase font-bold tracking-wider text-slate-300">
                      {publishedCount} {publishedCount === 1 ? 'publicado' : 'publicados'}
                  </div>
               </div>
               
               <div className="flex items-center text-xs text-slate-300" title="Data de criação">
                  <Clock aria-hidden="true" className="w-3.5 h-3.5 mr-1.5" />
                  {new Date(project.createdAt).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })}
               </div>
            </div>
          </div>
        </div>
      </Link>

      {/* Copiar o ID do projeto (execução forçada do GitHub Actions) — fora do Link, ao lado do Delete */}
      <CopyIdButton
        id={project.id}
        projectName={project.title}
        className="absolute top-3 right-3 z-20 min-h-[44px] min-w-[44px] flex items-center justify-center p-2 bg-black/50 hover:bg-orange-500/80 text-white/80 hover:text-white rounded-lg backdrop-blur-sm border border-white/10 transition-all md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100"
      />

      {/* Delete Button - Absolute positioned outside the Link but inside the relative container */}
      {onDelete && (
        <button
          type="button"
          onClick={(e) => onDelete(project.id, e)}
          className="absolute top-3 left-3 z-20 min-h-[44px] min-w-[44px] flex items-center justify-center p-2 bg-black/50 hover:bg-red-500/80 text-white/80 hover:text-white rounded-lg backdrop-blur-sm border border-white/10 transition-all md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100"
          title={`Excluir projeto ${project.title}`}
          aria-label={`Excluir projeto ${project.title}`}
        >
          <Trash2 aria-hidden="true" className="w-4 h-4" />
        </button>
      )}
    </div>
  );
};
