import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useProjects } from '../context/ProjectContext';
import { ProjectCard } from '../components/ProjectCard';
import { CreateProjectModal } from '../components/CreateProjectModal';
import { Plus, Sparkles, Clock, Activity, Layers, CheckCircle2, Settings, Wand2 } from 'lucide-react';
import { useNavigate, Link } from 'react-router-dom';
import { Project, ProjectStatus } from '../types';

/** Última atividade do projeto: criação ou vídeo criado/atualizado mais recente. */
const lastActivity = (p: Project) =>
  Math.max(
    new Date(p.createdAt).getTime() || 0,
    ...(p.videos || []).map((v) => Math.max(new Date(v.updatedAt).getTime() || 0, new Date(v.createdAt).getTime() || 0)),
  );

export const Dashboard: React.FC = () => {
  const { projects, addProject, deleteProject, isLoading } = useProjects();
  const navigate = useNavigate();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [projectToDelete, setProjectToDelete] = useState<Project | null>(null);
  const [deletedTitle, setDeletedTitle] = useState('');
  const toastTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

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

  const totalVideos = projects.reduce((acc, p) => acc + (p.videos?.length || 0), 0);
  // Vídeos prontos (gerados) que ainda não foram publicados nem agendados.
  const pendingPublish = projects.reduce(
    (acc, p) => acc + (p.videos || []).filter((v) => v.status === ProjectStatus.VIDEO_GENERATED).length,
    0,
  );
  const recentProjects = [...projects].sort((a, b) => lastActivity(b) - lastActivity(a));

  if (isLoading) {
    return (
      <div role="status" aria-live="polite" className="flex flex-col items-center justify-center gap-4 text-slate-300" style={{ minHeight: '60vh' }}>
        <div aria-hidden="true" className="w-8 h-8 border-2 border-orange-500 border-t-transparent rounded-full animate-spin" />
        <span className="text-sm">Carregando seus projetos...</span>
      </div>
    );
  }

  return (
    <div className="space-y-8 md:space-y-10">
      {/* Cabeçalho */}
      <div className="relative overflow-hidden rounded-2xl md:rounded-3xl bg-gradient-to-r from-orange-900/40 via-amber-900/20 to-slate-900/40 border border-white/10 p-6 md:p-12">
        <div className="relative z-10 flex flex-col md:flex-row justify-between items-start md:items-end gap-6">
          <div>
            <h1 className="text-3xl md:text-5xl font-extrabold text-white mb-2 md:mb-3 tracking-tight">
              Painel do <span className="text-transparent bg-clip-text bg-gradient-to-r from-orange-400 to-amber-400">Criador</span>
            </h1>
            <p className="text-base md:text-lg text-slate-300 max-w-xl leading-relaxed">
              Gerencie seus canais do YouTube: crie projetos por tema e gere vídeos para cada um deles.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className="w-full md:w-auto min-h-[48px] group bg-white text-slate-950 hover:bg-orange-50 px-6 py-3 md:py-4 rounded-xl flex items-center justify-center gap-3 font-bold transition-all shadow-[0_0_20px_rgba(255,255,255,0.1)] hover:shadow-[0_0_30px_rgba(249,115,22,0.4)] active:scale-95"
          >
            <span className="bg-slate-950 rounded-full p-1">
              <Plus aria-hidden="true" className="w-4 h-4 text-white" />
            </span>
            <span>Novo projeto</span>
          </button>
        </div>
        <div aria-hidden="true" className="absolute top-0 right-0 w-64 h-64 bg-orange-500/10 blur-[80px] -translate-y-1/2 translate-x-1/2"></div>
      </div>

      {/* Primeiro acesso: caminho em 3 passos */}
      {projects.length === 0 && (
        <section aria-labelledby="primeiros-passos" className="rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
          <h2 id="primeiros-passos" className="text-xl font-bold text-white mb-1">Comece em 3 passos</h2>
          <p className="text-sm text-slate-300 mb-5">Você ainda não tem projetos. Siga esta ordem para gerar o primeiro vídeo.</p>
          <ol className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <li className="rounded-xl border border-slate-800 bg-slate-950/50 p-5">
              <p className="flex items-center gap-2 font-bold text-white"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-orange-600 text-sm">1</span> Crie um projeto</p>
              <p className="mt-2 text-sm text-slate-300">Um projeto é um canal/tema, como “true crime” ou “sons para dormir”.</p>
              <button type="button" onClick={() => setIsModalOpen(true)} className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-orange-600 px-4 py-2 text-sm font-bold text-white hover:bg-orange-500">
                <Plus aria-hidden="true" className="w-4 h-4" /> Criar projeto
              </button>
            </li>
            <li className="rounded-xl border border-slate-800 bg-slate-950/50 p-5">
              <p className="flex items-center gap-2 font-bold text-white"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-orange-600 text-sm">2</span> Configure e conecte</p>
              <p className="mt-2 text-sm text-slate-300">Nas configurações, informe suas chaves e conecte o canal do YouTube.</p>
              <Link to="/settings" className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-bold text-slate-200 hover:bg-slate-800">
                <Settings aria-hidden="true" className="w-4 h-4" /> Abrir configurações
              </Link>
            </li>
            <li className="rounded-xl border border-slate-800 bg-slate-950/50 p-5">
              <p className="flex items-center gap-2 font-bold text-white"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-orange-600 text-sm">3</span> Gere o primeiro vídeo</p>
              <p className="mt-2 text-sm text-slate-300">Dentro do projeto, crie um vídeo e gere roteiro, narração e imagens.</p>
              <Link to="/projects" className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-bold text-slate-200 hover:bg-slate-800">
                <Wand2 aria-hidden="true" className="w-4 h-4" /> Ir para projetos
              </Link>
            </li>
          </ol>
        </section>
      )}

      {/* Números (clicáveis, levam à tela relacionada) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 md:gap-6">
        <StatCard icon={Activity} value={projects.length.toString()} label="Projetos" hint="Ver todos os projetos" to="/projects" color="orange" />
        <StatCard icon={Sparkles} value={totalVideos.toString()} label="Vídeos no total" hint="Somando todos os projetos" to="/projects" color="amber" />
        <StatCard icon={Clock} value={pendingPublish.toString()} label="Aguardando publicação" hint="Vídeos prontos, ainda não publicados" to="/scheduler" color="red" />
      </div>

      {/* Projetos com atividade recente */}
      <div className="space-y-4 md:space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="text-xl md:text-2xl font-bold text-white flex items-center gap-2">
            <Layers aria-hidden="true" className="w-5 h-5 md:w-6 md:h-6 text-orange-400" />
            Projetos com atividade recente
          </h2>
          {projects.length > 6 && (
            <Link to="/projects" className="text-sm font-medium text-slate-300 hover:text-orange-400 transition-colors flex items-center gap-1 min-h-[44px] px-2 -mr-2 rounded-lg">
              Ver todos
            </Link>
          )}
        </div>

        {projects.length === 0 ? (
          <button type="button" aria-label="Criar seu primeiro projeto" className="w-full flex flex-col items-center justify-center py-12 md:py-20 border border-dashed border-slate-700 rounded-3xl bg-slate-900/20 text-center group cursor-pointer hover:bg-slate-900/40 hover:border-orange-500/40 transition-all" onClick={() => setIsModalOpen(true)}>
            <span className="w-16 h-16 bg-slate-800 rounded-full flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
              <Plus aria-hidden="true" className="w-8 h-8 text-slate-400 group-hover:text-orange-400" />
            </span>
            <span className="text-xl font-bold text-slate-200 mb-2">Nenhum projeto ainda</span>
            <span className="text-slate-300 max-w-sm px-4">Crie um projeto (tema do canal) para começar a gerar vídeos.</span>
            <span className="mt-5 inline-flex items-center gap-2 bg-orange-600 group-hover:bg-orange-500 text-white font-bold px-5 py-3 rounded-xl transition-colors">
              <Plus aria-hidden="true" className="w-4 h-4" /> Criar primeiro projeto
            </span>
          </button>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {recentProjects.slice(0, 6).map((p) => (
              <ProjectCard key={p.id} project={p} onDelete={handleDeleteClick} />
            ))}
          </div>
        )}
      </div>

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

const StatCard = ({ icon: Icon, value, label, hint, to, color }: {
  icon: React.ComponentType<{ className?: string }>;
  value: string;
  label: string;
  hint: string;
  to: string;
  color: 'orange' | 'amber' | 'red';
}) => {
  const colorClasses = {
    orange: 'bg-orange-500/10 text-orange-400 border-orange-500/20',
    amber: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
    red: 'bg-red-500/10 text-red-400 border-red-500/20',
  };
  return (
    <Link
      to={to}
      aria-label={`${label}: ${value}. ${hint}`}
      className="bg-slate-900/50 backdrop-blur border border-slate-800 p-6 rounded-2xl flex items-start justify-between gap-3 hover:border-orange-500/40 transition-colors"
    >
      <span>
        <span className="block text-slate-200 font-medium mb-1">{label}</span>
        <span className="block text-3xl font-bold text-white mb-2">{value}</span>
        <span className={`inline-block text-sm px-2 py-0.5 rounded border ${colorClasses[color]}`}>{hint}</span>
      </span>
      <span className={`p-3 rounded-xl border ${colorClasses[color]}`}>
        <Icon className="w-6 h-6" />
      </span>
    </Link>
  );
};
