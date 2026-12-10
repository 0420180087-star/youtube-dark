import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useParams, Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useProjects } from '../context/ProjectContext';
import { useAuth } from '../context/AuthContext';
import { ProjectStatus, VideoDuration, ProjectIdea, LibraryItemType, VideoFormat, VisualPacingStyle, GenerationProvider, AudioStyleId, Project } from '../types';
import { generateVoiceover, decodeAudioData, generateVideoIdeas, VideoIdea } from '../services/geminiService';
import { AUDIO_STYLES, GENERATION_PROVIDER_LABELS } from '../services/generationPreferences';
import { calculateNextRunTime } from '../services/automationService';
import { isUsableImageUrl } from '../services/projectSync';
import { getHermesModels, type HermesModelSource } from '../services/userDataService';
import { ProjectIdChip, ForceRunPanel } from '../components/ProjectIdTools';
import { formatDate, formatDateTime } from '../lib/datetime';
import { 
    ArrowLeft, Film, Clock, FileText, Mic, Image as ImageIcon, 
    MoreVertical, Play, Calendar, Save, Trash2, AlertOctagon, 
    User, LogOut, CheckCircle, Youtube, Plus, X, Loader2, Volume2, Globe, Timer, BarChart3, MessageSquare, Sparkles, Lightbulb, ArrowRight, Ban, RefreshCw, History, BrainCircuit, Bot, BookOpen, Link as LinkIcon, File, UploadCloud, MonitorPlay, ChevronDown, ChevronUp, Zap, Search, ChevronRight
} from 'lucide-react';

/**
 * Quem monta o video final. Quando o projeto ainda nao escolheu explicitamente,
 * herda a escolha de imagens (fluxo "OpenCode cria os visuais e o video").
 */
const videoProviderChoice = (project?: Project | null): GenerationProvider => {
    const explicit = project?.generationPriority?.video;
    if (explicit) return explicit;
    const images = project?.generationPriority?.images;
    return images && images !== 'auto' ? images : 'auto';
};

const statusConfig: Record<ProjectStatus, { color: string; bg: string; border: string; label: string }> = {
  [ProjectStatus.DRAFT]: { color: 'text-slate-400', bg: 'bg-slate-500/10', border: 'border-slate-700/50', label: 'Rascunho' },
  [ProjectStatus.SCRIPTING]: { color: 'text-blue-400', bg: 'bg-blue-500/10', border: 'border-blue-500/20', label: 'Gerando roteiro' },
  [ProjectStatus.AUDIO_GENERATED]: { color: 'text-purple-400', bg: 'bg-purple-500/10', border: 'border-purple-500/20', label: 'Áudio pronto' },
  [ProjectStatus.VIDEO_GENERATED]: { color: 'text-pink-400', bg: 'bg-pink-500/10', border: 'border-pink-500/20', label: 'Vídeo pronto' },
  [ProjectStatus.SCHEDULED]: { color: 'text-yellow-400', bg: 'bg-yellow-500/10', border: 'border-yellow-500/20', label: 'Agendado' },
  [ProjectStatus.PUBLISHED]: { color: 'text-green-400', bg: 'bg-green-500/10', border: 'border-green-500/20', label: 'Publicado' },
  [ProjectStatus.STANDBY]: { color: 'text-orange-400', bg: 'bg-orange-500/10', border: 'border-orange-500/30', label: 'Em espera' },
};

const normalizeSearchText = (value: string) =>
    value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const VOICE_OPTIONS = [
    { id: 'Fenrir', label: 'Brutus (Masculino - Voz Profunda & Grave)' },
    { id: 'Charon', label: 'César (Masculino - Narrador Sério)' },
    { id: 'Puck', label: 'Felipe (Masculino - Neutro & Explicativo)' },
    { id: 'Zephyr', label: 'André (Masculino - Rápido & Jornalístico)' },
    { id: 'Kore', label: 'Clara (Feminino - Suave & Misteriosa)' },
    { id: 'Aoede', label: 'Luna (Feminino - Infantil & Animada)' }, // Alias for Kids tone
    { id: 'Leda', label: 'Sofia (Feminino - Acolhedora & Storyteller)' }
];

const TONE_OPTIONS = [
    'Suspenseful & Dark (Horror)',
    'Children\'s Story (Kids/Fairy Tale)', // Added tone
    'True Crime Analysis (Serious)',
    'Educational & Explanatory (Clear)',
    'Documentary Style (Formal)',
    'Fast-paced Facts (Viral/Shorts)',
    'Enthusiastic Vlog (Personal)',
    'Calm & Cozy (ASMR/Relax)',
    'Motivational & Energetic (Coach)',
    'Tech Reviewer (Crisp & Critical)',
    'High-Energy Gaming (Loud)',
    'Professional Business (Corporate)',
    'Urban Legend Storyteller (Folklore)'
];

const LANGUAGE_OPTIONS = [
    'Portuguese (BR)',
    'English (US)',
    'English (UK)',
    'Spanish (ES)',
    'Spanish (MX)',
    'French',
    'German',
    'Italian',
    'Japanese',
    'Korean'
];

const FORMAT_OPTIONS: VideoFormat[] = [
    'Landscape 16:9',
    'Portrait 9:16 (Shorts)',
    'Square 1:1'
];

export const ProjectHub: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { getProject, updateProject, deleteProject, addVideo, deleteVideo, updateIdeaStatus, saveGeneratedIdeas, removeIdeaFromHistory, addLibraryItem, deleteLibraryItem, isLoading: isProjectsLoading } = useProjects();
  const { user, googleClientId, isLoading: isAuthLoading, disconnectYoutube, connectYoutube } = useAuth();
  
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const project = getProject(id || '');

  // Aba ativa na URL (?tab=): refresh/compartilhar/voltar preservam o contexto.
  // Valor desconhecido (ex.: ?tab=assets, aba removida) cai em Vídeos sem quebrar.
  const tabParam = searchParams.get('tab');
  const activeTab: 'videos' | 'ideas' | 'library' | 'settings' =
      tabParam === 'ideas' || tabParam === 'library' || tabParam === 'settings' ? tabParam : 'videos';
  const setActiveTab = (tab: 'videos' | 'ideas' | 'library' | 'settings') => {
      setSearchParams((prev) => {
          const next = new URLSearchParams(prev);
          next.set('tab', tab);
          return next;
      });
  };
  const [isVideoModalOpen, setIsVideoModalOpen] = useState(false);
  const [isLibraryModalOpen, setIsLibraryModalOpen] = useState(false);
  const [videoToDelete, setVideoToDelete] = useState<string | null>(null);
  const [isDeletingProject, setIsDeletingProject] = useState(false);
  const [libraryItemToDelete, setLibraryItemToDelete] = useState<string | null>(null);
  const [isDisconnectConfirmOpen, setIsDisconnectConfirmOpen] = useState(false);
  const [legacyIdeaToRemove, setLegacyIdeaToRemove] = useState<string | null>(null);
  // Feedback inline dispensável (substitui alert() neste arquivo)
  const [hubNotice, setHubNotice] = useState<{ kind: 'error' | 'warning' | 'success'; message: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  // Busca/filtro de vídeos (estado local, não altera dados)
  const [videoSearch, setVideoSearch] = useState('');
  const [videoStatusFilter, setVideoStatusFilter] = useState<'all' | ProjectStatus>('all');
  
  // Settings Edit State
  const [editTitle, setEditTitle] = useState(project?.title || '');
  const [editTheme, setEditTheme] = useState(project?.channelTheme || '');
  const [editTone, setEditTone] = useState(project?.defaultTone || 'Suspenseful and Dark');
  const [editVoice, setEditVoice] = useState(project?.defaultVoice || 'Fenrir');
  const [editLanguage, setEditLanguage] = useState(project?.language || 'Portuguese (BR)');
  const [editDuration, setEditDuration] = useState<VideoDuration>(project?.defaultDuration || 'Standard (5-8 min)');
  const [editFormat, setEditFormat] = useState<VideoFormat>(project?.defaultFormat || 'Landscape 16:9');
  const [editGeminiPercent, setEditGeminiPercent] = useState(project?.visualSourceMix?.geminiPercentage ?? 50);
  const [editPexelsPercent, setEditPexelsPercent] = useState(project?.visualSourceMix?.pexelsPercentage ?? 50);
  const [editMinImages, setEditMinImages] = useState(project?.visualPacing?.minImagesPer5Sec ?? 1);
  const [editMaxImages, setEditMaxImages] = useState(project?.visualPacing?.maxImagesPer5Sec ?? 2);
  const [editStyle, setEditStyle] = useState<VisualPacingStyle>(project?.visualPacing?.style ?? 'dynamic');
  const [editMaxMediaDur, setEditMaxMediaDur] = useState<number>(project?.maxMediaDurationSeconds ?? 6);
  const [editNarrationSpeed, setEditNarrationSpeed] = useState<number>(project?.narrationSpeed ?? 1.15);
  const [editImageProvider, setEditImageProvider] = useState<GenerationProvider>(project?.generationPriority?.images ?? 'auto');
  const [editVideoProvider, setEditVideoProvider] = useState<GenerationProvider>(videoProviderChoice(project));
  const [editAudioProvider, setEditAudioProvider] = useState<GenerationProvider>(project?.generationPriority?.audio ?? 'auto');
  const [editAudioStyle, setEditAudioStyle] = useState<AudioStyleId>(project?.audioStyle ?? 'project');
  // Modelo do Hermes para este projeto ("provider|modelo"). Vazio = padrão do painel.
  const [editHermesModel, setEditHermesModel] = useState<string>(project?.hermesModel ?? '');
  const [hermesModelSources, setHermesModelSources] = useState<HermesModelSource[]>([]);
  
  // Schedule Edit State
  const [editFreq, setEditFreq] = useState(project?.scheduleSettings?.frequencyDays || 1);
  const [editTimeStart, setEditTimeStart] = useState(project?.scheduleSettings?.timeWindowStart || '13:00');
  const [editTimeEnd, setEditTimeEnd] = useState(project?.scheduleSettings?.timeWindowEnd || '15:00');
  const [editAutoGenerate, setEditAutoGenerate] = useState(project?.scheduleSettings?.autoGenerate || false);
  const [editAutoShorts, setEditAutoShorts] = useState(project?.autoGenerateShorts || false);
  
  const [isSaving, setIsSaving] = useState(false);
  const [isPreviewingVoice, setIsPreviewingVoice] = useState(false);
  
  // UI State for Description
  const [isDescriptionExpanded, setIsDescriptionExpanded] = useState(false);

  // Sync project data -> edit states whenever project loads or changes
  // This fixes the bug where settings revert to defaults when project loads async
  useEffect(() => {
    if (!project) return;
    setEditTitle(project.title || '');
    setEditTheme(project.channelTheme || '');
    setEditTone(project.defaultTone || 'Suspenseful and Dark');
    setEditVoice(project.defaultVoice || 'Fenrir');
    setEditLanguage(project.language || 'Portuguese (BR)');
    setEditDuration(project.defaultDuration || 'Standard (5-8 min)');
    setEditFormat(project.defaultFormat || 'Landscape 16:9');
    setEditGeminiPercent(project.visualSourceMix?.geminiPercentage ?? 50);
    setEditPexelsPercent(project.visualSourceMix?.pexelsPercentage ?? 50);
    setEditMinImages(project.visualPacing?.minImagesPer5Sec ?? 1);
    setEditMaxImages(project.visualPacing?.maxImagesPer5Sec ?? 2);
    setEditStyle(project.visualPacing?.style ?? 'dynamic');
    setEditMaxMediaDur(project.maxMediaDurationSeconds ?? 6);
    setEditNarrationSpeed(project.narrationSpeed ?? 1.15);
    setEditImageProvider(project.generationPriority?.images ?? 'auto');
    setEditVideoProvider(videoProviderChoice(project));
    setEditAudioProvider(project.generationPriority?.audio ?? 'auto');
    setEditAudioStyle(project.audioStyle ?? 'project');
    setEditHermesModel(project.hermesModel ?? '');
    setEditFreq(project.scheduleSettings?.frequencyDays || 1);
    setEditTimeStart(project.scheduleSettings?.timeWindowStart || '13:00');
    setEditTimeEnd(project.scheduleSettings?.timeWindowEnd || '15:00');
    setEditAutoGenerate(project.scheduleSettings?.autoGenerate || false);
    setEditAutoShorts(project.autoGenerateShorts || false);
  }, [project?.id]); // Only re-sync when project ID changes (not on every render)

  // Modelos do Hermes disponíveis nesta maquina (o worker publica no painel).
  useEffect(() => {
    let alive = true;
    getHermesModels()
      .then((r) => { if (alive) setHermesModelSources(r.sources || []); })
      .catch(() => { /* sem sessao — o seletor fica so com o padrao */ });
    return () => { alive = false; };
  }, []);

  // Detect unsaved changes: compare current edit state to what's in the project.
  // This drives both the save-button badge and the beforeunload guard.
  const hasUnsavedChanges =
    project != null && (
      editTitle !== (project.title || '') ||
      editTheme !== (project.channelTheme || '') ||
      editTone !== (project.defaultTone || 'Suspenseful and Dark') ||
      editVoice !== (project.defaultVoice || 'Fenrir') ||
      editLanguage !== (project.language || 'Portuguese (BR)') ||
      editDuration !== (project.defaultDuration || 'Standard (5-8 min)') ||
      editFormat !== (project.defaultFormat || 'Landscape 16:9') ||
      editGeminiPercent !== (project.visualSourceMix?.geminiPercentage ?? 50) ||
      editPexelsPercent !== (project.visualSourceMix?.pexelsPercentage ?? 50) ||
      editMinImages !== (project.visualPacing?.minImagesPer5Sec ?? 1) ||
      editMaxImages !== (project.visualPacing?.maxImagesPer5Sec ?? 2) ||
      editStyle !== (project.visualPacing?.style ?? 'dynamic') ||
      editMaxMediaDur !== (project.maxMediaDurationSeconds ?? 6) ||
      editNarrationSpeed !== (project.narrationSpeed ?? 1.15) ||
      editImageProvider !== (project.generationPriority?.images ?? 'auto') ||
      editVideoProvider !== videoProviderChoice(project) ||
      editAudioProvider !== (project.generationPriority?.audio ?? 'auto') ||
      editAudioStyle !== (project.audioStyle ?? 'project') ||
      editHermesModel !== (project.hermesModel ?? '') ||
      editFreq !== (project.scheduleSettings?.frequencyDays || 1) ||
      editTimeStart !== (project.scheduleSettings?.timeWindowStart || '13:00') ||
      editTimeEnd !== (project.scheduleSettings?.timeWindowEnd || '15:00') ||
      editAutoGenerate !== (project.scheduleSettings?.autoGenerate || false) ||
      editAutoShorts !== (project.autoGenerateShorts || false)
    );

  // Warn the user if they try to close the tab or navigate away with unsaved changes.
  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ''; // Required for Chrome
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasUnsavedChanges]);

  // Modais: Escape fecha o de cima, foco vai para dentro ao abrir e volta ao fechar.
  const anyDialogOpen = isVideoModalOpen || isLibraryModalOpen || !!videoToDelete ||
      isDeletingProject || !!libraryItemToDelete || isDisconnectConfirmOpen || !!legacyIdeaToRemove;
  useEffect(() => {
    if (!anyDialogOpen) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLElement>('[data-hub-dialog="true"]');
    const initialFocus = dialog?.querySelector<HTMLElement>('[data-autofocus="true"]')
        ?? dialog?.querySelector<HTMLElement>('button, input, select, textarea');
    initialFocus?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isDisconnectConfirmOpen) setIsDisconnectConfirmOpen(false);
      else if (legacyIdeaToRemove) setLegacyIdeaToRemove(null);
      else if (videoToDelete) setVideoToDelete(null);
      else if (isDeletingProject) setIsDeletingProject(false);
      else if (libraryItemToDelete) setLibraryItemToDelete(null);
      else if (isLibraryModalOpen) setIsLibraryModalOpen(false);
      else if (isVideoModalOpen) setIsVideoModalOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [anyDialogOpen, isVideoModalOpen, isLibraryModalOpen, videoToDelete, isDeletingProject,
      libraryItemToDelete, isDisconnectConfirmOpen, legacyIdeaToRemove]);

  // New Video State
  const [newVideoTopic, setNewVideoTopic] = useState('');
  const [newVideoDuration, setNewVideoDuration] = useState<VideoDuration>('Standard (5-8 min)');
  const [newVideoFormat, setNewVideoFormat] = useState<VideoFormat>('Landscape 16:9');
  const [newVideoContext, setNewVideoContext] = useState('');

  // Library State
  const [newItemTitle, setNewItemTitle] = useState('');
  const [newItemType, setNewItemType] = useState<LibraryItemType>('text');
  const [newItemContent, setNewItemContent] = useState('');
  const [uploadingFile, setUploadingFile] = useState(false);

  // Idea Generation State
  const [isGeneratingIdeas, setIsGeneratingIdeas] = useState(false);

  // Derived State from Persisted Ideas
  const availableIdeas = project?.ideas?.filter(i => i.status === 'new') || [];
  const usedIdeas = project?.ideas?.filter(i => i.status === 'used') || [];
  const dismissedIdeas = project?.ideas?.filter(i => i.status === 'dismissed') || [];

  // Show loading spinner while projects are being fetched from IndexedDB/Supabase
  if (isProjectsLoading) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4 text-slate-500">
        <div className="w-8 h-8 border-2 border-orange-500 border-t-transparent rounded-full animate-spin" />
        <span className="text-sm">Carregando projeto...</span>
      </div>
    );
  }

  if (!project) return (
    <div className="flex flex-col items-center justify-center h-full gap-3 text-slate-500">
      <span className="text-4xl">📂</span>
      <span className="text-sm">Projeto não encontrado.</span>
      <button type="button" onClick={() => navigate('/projects')} className="text-orange-400 hover:underline text-sm">
        Voltar para Projetos
      </button>
    </div>
  );

  const handleOpenVideoModal = () => {
      setNewVideoDuration(project.defaultDuration || 'Standard (5-8 min)');
      setNewVideoFormat(project.defaultFormat || 'Landscape 16:9');
      setNewVideoContext('');
      setNewVideoTopic('');
      setIsVideoModalOpen(true);
  };

  const handleUseIdea = (idea: ProjectIdea) => {
      setNewVideoTopic(idea.topic);
      setNewVideoContext(idea.specificContext || idea.context);
      setNewVideoDuration(project.defaultDuration || 'Standard (5-8 min)');
      setNewVideoFormat(project.defaultFormat || 'Landscape 16:9');
      setIsVideoModalOpen(true);
  };

  const handleDismissIdea = (idea: ProjectIdea) => {
      updateIdeaStatus(project.id, idea.id, 'dismissed');
  };

  const handleRestoreIdea = (idea: ProjectIdea) => {
      updateIdeaStatus(project.id, idea.id, 'new');
  };

  const handleRemoveLegacyHistory = (ideaStr: string) => {
      setLegacyIdeaToRemove(ideaStr);
  };

  const confirmRemoveLegacyHistory = () => {
      if (legacyIdeaToRemove) {
          removeIdeaFromHistory(project.id, legacyIdeaToRemove);
          setLegacyIdeaToRemove(null);
      }
  };

  const handleGenerateIdeas = async () => {
      if (isGeneratingIdeas) return;
      setIsGeneratingIdeas(true);
      setHubNotice(null);

      // Safety timeout to prevent UI hang — avisa em vez de parar em silêncio.
      const timeoutId = setTimeout(() => {
          setIsGeneratingIdeas(false);
          setHubNotice({
              kind: 'warning',
              message: 'A geração de ideias está demorando mais de 45 segundos. Você já pode tentar de novo; se ela terminar em segundo plano, as ideias aparecem aqui.',
          });
      }, 45000); // 45s safety

      try {
          // Only exclude the last 25 used topics to avoid blocking generation
          // This ensures infinite generation is possible over time
          const allTopics = project.ideas?.map(i => i.topic) || project.usedIdeas || [];
          const excludeList = allTopics.slice(-25);
          
          // Gather Library Context
          const libraryContext = project.library?.map(item => {
            const prefix = item.type === 'youtube_channel' ? 'YOUTUBE_REFERENCE_CHANNEL' : item.type?.toUpperCase() || 'INFO';
            return `[${prefix}] ${item.title}: ${item.content}`;
          }).join('\n') || '';

          // Add a random seed angle to force fresh ideas on repeated generation
          const angles = [
            'controversy and debate', 'untold secrets', 'shocking reveals',
            'myths debunked', 'behind the scenes', 'biggest mistakes',
            'predictions for the future', 'hidden history', 'viral potential',
            'emotional stories', 'expert secrets', 'surprising facts'
          ];
          const freshAngle = angles[Math.floor(Math.random() * angles.length)];

          const ideas = await generateVideoIdeas(
              project.channelTheme, 
              project.description || '', 
              project.defaultTone,
              project.language, 
              excludeList,
              libraryContext,
              freshAngle
          );
          
          if (ideas && ideas.length > 0) {
              saveGeneratedIdeas(project.id, ideas);
          } else {
              setHubNotice({ kind: 'warning', message: 'A IA não retornou novas ideias. Tente adicionar mais contexto à sua Biblioteca e gerar de novo.' });
          }
      } catch (e: any) {
          console.error("Failed to generate ideas", e);
          setHubNotice({ kind: 'error', message: `Não foi possível gerar ideias: ${e.message || 'erro desconhecido'}. Tente novamente.` });
      } finally {
          clearTimeout(timeoutId);
          setIsGeneratingIdeas(false);
      }
  };

    const handleGeminiPercentChange = (val: number) => {
        setEditGeminiPercent(val);
        setEditPexelsPercent(100 - val);
    };

    const handlePexelsPercentChange = (val: number) => {
        setEditPexelsPercent(val);
        setEditGeminiPercent(100 - val);
    };

    const handleSaveSettings = () => {
        setIsSaving(true);
        const wasAutoGenerate = project.scheduleSettings?.autoGenerate || false;
        const nextScheduleSettings = {
            frequencyDays: Number(editFreq),
            timeWindowStart: editTimeStart,
            timeWindowEnd: editTimeEnd,
            autoGenerate: editAutoGenerate,
            nextScheduledRun: project.scheduleSettings?.nextScheduledRun
        };
        if (editAutoGenerate && !wasAutoGenerate) {
            nextScheduleSettings.nextScheduledRun = calculateNextRunTime(nextScheduleSettings).toISOString();
        }

        const updates = {
            title: editTitle,
            channelTheme: editTheme,
            defaultTone: editTone,
            defaultVoice: editVoice,
            language: editLanguage,
            defaultDuration: editDuration,
            defaultFormat: editFormat,
            description: project.description || '',
            autoGenerateShorts: editAutoShorts,
            visualSourceMix: {
                geminiPercentage: editGeminiPercent,
                pexelsPercentage: editPexelsPercent
            },
            visualPacing: {
                minImagesPer5Sec: editMinImages,
                maxImagesPer5Sec: editMaxImages,
                style: editStyle
            },
            maxMediaDurationSeconds: Number(editMaxMediaDur),
            narrationSpeed: Number(editNarrationSpeed),
            generationPriority: {
                images: editImageProvider,
                video: editVideoProvider,
                audio: editAudioProvider,
            },
            audioStyle: editAudioStyle,
            hermesModel: editHermesModel || null,
            scheduleSettings: nextScheduleSettings
        };
        updateProject(project.id, updates);
        setTimeout(() => {
            setIsSaving(false);
            setHubNotice({ kind: 'success', message: 'Alterações aplicadas ao projeto nesta tela.' });
        }, 800);
    };

  const handlePreviewVoice = async () => {
      if (isPreviewingVoice) return;
      setIsPreviewingVoice(true);
      try {
          const buffer = await generateVoiceover(`Esta é uma prévia da voz, com ritmo natural e uma pausa antes da ideia principal.`, editVoice, editTone, undefined, editLanguage);
          const ctx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
          const audioBuffer = await decodeAudioData(buffer, ctx);
          const source = ctx.createBufferSource();
          source.buffer = audioBuffer;
          source.connect(ctx.destination);
          source.start(0);
          
          source.onended = () => {
              setIsPreviewingVoice(false);
              ctx.close();
          };
      } catch (e) {
          console.error("Preview failed", e);
          setIsPreviewingVoice(false);
          setHubNotice({ kind: 'error', message: 'Não foi possível tocar a prévia da voz. Verifique a chave de IA em Configurações e tente novamente.' });
      }
  };

  const handleDeleteProject = () => {
      setIsDeletingProject(true);
  };

  const confirmDeleteProject = () => {
      deleteProject(project.id);
      navigate('/projects');
  };

  const handleDeleteVideo = (e: React.MouseEvent, videoId: string) => {
      e.preventDefault();
      e.stopPropagation();
      setVideoToDelete(videoId);
  };

  const confirmDeleteVideo = () => {
      if (videoToDelete) {
          deleteVideo(project.id, videoToDelete);
          setVideoToDelete(null);
      }
  };

  const handleCreateVideo = (e: React.FormEvent) => {
      e.preventDefault();
      if(!newVideoTopic) return;

      const video = addVideo(project.id, newVideoTopic, newVideoDuration, newVideoFormat, newVideoContext);
      setIsVideoModalOpen(false);
      setNewVideoTopic('');
      setNewVideoContext('');
      navigate(`/project/${project.id}/video/${video.id}/editor`);
  };

  const handleConnectChannel = async () => {
      // Delegates to AuthContext.connectYoutube which uses Authorization Code Flow
      // with a STATIC redirect_uri (/oauth/callback). This:
      //   1. Avoids the redirect_uri_mismatch error (no dynamic path)
      //   2. Saves the refresh_token server-side — no more re-login after 1 hour
      //
      // After the OAuth round-trip, the /oauth/callback page handles the code
      // exchange and saves channel metadata to the project via sessionStorage state.
      //
      // We store the target projectId so the callback page knows which project
      // to update after authentication completes.
      sessionStorage.setItem('yt_oauth_target_project', project.id);
      await connectYoutube(project.id);
  };

  const handleDisconnectChannel = () => {
      setIsDisconnectConfirmOpen(false);
      disconnectYoutube();
      updateProject(project.id, {
          isYoutubeConnected: false,
          youtubeChannelData: undefined,
      });
  };

  // LIBRARY HANDLERS
  const handleAddLibraryItem = (e: React.FormEvent) => {
      e.preventDefault();
      if (!newItemTitle || !newItemContent) return;
      addLibraryItem(project.id, newItemTitle, newItemType, newItemContent);
      setIsLibraryModalOpen(false);
      setNewItemTitle('');
      setNewItemContent('');
      setNewItemType('text');
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;

      setUploadingFile(true);
      setFileError(null);
      
      // Auto-set title from filename
      setNewItemTitle(file.name);

      const reader = new FileReader();
      reader.onload = (event) => {
          if (event.target?.result) {
              setNewItemContent(event.target.result as string);
              setUploadingFile(false);
          }
      };
      reader.onerror = () => {
          setFileError('Não foi possível ler o arquivo. Use um arquivo de texto (.txt, .md, .csv, .json etc.).');
          setUploadingFile(false);
      };
      reader.readAsText(file);
  };

  const handleDeleteLibraryItem = (itemId: string) => {
      setLibraryItemToDelete(itemId);
  };

  const confirmDeleteLibraryItem = () => {
      if (libraryItemToDelete) {
          deleteLibraryItem(project.id, libraryItemToDelete);
          setLibraryItemToDelete(null);
      }
  };

  const normalizedVideoSearch = normalizeSearchText(videoSearch.trim());
  const filteredVideos = project.videos.filter((video) =>
      (videoStatusFilter === 'all' || video.status === videoStatusFilter) &&
      (!normalizedVideoSearch || normalizeSearchText(video.title).includes(normalizedVideoSearch))
  );
  const hasVideoFilter = normalizedVideoSearch !== '' || videoStatusFilter !== 'all';

  const scrollToSettingsSection = (sectionId: string) => {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      document.getElementById(sectionId)?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
        
        {/* Header Section */}
        <div className="flex flex-col gap-4">
            <nav aria-label="Caminho de navegação" className="flex items-center gap-1.5 text-sm min-w-0">
                <Link to="/projects" className="flex items-center gap-2 text-slate-400 hover:text-white transition-colors group min-h-[44px] px-1 -ml-1 rounded-lg">
                    <ArrowLeft aria-hidden="true" className="w-4 h-4 group-hover:-translate-x-1 transition-transform" />
                    Projetos
                </Link>
                <ChevronRight aria-hidden="true" className="w-4 h-4 text-slate-600 flex-shrink-0" />
                <span aria-current="page" className="text-slate-200 font-medium truncate">{project.title}</span>
            </nav>
            
            <div className="flex flex-col md:flex-row justify-between items-start gap-4 border-b border-slate-800 pb-6">
                <div className="flex-1 min-w-0">
                    <h1 className="text-3xl font-bold text-white mb-2 tracking-tight">{project.title}</h1>
                    {project.channelTheme && project.channelTheme !== project.title && (
                        <p className="text-sm text-slate-400 mb-2">Tema do canal: <span className="text-slate-200">{project.channelTheme}</span></p>
                    )}
                    
                    {/* Expandable Description */}
                    <div className="relative group">
                        <div 
                            className={`text-slate-400 text-sm leading-relaxed max-w-4xl transition-all duration-300 ${isDescriptionExpanded ? '' : 'line-clamp-3'}`}
                        >
                            {project.description || "Sem descrição."}
                        </div>
                        {project.description && project.description.length > 200 && (
                            <button type="button" 
                                onClick={() => setIsDescriptionExpanded(!isDescriptionExpanded)}
                                className="mt-1 min-h-[40px] text-sm font-bold text-orange-400 hover:text-orange-300 flex items-center gap-1 transition-colors"
                            >
                                {isDescriptionExpanded ? (
                                    <>Mostrar menos <ChevronUp aria-hidden="true" className="w-4 h-4" /></>
                                ) : (
                                    <>Ler mais <ChevronDown aria-hidden="true" className="w-4 h-4" /></>
                                )}
                            </button>
                        )}
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 md:gap-4 text-xs md:text-sm text-slate-500 flex-shrink-0 mt-2 md:mt-0">
                    {project.language && (
                        <div className="flex items-center gap-1.5 bg-slate-900 px-3 py-1.5 rounded-lg border border-slate-800 text-orange-200/80">
                            <Globe className="w-3.5 h-3.5 text-orange-500" />
                            {project.language}
                        </div>
                    )}
                    <div className="flex items-center gap-1.5 bg-slate-900 px-3 py-1.5 rounded-lg border border-slate-800">
                        <Calendar className="w-3.5 h-3.5" />
                        Criado em {formatDate(project.createdAt)}
                    </div>
                    {/* ID do projeto: usado na execução forçada do GitHub Actions */}
                    <ProjectIdChip id={project.id} />
                </div>
            </div>
        </div>

        {hubNotice && (
            <div
                role={hubNotice.kind === 'error' ? 'alert' : 'status'}
                className={`sticky top-4 z-40 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm shadow-lg ${
                    hubNotice.kind === 'error'
                        ? 'bg-red-950/90 border-red-500/40 text-red-100'
                        : hubNotice.kind === 'warning'
                            ? 'bg-amber-950/90 border-amber-500/40 text-amber-100'
                            : 'bg-emerald-950/90 border-emerald-500/40 text-emerald-100'
                }`}
            >
                <span className="flex-1 leading-relaxed">{hubNotice.message}</span>
                <button
                    type="button"
                    onClick={() => setHubNotice(null)}
                    aria-label="Fechar aviso"
                    className="min-h-[44px] min-w-[44px] -my-2 -mr-2 flex items-center justify-center rounded-lg hover:bg-white/10 transition-colors flex-shrink-0"
                >
                    <X aria-hidden="true" className="w-5 h-5" />
                </button>
            </div>
        )}

        {/* Content Tabs */}
        <div className="w-full overflow-x-auto custom-scrollbar">
            <div role="tablist" aria-label="Seções do projeto" className="flex gap-2 sm:gap-6 border-b border-slate-800/50 min-w-max px-2">
                {([
                    { id: 'videos' as const, label: 'Vídeos' },
                    { id: 'ideas' as const, label: 'Ideias' },
                    { id: 'library' as const, label: 'Biblioteca' },
                    { id: 'settings' as const, label: 'Configurações' },
                ]).map((tab) => (
                    <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={activeTab === tab.id}
                        onClick={() => setActiveTab(tab.id)}
                        className={`min-h-[44px] px-2 pb-3 border-b-2 font-medium text-sm transition-colors flex items-center gap-2 ${activeTab === tab.id ? 'border-orange-500 text-orange-400' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
                    >
                        {tab.label}
                        {tab.id === 'settings' && hasUnsavedChanges && (
                            <>
                                <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-amber-400 flex-shrink-0" />
                                <span className="sr-only">(alterações não salvas)</span>
                            </>
                        )}
                    </button>
                ))}
            </div>
        </div>

        {/* TAB CONTENT: VIDEOS */}
        {activeTab === 'videos' && (
            <div className="space-y-6 animate-in fade-in zoom-in duration-300">
                {/* Busca e filtro (estado local) */}
                <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
                    <div className="flex-1">
                        <label htmlFor="hub-video-search" className="block text-sm font-medium text-slate-300 mb-1.5">Buscar vídeos</label>
                        <div className="relative">
                            <Search aria-hidden="true" className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                id="hub-video-search"
                                type="search"
                                value={videoSearch}
                                onChange={(e) => setVideoSearch(e.target.value)}
                                placeholder="Buscar pelo título do vídeo"
                                className="w-full min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl pl-10 pr-12 py-2.5 text-white placeholder:text-slate-500 focus:ring-2 focus:ring-orange-500 outline-none"
                            />
                            {videoSearch && (
                                <button
                                    type="button"
                                    onClick={() => setVideoSearch('')}
                                    aria-label="Limpar busca de vídeos"
                                    className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white transition-colors"
                                >
                                    <X aria-hidden="true" className="w-4 h-4" />
                                </button>
                            )}
                        </div>
                    </div>
                    <div>
                        <label htmlFor="hub-video-status-filter" className="block text-sm font-medium text-slate-300 mb-1.5">Status</label>
                        <select
                            id="hub-video-status-filter"
                            value={videoStatusFilter}
                            onChange={(e) => setVideoStatusFilter(e.target.value as 'all' | ProjectStatus)}
                            className="w-full sm:w-auto min-h-[44px] bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-white focus:ring-2 focus:ring-orange-500 outline-none"
                        >
                            <option value="all">Todos os status</option>
                            {(Object.keys(statusConfig) as ProjectStatus[]).map((statusKey) => (
                                <option key={statusKey} value={statusKey}>{statusConfig[statusKey].label}</option>
                            ))}
                        </select>
                    </div>
                </div>
                <p role="status" className="text-sm text-slate-400">
                    {filteredVideos.length === project.videos.length
                        ? `${project.videos.length} ${project.videos.length === 1 ? 'vídeo' : 'vídeos'} neste projeto`
                        : `Mostrando ${filteredVideos.length} de ${project.videos.length} vídeos`}
                </p>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {/* Create New Video Card */}
                    <button type="button"
                        onClick={handleOpenVideoModal}
                        className="border border-dashed border-slate-800 rounded-xl flex flex-col items-center justify-center p-6 text-slate-400 hover:text-orange-400 hover:border-orange-500/30 hover:bg-slate-900/30 transition-all group h-full min-h-[250px]"
                    >
                        <div className="w-12 h-12 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center mb-3 group-hover:scale-110 transition-transform">
                            <Plus aria-hidden="true" className="w-6 h-6" />
                        </div>
                        <span className="font-medium text-sm">Criar novo vídeo</span>
                        <span className="text-sm text-slate-500 mt-1">Adicionar a {project.title}</span>
                    </button>

                    {/* List Videos */}
                    {filteredVideos.map((video) => {
                        const status = statusConfig[video.status] ?? statusConfig[ProjectStatus.DRAFT];
                        const hasThumbnail = video.visualScenes && video.visualScenes.length > 0;
                        // Vídeos da automação guardam marcadores ("__runner_image__") no lugar das imagens
                        // que não cabem na nuvem — não são URLs. Usa a primeira cena com imagem real.
                        const thumbnail = hasThumbnail ? (video.visualScenes!.find(sc => isUsableImageUrl(sc.imageUrl))?.imageUrl ?? null) : null;
                        const isShort = video.format && video.format.includes('9:16');
                        const hasScript = !!video.script;
                        const hasVoice = !!video.audioUrl;
                        const hasVisuals = !!video.visualScenes?.length;
                        const nextStep =
                            video.status === ProjectStatus.PUBLISHED ? 'Vídeo publicado.'
                            : video.status === ProjectStatus.SCHEDULED
                                ? (video.scheduledDate
                                    ? `Agendado para ${formatDateTime(video.scheduledDate)}.`
                                    : 'Vídeo agendado.')
                            : video.status === ProjectStatus.STANDBY ? 'Em espera — abra o vídeo para ver o motivo.'
                            : !hasScript ? 'Próximo passo: gerar o roteiro.'
                            : !hasVoice ? 'Próximo passo: gerar a voz.'
                            : !hasVisuals ? 'Próximo passo: gerar os visuais.'
                            : 'Próximo passo: abrir no editor para continuar.';

                        return (
                            <div key={video.id} className="group relative bg-[#0F1629] border border-slate-800 rounded-xl overflow-hidden hover:border-orange-500/40 hover:shadow-xl transition-all duration-300 flex flex-col">
                                <Link to={`/project/${project.id}/video/${video.id}/editor`} className="block flex-1" aria-label={`Abrir vídeo: ${video.title}`}>
                                    <div className={`relative overflow-hidden bg-slate-950 ${isShort ? 'h-64 flex items-center justify-center' : 'h-40'}`}>
                                        {thumbnail ? (
                                            <img src={thumbnail} alt="" className={`w-full h-full object-cover opacity-60 group-hover:opacity-90 transition-opacity group-hover:scale-105 duration-700 ${isShort ? 'max-w-[50%]' : ''}`} />
                                        ) : (
                                            <div className="w-full h-full bg-gradient-to-br from-slate-900 via-orange-950/30 to-slate-900 flex items-center justify-center">
                                                <Film aria-hidden="true" className="w-8 h-8 text-slate-600 group-hover:text-orange-500/50 transition-colors" />
                                            </div>
                                        )}
                                        <div className="absolute top-3 left-3">
                                            <span className={`px-2.5 py-1 rounded-md text-xs font-bold uppercase tracking-wider backdrop-blur-md border shadow-lg ${status.bg} ${status.color} ${status.border}`}>
                                                {status.label}
                                            </span>
                                        </div>
                                        <div aria-hidden="true" className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-300 bg-black/20 backdrop-blur-[1px]">
                                            <div className="w-10 h-10 bg-white/10 rounded-full flex items-center justify-center backdrop-blur-md border border-white/20 text-white shadow-lg">
                                                <Play className="w-4 h-4 fill-current ml-0.5" />
                                            </div>
                                        </div>
                                    </div>
                                    <div className="p-4 pb-3">
                                        <h3 className="font-bold text-white text-lg leading-tight group-hover:text-orange-400 transition-colors line-clamp-2 pr-10">{video.title}</h3>
                                        <div className="flex flex-wrap items-center gap-3 text-sm text-slate-400 mt-2 mb-4">
                                            <span className="bg-slate-900 px-2 py-0.5 rounded border border-slate-800">{video.targetDuration.split(' ')[0]}</span>
                                            <span className="bg-slate-900 px-2 py-0.5 rounded border border-slate-800">{video.format ? video.format.split(' ')[0] : '16:9'}</span>
                                            <span>Editado em {formatDate(video.updatedAt)}</span>
                                        </div>
                                        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-slate-800 pt-3 text-sm">
                                            <li className={`flex items-center gap-1.5 ${hasScript ? 'text-orange-300' : 'text-slate-400'}`}>
                                                <FileText aria-hidden="true" className="w-4 h-4" />
                                                <span>Roteiro: {hasScript ? 'pronto' : 'pendente'}</span>
                                            </li>
                                            <li className={`flex items-center gap-1.5 ${hasVoice ? 'text-orange-300' : 'text-slate-400'}`}>
                                                <Mic aria-hidden="true" className="w-4 h-4" />
                                                <span>Voz: {hasVoice ? 'pronta' : 'pendente'}</span>
                                            </li>
                                            <li className={`flex items-center gap-1.5 ${hasVisuals ? 'text-orange-300' : 'text-slate-400'}`}>
                                                <ImageIcon aria-hidden="true" className="w-4 h-4" />
                                                <span>Visuais: {hasVisuals ? 'prontos' : 'pendentes'}</span>
                                            </li>
                                        </ul>
                                    </div>
                                </Link>
                                {/* Excluir fora do Link, alvo de toque e nome acessível */}
                                <button
                                    type="button"
                                    onClick={(e) => handleDeleteVideo(e, video.id)}
                                    aria-label={`Excluir vídeo: ${video.title}`}
                                    title="Excluir vídeo"
                                    className="absolute top-2 right-2 z-10 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-slate-950/70 backdrop-blur-md border border-slate-700/60 text-slate-300 hover:text-red-300 hover:border-red-500/40 transition-colors"
                                >
                                    <Trash2 aria-hidden="true" className="w-5 h-5" />
                                </button>
                                <div className="px-4 pb-4 flex flex-wrap items-center justify-between gap-2">
                                    <p className="text-sm text-slate-300">{nextStep}</p>
                                    {video.status === ProjectStatus.PUBLISHED && video.youtubeUrl && (
                                        <a
                                            href={video.youtubeUrl}
                                            target="_blank"
                                            rel="noreferrer"
                                            aria-label={`Ver no YouTube: ${video.title}`}
                                            className="inline-flex items-center gap-1.5 min-h-[44px] px-2 -mr-2 rounded-lg text-sm font-semibold text-red-300 hover:text-red-200 hover:underline"
                                        >
                                            <Youtube aria-hidden="true" className="w-4 h-4" />
                                            Ver no YouTube
                                        </a>
                                    )}
                                </div>
                            </div>
                        );
                    })}

                    {project.videos.length === 0 && (
                        <div className="md:col-span-2 flex flex-col items-center justify-center py-16 px-6 border border-dashed border-slate-800 rounded-xl bg-slate-900/20 text-slate-400 text-center">
                            <Film aria-hidden="true" className="w-10 h-10 mb-3 opacity-60" />
                            <p className="font-medium text-slate-200">Nenhum vídeo ainda neste projeto.</p>
                            <p className="text-sm mt-1">Use “Criar novo vídeo” ou gere ideias na aba Ideias para começar.</p>
                        </div>
                    )}
                    {project.videos.length > 0 && filteredVideos.length === 0 && (
                        <div className="md:col-span-2 flex flex-col items-center justify-center py-16 px-6 border border-dashed border-slate-800 rounded-xl bg-slate-900/20 text-slate-400 text-center">
                            <Search aria-hidden="true" className="w-10 h-10 mb-3 opacity-60" />
                            <p className="font-medium text-slate-200">Nenhum vídeo encontrado com essa busca/filtro.</p>
                            <p className="text-sm mt-1">Confira o texto digitado ou o status escolhido.</p>
                            {hasVideoFilter && (
                                <button
                                    type="button"
                                    onClick={() => { setVideoSearch(''); setVideoStatusFilter('all'); }}
                                    className="mt-4 min-h-[44px] px-4 rounded-xl border border-orange-500/40 text-orange-300 font-semibold hover:bg-orange-500/10 transition-colors"
                                >
                                    Limpar busca e filtro
                                </button>
                            )}
                        </div>
                    )}
                </div>
            </div>
        )}

        {/* TAB CONTENT: IDEAS */}
        {activeTab === 'ideas' && (
            <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-300">
                {/* AI BRAINSTORMING SECTION */}
                <div className="bg-gradient-to-r from-orange-950/30 to-amber-950/30 border border-orange-500/20 rounded-2xl p-6 relative overflow-hidden transition-all duration-300 hover:shadow-[0_0_40px_-10px_rgba(249,115,22,0.15)]">
                    <div className="absolute top-0 right-0 w-64 h-64 bg-orange-500/5 rounded-full blur-[80px] -translate-y-1/2 translate-x-1/2"></div>
                    
                    <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-6 relative z-10">
                        <div>
                            <h3 className="text-lg font-bold text-white flex items-center gap-2">
                                <BrainCircuit className="w-6 h-6 text-orange-400" />
                                Ideias de conteúdo com IA
                            </h3>
                            <p className="text-sm text-slate-300 mt-1">Receba conceitos de vídeo sob medida para o seu nicho. <span className="text-orange-300">Usa o contexto da Biblioteca automaticamente.</span></p>
                        </div>
                        <button type="button" 
                            onClick={handleGenerateIdeas}
                            disabled={isGeneratingIdeas}
                            className="w-full md:w-auto min-h-[44px] flex items-center justify-center gap-2 bg-orange-600 hover:bg-orange-500 text-white px-4 py-2 rounded-xl text-sm font-bold shadow-lg shadow-orange-600/20 transition-all disabled:opacity-50 active:scale-95"
                        >
                            {isGeneratingIdeas ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                            {isGeneratingIdeas ? 'Gerando ideias...' : availableIdeas.length > 0 ? 'Gerar mais ideias' : 'Gerar ideias'}
                        </button>
                    </div>

                    {availableIdeas.length > 0 ? (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 relative z-10 animate-in fade-in slide-in-from-top-4 duration-300">
                            {availableIdeas.map((idea) => (
                                <div key={idea.id} className="bg-slate-900/80 backdrop-blur border border-slate-700/50 rounded-xl p-4 hover:border-orange-500/40 transition-colors group relative flex flex-col justify-between h-full">
                                    <div>
                                        <h4 className="font-bold text-slate-200 text-sm mb-2">{idea.topic}</h4>
                                        <p className="text-sm text-slate-300 leading-relaxed mb-4">{idea.context}</p>
                                    </div>
                                    <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                                        <button type="button" 
                                            onClick={() => handleDismissIdea(idea)}
                                            className="min-h-[44px] text-sm text-slate-300 hover:text-red-300 px-3 py-1 rounded-lg hover:bg-red-500/10 transition-colors flex items-center gap-1.5"
                                            title="Descartar esta ideia"
                                            aria-label={`Descartar ideia: ${idea.topic}`}
                                        >
                                            <Ban aria-hidden="true" className="w-4 h-4" /> Descartar
                                        </button>
                                        <button type="button" 
                                            onClick={() => handleUseIdea(idea)}
                                            aria-label={`Usar esta ideia: ${idea.topic}`}
                                            className="min-h-[44px] text-sm bg-orange-500/10 text-orange-300 px-3 py-1.5 rounded-lg border border-orange-500/20 hover:bg-orange-500 hover:text-white transition-all flex items-center gap-1.5 font-bold"
                                        >
                                            Usar esta ideia <ArrowRight aria-hidden="true" className="w-4 h-4" />
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        !isGeneratingIdeas && (
                            <div className="text-center py-8 text-slate-500 text-sm relative z-10">
                                <Sparkles className="w-8 h-8 mx-auto mb-2 opacity-20" />
                                Toque em “Gerar ideias” para começar.
                            </div>
                        )
                    )}
                </div>

                {/* CONTROL BOX - HISTORY */}
                <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6">
                    <div className="flex items-center gap-3 mb-6">
                        <div className="p-2 bg-slate-800 rounded-lg">
                            <History className="w-5 h-5 text-slate-400" />
                        </div>
                        <div>
                            <h3 className="text-lg font-bold text-white">Histórico e exclusões</h3>
                            <p className="text-sm text-slate-300">
                                Estes temas estão marcados como “usados” ou “descartados” e serão <span className="text-red-300">excluídos</span> das próximas sugestões da IA.
                            </p>
                        </div>
                    </div>

                    {/* Combine usedIdeas from object array AND legacy array for complete view */}
                    {usedIdeas.length === 0 && dismissedIdeas.length === 0 && (!project.usedIdeas || project.usedIdeas.length === 0) ? (
                        <div className="text-center py-10 text-slate-500 text-sm italic border-2 border-dashed border-slate-800 rounded-xl">
                            Ainda não há histórico de ideias.
                        </div>
                    ) : (
                        <div role="region" aria-label="Histórico de ideias (role para o lado para ver todas as colunas)" tabIndex={0} className="overflow-x-auto rounded-xl border border-slate-800">
                            <table className="w-full text-left text-sm text-slate-400 min-w-[500px]">
                                <thead className="bg-slate-950 text-slate-200 uppercase text-xs font-bold tracking-wider">
                                    <tr>
                                        <th scope="col" className="px-4 sm:px-6 py-3">Tema</th>
                                        <th scope="col" className="px-4 sm:px-6 py-3">Status</th>
                                        <th scope="col" className="px-4 sm:px-6 py-3 text-right">Ação</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800 bg-slate-900/50">
                                    {/* New Object History */}
                                    {[...usedIdeas, ...dismissedIdeas].map((idea) => (
                                        <tr key={idea.id} className="hover:bg-slate-800/50 transition-colors">
                                            <td className="px-4 sm:px-6 py-3 font-medium text-slate-300">
                                                {idea.topic}
                                                {idea.videoTitle && (
                                                    <div className="mt-1 text-xs font-normal text-slate-500">
                                                        Virou o vídeo:{' '}
                                                        {idea.youtubeUrl
                                                            ? <a href={idea.youtubeUrl} target="_blank" rel="noreferrer" className="text-orange-400 hover:underline">{idea.videoTitle}</a>
                                                            : idea.videoTitle}
                                                    </div>
                                                )}
                                            </td>
                                            <td className="px-4 sm:px-6 py-3">
                                                <span className={`text-xs uppercase font-bold px-2 py-0.5 rounded ${idea.status === 'used' ? 'bg-orange-500/10 text-orange-300' : 'bg-red-500/10 text-red-300'}`}>
                                                    {idea.status === 'used' ? 'Usada' : 'Descartada'}
                                                </span>
                                            </td>
                                            <td className="px-4 sm:px-6 py-3 text-right">
                                                <button type="button" 
                                                    onClick={() => handleRestoreIdea(idea)}
                                                    aria-label={`Restaurar ideia: ${idea.topic}`}
                                                    className="min-h-[40px] px-2 text-sm text-slate-300 hover:text-white hover:underline flex items-center justify-end gap-1.5 ml-auto rounded-lg"
                                                    title="Voltar para ideias disponíveis"
                                                >
                                                    <RefreshCw aria-hidden="true" className="w-4 h-4" /> Restaurar
                                                </button>
                                            </td>
                                        </tr>
                                    ))}

                                    {/* Legacy Strings History */}
                                    {project.usedIdeas?.filter(legacyIdea => !project.ideas?.some(i => i.topic === legacyIdea)).map((idea, idx) => (
                                        <tr key={`legacy-${idx}`} className="hover:bg-slate-800/50 transition-colors">
                                            <td className="px-4 sm:px-6 py-3 font-medium text-slate-300">{idea}</td>
                                            <td className="px-4 sm:px-6 py-3">
                                                <span className="text-xs uppercase font-bold px-2 py-0.5 rounded bg-slate-700 text-slate-200">
                                                    Antiga
                                                </span>
                                            </td>
                                            <td className="px-4 sm:px-6 py-3 text-right">
                                                <button type="button" 
                                                    onClick={() => handleRemoveLegacyHistory(idea)}
                                                    aria-label={`Remover da lista de exclusões: ${idea}`}
                                                    className="min-h-[40px] px-2 text-sm text-red-300 hover:text-red-200 hover:underline flex items-center justify-end gap-1.5 ml-auto rounded-lg"
                                                    title="Remover da lista de exclusões"
                                                >
                                                    <Trash2 aria-hidden="true" className="w-4 h-4" /> Remover
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            </div>
        )}

        {/* TAB CONTENT: LIBRARY (NEW) */}
        {activeTab === 'library' && (
            <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-300">
                <div className="flex justify-between items-start">
                    <div>
                        <h2 className="text-xl font-bold text-white flex items-center gap-2">
                            <BookOpen className="w-6 h-6 text-orange-400" />
                            Biblioteca e base de conhecimento
                        </h2>
                        <p className="text-sm text-slate-300 mt-1 max-w-2xl">
                            Adicione materiais de referência, diretrizes de identidade visual e análises de canais concorrentes.
                            A IA usa esse contexto nas ideias e na identidade visual das thumbnails.
                        </p>
                    </div>
                    <button type="button" 
                        onClick={() => setIsLibraryModalOpen(true)}
                        className="min-h-[44px] bg-orange-600 hover:bg-orange-500 text-white px-4 py-2 rounded-xl text-sm font-bold shadow-lg shadow-orange-600/20 transition-all flex items-center gap-2 flex-shrink-0"
                    >
                        <Plus aria-hidden="true" className="w-4 h-4" /> Adicionar item
                    </button>
                </div>

                {/* Quick-add suggestions */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <button type="button" 
                        onClick={() => { setNewItemType('youtube_channel'); setNewItemTitle(''); setNewItemContent(''); setIsLibraryModalOpen(true); }}
                        className="flex items-center gap-3 p-3 bg-red-500/5 border border-red-500/20 rounded-xl hover:bg-red-500/10 transition-colors text-left group"
                    >
                        <div className="p-2 rounded-lg bg-red-500/10"><Youtube className="w-4 h-4 text-red-400" /></div>
                        <div>
                            <p className="text-sm font-bold text-slate-200 group-hover:text-white">Inspiração de Canal</p>
                            <p className="text-sm text-slate-400">Analise o estilo de outros canais para se inspirar</p>
                        </div>
                    </button>
                    <button type="button" 
                        onClick={() => { setNewItemType('reference'); setNewItemTitle('Identidade Visual'); setNewItemContent(''); setIsLibraryModalOpen(true); }}
                        className="flex items-center gap-3 p-3 bg-purple-500/5 border border-purple-500/20 rounded-xl hover:bg-purple-500/10 transition-colors text-left group"
                    >
                        <div className="p-2 rounded-lg bg-purple-500/10"><Sparkles className="w-4 h-4 text-purple-400" /></div>
                        <div>
                            <p className="text-sm font-bold text-slate-200 group-hover:text-white">Identidade Visual</p>
                            <p className="text-sm text-slate-400">Cores, fontes e estilo do canal para thumbnails</p>
                        </div>
                    </button>
                    <button type="button" 
                        onClick={() => { setNewItemType('text'); setNewItemTitle(''); setNewItemContent(''); setIsLibraryModalOpen(true); }}
                        className="flex items-center gap-3 p-3 bg-blue-500/5 border border-blue-500/20 rounded-xl hover:bg-blue-500/10 transition-colors text-left group"
                    >
                        <div className="p-2 rounded-lg bg-blue-500/10"><FileText className="w-4 h-4 text-blue-400" /></div>
                        <div>
                            <p className="text-sm font-bold text-slate-200 group-hover:text-white">Nota de Pesquisa</p>
                            <p className="text-sm text-slate-400">Adicione contexto para o brainstorming de ideias</p>
                        </div>
                    </button>
                </div>

                {!project.library || project.library.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 border border-dashed border-slate-800 rounded-xl bg-slate-900/20 text-slate-500">
                        <BookOpen className="w-10 h-10 mb-3 opacity-50" />
                        <p>Nenhum material de referência adicionado.</p>
                        <p className="text-sm mt-1">Adicione canais de inspiração, identidade visual ou notas de pesquisa.</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {project.library.map((item) => (
                            <div key={item.id} className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 hover:border-slate-700 transition-colors group">
                                <div className="flex justify-between items-start mb-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                        <div className={`p-1.5 rounded-lg flex-shrink-0 ${
                                            item.type === 'link' ? 'bg-blue-500/10 text-blue-400' :
                                            item.type === 'youtube_channel' ? 'bg-red-500/10 text-red-400' :
                                            item.type === 'book' ? 'bg-amber-500/10 text-amber-400' :
                                            item.type === 'file' ? 'bg-green-500/10 text-green-400' :
                                            item.type === 'reference' ? 'bg-purple-500/10 text-purple-400' :
                                            'bg-slate-700 text-slate-300'
                                        }`}>
                                            {item.type === 'link' ? <LinkIcon className="w-4 h-4" /> : 
                                             item.type === 'youtube_channel' ? <Youtube className="w-4 h-4" /> :
                                             item.type === 'book' ? <BookOpen className="w-4 h-4" /> : 
                                             item.type === 'file' ? <File className="w-4 h-4" /> :
                                             item.type === 'reference' ? <Sparkles className="w-4 h-4" /> :
                                             <FileText className="w-4 h-4" />}
                                        </div>
                                        <h4 className="font-bold text-slate-200 text-sm truncate">{item.title}</h4>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handleDeleteLibraryItem(item.id)}
                                        aria-label={`Remover item da biblioteca: ${item.title}`}
                                        title="Remover item"
                                        className="min-h-[44px] min-w-[44px] -my-2 -mr-2 flex items-center justify-center rounded-lg text-slate-400 hover:text-red-300 transition-colors flex-shrink-0"
                                    >
                                        <X aria-hidden="true" className="w-5 h-5" />
                                    </button>
                                </div>
                                <div className="text-sm text-slate-300 leading-relaxed line-clamp-4 bg-slate-950/50 p-2 rounded border border-slate-800/50 font-mono break-all">
                                    {item.content}
                                </div>
                                <div className="mt-2 flex justify-between items-center text-xs">
                                    <span className={`uppercase tracking-wider font-bold ${
                                        item.type === 'youtube_channel' ? 'text-red-500' :
                                        item.type === 'reference' ? 'text-purple-500' :
                                        'text-slate-600'
                                    }`}>
                                        {item.type === 'youtube_channel' ? 'Inspiração de canal' :
                                         item.type === 'reference' ? 'Identidade visual' :
                                         item.type === 'text' ? 'Nota' :
                                         item.type === 'link' ? 'Link' :
                                         item.type === 'book' ? 'Livro' :
                                         item.type === 'file' ? 'Arquivo' :
                                         item.type}
                                    </span>
                                    <span className="text-slate-400">{formatDate(item.createdAt)}</span>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        )}

        {/* TAB CONTENT: SETTINGS */}
        {activeTab === 'settings' && (
            <div className="max-w-3xl animate-in fade-in slide-in-from-right-4 duration-300 space-y-8">
                <nav aria-label="Seções das configurações" className="flex flex-wrap gap-2">
                    {([
                        { id: 'hub-settings-canal', label: 'Canal do YouTube' },
                        { id: 'hub-settings-cadencia', label: 'Cadência de postagem' },
                        { id: 'hub-settings-configuracao', label: 'Configuração do canal' },
                        { id: 'hub-settings-perigo', label: 'Zona de perigo' },
                    ]).map((section) => (
                        <button
                            key={section.id}
                            type="button"
                            onClick={() => scrollToSettingsSection(section.id)}
                            className="min-h-[44px] px-4 rounded-full border border-slate-700 bg-slate-900/60 text-sm font-medium text-slate-200 hover:border-orange-500/50 hover:text-orange-300 transition-colors"
                        >
                            {section.label}
                        </button>
                    ))}
                </nav>

                {/* Account Integration */}
                <div id="hub-settings-canal" className="scroll-mt-24 space-y-6 bg-slate-900/40 p-6 rounded-2xl border border-slate-800">
                    <h2 className="text-lg font-bold text-white mb-2 flex items-center gap-2">
                        <User className="w-5 h-5 text-orange-400" />
                        Conta e canal
                    </h2>
                    
                    <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/50 flex flex-col md:flex-row md:items-center justify-between gap-6">
                        <div className="flex items-center gap-4">
                            <div className={`w-12 h-12 rounded-full flex items-center justify-center overflow-hidden flex-shrink-0 ${project.youtubeChannelData ? 'bg-black' : 'bg-slate-800'}`}>
                                {project.youtubeChannelData ? (
                                    <img src={project.youtubeChannelData.thumbnailUrl} alt={project.youtubeChannelData.title} className="w-full h-full object-cover" />
                                ) : (
                                    <Youtube className="w-6 h-6 text-slate-500" />
                                )}
                            </div>
                            <div>
                                <h3 className="font-bold text-white text-lg">Canal do YouTube</h3>
                                {project.youtubeChannelData ? (
                                    <div className="flex flex-col">
                                        <div className="flex items-center gap-1 text-xs text-green-400 mt-1">
                                            <CheckCircle className="w-3 h-3" />
                                            <span>Conectado: {project.youtubeChannelData.title}</span>
                                        </div>
                                        <span className="text-xs text-slate-500 mt-0.5">{project.youtubeChannelData.subscriberCount} inscritos</span>
                                    </div>
                                ) : (
                                    <p className="text-sm text-slate-400">Conecte um canal exclusivo para este projeto. Pode ser uma conta Google diferente da usada para entrar no app.</p>
                                )}
                            </div>
                        </div>
                        
                        <div>
                            {project.youtubeChannelData ? (
                                <button type="button" 
                                    onClick={() => setIsDisconnectConfirmOpen(true)}
                                    className="min-h-[44px] flex items-center gap-2 px-4 py-2 bg-red-500/10 text-red-300 hover:bg-red-500/20 rounded-lg text-sm font-medium transition-colors border border-red-500/20 w-full justify-center md:w-auto"
                                >
                                    <LogOut className="w-4 h-4" />
                                    Desconectar
                                </button>
                            ) : (
                                <button type="button" 
                                    onClick={handleConnectChannel}
                                    disabled={!user || isAuthLoading}
                                    className="min-h-[44px] flex items-center gap-2 px-6 py-2.5 bg-white text-black hover:bg-slate-200 rounded-lg text-sm font-bold transition-colors shadow-lg shadow-white/5 disabled:opacity-50 w-full justify-center md:w-auto"
                                >
                                    {isAuthLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Youtube className="w-4 h-4 text-red-600" />}
                                    Conectar Canal
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                {/* Posting Schedule */}
                <div id="hub-settings-cadencia" className="scroll-mt-24 space-y-6 bg-slate-900/40 p-6 rounded-2xl border border-slate-800">
                    <h2 className="text-lg font-bold text-white mb-4 flex items-center gap-2">
                        <BarChart3 aria-hidden="true" className="w-5 h-5 text-orange-400" />
                        Cadência de postagem
                    </h2>
                    <p className="text-sm text-slate-300 mb-6">Defina com que frequência você quer postar vídeos. O agendador escolhe horários aleatórios dentro da sua janela.</p>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-6">
                        <div className="space-y-2">
                            <label htmlFor="hub-settings-frequencia" className="text-xs font-bold text-slate-400 uppercase tracking-wider">Frequência</label>
                            <div className="relative">
                                <select
                                    id="hub-settings-frequencia"
                                    value={editFreq} 
                                    onChange={(e) => setEditFreq(Number(e.target.value))}
                                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-3 text-white appearance-none focus:ring-2 focus:ring-orange-500 outline-none"
                                >
                                    <option value={1}>Todos os dias</option>
                                    <option value={2}>A cada 2 dias</option>
                                    <option value={3}>A cada 3 dias</option>
                                    <option value={7}>Toda semana (7 dias)</option>
                                </select>
                                <Clock className="w-4 h-4 text-slate-500 absolute right-4 top-3.5 pointer-events-none" />
                            </div>
                        </div>
                        
                        <div className="space-y-2">
                            <label htmlFor="hub-settings-janela-inicio" className="text-xs font-bold text-slate-400 uppercase tracking-wider">Início da janela</label>
                            <input
                                id="hub-settings-janela-inicio"
                                type="time"
                                value={editTimeStart}
                                onChange={(e) => setEditTimeStart(e.target.value)}
                                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 outline-none"
                            />
                        </div>

                        <div className="space-y-2">
                            <label htmlFor="hub-settings-janela-fim" className="text-xs font-bold text-slate-400 uppercase tracking-wider">Fim da janela</label>
                            <input
                                id="hub-settings-janela-fim"
                                type="time"
                                value={editTimeEnd}
                                onChange={(e) => setEditTimeEnd(e.target.value)}
                                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 outline-none"
                            />
                        </div>
                    </div>

                    {/* Auto-Generation Toggle */}
                    <div className="flex items-center justify-between bg-slate-800/50 p-4 rounded-xl border border-slate-700/50">
                        <div className="flex items-center gap-3">
                            <div className={`p-2 rounded-lg ${editAutoGenerate ? 'bg-orange-500/20 text-orange-400' : 'bg-slate-700 text-slate-400'}`}>
                                <Bot className="w-5 h-5" />
                            </div>
                            <div>
                                <div className="text-sm font-bold text-white">Gerar e postar vídeos automaticamente</div>
                                <div className="text-sm text-slate-300">Gera e posta vídeos no YouTube automaticamente, seguindo a cadência acima.</div>
                            </div>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer min-h-[44px] min-w-[44px] justify-center">
                            <input
                                type="checkbox"
                                aria-label="Gerar e postar vídeos automaticamente"
                                className="sr-only peer"
                                checked={editAutoGenerate}
                                onChange={(e) => setEditAutoGenerate(e.target.checked)}
                            />
                            <div className="w-11 h-6 bg-slate-700 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-orange-800 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-orange-600"></div>
                        </label>
                    </div>

                    {/* Auto-Shorts Toggle */}
                    <div className="flex items-center justify-between bg-slate-800/50 p-4 rounded-xl border border-slate-700/50">
                        <div className="flex items-center gap-3">
                            <div className={`p-2 rounded-lg ${editAutoShorts ? 'bg-red-500/20 text-red-400' : 'bg-slate-700 text-slate-400'}`}>
                                <span className="text-base leading-none">⚡</span>
                            </div>
                            <div>
                                <div className="flex items-center gap-2">
                                    <div className="text-sm font-bold text-white">Gerar Shorts automaticamente</div>
                                    {editAutoShorts && <span className="text-xs font-bold px-1.5 py-0.5 bg-red-500/20 text-red-400 rounded-full">ATIVO</span>}
                                </div>
                                <div className="text-sm text-slate-300">Após cada vídeo, gera e posta automaticamente um Short com o trecho mais impactante.</div>
                                {editAutoShorts && (
                                    <div className="text-xs text-red-400/70 mt-1">Requer canal conectado · Postado simultaneamente ao vídeo completo</div>
                                )}
                            </div>
                        </div>
                        <label className="relative inline-flex items-center cursor-pointer min-h-[44px] min-w-[44px] justify-center">
                            <input
                                type="checkbox"
                                aria-label="Gerar Shorts automaticamente"
                                className="sr-only peer"
                                checked={editAutoShorts}
                                onChange={(e) => setEditAutoShorts(e.target.checked)}
                            />
                            <div className="w-11 h-6 bg-slate-700 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-red-800 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-red-600"></div>
                        </label>
                    </div>
                </div>

                {/* Execução forçada: ID do projeto para o workflow do GitHub Actions */}
                <ForceRunPanel projectId={project.id} />

                {/* General Settings */}
                <div id="hub-settings-configuracao" className="scroll-mt-24 space-y-6 bg-slate-900/40 p-6 rounded-2xl border border-slate-800">
                    <h2 className="text-lg font-bold text-white mb-4">Configuração do canal</h2>
                    
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label htmlFor="hub-settings-titulo" className="block text-sm font-medium text-slate-300 mb-1.5">Título do projeto</label>
                            <input
                                id="hub-settings-titulo"
                                type="text"
                                value={editTitle}
                                onChange={(e) => setEditTitle(e.target.value)}
                                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-4 py-2.5 text-white focus:ring-2 focus:ring-orange-500 outline-none" 
                            />
                        </div>

                        <div>
                            <label htmlFor="hub-settings-tema" className="block text-sm font-medium text-slate-300 mb-1.5">Tema do canal / nicho</label>
                            <input
                                id="hub-settings-tema"
                                type="text"
                                value={editTheme}
                                onChange={(e) => setEditTheme(e.target.value)}
                                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-4 py-2.5 text-white focus:ring-2 focus:ring-orange-500 outline-none" 
                            />
                        </div>
                    </div>

                    {/* CONSISTENCY SETTINGS */}
                     <div className="pt-4 border-t border-slate-800">
                        <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-4">Padrões de consistência</p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                                <label htmlFor="hub-settings-idioma" className="flex items-center gap-2 text-sm font-medium text-slate-300 mb-1.5">
                                    <Globe className="w-3.5 h-3.5" /> Idioma do projeto
                                </label>
                                <select
                                    id="hub-settings-idioma"
                                    value={editLanguage}
                                    onChange={(e) => setEditLanguage(e.target.value)}
                                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2.5 text-white focus:ring-2 focus:ring-orange-500 outline-none appearance-none"
                                >
                                    {LANGUAGE_OPTIONS.map(lang => (
                                        <option key={lang} value={lang}>{lang}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label htmlFor="hub-settings-duracao" className="flex items-center gap-2 text-sm font-medium text-slate-300 mb-1.5">
                                    <Timer className="w-3.5 h-3.5" /> Duração padrão do vídeo
                                </label>
                                <select
                                    id="hub-settings-duracao"
                                    value={editDuration}
                                    onChange={(e) => setEditDuration(e.target.value as VideoDuration)}
                                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2.5 text-white focus:ring-2 focus:ring-orange-500 outline-none appearance-none"
                                >
                                    <option>Short (&lt; 3 min)</option>
                                    <option>Standard (5-8 min)</option>
                                    <option>Long (10-15 min)</option>
                                    <option>Deep Dive (20+ min)</option>
                                </select>
                            </div>
                            <div>
                                <label htmlFor="hub-settings-formato" className="flex items-center gap-2 text-sm font-medium text-slate-300 mb-1.5">
                                    <MonitorPlay className="w-3.5 h-3.5" /> Formato padrão do vídeo
                                </label>
                                <select
                                    id="hub-settings-formato"
                                    value={editFormat}
                                    onChange={(e) => setEditFormat(e.target.value as VideoFormat)}
                                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2.5 text-white focus:ring-2 focus:ring-orange-500 outline-none appearance-none"
                                >
                                    {FORMAT_OPTIONS.map(fmt => (
                                        <option key={fmt} value={fmt}>{fmt}</option>
                                    ))}
                                </select>
                                {editFormat?.includes('9:16') && (
                                    <div className="mt-2 flex items-center gap-2 px-3 py-2 bg-red-500/10 border border-red-500/30 rounded-lg">
                                        <span className="text-red-400 text-xs font-bold">▶ YOUTUBE SHORTS MODE</span>
                                        <span className="text-slate-400 text-xs">Duration auto-set to &lt;60s · #Shorts added automatically · Vertical 9:16</span>
                                    </div>
                                )}
                            </div>
                            <div>
                                <label htmlFor="hub-settings-tom" className="flex items-center gap-2 text-sm font-medium text-slate-300 mb-1.5">
                                    <FileText className="w-3.5 h-3.5" /> Tom narrativo padrão
                                </label>
                                <select
                                    id="hub-settings-tom"
                                    value={editTone}
                                    onChange={(e) => setEditTone(e.target.value)}
                                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2.5 text-white focus:ring-2 focus:ring-orange-500 outline-none appearance-none"
                                >
                                    {TONE_OPTIONS.map(tone => (
                                        <option key={tone} value={tone}>{tone}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label htmlFor="hub-settings-voz" className="flex items-center gap-2 text-sm font-medium text-slate-300 mb-1.5">
                                    <Mic className="w-3.5 h-3.5" /> Voz padrão do narrador
                                </label>
                                <div className="flex gap-2">
                                    <select
                                        id="hub-settings-voz"
                                        value={editVoice}
                                        onChange={(e) => setEditVoice(e.target.value)}
                                        className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2.5 text-white focus:ring-2 focus:ring-orange-500 outline-none appearance-none"
                                    >
                                        {VOICE_OPTIONS.map(v => (
                                            <option key={v.id} value={v.id}>{v.label}</option>
                                        ))}
                                    </select>
                                    <button type="button" 
                                        onClick={handlePreviewVoice}
                                        disabled={isPreviewingVoice}
                                        title="Ouvir prévia da voz"
                                        aria-label="Ouvir prévia da voz"
                                        className="min-h-[44px] min-w-[44px] px-3 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-slate-200 flex items-center justify-center transition-colors"
                                    >
                                        {isPreviewingVoice ? <Loader2 className="w-4 h-4 animate-spin" /> : <Volume2 className="w-4 h-4" />}
                                    </button>
                                </div>
                            </div>
                            
                            {/* Visual Source Mix */}
                            <div className="col-span-1 md:col-span-2 pt-4 border-t border-slate-800/50">
                               <div className="flex justify-between items-center mb-4">
                                   <label className="flex items-center gap-2 text-sm font-medium text-slate-400">
                                       <Sparkles className="w-3.5 h-3.5 text-orange-400" /> Mistura de fontes visuais (IA x banco de imagens)
                                   </label>
                                   <div className="flex gap-4 text-xs font-bold uppercase tracking-widest">
                                       <span className="text-orange-400">Gemini: {editGeminiPercent}%</span>
                                       <span className="text-blue-400">Pexels: {editPexelsPercent}%</span>
                                   </div>
                               </div>
                               <div className="space-y-6">
                                   <div className="relative h-3 bg-slate-950 rounded-full overflow-hidden border border-slate-800 flex">
                                       <div 
                                           className="h-full bg-gradient-to-r from-orange-600 to-orange-400 transition-all duration-500" 
                                           style={{ width: `${editGeminiPercent}%` }}
                                       ></div>
                                       <div 
                                           className="h-full bg-gradient-to-r from-blue-600 to-blue-400 transition-all duration-500" 
                                           style={{ width: `${editPexelsPercent}%` }}
                                       ></div>
                                   </div>
                                   <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                       <div className="space-y-3">
                                           <div className="flex justify-between text-xs">
                                               <label htmlFor="hub-settings-gemini-percent" className="text-slate-300">Imagens de IA (Gemini)</label>
                                               <span className="text-white font-mono">{editGeminiPercent}%</span>
                                           </div>
                                           <input
                                               id="hub-settings-gemini-percent"
                                               type="range"
                                               min="0"
                                               max="100"
                                               step="5"
                                               value={editGeminiPercent}
                                               onChange={(e) => handleGeminiPercentChange(Number(e.target.value))}
                                               className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-orange-500"
                                           />
                                           <p className="text-xs text-slate-400 leading-relaxed">
                                               Imagens de IA de alta qualidade a partir das descrições do roteiro. Ideal para conceitos únicos ou abstratos.
                                           </p>
                                       </div>
                                       <div className="space-y-3">
                                           <div className="flex justify-between text-xs">
                                               <label htmlFor="hub-settings-pexels-percent" className="text-slate-300">Vídeos de banco (Pexels)</label>
                                               <span className="text-white font-mono">{editPexelsPercent}%</span>
                                           </div>
                                           <input
                                               id="hub-settings-pexels-percent"
                                               type="range"
                                               min="0"
                                               max="100"
                                               step="5"
                                               value={editPexelsPercent}
                                               onChange={(e) => handlePexelsPercentChange(Number(e.target.value))}
                                               className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500"
                                           />
                                           <p className="text-xs text-slate-400 leading-relaxed">
                                               Filmagens reais de banco de imagens. Ideal para documentário, estilo de vida ou natureza.
                                           </p>
                                       </div>
                                   </div>
                               </div>
                            </div>
                        </div>
                            {/* Visual Pacing & Style - Only show if Gemini is being used */}
                            {editGeminiPercent > 0 && (
                                <div className="col-span-1 md:col-span-2 pt-4 border-t border-slate-800/50 animate-in fade-in slide-in-from-top-2 duration-300">
                                    <div className="flex justify-between items-center mb-4">
                                        <label className="flex items-center gap-2 text-sm font-medium text-slate-400">
                                            <Zap className="w-3.5 h-3.5 text-yellow-400" /> Ritmo e estilo das imagens
                                        </label>
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                        <div className="space-y-4">
                                            <div className="flex justify-between items-center">
                                                <span className="text-sm text-slate-300">Imagens a cada 5 segundos</span>
                                                <div className="flex items-center gap-2 bg-slate-950 px-2 py-1 rounded border border-slate-800">
                                                    <input
                                                        type="number"
                                                        aria-label="Mínimo de imagens a cada 5 segundos"
                                                        min="1"
                                                        max="5"
                                                        value={editMinImages}
                                                        onChange={(e) => setEditMinImages(Number(e.target.value))}
                                                        className="w-8 bg-transparent text-center text-white text-xs outline-none"
                                                    />
                                                    <span className="text-slate-400">a</span>
                                                    <input
                                                        type="number"
                                                        aria-label="Máximo de imagens a cada 5 segundos"
                                                        min={editMinImages}
                                                        max="10"
                                                        value={editMaxImages}
                                                        onChange={(e) => setEditMaxImages(Number(e.target.value))}
                                                        className="w-8 bg-transparent text-center text-white text-xs outline-none"
                                                    />
                                                </div>
                                            </div>
                                            <div className="space-y-2">
                                                <div className="flex justify-between text-xs text-slate-400 px-1">
                                                    <span>Mais lento</span>
                                                    <span>Mais rápido</span>
                                                </div>
                                                <div className="relative h-1.5 bg-slate-800 rounded-full overflow-hidden">
                                                    <div 
                                                        className="absolute h-full bg-yellow-500/50 transition-all duration-300"
                                                        style={{ 
                                                            left: `${(editMinImages - 1) * 10}%`, 
                                                            width: `${(editMaxImages - editMinImages) * 10 + 5}%` 
                                                        }}
                                                    ></div>
                                                </div>
                                            </div>
                                            <p className="text-xs text-slate-400 italic">
                                                Controla com que frequência o visual muda. Valores maiores retêm mais, mas usam mais cota de API.
                                            </p>
                                        </div>
                                        
                                        <div className="space-y-3">
                                            <p id="hub-settings-estilo-imagens" className="text-sm text-slate-300">Estilo das imagens geradas</p>
                                            <div role="group" aria-labelledby="hub-settings-estilo-imagens" className="grid grid-cols-2 gap-2">
                                                {(['static', 'dynamic', 'fast-cuts', 'cinematic', 'minimalist', 'surreal', 'vintage', 'cyberpunk'] as VisualPacingStyle[]).map((style) => (
                                                    <button
                                                        key={style}
                                                        type="button"
                                                        aria-pressed={editStyle === style}
                                                        onClick={() => setEditStyle(style)}
                                                        className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-wider transition-all border ${
                                                            editStyle === style 
                                                            ? 'bg-yellow-500/20 border-yellow-500 text-yellow-400 shadow-[0_0_10px_rgba(234,179,8,0.1)]' 
                                                            : 'bg-slate-900 border-slate-800 text-slate-500 hover:border-slate-700'
                                                        }`}
                                                    >
                                                        {({ static: 'Estático', dynamic: 'Dinâmico', 'fast-cuts': 'Cortes rápidos', cinematic: 'Cinematográfico', minimalist: 'Minimalista', surreal: 'Surreal', vintage: 'Vintage', cyberpunk: 'Cyberpunk' } as Record<VisualPacingStyle, string>)[style]}
                                                    </button>
                                                ))}
                                            </div>
                                            <div className="min-h-[32px]">
                                                <p className="text-xs text-slate-400 leading-relaxed">
                                                    {editStyle === 'static' && "Planos mais longos e estáveis. Ideal para conteúdo calmo ou educativo."}
                                                    {editStyle === 'dynamic' && "Equilíbrio entre movimento e estabilidade. Padrão para a maioria dos vídeos."}
                                                    {editStyle === 'fast-cuts' && "Transições rápidas e cheias de energia. Ideal para conteúdo viral ou de ação."}
                                                    {editStyle === 'cinematic' && "Foco em clima, iluminação e composição artística."}
                                                    {editStyle === 'minimalist' && "Composições limpas e simples, com respiro visual."}
                                                    {editStyle === 'surreal' && "Visuais oníricos, abstratos e fora do comum, com perspectivas estranhas."}
                                                    {editStyle === 'vintage' && "Visual de filme antigo, com grão, tons sépia e clima nostálgico."}
                                                    {editStyle === 'cyberpunk' && "Estética urbana futurista, escura e cheia de neon."}
                                                </p>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Max Media Duration — applies to both Gemini & Pexels media */}
                            <div className="col-span-1 md:col-span-2 pt-4 border-t border-slate-800/50">
                                <div className="flex justify-between items-center mb-3">
                                    <label className="flex items-center gap-2 text-sm font-medium text-slate-400">
                                        <Zap className="w-3.5 h-3.5 text-orange-400" /> Tempo máximo de cada mídia na tela
                                    </label>
                                    <div className="flex items-center gap-2 bg-slate-950 px-2 py-1 rounded border border-slate-800">
                                        <input
                                            type="number"
                                            aria-label="Tempo máximo de cada mídia na tela, em segundos"
                                            min={2}
                                            max={30}
                                            step={1}
                                            value={editMaxMediaDur}
                                            onChange={(e) => setEditMaxMediaDur(Math.max(2, Math.min(30, Number(e.target.value) || 6)))}
                                            className="w-12 bg-transparent text-center text-white text-xs outline-none"
                                        />
                                        <span className="text-xs text-slate-400">seg</span>
                                    </div>
                                </div>
                                <input
                                    type="range" min={2} max={20} step={1}
                                    aria-label="Tempo máximo de cada mídia na tela"
                                    value={editMaxMediaDur}
                                    onChange={(e) => setEditMaxMediaDur(Number(e.target.value))}
                                    className="w-full accent-orange-500"
                                />
                                <p className="text-xs text-slate-400 italic mt-2">
                                    Cada imagem ou clipe do Pexels é trocado depois desse tempo. Valores menores deixam o vídeo mais dinâmico, mas exigem mais mídia.
                                </p>
                            </div>

                            {/* Narration speed — aplica-se a novos vídeos (automáticos e manuais) */}
                            <div className="col-span-1 md:col-span-2 pt-4 border-t border-slate-800/50">
                                <div className="flex justify-between items-center mb-3">
                                    <label className="flex items-center gap-2 text-sm font-medium text-slate-400">
                                        <Zap className="w-3.5 h-3.5 text-orange-400" /> Velocidade da narração
                                    </label>
                                    <div className="flex items-center gap-2 bg-slate-950 px-2 py-1 rounded border border-slate-800">
                                        <span className="w-12 text-center text-white text-xs">{editNarrationSpeed.toFixed(2)}</span>
                                        <span className="text-xs text-slate-400">x</span>
                                    </div>
                                </div>
                                <input
                                    type="range" min={1} max={1.4} step={0.05}
                                    aria-label="Velocidade da narração"
                                    value={editNarrationSpeed}
                                    onChange={(e) => setEditNarrationSpeed(Number(e.target.value))}
                                    className="w-full accent-orange-500"
                                />
                                <p className="text-xs text-slate-400 italic mt-2">
                                    1.00x = ritmo original. O padrão 1.15x deixa a voz mais dinâmica sem alterar o tom. As imagens acompanham automaticamente.
                                </p>
                            </div>

                            {/* Geracao por IA (por etapa) + estilo do audio */}
                            <div className="col-span-1 md:col-span-2 pt-4 border-t border-slate-800/50 space-y-5">
                                <div className="flex justify-between items-center">
                                    <label className="flex items-center gap-2 text-sm font-medium text-slate-400">
                                        <Bot className="w-3.5 h-3.5 text-orange-400" /> Quem gera a mídia
                                    </label>
                                    <span className="text-xs text-slate-400">se o agente não entregar, cai no padrão sozinho</span>
                                </div>

                                {([
                                    { stage: 'images' as const, label: 'Imagens', value: editImageProvider, set: setEditImageProvider, fallback: 'Padrão (Gemini + Pexels)' },
                                    { stage: 'video' as const, label: 'Vídeo + thumbnail', value: editVideoProvider, set: setEditVideoProvider, fallback: 'Padrão (ffmpeg na nuvem)' },
                                    { stage: 'audio' as const, label: 'Áudio', value: editAudioProvider, set: setEditAudioProvider, fallback: 'Padrão (Gemini TTS)' },
                                ]).map((row) => (
                                    <div key={row.stage} className="space-y-2">
                                        <span id={`hub-settings-provedor-${row.stage}`} className="text-sm text-slate-300">{row.label}</span>
                                        <div role="group" aria-labelledby={`hub-settings-provedor-${row.stage}`} className="grid grid-cols-3 gap-2">
                                            {(['auto', 'opencode', 'hermes'] as GenerationProvider[]).map((provider) => (
                                                <button
                                                    key={provider}
                                                    type="button"
                                                    aria-pressed={row.value === provider}
                                                    onClick={() => row.set(provider)}
                                                    className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-wider transition-all border ${
                                                        row.value === provider
                                                            ? 'bg-orange-500/20 border-orange-500 text-orange-300 shadow-[0_0_10px_rgba(249,115,22,0.12)]'
                                                            : 'bg-slate-900 border-slate-800 text-slate-500 hover:border-slate-700'
                                                    }`}
                                                >
                                                    {provider === 'auto' ? row.fallback : GENERATION_PROVIDER_LABELS[provider]}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                ))}

                                <p className="text-xs text-slate-400 leading-relaxed">
                                    Com <span className="text-slate-300">Vídeo + thumbnail</span> em OpenCode/Hermes, o agente gera as imagens, monta o vídeo e a capa; a descrição com SEO e a publicação continuam no Gemini/plataforma.
                                    Precisa do worker rodando no seu PC. Sem agente online, o vídeo usa o padrão na hora — nada fica parado.
                                </p>

                                {/* Modelo do Hermes especifico deste projeto */}
                                <div className="space-y-2 rounded-lg border border-slate-800/60 bg-slate-900/40 p-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <label htmlFor="hub-settings-hermes-modelo" className="text-sm text-slate-300">Modelo do Hermes neste projeto</label>
                                        <span className="text-xs text-slate-500">
                                            {hermesModelSources.length
                                                ? hermesModelSources.reduce((n, s) => n + s.models.length, 0) + ' modelos disponíveis'
                                                : 'lista ainda não publicada pelo worker'}
                                        </span>
                                    </div>
                                    <select
                                        id="hub-settings-hermes-modelo"
                                        value={editHermesModel}
                                        onChange={(e) => setEditHermesModel(e.target.value)}
                                        className="w-full min-h-[44px] px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-sm text-slate-200 font-mono focus:outline-none focus:border-orange-500"
                                    >
                                        <option value="">Padrão do painel (Configurações → Hermes)</option>
                                        {hermesModelSources.map((source, i) => (
                                            <optgroup
                                                key={source.provider}
                                                label={source.provider.startsWith('custom:') ? 'local ' + (i + 1) : source.provider}
                                            >
                                                {source.models.map((model) => (
                                                    <option key={source.provider + '|' + model} value={source.provider + '|' + model}>
                                                        {model}
                                                    </option>
                                                ))}
                                            </optgroup>
                                        ))}
                                    </select>
                                    <p className="text-xs text-slate-400 leading-relaxed">
                                        Só vale quando alguma etapa estiver em <span className="text-slate-300">Hermes</span>.
                                        O worker chama o Hermes com <span className="font-mono">-m modelo --provider provedor</span>;
                                        se ele falhar, cai para o próximo agente da prioridade.
                                    </p>
                                </div>

                                <div className="space-y-2 pt-2 border-t border-slate-800/50">
                                    <p id="hub-settings-estilo-audio" className="text-sm text-slate-300">Estilo do áudio (voz + trilha)</p>
                                    <div role="group" aria-labelledby="hub-settings-estilo-audio" className="grid grid-cols-2 md:grid-cols-3 gap-2">
                                        {AUDIO_STYLES.map((style) => (
                                            <button
                                                key={style.id}
                                                type="button"
                                                aria-pressed={editAudioStyle === style.id}
                                                onClick={() => setEditAudioStyle(style.id)}
                                                className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-wider transition-all border ${
                                                    editAudioStyle === style.id
                                                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                                                        : 'bg-slate-900 border-slate-800 text-slate-500 hover:border-slate-700'
                                                }`}
                                            >
                                                {style.label}
                                            </button>
                                        ))}
                                    </div>
                                    <p className="text-xs text-slate-400 leading-relaxed min-h-[28px]">
                                        {AUDIO_STYLES.find((s) => s.id === editAudioStyle)?.description}
                                    </p>
                                </div>
                            </div>

                            <p className="text-sm text-slate-400 mt-4">Estas configurações valem para todos os novos vídeos criados neste projeto.</p>
                        </div>

                        <div className="pt-2">
                            <div className="flex items-center gap-3">
                                <button type="button" 
                                    onClick={handleSaveSettings}
                                    disabled={isSaving || !hasUnsavedChanges}
                                    className="min-h-[44px] flex items-center gap-2 bg-orange-600 hover:bg-orange-500 text-white px-6 py-2.5 rounded-lg font-bold shadow-lg shadow-orange-600/20 transition-all disabled:opacity-40 disabled:cursor-not-allowed w-full justify-center md:w-auto active:scale-95"
                                >
                                    <Save className="w-4 h-4" />
                                    {isSaving ? 'Aplicando alterações...' : 'Salvar alterações'}
                                </button>
                                {hasUnsavedChanges && !isSaving && (
                                    <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-400 bg-amber-400/10 border border-amber-400/20 px-3 py-2 rounded-lg animate-pulse">
                                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 inline-block" />
                                        Alterações não salvas
                                    </span>
                                )}
                            </div>
                        </div>

                        {/* Danger Zone */}
                        <div id="hub-settings-perigo" className="scroll-mt-24 space-y-6 bg-red-900/10 p-6 rounded-2xl border border-red-500/20">
                            <h2 className="text-lg font-bold text-red-400 mb-4 flex items-center gap-2">
                                <AlertOctagon className="w-5 h-5" />
                                Zona de perigo
                            </h2>
                            
                            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                                <div>
                                    <p className="text-white font-medium">Excluir projeto</p>
                                    <p className="text-sm text-red-100/80">Remove permanentemente este projeto e todos os vídeos dele.</p>
                                </div>
                                <button type="button" 
                                    onClick={handleDeleteProject}
                                    className="min-h-[44px] px-4 py-2 bg-red-600/20 hover:bg-red-600/30 text-red-300 border border-red-500/30 rounded-lg text-sm font-bold transition-colors flex items-center gap-2 w-full justify-center md:w-auto"
                                >
                                    <Trash2 aria-hidden="true" className="w-4 h-4" />
                                    Excluir projeto
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

        {/* Barra fixa de salvar das Configurações (mesmo handler do botão da seção) */}
        {activeTab === 'settings' && (hasUnsavedChanges || isSaving) && (
            <>
                <div aria-hidden="true" className="h-24" />
                <div className="fixed bottom-4 inset-x-4 z-40 mx-auto max-w-3xl flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-slate-900/95 backdrop-blur px-4 py-3 shadow-2xl">
                    <span role="status" className="flex items-center gap-2 text-sm font-semibold text-amber-200">
                        <span aria-hidden="true" className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                        {isSaving ? 'Aplicando alterações...' : 'Você tem alterações não salvas'}
                    </span>
                    <button
                        type="button"
                        onClick={handleSaveSettings}
                        disabled={isSaving || !hasUnsavedChanges}
                        className="min-h-[44px] flex items-center gap-2 bg-orange-600 hover:bg-orange-500 text-white px-5 py-2.5 rounded-xl font-bold shadow-lg shadow-orange-600/20 transition-all disabled:opacity-40 disabled:cursor-not-allowed active:scale-95"
                    >
                        <Save aria-hidden="true" className="w-4 h-4" />
                        {isSaving ? 'Aplicando...' : 'Salvar alterações'}
                    </button>
                </div>
            </>
        )}

        {/* Create Video Modal (Portal) */}
        {isVideoModalOpen && createPortal(
            <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                <div aria-hidden="true" className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={() => setIsVideoModalOpen(false)}></div>
                <div role="dialog" aria-modal="true" aria-labelledby="hub-video-modal-title" data-hub-dialog="true" tabIndex={-1} className="relative bg-[#0B1121] border border-slate-800 rounded-2xl w-full max-w-lg shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200 flex flex-col max-h-[90vh] outline-none">
                    <div className="bg-slate-900/50 p-6 border-b border-slate-800 flex justify-between items-center">
                        <h2 id="hub-video-modal-title" className="text-xl font-bold text-white">Criar novo vídeo</h2>
                        <button type="button" aria-label="Fechar" onClick={() => setIsVideoModalOpen(false)} className="min-h-[44px] min-w-[44px] flex items-center justify-center -mr-2 text-slate-400 hover:text-white transition-colors rounded-lg"><X aria-hidden="true" className="w-6 h-6" /></button>
                    </div>
                    <form onSubmit={handleCreateVideo} className="p-6 space-y-6 overflow-y-auto">
                        <div className="space-y-2">
                            <label htmlFor="hub-new-video-topic" className="text-sm font-semibold text-slate-200 ml-1">Tema do vídeo</label>
                            <input id="hub-new-video-topic" data-autofocus="true" type="text" value={newVideoTopic} onChange={e => setNewVideoTopic(e.target.value)} className="w-full min-h-[44px] bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white placeholder:text-slate-500 focus:ring-2 focus:ring-orange-500 outline-none" placeholder="Ex.: O mistério do Passo Dyatlov" autoFocus />
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <label htmlFor="hub-new-video-duration" className="text-sm font-semibold text-slate-200 ml-1">Duração</label>
                                <div className="relative">
                                    <select id="hub-new-video-duration" value={newVideoDuration} onChange={(e) => setNewVideoDuration(e.target.value as VideoDuration)} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 outline-none appearance-none cursor-pointer">
                                        <option>Short (&lt; 3 min)</option>
                                        <option>Standard (5-8 min)</option>
                                        <option>Long (10-15 min)</option>
                                        <option>Deep Dive (20+ min)</option>
                                    </select>
                                    <Clock className="w-4 h-4 text-slate-500 absolute right-4 top-3.5 pointer-events-none" />
                                </div>
                            </div>
                            <div className="space-y-2">
                                <label htmlFor="hub-new-video-format" className="text-sm font-semibold text-slate-200 ml-1">Formato</label>
                                <div className="relative">
                                    <select id="hub-new-video-format" value={newVideoFormat} onChange={(e) => setNewVideoFormat(e.target.value as VideoFormat)} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 outline-none appearance-none cursor-pointer">
                                        {FORMAT_OPTIONS.map(f => <option key={f} value={f}>{f}</option>)}
                                    </select>
                                    <MonitorPlay className="w-4 h-4 text-slate-500 absolute right-4 top-3.5 pointer-events-none" />
                                </div>
                            </div>
                        </div>
                        <div className="space-y-2">
                            <label htmlFor="hub-new-video-context" className="text-sm font-semibold text-slate-200 ml-1">Contexto específico (opcional)</label>
                            <textarea
                                id="hub-new-video-context"
                                value={newVideoContext}
                                onChange={(e) => setNewVideoContext(e.target.value)}
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 outline-none h-24 resize-none placeholder-slate-600"
                                placeholder="Adicione detalhes, datas, nomes ou pontos-chave da história..."
                            />
                        </div>
                        <div className="flex gap-3 pt-2">
                            <button type="button" onClick={() => setIsVideoModalOpen(false)} className="flex-1 min-h-[44px] px-4 py-3 rounded-xl border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors">Cancelar</button>
                            <button type="submit" disabled={!newVideoTopic} className="flex-1 min-h-[44px] bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95">Criar vídeo</button>
                        </div>
                    </form>
                </div>
            </div>,
            document.body
        )}

        {/* Create Library Item Modal (Portal) */}
        {isLibraryModalOpen && createPortal(
            <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                <div aria-hidden="true" className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={() => setIsLibraryModalOpen(false)}></div>
                <div role="dialog" aria-modal="true" aria-labelledby="hub-library-modal-title" data-hub-dialog="true" tabIndex={-1} className="relative bg-[#0B1121] border border-slate-800 rounded-2xl w-full max-w-lg shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200 flex flex-col max-h-[90vh] outline-none">
                    <div className="bg-slate-900/50 p-6 border-b border-slate-800 flex justify-between items-center">
                        <h2 id="hub-library-modal-title" className="text-xl font-bold text-white">Adicionar item à biblioteca</h2>
                        <button type="button" aria-label="Fechar" onClick={() => setIsLibraryModalOpen(false)} className="min-h-[44px] min-w-[44px] flex items-center justify-center -mr-2 text-slate-400 hover:text-white transition-colors rounded-lg"><X aria-hidden="true" className="w-6 h-6" /></button>
                    </div>
                    <form onSubmit={handleAddLibraryItem} className="p-6 space-y-6 overflow-y-auto">
                        {fileError && (
                            <div role="alert" className="flex items-start gap-3 rounded-xl border border-red-500/40 bg-red-950/60 px-4 py-3 text-sm text-red-100">
                                <span className="flex-1 leading-relaxed">{fileError}</span>
                                <button type="button" onClick={() => setFileError(null)} aria-label="Fechar erro" className="min-h-[40px] min-w-[40px] -my-1.5 -mr-2 flex items-center justify-center rounded-lg hover:bg-white/10 transition-colors flex-shrink-0">
                                    <X aria-hidden="true" className="w-4 h-4" />
                                </button>
                            </div>
                        )}
                        <div className="space-y-2">
                            <label htmlFor="hub-library-item-type" className="text-sm font-semibold text-slate-200 ml-1">Tipo</label>
                            <select
                                id="hub-library-item-type"
                                value={newItemType} 
                                onChange={(e) => {
                                    setNewItemType(e.target.value as LibraryItemType);
                                    setNewItemTitle('');
                                    setNewItemContent('');
                                }}
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 outline-none appearance-none"
                            >
                                <option value="youtube_channel">🎬 Canal YouTube de Inspiração (Estilo/Temas)</option>
                                <option value="reference">🎨 Identidade Visual (Cores/Fontes/Branding)</option>
                                <option value="text">📝 Nota de Pesquisa / Resumo</option>
                                <option value="link">🔗 Link / URL</option>
                                <option value="file">📄 Upload de Arquivo (Text/Doc)</option>
                                <option value="book">📚 Referência de Livro</option>
                            </select>
                            {newItemType === 'youtube_channel' && (
                                <p className="text-xs text-red-400/80 mt-1">
                                    💡 Descreva o estilo do canal: tipo de thumbnail, tons de cor, formatos de título, público-alvo, e o que você quer imitar.
                                </p>
                            )}
                            {newItemType === 'reference' && (
                                <p className="text-xs text-purple-400/80 mt-1">
                                    💡 Inclua cores hex (#FF0000), fontes preferidas, e regras visuais. A IA usará isso nas thumbnails.
                                </p>
                            )}
                        </div>

                        {newItemType === 'file' ? (
                            <div className="space-y-2">
                                <label htmlFor="hub-library-item-file" className="text-sm font-semibold text-slate-200 ml-1">Enviar arquivo</label>
                                <div className="border-2 border-dashed border-slate-800 rounded-xl p-8 text-center bg-slate-900/30 hover:bg-slate-900/50 transition-colors relative">
                                    <input
                                        id="hub-library-item-file"
                                        type="file" 
                                        onChange={handleFileUpload}
                                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                        accept=".txt,.md,.csv,.json,.js,.ts,.html"
                                    />
                                    <UploadCloud className="w-10 h-10 text-slate-500 mx-auto mb-3" />
                                    <p className="text-sm text-slate-400 font-medium">
                                        {uploadingFile ? "Lendo arquivo..." : "Toque para selecionar um arquivo"}
                                    </p>
                                    <p className="text-sm text-slate-400 mt-1">Aceita arquivos de texto (.txt, .md, .csv etc.)</p>
                                </div>
                            </div>
                        ) : null}

                        <div className="space-y-2">
                            <label htmlFor="hub-library-item-title" className="text-sm font-semibold text-slate-200 ml-1">Título</label>
                            <input
                                id="hub-library-item-title"
                                data-autofocus="true"
                                type="text"
                                value={newItemTitle} 
                                onChange={e => setNewItemTitle(e.target.value)} 
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 outline-none" 
                                placeholder={newItemType === 'file' ? "Nome do arquivo..." : "Ex.: Artigo da Wikipédia sobre alienígenas"}
                                readOnly={newItemType === 'file' && !newItemTitle}
                            />
                        </div>

                        <div className="space-y-2">
                            <label htmlFor="hub-library-item-content" className="text-sm font-semibold text-slate-200 ml-1">
                                {newItemType === 'youtube_channel' ? 'Análise do Canal' : 
                                 newItemType === 'reference' ? 'Diretrizes Visuais' : 
                                 'Conteúdo / URL / Resumo'}
                            </label>
                            <textarea
                                id="hub-library-item-content"
                                value={newItemContent}
                                onChange={(e) => setNewItemContent(e.target.value)}
                                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 outline-none h-32 resize-none placeholder-slate-600 custom-scrollbar"
                                placeholder={
                                    newItemType === 'youtube_channel' 
                                        ? "Ex: Canal @MrBeast — Thumbnails com rostos extremos, texto amarelo em negrito com fundo colorido, CTR alto. Estilo: choque e recompensa. Público: 18-35 anos. O que quero imitar: o contraste de cores e a expressão facial exagerada."
                                    : newItemType === 'reference'
                                        ? "Ex: Cores do canal: #FF6B00 (laranja principal), #1A1A2E (fundo escuro). Fonte: Impact para thumbnails. Estilo: dark e cinematográfico. Sempre usar borda preta grossa no texto."
                                    : newItemType === 'link' 
                                        ? "https://..."
                                    : "Cole aqui o resumo, fatos-chave, ou contexto relevante..."
                                }
                                readOnly={newItemType === 'file'}
                            />
                            <p className="text-xs text-slate-500">
                                {newItemType === 'youtube_channel' 
                                    ? 'A IA analisará este canal para gerar ideias similares e aplicar o estilo nas thumbnails.'
                                : newItemType === 'reference'
                                    ? 'Estas diretrizes serão aplicadas automaticamente nas thumbnails geradas pela IA.'
                                : 'Este conteúdo será alimentado à IA durante o brainstorming de ideias.'}
                            </p>
                        </div>

                        <div className="flex gap-3 pt-2">
                            <button type="button" onClick={() => setIsLibraryModalOpen(false)} className="flex-1 min-h-[44px] px-4 py-3 rounded-xl border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors">Cancelar</button>
                            <button type="submit" disabled={!newItemTitle || !newItemContent} className="flex-1 min-h-[44px] bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95">Adicionar item</button>
                        </div>
                    </form>
                </div>
            </div>,
            document.body
        )}

        {/* Delete Video Confirmation Modal (Portal) */}
        {videoToDelete && createPortal(
            <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
                <div aria-hidden="true" className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={() => setVideoToDelete(null)}></div>
                <div role="alertdialog" aria-modal="true" aria-labelledby="hub-delete-video-title" aria-describedby="hub-delete-video-desc" data-hub-dialog="true" tabIndex={-1} className="relative bg-[#0B1121] border border-red-500/20 rounded-2xl w-full max-w-md shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200 outline-none">
                    <div className="p-6 text-center">
                        <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-4 border border-red-500/20">
                            <Trash2 aria-hidden="true" className="w-8 h-8 text-red-500" />
                        </div>
                        <h2 id="hub-delete-video-title" className="text-xl font-bold text-white mb-2">Excluir Vídeo?</h2>
                        <p id="hub-delete-video-desc" className="text-slate-300 text-sm mb-6">
                            Tem certeza que deseja excluir este vídeo? Esta ação não pode ser desfeita e todos os dados associados serão perdidos.
                        </p>
                        <div className="flex gap-3">
                            <button type="button" 
                                onClick={() => setVideoToDelete(null)} 
                                className="flex-1 min-h-[44px] px-4 py-3 rounded-xl border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors font-medium"
                            >
                                Cancelar
                            </button>
                            <button type="button" 
                                onClick={confirmDeleteVideo} 
                                className="flex-1 min-h-[44px] bg-red-600 hover:bg-red-500 text-white px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95"
                            >
                                Excluir
                            </button>
                        </div>
                    </div>
                </div>
            </div>,
            document.body
        )}

        {/* Delete Project Confirmation Modal (Portal) */}
        {isDeletingProject && createPortal(
            <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
                <div aria-hidden="true" className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={() => setIsDeletingProject(false)}></div>
                <div role="alertdialog" aria-modal="true" aria-labelledby="hub-delete-project-title" aria-describedby="hub-delete-project-desc" data-hub-dialog="true" tabIndex={-1} className="relative bg-[#0B1121] border border-red-500/20 rounded-2xl w-full max-w-md shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200 outline-none">
                    <div className="p-6 text-center">
                        <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-4 border border-red-500/20">
                            <AlertOctagon aria-hidden="true" className="w-8 h-8 text-red-500" />
                        </div>
                        <h2 id="hub-delete-project-title" className="text-xl font-bold text-white mb-2">Excluir Projeto?</h2>
                        <p id="hub-delete-project-desc" className="text-slate-300 text-sm mb-6">
                            Tem certeza que deseja excluir o projeto <span className="text-white font-bold">"{project.title}"</span>? Esta ação é irreversível e excluirá permanentemente todos os vídeos e dados associados.
                        </p>
                        <div className="flex gap-3">
                            <button type="button" 
                                onClick={() => setIsDeletingProject(false)} 
                                className="flex-1 min-h-[44px] px-4 py-3 rounded-xl border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors font-medium"
                            >
                                Cancelar
                            </button>
                            <button type="button" 
                                onClick={confirmDeleteProject} 
                                className="flex-1 min-h-[44px] bg-red-600 hover:bg-red-500 text-white px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95"
                            >
                                Excluir Projeto
                            </button>
                        </div>
                    </div>
                </div>
            </div>,
            document.body
        )}

        {/* Delete Library Item Confirmation Modal (Portal) */}
        {libraryItemToDelete && createPortal(
            <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
                <div aria-hidden="true" className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={() => setLibraryItemToDelete(null)}></div>
                <div role="alertdialog" aria-modal="true" aria-labelledby="hub-delete-library-title" aria-describedby="hub-delete-library-desc" data-hub-dialog="true" tabIndex={-1} className="relative bg-[#0B1121] border border-orange-500/20 rounded-2xl w-full max-w-md shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200 outline-none">
                    <div className="p-6 text-center">
                        <div className="w-16 h-16 bg-orange-500/10 rounded-full flex items-center justify-center mx-auto mb-4 border border-orange-500/20">
                            <BookOpen className="w-8 h-8 text-orange-500" />
                        </div>
                        <h2 id="hub-delete-library-title" className="text-xl font-bold text-white mb-2">Remover da Biblioteca?</h2>
                        <p id="hub-delete-library-desc" className="text-slate-300 text-sm mb-6">
                            Deseja remover este item da sua base de conhecimento? O AI Brainstorming não terá mais acesso a este contexto.
                        </p>
                        <div className="flex gap-3">
                            <button type="button" 
                                onClick={() => setLibraryItemToDelete(null)} 
                                className="flex-1 min-h-[44px] px-4 py-3 rounded-xl border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors font-medium"
                            >
                                Cancelar
                            </button>
                            <button type="button" 
                                onClick={confirmDeleteLibraryItem} 
                                className="flex-1 min-h-[44px] bg-orange-600 hover:bg-orange-500 text-white px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95"
                            >
                                Remover
                            </button>
                        </div>
                    </div>
                </div>
            </div>,
            document.body
        )}
        {/* Disconnect Channel Confirmation Modal (Portal) */}
        {isDisconnectConfirmOpen && createPortal(
            <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
                <div aria-hidden="true" className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={() => setIsDisconnectConfirmOpen(false)}></div>
                <div role="alertdialog" aria-modal="true" aria-labelledby="hub-disconnect-title" aria-describedby="hub-disconnect-desc" data-hub-dialog="true" tabIndex={-1} className="relative bg-[#0B1121] border border-red-500/20 rounded-2xl w-full max-w-md shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200 outline-none">
                    <div className="p-6 text-center">
                        <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-4 border border-red-500/20">
                            <LogOut aria-hidden="true" className="w-8 h-8 text-red-500" />
                        </div>
                        <h2 id="hub-disconnect-title" className="text-xl font-bold text-white mb-2">Desconectar canal?</h2>
                        <p id="hub-disconnect-desc" className="text-slate-300 text-sm mb-6">
                            O canal <span className="text-white font-bold">{project.youtubeChannelData?.title}</span> será desconectado deste projeto.
                            Os vídeos e as configurações do projeto não serão apagados, mas ele ficará sem canal conectado até você conectar um canal de novo.
                        </p>
                        <div className="flex gap-3">
                            <button type="button" onClick={() => setIsDisconnectConfirmOpen(false)} className="flex-1 min-h-[44px] px-4 py-3 rounded-xl border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors font-medium">Cancelar</button>
                            <button type="button" onClick={handleDisconnectChannel} className="flex-1 min-h-[44px] bg-red-600 hover:bg-red-500 text-white px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95">Desconectar</button>
                        </div>
                    </div>
                </div>
            </div>,
            document.body
        )}

        {/* Remove Legacy History Confirmation Modal (Portal) */}
        {legacyIdeaToRemove && createPortal(
            <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
                <div aria-hidden="true" className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm" onClick={() => setLegacyIdeaToRemove(null)}></div>
                <div role="alertdialog" aria-modal="true" aria-labelledby="hub-legacy-remove-title" aria-describedby="hub-legacy-remove-desc" data-hub-dialog="true" tabIndex={-1} className="relative bg-[#0B1121] border border-orange-500/20 rounded-2xl w-full max-w-md shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200 outline-none">
                    <div className="p-6 text-center">
                        <div className="w-16 h-16 bg-orange-500/10 rounded-full flex items-center justify-center mx-auto mb-4 border border-orange-500/20">
                            <History aria-hidden="true" className="w-8 h-8 text-orange-500" />
                        </div>
                        <h2 id="hub-legacy-remove-title" className="text-xl font-bold text-white mb-2">Remover do histórico?</h2>
                        <p id="hub-legacy-remove-desc" className="text-slate-300 text-sm mb-6">
                            “{legacyIdeaToRemove}” sairá da lista de exclusões e poderá voltar a ser sugerido pela IA.
                        </p>
                        <div className="flex gap-3">
                            <button type="button" onClick={() => setLegacyIdeaToRemove(null)} className="flex-1 min-h-[44px] px-4 py-3 rounded-xl border border-slate-700 text-slate-200 hover:bg-slate-800 transition-colors font-medium">Cancelar</button>
                            <button type="button" onClick={confirmRemoveLegacyHistory} className="flex-1 min-h-[44px] bg-orange-600 hover:bg-orange-500 text-white px-6 py-3 rounded-xl font-bold shadow-lg transition-all active:scale-95">Remover</button>
                        </div>
                    </div>
                </div>
            </div>,
            document.body
        )}
    </div>
  );
};
