import React, { useState } from 'react';
import { useProjects } from '../context/ProjectContext';
import { ProjectCard } from '../components/ProjectCard';
import { CreateProjectModal } from '../components/CreateProjectModal';
import { EmptyState } from '../components/EmptyState';
import { LoadingState } from '../components/LoadingState';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Plus, Sparkles, Clock, Activity, Layers, Settings, Wand2 } from 'lucide-react';
import { useNavigate, Link } from 'react-router-dom';
import { Project, ProjectStatus } from '../types';
import { toast } from '../hooks/use-toast';
import { strings } from '../lib/strings';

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

  const totalVideos = projects.reduce((acc, p) => acc + (p.videos?.length || 0), 0);
  // Vídeos prontos (gerados) que ainda não foram publicados nem agendados.
  const pendingPublish = projects.reduce(
    (acc, p) => acc + (p.videos || []).filter((v) => v.status === ProjectStatus.VIDEO_GENERATED).length,
    0,
  );
  const recentProjects = [...projects].sort((a, b) => lastActivity(b) - lastActivity(a));

  if (isLoading) {
    return <LoadingState message={strings.dashboard.loading} />;
  }

  return (
    <div className="space-y-8 md:space-y-10">
      {/* Cabeçalho */}
      <div className="relative overflow-hidden rounded-2xl md:rounded-3xl bg-gradient-to-r from-orange-900/40 via-amber-900/20 to-slate-900/40 border border-white/10 p-6 md:p-12">
        <div className="relative z-10 flex flex-col md:flex-row justify-between items-start md:items-end gap-6">
          <div>
            <h1 className="mb-2 text-3xl font-extrabold tracking-tight text-strong md:mb-3 md:text-5xl">
              {strings.dashboard.title}{' '}
              <span className="bg-gradient-to-r from-brand to-warning bg-clip-text text-transparent">
                {strings.dashboard.titleAccent}
              </span>
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-muted-foreground md:text-lg">
              {strings.dashboard.subtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className="group flex min-h-[48px] w-full items-center justify-center gap-3 rounded-xl bg-strong px-6 py-3 font-bold text-background shadow-lg transition-colors hover:bg-brand hover:text-brand-foreground active:scale-95 md:w-auto md:py-4"
          >
            <span className="rounded-full bg-background p-1">
              <Plus aria-hidden="true" className="h-4 w-4 text-strong" />
            </span>
            <span>{strings.dashboard.newProject}</span>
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
          <h2 className="flex items-center gap-2 text-xl font-bold text-strong md:text-2xl">
            <Layers aria-hidden="true" className="h-5 w-5 text-brand md:h-6 md:w-6" />
            {strings.dashboard.recentTitle}
          </h2>
          {projects.length > 6 && (
            <Link to="/projects" className="-mr-2 flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-sm font-medium text-muted-foreground transition-colors hover:text-brand">
              {strings.dashboard.seeAll}
            </Link>
          )}
        </div>

        {projects.length === 0 ? (
          <EmptyState
            icon={Plus}
            title={strings.dashboard.emptyTitle}
            description={strings.dashboard.emptyBody}
            action={
              <button
                type="button"
                onClick={() => setIsModalOpen(true)}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-brand px-5 py-3 font-bold text-brand-foreground transition-colors hover:bg-brand-strong"
              >
                <Plus aria-hidden="true" className="h-4 w-4" />
                {strings.dashboard.emptyAction}
              </button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {recentProjects.slice(0, 6).map((p) => (
              <ProjectCard key={p.id} project={p} onDelete={handleDeleteClick} />
            ))}
          </div>
        )}
      </div>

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
