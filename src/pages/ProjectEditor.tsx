import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { useProjects } from '../context/ProjectContext';
import { useAuth } from '../context/AuthContext';
import { ProjectStatus, VisualScene, VisualEffect } from '../types';
import { 
    generateVideoScript, generateVoiceover,
    generateDarkAmbience, decodeAudioData, mergeAudioBuffers, 
    audioBufferToBase64, changeAudioSpeed, generateThumbnail, generateVideoMetadata,
    generateSingleNarratorText, generateMissingNarratorTexts,
    generateThumbnailHook, generateGeminiThumbnail, thumbnailErrorReason, clearExhaustedKeys, cancelGeminiSession
} from '../services/geminiService';
import { uploadVideoToYouTube } from '../services/youtubeService';
import { buildVisualSlotPlan, collectPexelsIds } from '../services/visualSceneService';
import { resolveVisualSlots, VisualSlotSpec } from '../services/visualsPipeline';
import { buildSegmentStarts, drawVideoOverlays, getVideoCaptionCues, normalizeNarrationSpeed } from '../services/videoCraft';
import { getAudioStylePreset } from '../services/generationPreferences';
import {
  ScriptTab, AudioTab, VisualsTab, StudioTab, PublishTab,
} from './ProjectEditorTabs';
import { 
  FileText, Mic, Image as ImageIcon, Upload, Loader2, Play, CheckCircle, 
  Youtube, Film, ChevronRight, Wand2, ArrowLeft,
  Music, Download, Type, Volume2, VolumeX, Sliders, Activity, 
  LayoutTemplate, Sparkles, Clock, AlignLeft, Eye, Pause, RotateCcw, X, Settings, ArrowRight, Zap, Calendar, FileVideo, Video, Maximize2, Hash, Tag, ExternalLink, Copy, AlertTriangle, AlertCircle, HelpCircle, Shield, Globe
} from 'lucide-react';

const steps = [
  { id: 'script', label: 'Roteiro', icon: FileText, desc: 'Narrativa' },
  { id: 'audio', label: 'Voz', icon: Mic, desc: 'Narração' },
  { id: 'video', label: 'Visuais', icon: ImageIcon, desc: 'Cenas' },
  { id: 'studio', label: 'Estúdio', icon: Film, desc: 'Prévia' },
  { id: 'publish', label: 'Publicar', icon: Upload, desc: 'Envio' },
];

const EDITOR_TABS = steps.map(step => step.id);

const YOUTUBE_CATEGORIES = [
    { id: '24', name: 'Entertainment' },
    { id: '1', name: 'Film & Animation' },
    { id: '10', name: 'Music' },
    { id: '20', name: 'Gaming' },
    { id: '22', name: 'People & Blogs' },
    { id: '25', name: 'News & Politics' },
    { id: '26', name: 'Howto & Style' },
    { id: '27', name: 'Education' },
    { id: '28', name: 'Science & Technology' },
    { id: '17', name: 'Sports' },
    { id: '19', name: 'Travel & Events' },
];

// easeInOutCubic, easeOutExpo, easeElastic were used only by the inline render
// engine that has been removed. Render logic now lives exclusively in renderService.ts.

// ── STUDIO PREVIEW HELPERS (used only by the in-browser preview player) ──────
// These are intentionally simpler than the render engine versions — the preview
// doesn't need frame-perfect quality, only interactive responsiveness.

const applyVisualFilter = (
    ctx: CanvasRenderingContext2D,
    filterType: 'none' | 'bw' | 'high-contrast' | 'sepia' | 'saturate',
    _intensity: number = 1
) => {
    if (filterType === 'none') { ctx.filter = 'none'; return; }
    if (filterType === 'saturate') { ctx.filter = 'saturate(108%) contrast(1.04)'; }
    else if (filterType === 'bw') { ctx.filter = 'grayscale(100%) contrast(1.2)'; }
    else if (filterType === 'high-contrast') { ctx.filter = 'contrast(1.5) saturate(1.2)'; }
    else if (filterType === 'sepia') { ctx.filter = 'sepia(18%) saturate(88%) contrast(1.06)'; }
};

const drawScanlines = (ctx: CanvasRenderingContext2D, width: number, height: number, _time: number) => {
    ctx.save();
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = 'rgba(0,0,0,0.05)';
    for (let i = 0; i < height; i += 8) ctx.fillRect(0, i, width, 1);
    ctx.restore();
};

const calculateTransform = (
    ctx: CanvasRenderingContext2D,
    _effect: VisualEffect,
    _progress: number,
    width: number,
    height: number
) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const cx = width / 2; const cy = height / 2;
    ctx.translate(cx, cy); ctx.scale(1.05, 1.05); ctx.translate(-cx, -cy);
};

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
    'Wendover Productions Style (Educational)', 'Suspenseful & Dark (Horror)', 'Children\'s Story (Kids/Fairy Tale)', 'True Crime Analysis (Serious)', 'Educational & Explanatory (Clear)', 'Documentary Style (Formal)',
    'Fast-paced Facts (Viral/Shorts)', 'Enthusiastic Vlog (Personal)', 'Calm & Cozy (ASMR/Relax)', 'Motivational & Energetic (Coach)',
    'Tech Reviewer (Crisp & Critical)', 'High-Energy Gaming (Loud)', 'Professional Business (Corporate)', 'Urban Legend Storyteller (Folklore)'
];

const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
};

const EmptyState: React.FC<{ icon: React.ElementType; title: string; description: string; actionLabel: string; onClick: () => void; isLoading?: boolean; }> = ({ icon: Icon, title, description, actionLabel, onClick, isLoading }) => {
    return (
        <div className="flex flex-col items-center justify-center text-center p-12">
            <div className="w-24 h-24 bg-white/5 rounded-full flex items-center justify-center mb-6 border border-white/10 shadow-inner group">
                <Icon className="w-10 h-10 text-slate-500 group-hover:text-orange-400 transition-colors" />
            </div>
            <h3 className="text-2xl font-bold text-white mb-3">{title}</h3>
            <p className="text-slate-400 max-w-md mb-8 leading-relaxed text-base">{description}</p>
            <button onClick={onClick} disabled={isLoading} className="bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white px-8 py-4 rounded-xl font-bold shadow-[0_0_20px_rgba(249,115,22,0.3)] transition-all hover:scale-105 flex items-center gap-2 active:scale-95">
                {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : <Wand2 className="w-5 h-5" />}
                {isLoading ? 'Processando…' : actionLabel}
            </button>
        </div>
    );
};

export const ProjectEditor: React.FC = () => {
  const { projectId, videoId } = useParams<{ projectId: string; videoId: string }>();
  const { getProject, getVideo, updateVideo, updateProject, isLoading: isLoadingProjects } = useProjects();
  const [searchParams, setSearchParams] = useSearchParams();
  const { googleClientId, accessToken, refreshYouTubeToken } = useAuth();
  
  const project = getProject(projectId || '');
  const video = getVideo(projectId || '', videoId || '');
  
  const tabFromUrl = searchParams.get('tab');
  const [activeTab, setActiveTabState] = useState(() => {
    if (tabFromUrl && EDITOR_TABS.includes(tabFromUrl)) return tabFromUrl;
    if (!video) return 'script';
    if (video.visualScenes && video.visualScenes.length > 0) return 'studio';
    if (video.status === ProjectStatus.AUDIO_GENERATED) return 'video';
    if (video.status === ProjectStatus.SCRIPTING) return 'audio';
    return 'script';
  });
  // A aba vive na URL (?tab=): refresh e voltar/avançar preservam o contexto.
  const setActiveTab = (tab: string) => {
    setActiveTabState(tab);
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      next.set('tab', tab);
      return next;
    });
  };
  useEffect(() => {
    if (tabFromUrl && EDITOR_TABS.includes(tabFromUrl)) {
      setActiveTabState(current => (current === tabFromUrl ? current : tabFromUrl));
    } else {
      setSearchParams(prev => {
        const next = new URLSearchParams(prev);
        next.set('tab', activeTab);
        return next;
      }, { replace: true });
    }
    // Só reage à URL (voltar/avançar/refresh); cliques passam por setActiveTab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabFromUrl]);
  
  // State
  const [isConfigModalOpen, setIsConfigModalOpen] = useState(false);
  // Feedback inline fora do fluxo de publicar/agendar (substitui alert()).
  const [editorNotice, setEditorNotice] = useState<{ kind: 'error' | 'success'; message: string; retry?: () => void } | null>(null);
  // Confirmação de regeneração, só quando há conteúdo a perder.
  const [pendingConfirm, setPendingConfirm] = useState<{ title: string; message: string; confirmLabel: string; onConfirm: () => void } | null>(null);
  const [visualsProgress, setVisualsProgress] = useState<{ done: number; total: number } | null>(null);
  const [isGeneratingScript, setIsGeneratingScript] = useState(false);
  const [scriptTone, setScriptTone] = useState(project?.defaultTone || 'Suspenseful and Dark');
  const [scriptContext, setScriptContext] = useState(video?.specificContext || '');
  const [isGeneratingAudio, setIsGeneratingAudio] = useState(false);
  const [generatingAudioIndex, setGeneratingAudioIndex] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState(project?.defaultVoice || 'Fenrir');
  const [isPreviewingVoice, setIsPreviewingVoice] = useState(false);
  const [previewingSegmentAudio, setPreviewingSegmentAudio] = useState<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  // AbortControllers for cancellable generation operations.
  // If the component unmounts or the user navigates away mid-generation,
  // these are aborted in the cleanup useEffect below.
  const audioGenAbortRef = useRef<AbortController | null>(null);
  const visualsGenAbortRef = useRef<AbortController | null>(null);

  // Stable session IDs used to cancel in-flight Gemini queue entries on unmount.
  // We use refs so the IDs survive re-renders without triggering effects.
  const audioSessionId = useRef(`editor-audio-${Math.random().toString(36).slice(2)}`);
  const visualsSessionId = useRef(`editor-visuals-${Math.random().toString(36).slice(2)}`);
  const [isGeneratingVisuals, setIsGeneratingVisuals] = useState(false);
  const [generatingIndex, setGeneratingIndex] = useState<number | null>(null);
  const [generatingNarratorIndex, setGeneratingNarratorIndex] = useState<number | null>(null);
  const [isAutoFillingNarrator, setIsAutoFillingNarrator] = useState(false);
  const [lastValidImage, setLastValidImage] = useState<string | null>(null);
  const [isGeneratingMusic, setIsGeneratingMusic] = useState(false);
  const [musicVolume, setMusicVolume] = useState(0.4);
  const [isMusicEnabled, setIsMusicEnabled] = useState(true);
  const bgMusicGainNodeRef = useRef<GainNode | null>(null);
  const [currentSegmentIndex, setCurrentSegmentIndex] = useState(0);
  const [currentSceneIndex, setCurrentSceneIndex] = useState(0);
  const [playbackTime, setPlaybackTime] = useState(0);
  const [totalDurationState, setTotalDurationState] = useState(0);
  const animationFrameRef = useRef<number>(0);
  const [isGeneratingThumbnail, setIsGeneratingThumbnail] = useState(false);
  const [isGeneratingMetadata, setIsGeneratingMetadata] = useState(false);
  const studioCanvasRef = useRef<HTMLCanvasElement>(null);
  const [preloadedImages, setPreloadedImages] = useState<Map<string, HTMLImageElement>>(new Map());
  const [preloadedVideos, setPreloadedVideos] = useState<Map<string, HTMLVideoElement>>(new Map());
  
  // Rendering State
  const [isRenderingVideo, setIsRenderingVideo] = useState(false);
  const [renderProgress, setRenderProgress] = useState(0);
  const [renderStatus, setRenderStatus] = useState('');
  
  const [scheduledDate, setScheduledDate] = useState(video?.scheduledDate || '');
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0); // NEW: Upload Progress
  const [showCorsHelp, setShowCorsHelp] = useState(false);
  const [showTroubleshooting, setShowTroubleshooting] = useState(false);
  const [showThumbnailTroubleshooting, setShowThumbnailTroubleshooting] = useState(false);
  const [showSuccessModal, setShowSuccessModal] = useState<{videoId: string, url: string} | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [thumbnailError, setThumbnailError] = useState<string | null>(null);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [generatedVideoBlob, setGeneratedVideoBlob] = useState<Blob | null>(null);
  const [generatedVideoUrl, setGeneratedVideoUrl] = useState<string | null>(null);

  // ... (Effects) ...
  useEffect(() => {
    if (editorNotice?.kind !== 'success') return;
    const timer = setTimeout(() => setEditorNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [editorNotice]);

  useEffect(() => {
    if (!pendingConfirm && !isConfigModalOpen && !showThumbnailTroubleshooting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (pendingConfirm) setPendingConfirm(null);
      else if (isConfigModalOpen) setIsConfigModalOpen(false);
      else setShowThumbnailTroubleshooting(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirm, isConfigModalOpen, showThumbnailTroubleshooting]);

  useEffect(() => {
    if (bgMusicGainNodeRef.current && audioContextRef.current) {
        bgMusicGainNodeRef.current.gain.setTargetAtTime(isMusicEnabled ? musicVolume : 0, audioContextRef.current.currentTime, 0.1);
    }
  }, [musicVolume, isMusicEnabled]);

  useEffect(() => {
    return () => {
      stopPlayback();
      // Cancel any in-flight generation when the component unmounts.
      // This hits both the AbortController (stops the loop) and the Gemini
      // queue (rejects any ops still waiting to execute).
      audioGenAbortRef.current?.abort();
      visualsGenAbortRef.current?.abort();
      cancelGeminiSession(audioSessionId.current);
      cancelGeminiSession(visualsSessionId.current);
    };
  }, []);

  useEffect(() => {
    if (!video) return;
    const activeScene = video.visualScenes?.[currentSceneIndex];
    if (activeScene?.imageUrl) setLastValidImage(activeScene.imageUrl);
  }, [currentSceneIndex, video?.visualScenes]);

  useEffect(() => { return () => { if (generatedVideoUrl) URL.revokeObjectURL(generatedVideoUrl); }; }, []);

  // Preload images and videos for Studio Preview
  useEffect(() => {
    if (!video?.visualScenes) return;
    
    const loadAssets = async () => {
        if (!video?.visualScenes) return;
        const newImgMap = new Map<string, HTMLImageElement>();
        const newVidMap = new Map<string, HTMLVideoElement>();
        
        await Promise.all(video.visualScenes.map(async (scene) => {
            // Load Image
            if (!newImgMap.has(scene.imageUrl)) {
                const img = new Image();
                img.crossOrigin = "anonymous";
                img.src = scene.imageUrl;
                try {
                    await img.decode();
                    newImgMap.set(scene.imageUrl, img);
                } catch (e) {
                    console.warn("Failed to preload image", scene.imageUrl);
                }
            }
            
            // Load Video if exists
            if (scene.videoUrl && !newVidMap.has(scene.videoUrl)) {
                const vid = document.createElement('video');
                vid.crossOrigin = "anonymous";
                vid.src = scene.videoUrl;
                vid.muted = true;
                vid.loop = true;
                vid.playsInline = true;
                vid.load();
                newVidMap.set(scene.videoUrl, vid);
            }
        }));
        
        setPreloadedImages(newImgMap);
        setPreloadedVideos(newVidMap);
    };
    
    loadAssets().catch(console.error);
  }, [video?.visualScenes]);

  useEffect(() => {
    if (!video || !video.visualScenes || isPlaying) return;
    
    const canvas = studioCanvasRef.current;
    const activeScene = video.visualScenes[currentSceneIndex];
    const img = preloadedImages.get(activeScene?.imageUrl);
    const vid = activeScene?.videoUrl ? preloadedVideos.get(activeScene.videoUrl) : null;
    
    if (canvas && (img || vid)) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
            const width = canvas.width;
            const height = canvas.height;
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, width, height);
            
            const source = vid || img;
            if (source) {
                const sWidth = (source as any).videoWidth || (source as any).width;
                const sHeight = (source as any).videoHeight || (source as any).height;
                const scale = Math.max(width / sWidth, height / sHeight);
                const drawW = sWidth * scale;
                const drawH = sHeight * scale;
                const x = (width - drawW) / 2;
                const y = (height - drawH) / 2;
                ctx.drawImage(source as any, x, y, drawW, drawH);
            }
            
            // Vignette
            const gradient = ctx.createRadialGradient(width/2, height/2, width/3, width/2, height/2, width);
            gradient.addColorStop(0, 'rgba(0,0,0,0)');
            gradient.addColorStop(1, 'rgba(0,0,0,0.6)');
            ctx.fillStyle = gradient;
            ctx.fillRect(0, 0, width, height);
        }
    }
  }, [video, currentSceneIndex, preloadedImages, preloadedVideos, isPlaying]);

  // --- HANDLERS ---
  const handleGenerateScript = async () => { 
    setIsConfigModalOpen(false); 
    setIsGeneratingScript(true); 
    try { 
      const libraryContext = project?.library?.map(item => `[${item.type?.toUpperCase() || 'INFO'}] ${item.title}: ${item.content}`).join('\n') || ''; 
      const script = await generateVideoScript({ 
        topic: video!.title, 
        channelTheme: project!.channelTheme, 
        targetDuration: video!.targetDuration, 
        tone: scriptTone, 
        additionalContext: scriptContext, 
        language: project!.language, 
        libraryContext,
        visualPacing: project!.visualPacing
      }); 
      updateVideo(project!.id, video!.id, { script, status: ProjectStatus.SCRIPTING });
      setEditorNotice({ kind: 'success', message: 'Roteiro gerado. Revise os segmentos abaixo.' });
    } catch (e:any) {
      setEditorNotice({ kind: 'error', message: `Não foi possível gerar o roteiro: ${e.message}`, retry: () => void handleGenerateScript() });
    } finally { 
      setIsGeneratingScript(false); 
    } 
  };
  const handleUpdateScriptSegment = (index: number, newText: string) => { const updated = [...video!.script!.segments]; updated[index].narratorText = newText; updateVideo(project!.id, video!.id, { script: { ...video!.script!, segments: updated } }); };
  
  const handleGenerateSingleNarrator = async (index: number) => {
    if (generatingNarratorIndex !== null) return;
    setGeneratingNarratorIndex(index);
    try {
      const segment = video!.script!.segments[index];
      const text = await generateSingleNarratorText(
        video!.title,
        segment.sectionTitle,
        segment.visualDescriptions,
        scriptTone,
        project!.language
      );
      handleUpdateScriptSegment(index, text);
      setEditorNotice({ kind: 'success', message: `Texto do segmento ${index + 1} regenerado.` });
    } catch (e: any) {
      setEditorNotice({ kind: 'error', message: `Não foi possível regenerar o texto do segmento ${index + 1}: ${e.message}`, retry: () => void handleGenerateSingleNarrator(index) });
    } finally {
      setGeneratingNarratorIndex(null);
    }
  };

  const handleAutoFillNarrator = async () => {
    if (isAutoFillingNarrator || !video?.script?.segments) return;
    setIsAutoFillingNarrator(true);
    try {
      const updatedSegments = await generateMissingNarratorTexts(
        video.title,
        video.script.segments,
        scriptTone,
        project!.language
      );
      updateVideo(project!.id, video.id, {
        script: { ...video.script, segments: updatedSegments }
      });
      setEditorNotice({ kind: 'success', message: 'Narração faltante preenchida nos segmentos vazios.' });
    } catch (e: any) {
      setEditorNotice({ kind: 'error', message: `Não foi possível preencher a narração: ${e.message}`, retry: () => void handleAutoFillNarrator() });
    } finally {
      setIsAutoFillingNarrator(false);
    }
  };

  const handlePreviewVoice = async () => { if(isPreviewingVoice) return; setIsPreviewingVoice(true); try { const b = await generateVoiceover("Esta é uma prévia da voz, com ritmo natural e uma pausa antes da ideia principal.", selectedVoice, scriptTone, undefined, project?.language || 'Portuguese (BR)'); const ctx = new AudioContext({sampleRate:24000}); const ab = await decodeAudioData(b,ctx); const s = ctx.createBufferSource(); s.buffer=ab; s.connect(ctx.destination); s.start(0); s.onended=()=>{setIsPreviewingVoice(false); ctx.close();}; } catch(e:any){setIsPreviewingVoice(false); setEditorNotice({ kind: 'error', message: `Não foi possível tocar a prévia da voz: ${e?.message || 'erro desconhecido'}`, retry: () => void handlePreviewVoice() });} };
  const handlePreviewSegment = async (idx:number, txt:string) => { if(previewingSegmentAudio!==null) return; setPreviewingSegmentAudio(idx); try { const b = await generateVoiceover(txt, selectedVoice, scriptTone, undefined, project?.language || 'Portuguese (BR)'); const ctx = new AudioContext({sampleRate:24000}); const ab = await decodeAudioData(b,ctx); const s = ctx.createBufferSource(); s.buffer=ab; s.connect(ctx.destination); s.start(0); s.onended=()=>{setPreviewingSegmentAudio(null); ctx.close();}; } catch(e:any){setPreviewingSegmentAudio(null); setEditorNotice({ kind: 'error', message: `Não foi possível tocar a prévia do segmento ${idx + 1}: ${e?.message || 'erro desconhecido'}`, retry: () => void handlePreviewSegment(idx, txt) });} };
  const handleGenerateAudio = async () => {
      // Cancel any previous in-flight audio generation
      audioGenAbortRef.current?.abort();
      const abort = new AbortController();
      audioGenAbortRef.current = abort;

      setIsConfigModalOpen(false);
      setIsGeneratingAudio(true);
      const b: AudioBuffer[] = [];
      const spokenDurations: number[] = [];
      const SEGMENT_PAUSE = 0.4; // natural breathing gap between segments
      const ctx = new AudioContext({ sampleRate: 24000 });
      try {
          const segs = video!.script!.segments;
          for (let i = 0; i < segs.length; i++) {
              if (abort.signal.aborted) break;
              setGeneratingAudioIndex(i);
              const s = segs[i];
              // Preset de audio do projeto (quando escolhido) tem prioridade
              // sobre a voz/tom escolhidos aqui na edicao.
              const audioPreset = getAudioStylePreset(project?.audioStyle);
              const voiceForGeneration = audioPreset?.voice || selectedVoice;
              const toneForGeneration = audioPreset?.tone || scriptTone;
              const buf = await generateVoiceover(s.narratorText || s.sectionTitle, voiceForGeneration, toneForGeneration, audioSessionId.current, project?.language || 'Portuguese (BR)');
              const ab = await decodeAudioData(buf, ctx);
              b.push(ab);
              spokenDurations.push(ab.duration);

              // Add natural silence gap between segments (not after last)
              if (i < segs.length - 1) {
                  const silenceFrames = Math.ceil(SEGMENT_PAUSE * 24000);
                  const silenceBuf = ctx.createBuffer(1, silenceFrames, 24000);
                  b.push(silenceBuf); // already zeroed = silence
              }
          }
          if (abort.signal.aborted) { setEditorNotice({ kind: 'success', message: 'Geração de áudio cancelada. Nada foi substituído.' }); return; }
          const merged = mergeAudioBuffers(b, ctx);
          const speed = normalizeNarrationSpeed(project?.narrationSpeed);
          const fb = speed > 1.005 ? changeAudioSpeed(merged, ctx, speed) : merged;
          const finalSpokenDurations = spokenDurations.map((duration) => duration / speed);
          const ts = buildSegmentStarts(finalSpokenDurations, SEGMENT_PAUSE / speed);
          updateVideo(project!.id, video!.id, { 
              status: ProjectStatus.AUDIO_GENERATED, 
              audioUrl: audioBufferToBase64(fb), 
              segmentTimestamps: ts,
              segmentAudioDurations: finalSpokenDurations,
          });
          setEditorNotice({ kind: 'success', message: 'Áudio gerado. Agora gere ou revise os visuais.' });
          setActiveTab('video');
      } catch (e: any) {
          if (abort.signal.aborted) {
              setEditorNotice({ kind: 'success', message: 'Geração de áudio cancelada. Nada foi substituído.' });
          } else {
              setEditorNotice({ kind: 'error', message: `Não foi possível gerar o áudio: ${e.message}`, retry: () => void handleGenerateAudio() });
          }
      } finally {
          setIsGeneratingAudio(false);
          setGeneratingAudioIndex(null);
          ctx.close();
      }
  };
  const handleGenerateMusic = async () => { 
      setIsGeneratingMusic(true); 
      try { 
          const audioPreset = getAudioStylePreset(project?.audioStyle);
          const m = await generateDarkAmbience(audioPreset?.musicTone || video?.script?.ambientMusicDescription || scriptTone); 
          updateVideo(project!.id, video!.id, { backgroundMusicUrl: m });
          setEditorNotice({ kind: 'success', message: 'Ambiência musical gerada. Ajuste o volume no Estúdio.' });
      } catch(e:any){
          console.error(e);
          setEditorNotice({ kind: 'error', message: `Não foi possível gerar a ambiência: ${e?.message || 'erro desconhecido'}`, retry: () => void handleGenerateMusic() });
      } finally { 
          setIsGeneratingMusic(false); 
      } 
  };
  
  const handleGenerateAllVisuals = async (force: boolean = false) => {
      // Cancel any previous in-flight visual generation
      visualsGenAbortRef.current?.abort();
      const abort = new AbortController();
      visualsGenAbortRef.current = abort;

      setIsGeneratingVisuals(true);
      setVisualsProgress(null);
      const priorScenes = (video!.visualScenes && !force) ? video!.visualScenes : [];

      if (force) {
          updateVideo(project!.id, video!.id, { visualScenes: [] });
      }

      try {
          const segs = video!.script!.segments; 
          let totDur = 0; 
          
          if (video!.audioUrl) { 
              const c = new AudioContext({sampleRate: 24000}); 
              const b = await decodeAudioData(new Uint8Array(atob(video!.audioUrl).split('').map(c => c.charCodeAt(0))).buffer, c); 
              totDur = b.duration; 
              c.close(); 
          } else {
              totDur = segs.reduce((a, b) => a + b.estimatedDuration, 0); 
          }
          
          const starts = video!.segmentTimestamps || buildSegmentStarts(segs.map(segment => segment.estimatedDuration)); 
          const maxMediaDur = Math.max(2, project?.maxMediaDurationSeconds ?? 6);

          // ── Build the full slot plan up front (unchanged timing math) ──────
          const segmentStarts = segs.map((_, index) => Number(starts[index]) || 0);
          const segmentDurations = segs.map((_, index) => {
              const end = index + 1 < segs.length ? segmentStarts[index + 1] : totDur;
              return Math.max(1, end - segmentStarts[index]);
          });
          const slots: VisualSlotSpec[] = buildVisualSlotPlan(segs, segmentStarts, segmentDurations, maxMediaDur, project?.channelTheme, 0, 500, project?.visualPacing);
          const slotExisting: (VisualScene | null)[] = slots.map(slot =>
              priorScenes.find(scene => scene.segmentIndex === slot.segmentIndex && Math.abs(scene.startTime - slot.startTime) < 0.05) || null
          );

          const pexelsUsedIds = collectPexelsIds(priorScenes);
          const liveScenes: VisualScene[] = [];
          let lastSegmentSeen = -1;

          await resolveVisualSlots({
              project: project!, video: video!, slots, pexelsUsedIds,
              existingScenes: slotExisting, force,
              concurrency: 1, geminiThrottleMs: 6_000, geminiSessionId: visualsSessionId.current,
              signal: abort.signal,
              onSlotResolved: ({ scene, doneCount, total }) => {
                  if (scene.segmentIndex !== lastSegmentSeen) {
                      lastSegmentSeen = scene.segmentIndex;
                      setGeneratingIndex(scene.segmentIndex);
                      setCurrentSegmentIndex(scene.segmentIndex);
                  }
                  setLastValidImage(scene.imageUrl);
                  setVisualsProgress({ done: doneCount, total });
                  liveScenes.push(scene);
                  liveScenes.sort((a, b) => a.startTime - b.startTime);
                  updateVideo(project!.id, video!.id, {
                      visualScenes: [...liveScenes],
                      status: doneCount === total ? ProjectStatus.VIDEO_GENERATED : ProjectStatus.SCRIPTING,
                  });
              },
          });

          if (abort.signal.aborted) {
              setEditorNotice({ kind: 'success', message: 'Geração de visuais cancelada. As cenas já prontas foram mantidas.' });
              return;
          }
          setEditorNotice({ kind: 'success', message: 'Visuais gerados. Confira a prévia no Estúdio.' });
          setActiveTab('studio');
      } catch (e: any) {
          if (abort.signal.aborted) {
              setEditorNotice({ kind: 'success', message: 'Geração de visuais cancelada. As cenas já prontas foram mantidas.' });
          } else {
              setEditorNotice({ kind: 'error', message: `Não foi possível gerar os visuais: ${e.message}`, retry: () => void handleGenerateAllVisuals(force) });
          }
      } finally { setIsGeneratingVisuals(false); setGeneratingIndex(null); setVisualsProgress(null); }
  };

  const fileFromRenderedBlob = (blob: Blob, title: string) => {
      const blobType = blob.type || 'video/webm';
      const isMP4 = blobType.includes('mp4');
      const ext = isMP4 ? 'mp4' : 'webm';
      const safeTitle = (title || 'video').replace(/[^a-z0-9]/gi, '_').toLowerCase();
      return {
          file: new File([blob], `${title || 'video'}.${ext}`, { type: blobType }),
          downloadName: `${safeTitle}.${ext}`,
      };
  };

  // --- RENDER & DOWNLOAD ---
  // This is the single entry point for all render operations in this component.
  // It delegates entirely to renderService.ts — there is no second render engine here.
  // renderService handles: codec detection, CORS-safe video loading, audio mixing,
  // correct canvas dimensions per format, and scene timing recalculation.
  const handleRenderAndDownload = async (autoDownload: boolean = true): Promise<Blob | undefined> => {
      if (!video || !video.audioUrl || !video.visualScenes) return;

      setIsRenderingVideo(true);
      setRenderProgress(0);
      setRenderStatus('Preparando assets...');

      try {
          const { renderVideoHeadless } = await import('../services/renderService');

          const blob = await renderVideoHeadless(video, (percent, status) => {
              setRenderProgress(percent);
              setRenderStatus(status);
          }, { maxMediaDurationSeconds: project?.maxMediaDurationSeconds, visualStyle: project?.visualPacing?.style });

          const url = URL.createObjectURL(blob);
          setGeneratedVideoBlob(blob);
          setGeneratedVideoUrl(url);
          const renderedFile = fileFromRenderedBlob(blob, video.title);
          setVideoFile(renderedFile.file);

          if (autoDownload) {
              const a = document.createElement('a');
              a.href = url;
              a.download = renderedFile.downloadName;
              a.click();
          }

          setRenderStatus('Concluído!');
          return blob;
      } catch (e: any) {
          console.error('Render error', e);
          setRenderStatus('Erro: ' + e.message);
      } finally {
          setIsRenderingVideo(false);
      }
  };

  const handleRealUpload = async () => {
      // Guard against double-invocation — the button is disabled via props
      // but React state updates are async, so a fast double-click can still
      // enter this function twice before the disabled prop re-renders.
      if (isUploading || isRenderingVideo) return;

      let currentToken = accessToken;
      if (project?.youtubeChannelData) {
          setRenderStatus('Renovando sessão do YouTube…');
          currentToken = await refreshYouTubeToken(projectId || '') || currentToken;
      }

      if (!project?.youtubeChannelData) {
          alert("Por favor, conecte um canal YouTube neste projeto primeiro (aba Settings).");
          return;
      }
      if (!currentToken) {
          alert("Sessão do YouTube expirada. Reconecte seu canal na aba Settings.");
          return;
      }

      if (!video || !project) {
          alert("Vídeo ou projeto não encontrado.");
          return;
      }
      
      let fileToUpload = videoFile;
      if (!fileToUpload && generatedVideoBlob) {
          fileToUpload = fileFromRenderedBlob(generatedVideoBlob, video.title || 'video').file;
      }

      // If no file, trigger render automatically.
      // Set isUploading=true BEFORE entering render so the button is disabled
      // for the full duration — render + upload — not just the upload phase.
      if (!fileToUpload) {
          setIsUploading(true);
          setUploadError(null);
          setRenderStatus('Renderizando vídeo automaticamente…');
          try {
              const blob = await handleRenderAndDownload(false);
              if (blob) {
                  fileToUpload = fileFromRenderedBlob(blob, video.title || 'video').file;
              }
          } catch (renderErr: any) {
              setIsUploading(false);
              alert(`Erro ao renderizar vídeo: ${renderErr.message}`);
              return;
          }
      } else {
          setIsUploading(true);
          setUploadError(null);
      }

      if (!fileToUpload) {
          setIsUploading(false);
          alert("Não foi possível gerar o vídeo para upload. Verifique se o roteiro e áudio estão prontos.");
          return;
      }

      if (fileToUpload.size === 0) {
          setIsUploading(false);
          alert("O arquivo de vídeo está vazio. Tente renderizar novamente.");
          return;
      }
      
      setUploadProgress(0);
      setRenderStatus('Preparando upload…');

      try {
          // Ensure metadata exists
          let currentMetadata = video.videoMetadata;
          if (!currentMetadata) {
              setRenderStatus('Gerando metadados…');
              const summary = video.script?.segments.slice(0, 3).map(s => s.narratorText).join(" ") || "";
              currentMetadata = await generateVideoMetadata(video.title, summary, scriptTone, project.language, video.script?.segments || [], video.script, project.channelTheme, video.format);
              updateVideo(project.id, video.id, { videoMetadata: currentMetadata });
          }

          // Validation & cleanup
          if (currentMetadata.youtubeTitle.length > 100) {
              currentMetadata = { ...currentMetadata, youtubeTitle: currentMetadata.youtubeTitle.substring(0, 100) };
          }
          if (currentMetadata.youtubeDescription.length > 5000) {
              currentMetadata = { ...currentMetadata, youtubeDescription: currentMetadata.youtubeDescription.substring(0, 5000) };
          }

          // Force isShorts if format is Portrait
          if (video.format === 'Portrait 9:16 (Shorts)' && !currentMetadata.isShorts) {
              currentMetadata = { ...currentMetadata, isShorts: true };
          }

          setRenderStatus('Enviando para o YouTube…');

          const videoId = await uploadVideoToYouTube(
              currentToken,
              fileToUpload,
              currentMetadata,
              video.thumbnailUrl,
              scheduledDate || undefined,
              (progress) => {
                  setUploadProgress(progress);
                  if (progress < 5) setRenderStatus('Iniciando upload…');
                  else if (progress < 90) setRenderStatus(`Enviando… ${progress}%`);
                  else if (progress < 100) setRenderStatus('Finalizando…');
                  else setRenderStatus('Upload completo!');
              }
          );
          
          const youtubeUrl = `https://youtu.be/${videoId}`;
          updateVideo(project.id, video.id, { 
              status: scheduledDate ? ProjectStatus.SCHEDULED : ProjectStatus.PUBLISHED,
              youtubeUrl: youtubeUrl
          });
          
          setShowSuccessModal({ videoId, url: youtubeUrl });
          setRenderStatus('Publicado com sucesso!');
      } catch (e: any) {
          console.error("[YouTube Upload] Error:", e);
          const msg = e.message || "Erro desconhecido durante o upload.";
          
          if (msg.includes('401') || msg.includes('Token expirou') || msg.includes('Token expirado')) {
              setUploadError("Sua sessão do YouTube expirou. Vá em Configurações → desconecte e reconecte seu canal.");
          } else if (msg.includes('CORS') || msg.includes('conexão') || msg.includes('Failed to fetch')) {
              setShowCorsHelp(true);
          } else {
              setUploadError(msg);
          }
      } finally {
          setIsUploading(false);
          setUploadProgress(0);
      }
  };

  const stopPlayback = () => { 
      if (audioContextRef.current) {
          try { audioContextRef.current.close().catch(() => { /* já fechado */ }); } catch { /* idem */ }
      }
      audioContextRef.current = null;
      bgMusicGainNodeRef.current = null;
      if (animationFrameRef.current) {
          cancelAnimationFrame(animationFrameRef.current);
      }
      setIsPlaying(false); 
  };

  const playAudio = async () => { 
      if (isPlaying) return;
      if (!video || !video.audioUrl) return;

      try {
          const ctx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
          audioContextRef.current = ctx;

          // 1. Decode Voiceover
          const voiceBytes = new Uint8Array(atob(video.audioUrl).split('').map(c => c.charCodeAt(0)));
          const voiceBuffer = await decodeAudioData(voiceBytes.buffer, ctx);
          const voiceSource = ctx.createBufferSource();
          voiceSource.buffer = voiceBuffer;
          voiceSource.connect(ctx.destination);

          // 2. Decode & Play Background Music
          if (video.backgroundMusicUrl) {
              try {
                  const musicBytes = new Uint8Array(atob(video.backgroundMusicUrl).split('').map(c => c.charCodeAt(0)));
                  const musicBuffer = await decodeAudioData(musicBytes.buffer, ctx);
                  const musicSource = ctx.createBufferSource();
                  musicSource.buffer = musicBuffer;
                  musicSource.loop = true;
                  
                  const musicGain = ctx.createGain();
                  musicGain.gain.value = isMusicEnabled ? musicVolume : 0;
                  bgMusicGainNodeRef.current = musicGain;
                  
                  musicSource.connect(musicGain);
                  musicGain.connect(ctx.destination);
                  musicSource.start(0);
              } catch (e) {
                  console.warn("Failed to play background music", e);
              }
          }

          voiceSource.start(0);
          setIsPlaying(true);
          setTotalDurationState(voiceBuffer.duration);

          const startTime = ctx.currentTime;

          const animate = () => {
              if (!audioContextRef.current) return;
              const elapsed = audioContextRef.current.currentTime - startTime;
              setPlaybackTime(elapsed);

              // Update active scene based on time
              if (video.visualScenes) {
                  const activeSceneIdx = video.visualScenes.findIndex((s, i) => {
                      const next = video.visualScenes![i+1];
                      return elapsed >= s.startTime && (!next || elapsed < next.startTime);
                  });
                  if (activeSceneIdx !== -1) {
                      setCurrentSceneIndex(activeSceneIdx);
                      const segIdx = video.visualScenes[activeSceneIdx].segmentIndex;
                      if (segIdx !== undefined) setCurrentSegmentIndex(segIdx);
                      
                      // DRAW TO STUDIO CANVAS
                      const canvas = studioCanvasRef.current;
                      if (canvas) {
                          const ctx = canvas.getContext('2d');
                          if (ctx) {
                              const width = canvas.width;
                              const height = canvas.height;
                              
                              const currentScene = video.visualScenes[activeSceneIdx];
                              const nextScene = video.visualScenes[activeSceneIdx + 1];
                              const transitionDuration = 0;
                              const timeToNext = currentScene.startTime + currentScene.duration - elapsed;

                              const drawSceneToStudio = (scene: any, alpha: number) => {
                                  const img = preloadedImages.get(scene.imageUrl);
                                  const vid = scene.videoUrl ? preloadedVideos.get(scene.videoUrl) : null;
                                  
                                  if (!img && !vid) return;

                                  const sceneTime = elapsed - scene.startTime;
                                  const sceneProgress = Math.min(1, sceneTime / scene.duration);
                                  
                                  if (vid) {
                                      // Sync video time with random offset
                                      const offset = scene.videoOffset || 0;
                                      vid.currentTime = (offset + sceneTime) % vid.duration;
                                  }
                                  
                                  const subEffect = scene.effect;
                                  const visualFilter = project?.visualPacing?.style === 'vintage' ? 'sepia' : 'saturate';
                                  const mirror = false;
                                  
                                  ctx.save();
                                  ctx.globalAlpha = alpha;
                                  calculateTransform(ctx, subEffect, sceneProgress, width, height);
                                  applyVisualFilter(ctx, visualFilter);
                                  
                                  const source = vid || img;
                                  if (source) {
                                      const sWidth = (source as any).videoWidth || (source as any).width;
                                      const sHeight = (source as any).videoHeight || (source as any).height;
                                      const scale = Math.max(width / sWidth, height / sHeight);
                                      const drawW = sWidth * scale;
                                      const drawH = sHeight * scale;
                                      const x = (width - drawW) / 2;
                                      const y = (height - drawH) / 2;
                                      
                                      ctx.drawImage(source as any, x, y, drawW, drawH);
                                  }
                                  
                                  ctx.restore();
                              };

                              // Clear
                              ctx.filter = 'none';
                              ctx.setTransform(1, 0, 0, 1, 0, 0);
                              ctx.globalCompositeOperation = 'source-over';
                              ctx.fillStyle = '#000';
                              ctx.fillRect(0, 0, width, height);

                              if (nextScene && timeToNext < transitionDuration) {
                                  const nextAlpha = 1 - (timeToNext / transitionDuration);
                                  drawSceneToStudio(currentScene, 1);
                                  drawSceneToStudio(nextScene, nextAlpha);
                              } else {
                                  drawSceneToStudio(currentScene, 1);
                              }
                              
                              // Overlays
                              drawScanlines(ctx, width, height, elapsed);
                              const vignettePulse = project?.visualPacing?.style === 'vintage' ? 0.3 : 0.28;
                              const gradient = ctx.createRadialGradient(width/2, height/2, width/4, width/2, height/2, width);
                              gradient.addColorStop(0, 'rgba(0,0,0,0)');
                              gradient.addColorStop(1, `rgba(0,0,0,${vignettePulse})`);
                              ctx.fillStyle = gradient;
                              ctx.fillRect(0, 0, width, height);
                              drawVideoOverlays(ctx, elapsed, width, height, captionCues, video.script?.conceptCards || []);
                          }
                      }
                  }
              } else if (video.segmentTimestamps) {
                  // Fallback to timestamps if no visuals generated
                  let activeIdx = video.segmentTimestamps.findIndex(t => t > elapsed);
                  if (activeIdx === -1) activeIdx = video.segmentTimestamps.length - 1; // Last segment or finished
                  else if (activeIdx > 0) activeIdx = activeIdx - 1; 
                  else activeIdx = 0;
                  setCurrentSegmentIndex(activeIdx);
              }

              if (elapsed < voiceBuffer.duration) {
                  animationFrameRef.current = requestAnimationFrame(animate);
              } else {
                  stopPlayback();
              }
          };
          
          animationFrameRef.current = requestAnimationFrame(animate);

      } catch (e: any) {
          console.error("Playback failed", e);
          setIsPlaying(false);
          setEditorNotice({ kind: 'error', message: `Não foi possível reproduzir a prévia: ${e?.message || 'erro desconhecido'}`, retry: () => void playAudio() });
      }
  };

  const handleGenerateSingleVisual = async (idx: number) => {
      setGeneratingIndex(idx);
      try {
          const segment = video!.script!.segments[idx];
          let newScenes = video!.visualScenes ? [...video!.visualScenes] : [];
          // Remove all scenes for this segment
          newScenes = newScenes.filter(s => s.segmentIndex !== idx);

          let startTime = 0;
          let totalDuration = segment.estimatedDuration;
          let audioTotalDuration: number | undefined;

          if (video!.audioUrl) {
              try {
                  const c = new AudioContext({ sampleRate: 24000 });
                  const b = await decodeAudioData(new Uint8Array(atob(video!.audioUrl).split('').map(c => c.charCodeAt(0))).buffer, c);
                  audioTotalDuration = b.duration;
                  await c.close();
              } catch { /* keep estimated duration fallback */ }
          }

          if (video!.segmentTimestamps) {
              startTime = video!.segmentTimestamps[idx];
              const endTime = video!.segmentTimestamps[idx + 1] || audioTotalDuration || (startTime + totalDuration);
              totalDuration = endTime - startTime;
          } else {
              const totalDur = video!.script!.segments.reduce((acc, s) => acc + s.estimatedDuration, 0);
              const perSeg = totalDur / video!.script!.segments.length;
              startTime = idx * perSeg;
              totalDuration = perSeg;
          }

          const maxMediaDur = Math.max(2, project?.maxMediaDurationSeconds ?? 6);
          const slots: VisualSlotSpec[] = buildVisualSlotPlan([segment], [startTime], [totalDuration], maxMediaDur, project?.channelTheme, idx, 500, project?.visualPacing);

          const singleUsedIds = collectPexelsIds(newScenes);
          const resolvedScenes: VisualScene[] = [];

          await resolveVisualSlots({
              project: project!, video: video!, slots, pexelsUsedIds: singleUsedIds,
              force: true, // regenerating this scene is always an explicit redo
              concurrency: 1, geminiThrottleMs: 6_000, geminiSessionId: visualsSessionId.current,
              onSlotResolved: ({ scene }) => {
                  resolvedScenes.push(scene);
                  setLastValidImage(scene.imageUrl);
              },
          });

          newScenes = [...newScenes, ...resolvedScenes].sort((a, b) => a.startTime - b.startTime);
          updateVideo(project!.id, video!.id, { visualScenes: newScenes });
          setEditorNotice({ kind: 'success', message: `Cenas do segmento ${idx + 1} regeneradas.` });
      } catch (e: any) {
          console.error(e);
          setEditorNotice({ kind: 'error', message: `Não foi possível regenerar as cenas do segmento ${idx + 1}: ${e.message}`, retry: () => void handleGenerateSingleVisual(idx) });
      } finally {
          setGeneratingIndex(null);
      }
  };

  const handleGenerateThumbnail = async () => {
      if (!video?.script?.segments?.length) {
          setThumbnailError("Gere o roteiro primeiro para dar contexto à thumbnail.");
          return;
      }
      setIsGeneratingThumbnail(true);
      setThumbnailError(null);
      try {
          const scriptSummary = video!.script!.segments.slice(0, 3).map(s => s.narratorText).join(" ").slice(0, 500);

          // ── 0. PROMPT-BASE GEMINI (faceless/clickbait) ───────────────────
          // A thumbnail INTEIRA criada pelo Gemini — a MESMA lógica do automático
          // (GitHub Actions) e do piloto automático. Se falhar, o motivo REAL é mostrado e a
          // composição abaixo (cena do vídeo + textos no canvas) só é usada se você aceitar.
          try {
              const geminiThumb = await generateGeminiThumbnail({
                  title: video!.title,
                  channelTheme: project!.channelTheme,
                  language: project!.language || 'Portuguese',
                  script: video!.script,
                  scriptSummary,
              });
              updateVideo(project!.id, video!.id, { thumbnailUrl: geminiThumb });
              setEditorNotice({ kind: 'success', message: 'Thumbnail gerada com sucesso.' });
              return;
          } catch (geminiErr: unknown) {
              const reason = thumbnailErrorReason(geminiErr);
              console.warn('[Thumbnail] Prompt-base Gemini falhou:', reason);
              const useSimple = window.confirm(
                  `❌ Não foi possível gerar a thumbnail com o Gemini.\n\nMotivo: ${reason}\n\nDeseja gerar a versão simples (cena do vídeo + textos) no lugar?`
              );
              if (!useSimple) {
                  setThumbnailError(`Thumbnail não gerada pelo Gemini: ${reason}`);
                  return;
              }
          }

          // ── 1. BACKGROUND: prefer a real scene image from the video ──────
          // A real frame from the video makes the thumbnail topic-specific and
          // more honest (less generic AI look). Fallback to a freshly generated
          // AI image only if no scene image is available or it fails to load.
          const loadImage = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
              const im = new Image();
              im.crossOrigin = "anonymous";
              im.onload = () => resolve(im);
              im.onerror = reject;
              im.src = src;
          });

          const sceneCandidates = (video!.visualScenes || [])
              .map(s => s.imageUrl)
              .filter(Boolean);
          // Prefer a middle scene (usually most representative — climax/development)
          const preferred = sceneCandidates.length
              ? sceneCandidates[Math.floor(sceneCandidates.length / 2)]
              : null;

          let img: HTMLImageElement | null = null;
          if (preferred) {
              try { img = await loadImage(preferred); } catch { /* fall through */ }
          }
          if (!img) {
              const baseImageUrl = await generateThumbnail(video!.title, scriptTone, scriptSummary, video!.script, project!.channelTheme);
              if (!baseImageUrl) throw new Error("Falha ao gerar a imagem base da thumbnail.");
              img = await loadImage(baseImageUrl);
          }

          // 2. Clickbait hook text (style 1 = bold boxes, 2 = cinematic glow)
          const hookData = await generateThumbnailHook(video!.title, scriptTone, project!.language || 'Portuguese', scriptSummary, video!.script, project!.channelTheme);

          const canvas = document.createElement('canvas');
          canvas.width = 1280;
          canvas.height = 720;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error("Canvas context failed");

          // ── BACKGROUND: cover-fit, slight zoom for cinematic feel ────────
          const zoom = 1.08;
          const scale = Math.max(canvas.width / img.width, canvas.height / img.height) * zoom;
          const dw = img.width * scale;
          const dh = img.height * scale;
          // Bias subject to LEFT third so text on the right reads cleanly
          const x = (canvas.width - dw) / 2 - dw * 0.08;
          const y = (canvas.height - dh) / 2;
          ctx.drawImage(img, x, y, dw, dh);

          // Subtle saturation/contrast pop via overlay
          ctx.fillStyle = 'rgba(255, 80, 0, 0.06)';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          // Strong vignette → focal weight on subject
          const vignette = ctx.createRadialGradient(canvas.width * 0.4, canvas.height * 0.5, 80, canvas.width * 0.5, canvas.height * 0.5, canvas.width * 0.7);
          vignette.addColorStop(0, 'rgba(0,0,0,0)');
          vignette.addColorStop(1, 'rgba(0,0,0,0.85)');
          ctx.fillStyle = vignette;
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          // Right-side darkening behind text (gradient → text legibility)
          const sideGrad = ctx.createLinearGradient(canvas.width * 0.35, 0, canvas.width, 0);
          sideGrad.addColorStop(0, 'rgba(0,0,0,0)');
          sideGrad.addColorStop(1, 'rgba(0,0,0,0.55)');
          ctx.fillStyle = sideGrad;
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          // ── CURIOSITY ELEMENT 1: yellow highlight circle on the subject ──
          // Forces the eye to a specific point — proven CTR booster.
          const focusX = canvas.width * 0.28;
          const focusY = canvas.height * 0.55;
          ctx.save();
          ctx.strokeStyle = '#FFEB3B';
          ctx.lineWidth = 8;
          ctx.shadowColor = 'rgba(255, 235, 59, 0.9)';
          ctx.shadowBlur = 25;
          ctx.beginPath();
          ctx.arc(focusX, focusY, 110, 0, Math.PI * 2);
          ctx.stroke();
          // Inner thinner ring for depth
          ctx.lineWidth = 3;
          ctx.shadowBlur = 0;
          ctx.beginPath();
          ctx.arc(focusX, focusY, 100, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();

          // ── CURIOSITY ELEMENT 2: hand-drawn arrow pointing at the circle ──
          ctx.save();
          ctx.strokeStyle = '#FFEB3B';
          ctx.fillStyle = '#FFEB3B';
          ctx.lineWidth = 10;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.shadowColor = 'rgba(0,0,0,0.6)';
          ctx.shadowBlur = 10;
          ctx.beginPath();
          ctx.moveTo(focusX - 230, focusY - 180);
          ctx.quadraticCurveTo(focusX - 280, focusY - 50, focusX - 130, focusY - 30);
          ctx.stroke();
          // Arrow head
          const ax = focusX - 130, ay = focusY - 30;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(ax - 35, ay - 25);
          ctx.lineTo(ax - 25, ay - 5);
          ctx.lineTo(ax - 5, ay - 35);
          ctx.closePath();
          ctx.fill();
          ctx.restore();

          // ── TEXT (right side) ────────────────────────────────────────────
          // Wrap helper so long phrases stay inside the safe area
          const wrap = (text: string, maxWidth: number, fontSize: number) => {
              ctx.font = `900 ${fontSize}px "Impact", "Arial Black", sans-serif`;
              const words = text.split(/\s+/);
              const lines: string[] = [];
              let current = '';
              for (const w of words) {
                  const tentative = current ? `${current} ${w}` : w;
                  if (ctx.measureText(tentative).width > maxWidth && current) {
                      lines.push(current);
                      current = w;
                  } else current = tentative;
              }
              if (current) lines.push(current);
              return lines;
          };

          if (hookData.style === 1) {
              // === Bold colored boxes (MrBeast/viral) — anchored RIGHT ===
              const boxColors = ['#ef4444', '#fbbf24', '#22c55e'];
              const textColors = ['#FFFFFF', '#000000', '#FFFFFF'];
              const rightX = canvas.width - 60;
              const lines = wrap(hookData.mainText, 620, 110);
              const fontSize = lines.length > 2 ? 92 : 110;
              let cy = 200;
              const rotation = -2 + Math.random() * 1;

              lines.forEach((line, i) => {
                  ctx.save();
                  ctx.translate(rightX, cy);
                  ctx.rotate(rotation * Math.PI / 180);
                  ctx.font = `900 ${fontSize}px "Impact", "Arial Black", sans-serif`;
                  ctx.textAlign = 'right';
                  ctx.textBaseline = 'alphabetic';
                  const metrics = ctx.measureText(line);
                  const padX = fontSize * 0.3;
                  const padY = fontSize * 0.18;
                  const w = metrics.width + padX * 2;
                  const h = fontSize * 1.2;

                  ctx.shadowColor = 'rgba(0,0,0,0.95)';
                  ctx.shadowBlur = 30;
                  ctx.shadowOffsetY = 8;
                  ctx.fillStyle = boxColors[i % boxColors.length];
                  if ((ctx as any).roundRect) {
                      ctx.beginPath();
                      (ctx as any).roundRect(-w + padX, -fontSize * 0.85, w, h + padY * 2, 10);
                      ctx.fill();
                  } else {
                      ctx.fillRect(-w + padX, -fontSize * 0.85, w, h + padY * 2);
                  }
                  ctx.shadowColor = 'transparent';
                  ctx.shadowBlur = 0;
                  ctx.shadowOffsetY = 0;

                  ctx.strokeStyle = 'rgba(0,0,0,0.55)';
                  ctx.lineWidth = fontSize * 0.06;
                  ctx.lineJoin = 'round';
                  ctx.strokeText(line, 0, 0);
                  ctx.fillStyle = textColors[i % textColors.length];
                  ctx.fillText(line, 0, 0);
                  ctx.restore();
                  cy += fontSize * 1.05;
              });

              if (hookData.accentText) {
                  ctx.save();
                  ctx.translate(rightX, cy + 24);
                  ctx.rotate(rotation * Math.PI / 180);
                  ctx.font = `900 70px "Impact", "Arial Black", sans-serif`;
                  ctx.textAlign = 'right';
                  ctx.fillStyle = '#fbbf24';
                  ctx.strokeStyle = '#000';
                  ctx.lineWidth = 8;
                  ctx.lineJoin = 'round';
                  ctx.strokeText(hookData.accentText, 0, 0);
                  ctx.fillText(hookData.accentText, 0, 0);
                  ctx.restore();
              }
          } else {
              // === Cinematic glow text (clean / mysterious) ===
              const drawGlow = (text: string, gx: number, gy: number, fontSize: number, color: string, glow: string, align: CanvasTextAlign = 'right') => {
                  ctx.save();
                  ctx.font = `900 ${fontSize}px "Impact", "Arial Black", sans-serif`;
                  ctx.textAlign = align;
                  ctx.shadowColor = glow;
                  ctx.shadowBlur = 60;
                  ctx.fillStyle = glow + '55';
                  ctx.fillText(text, gx, gy);
                  ctx.fillText(text, gx, gy);
                  ctx.shadowBlur = 12;
                  ctx.shadowColor = '#000';
                  ctx.strokeStyle = '#000';
                  ctx.lineWidth = fontSize * 0.05;
                  ctx.lineJoin = 'round';
                  ctx.strokeText(text, gx, gy);
                  ctx.fillStyle = color;
                  ctx.fillText(text, gx, gy);
                  ctx.restore();
              };

              const rightX = canvas.width - 60;
              const lines = wrap(hookData.mainText, 640, 110);
              const fs = lines.length > 2 ? 88 : 110;
              let cy = 260;
              lines.forEach(line => {
                  drawGlow(line, rightX, cy, fs, '#FFFFFF', '#00aaff');
                  cy += fs * 1.05;
              });
              if (hookData.accentText) {
                  drawGlow(hookData.accentText, rightX, cy + 30, 78, '#ffcc00', '#ff4400');
              }
          }

          // ── CURIOSITY ELEMENT 3: corner badge ("?!" or "NOVO") ───────────
          ctx.save();
          ctx.translate(110, 110);
          ctx.rotate(-12 * Math.PI / 180);
          // Burst polygon
          ctx.beginPath();
          const spikes = 14;
          const outerR = 78;
          const innerR = 60;
          for (let i = 0; i < spikes * 2; i++) {
              const r = i % 2 === 0 ? outerR : innerR;
              const a = (Math.PI / spikes) * i - Math.PI / 2;
              const px = Math.cos(a) * r;
              const py = Math.sin(a) * r;
              if (i === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fillStyle = '#ef4444';
          ctx.shadowColor = 'rgba(0,0,0,0.7)';
          ctx.shadowBlur = 18;
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '900 56px "Impact", "Arial Black", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(hookData.mainText.includes('?') ? '?!' : '!', 0, 4);
          ctx.restore();

          // ── CURIOSITY ELEMENT 4: fake red progress bar at 70% (FOMO) ─────
          const barY = canvas.height - 6;
          ctx.fillStyle = 'rgba(255,255,255,0.18)';
          ctx.fillRect(0, barY - 4, canvas.width, 8);
          ctx.fillStyle = '#ff0000';
          ctx.fillRect(0, barY - 4, canvas.width * 0.7, 8);
          // Progress dot
          ctx.beginPath();
          ctx.arc(canvas.width * 0.7, barY, 9, 0, Math.PI * 2);
          ctx.fillStyle = '#ff0000';
          ctx.fill();

          const finalUrl = canvas.toDataURL('image/jpeg', 0.92);
          updateVideo(project!.id, video!.id, { thumbnailUrl: finalUrl });
          setEditorNotice({ kind: 'success', message: 'Thumbnail gerada com sucesso.' });

      } catch (e: any) {
          console.error("Thumbnail generation error", e);
          const msg = e.message || "Erro desconhecido";
          const isQuota = msg.includes("Cota esgotada") || msg.includes("RESOURCE_EXHAUSTED") || msg.includes("429");
          setThumbnailError(isQuota ? "Limite de cota atingido para geração de imagens." : msg);
      } finally {
          setIsGeneratingThumbnail(false);
      }
  };
  
  const handleGenerateMetadata = async () => { 
      if (!video?.script?.segments?.length) {
          setEditorNotice({ kind: 'error', message: 'Gere o roteiro primeiro para dar contexto aos metadados (SEO).' });
          return;
      }
      setIsGeneratingMetadata(true); 
      try {
          const summary = video!.script?.segments.slice(0, 3).map(s => s.narratorText).join(" ") || "";
          const promptContext = scriptContext ? `Specific Details: ${scriptContext}. ` : '';
          const metadata = await generateVideoMetadata(video!.title, promptContext + summary, scriptTone, project!.language, video!.script?.segments || [], video!.script, project!.channelTheme, video!.format); 
          updateVideo(project!.id, video!.id, { videoMetadata: metadata });
          const overLimit = [
              metadata.youtubeTitle.length > 100 ? `título com ${metadata.youtubeTitle.length}/100 caracteres` : null,
              metadata.youtubeDescription.length > 5000 ? `descrição com ${metadata.youtubeDescription.length}/5000 caracteres` : null,
          ].filter(Boolean).join(' e ');
          setEditorNotice({ kind: 'success', message: overLimit
              ? `SEO gerado, mas acima do limite (${overLimit}). Encurte na edição de metadados para não ser cortado.`
              : 'Metadados (SEO) gerados. Revise título, descrição e tags.' });
      } catch (e: any) {
          console.error("Metadata generation error", e);
          setEditorNotice({ kind: 'error', message: `Não foi possível gerar os metadados (SEO): ${e.message || 'erro desconhecido'}`, retry: () => void handleGenerateMetadata() });
      } finally { 
          setIsGeneratingMetadata(false); 
      } 
  };

  // ── Confirmação só quando há conteúdo a perder ──────────────────────────
  // Publicar/agendar NÃO passa por aqui: nenhum wrapper toca esse fluxo.
  const requestGenerateScript = () => {
      if (video?.script?.segments?.length) {
          setPendingConfirm({
              title: 'Regenerar o roteiro?',
              message: 'O roteiro atual, incluindo edições manuais nos segmentos, será substituído pelo novo roteiro.',
              confirmLabel: 'Sim, regenerar roteiro',
              onConfirm: () => void handleGenerateScript(),
          });
      } else {
          void handleGenerateScript();
      }
  };
  const requestGenerateAudio = () => {
      if (video?.audioUrl) {
          setPendingConfirm({
              title: 'Regenerar o áudio?',
              message: 'A narração atual será substituída pela nova geração com a voz e o tom selecionados.',
              confirmLabel: 'Sim, regenerar áudio',
              onConfirm: () => void handleGenerateAudio(),
          });
      } else {
          void handleGenerateAudio();
      }
  };
  const requestGenerateAllVisuals = (force: boolean = false) => {
      if (force && video?.visualScenes?.length) {
          setPendingConfirm({
              title: 'Regenerar todas as cenas?',
              message: `As ${video.visualScenes.length} cenas atuais serão apagadas e geradas de novo. Isso pode levar vários minutos.`,
              confirmLabel: 'Sim, regenerar todas',
              onConfirm: () => void handleGenerateAllVisuals(true),
          });
      } else {
          void handleGenerateAllVisuals(force);
      }
  };
  const requestGenerateSingleVisual = (idx: number) => {
      const existing = video?.visualScenes?.filter(scene => scene.segmentIndex === idx).length || 0;
      if (existing > 0) {
          setPendingConfirm({
              title: `Regenerar as cenas do segmento ${idx + 1}?`,
              message: existing === 1
                  ? 'A cena atual deste segmento será substituída por uma nova.'
                  : `As ${existing} cenas atuais deste segmento serão substituídas por novas.`,
              confirmLabel: 'Sim, regenerar cenas',
              onConfirm: () => void handleGenerateSingleVisual(idx),
          });
      } else {
          void handleGenerateSingleVisual(idx);
      }
  };
  const requestGenerateSingleNarrator = (idx: number) => {
      if (video?.script?.segments?.[idx]?.narratorText?.trim()) {
          setPendingConfirm({
              title: `Regenerar o texto do segmento ${idx + 1}?`,
              message: 'O texto atual do narrador neste segmento, incluindo edições manuais, será substituído.',
              confirmLabel: 'Sim, regenerar texto',
              onConfirm: () => void handleGenerateSingleNarrator(idx),
          });
      } else {
          void handleGenerateSingleNarrator(idx);
      }
  };
  const requestGenerateThumbnail = () => {
      if (video?.thumbnailUrl) {
          setPendingConfirm({
              title: 'Regenerar a thumbnail?',
              message: 'A thumbnail atual será substituída pela nova geração.',
              confirmLabel: 'Sim, regenerar thumbnail',
              onConfirm: () => void handleGenerateThumbnail(),
          });
      } else {
          void handleGenerateThumbnail();
      }
  };
  const requestGenerateMetadata = () => {
      if (video?.videoMetadata) {
          setPendingConfirm({
              title: 'Regenerar os metadados (SEO)?',
              message: 'Título, descrição, tags e demais metadados atuais, incluindo edições manuais, serão substituídos.',
              confirmLabel: 'Sim, regenerar SEO',
              onConfirm: () => void handleGenerateMetadata(),
          });
      } else {
          void handleGenerateMetadata();
      }
  };
  const cancelAudioGeneration = () => {
      audioGenAbortRef.current?.abort();
      cancelGeminiSession(audioSessionId.current);
  };
  const cancelVisualsGeneration = () => {
      visualsGenAbortRef.current?.abort();
      cancelGeminiSession(visualsSessionId.current);
  };

  const captionCues = useMemo(() => {
    if (!video?.script?.segments?.length || !video.audioUrl) return [];
    const estimated = video.script.segments.reduce((sum, segment) => sum + (Number(segment.estimatedDuration) || 0), 0);
    const measured = video.segmentAudioDurations?.reduce((sum, duration) => sum + duration, 0) || 0;
    const lastStart = video.segmentTimestamps?.[video.segmentTimestamps.length - 1] || 0;
    const total = Math.max(estimated, measured + Math.max(0, video.script.segments.length - 1) * 0.4, lastStart + (Number(video.script.segments[video.script.segments.length - 1]?.estimatedDuration) || 0));
    return getVideoCaptionCues(video.script.segments, video.segmentTimestamps, video.segmentAudioDurations, total);
  }, [video?.script, video?.audioUrl, video?.segmentTimestamps, video?.segmentAudioDurations]);
  if (isLoadingProjects && (!project || !video)) {
    return (
      <div className="p-12 flex flex-col items-center justify-center gap-4 text-center" role="status" aria-live="polite">
        <Loader2 className="w-8 h-8 text-orange-400 animate-spin" aria-hidden="true" />
        <p className="text-slate-300 text-base">Carregando o editor…</p>
      </div>
    );
  }
  if (!project || !video) {
    return (
      <div className="p-12 flex flex-col items-center justify-center gap-4 text-center">
        <p className="text-slate-300 text-base">Projeto ou vídeo não encontrado.</p>
        <Link to={project ? `/project/${project.id}` : '/projects'} className="min-h-[44px] inline-flex items-center px-5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">
          Voltar
        </Link>
      </div>
    );
  }
  const activeScene = video.visualScenes?.[currentSceneIndex];
  const isProcessing = isGeneratingScript || isGeneratingAudio || isGeneratingVisuals || isRenderingVideo || isUploading;
  const audioSegmentTotal = video.script?.segments?.length || 0;
  const processingLabel = isGeneratingScript ? 'Gerando roteiro…' : isGeneratingAudio ? (generatingAudioIndex !== null && audioSegmentTotal > 0 ? `Gerando áudio: segmento ${generatingAudioIndex + 1} de ${audioSegmentTotal}` : 'Gerando áudio…') : isGeneratingVisuals ? (visualsProgress ? `Gerando visuais: cena ${visualsProgress.done} de ${visualsProgress.total}` : generatingIndex !== null && audioSegmentTotal > 0 ? `Gerando visuais: segmento ${generatingIndex + 1} de ${audioSegmentTotal}` : 'Gerando visuais…') : isRenderingVideo ? `${renderStatus} (${renderProgress}%)` : isUploading ? `Uploading ${uploadProgress}%` : 'Processando';
  // Stepper honesto: concluído só com dado real, nunca pela posição da aba.
  const stepCompleted: Record<string, boolean> = {
    script: !!video.script?.segments?.length,
    audio: !!video.audioUrl,
    video: !!video.visualScenes?.length,
    studio: !!video.audioUrl && !!video.visualScenes?.length,
    publish: !!video.youtubeUrl,
  };
  let contiguousCompleted = 0;
  for (const step of steps) {
    if (!stepCompleted[step.id]) break;
    contiguousCompleted += 1;
  }
  const stepperTrackPercent = contiguousCompleted === 0 ? 0 : ((contiguousCompleted - 1) / (steps.length - 1)) * 100;

  // DETERMINE PLAYER CLASS BASED ON FORMAT
  const isShort = video.format && video.format.includes('9:16');
  const isSquare = video.format && video.format.includes('1:1');
  
  let playerClass = "w-full max-w-5xl aspect-video"; // Default Landscape
  if (isShort) playerClass = "w-full max-w-sm aspect-[9/16]";
  if (isSquare) playerClass = "w-full max-w-2xl aspect-square";

  return (
    <div className="flex flex-col gap-8 relative pb-32 min-h-screen">
        {/* TOP HEADER */}
        <div className="flex flex-col gap-6">
            <div className="flex items-center gap-4">
                <Link to={`/project/${project.id}`} aria-label={`Voltar para o projeto ${project.title}`} className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center p-3 bg-white/5 hover:bg-white/10 rounded-xl text-slate-300 hover:text-white transition-colors border border-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">
                    <ArrowLeft className="w-5 h-5" aria-hidden="true" />
                </Link>
                <div className="min-w-0">
                    <nav aria-label="Você está aqui" className="mb-1">
                        <ol className="flex flex-wrap items-center gap-1.5 text-sm text-slate-400">
                            <li>
                                <Link to={`/project/${project.id}`} className="hover:text-white underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 rounded">{project.title}</Link>
                            </li>
                            <li aria-hidden="true"><ChevronRight className="w-4 h-4 text-slate-500" /></li>
                            <li aria-current="page" className="text-slate-200 font-medium truncate max-w-[60vw]">{video.title}</li>
                        </ol>
                    </nav>
                    <h2 className="text-2xl font-bold text-white mb-1 tracking-tight">{video.title}</h2>
                    <div className="flex items-center gap-2 text-sm text-slate-400 font-medium">
                        <span>{project.channelTheme}</span>
                        <div className="w-1 h-1 bg-slate-600 rounded-full"></div>
                        <span className="text-orange-400">{video.targetDuration}</span>
                        <div className="w-1 h-1 bg-slate-600 rounded-full"></div>
                        <span className="text-slate-400">{video.format || '16:9'}</span>
                    </div>
                </div>
            </div>

            {/* OPTIMIZED PROGRESS BAR */}
            <div className="w-full bg-[#0F1629]/80 backdrop-blur-xl border border-white/5 rounded-3xl p-6 shadow-2xl relative overflow-hidden">
                {/* Active Step Glow Background */}
                <div className="absolute top-0 left-0 w-full h-full bg-gradient-to-r from-orange-500/5 via-transparent to-transparent opacity-50 pointer-events-none"></div>

                <div className="relative flex items-center justify-between px-4 md:px-12">
                    
                    {/* Track Lines Container */}
                    <div className="absolute top-1/2 left-0 right-0 h-1 -translate-y-1/2 -z-0 mx-10 md:mx-20">
                         {/* Inactive Track */}
                         <div className="w-full h-full bg-slate-800/80 rounded-full absolute top-0 left-0"></div>
                         {/* Active Progress Track */}
                         <div 
                            className="h-full bg-gradient-to-r from-orange-600 to-amber-500 rounded-full absolute top-0 left-0 transition-all duration-700 ease-out shadow-[0_0_12px_rgba(249,115,22,0.6)]"
                            style={{ width: `${stepperTrackPercent}%` }}
                         ></div>
                    </div>

                    {steps.map((step) => {
                        const isActive = activeTab === step.id;
                        const isCompleted = !!stepCompleted[step.id];

                        return (
                            <button
                                key={step.id}
                                type="button"
                                onClick={() => setActiveTab(step.id)}
                                aria-current={isActive ? 'step' : undefined}
                                aria-label={`${step.label}${isCompleted ? ' (concluído)' : ' (pendente)'}${isActive ? ' — etapa atual' : ''}`}
                                className="group relative flex flex-col items-center gap-3 min-h-[44px] min-w-[44px] rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0F1629] z-10"
                            >
                                {/* Circle Container */}
                                <div className={`
                                    w-12 h-12 md:w-14 md:h-14 rounded-full flex items-center justify-center border-2 
                                    transition-all duration-500 ease-out relative shadow-xl
                                    ${isActive 
                                        ? 'bg-[#0F1629] border-orange-500 text-orange-400 scale-110 shadow-[0_0_30px_rgba(249,115,22,0.4)]' 
                                        : isCompleted 
                                            ? 'bg-[#0F1629] border-green-500/50 text-green-400' 
                                            : 'bg-[#0F1629] border-slate-700 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                                    }
                                `}>
                                    {isCompleted && !isActive ? (
                                        <CheckCircle className="w-5 h-5 md:w-6 md:h-6" />
                                    ) : (
                                        <step.icon className={`w-5 h-5 md:w-6 md:h-6 transition-transform duration-300 ${isActive ? 'scale-110' : ''}`} />
                                    )}
                                    
                                    {/* Active Ripple */}
                                    {isActive && (
                                        <div className="absolute inset-0 rounded-full border border-orange-500 opacity-0 animate-ping"></div>
                                    )}
                                </div>

                                {/* Label Area */}
                                <div className={`flex flex-col items-center gap-0.5 transition-all duration-300 ${isActive ? '-translate-y-1' : ''}`}>
                                    <span className={`text-xs font-bold uppercase tracking-widest transition-colors duration-300 ${isActive ? 'text-white' : isCompleted ? 'text-slate-300' : 'text-slate-400'}`}>
                                        {step.label}
                                    </span>
                                    <span className={`text-xs font-medium hidden md:block transition-all duration-500 ${isActive ? 'text-orange-300 opacity-100 max-h-5' : 'opacity-0 max-h-0 overflow-hidden'}`}>
                                        {step.desc}{isCompleted ? ' · concluído' : ''}
                                    </span>
                                    <span className="sr-only">{isCompleted ? 'Concluído' : 'Pendente'}</span>
                                </div>
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>

        {editorNotice && (
            <div
                role={editorNotice.kind === 'error' ? 'alert' : 'status'}
                className={`flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 text-sm ${editorNotice.kind === 'error' ? 'bg-red-500/10 border-red-500/30 text-red-200' : 'bg-green-500/10 border-green-500/30 text-green-200'}`}
            >
                {editorNotice.kind === 'error'
                    ? <AlertCircle className="w-5 h-5 flex-shrink-0" aria-hidden="true" />
                    : <CheckCircle className="w-5 h-5 flex-shrink-0" aria-hidden="true" />}
                <p className="flex-1 min-w-[200px] leading-relaxed">{editorNotice.message}</p>
                {editorNotice.retry && (
                    <button
                        type="button"
                        onClick={() => { const retry = editorNotice.retry; setEditorNotice(null); retry?.(); }}
                        className="min-h-[44px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
                    >
                        Tentar de novo
                    </button>
                )}
                <button
                    type="button"
                    onClick={() => setEditorNotice(null)}
                    aria-label="Dispensar aviso"
                    className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
                >
                    <X className="w-5 h-5" aria-hidden="true" />
                </button>
            </div>
        )}

        {(isGeneratingScript || isGeneratingAudio || isGeneratingVisuals) && (
            <div className="rounded-2xl border border-white/10 bg-[#0F1629]/80 px-4 py-3" aria-live="polite">
                <div className="flex flex-wrap items-center gap-3">
                    <Loader2 className="w-5 h-5 text-orange-400 animate-spin flex-shrink-0" aria-hidden="true" />
                    <p className="flex-1 min-w-[200px] text-sm text-slate-200">{processingLabel}</p>
                    {(isGeneratingAudio || isGeneratingVisuals) && (
                        <button
                            type="button"
                            onClick={isGeneratingAudio ? cancelAudioGeneration : cancelVisualsGeneration}
                            className="min-h-[44px] px-4 py-2 rounded-xl border border-red-500/40 text-red-300 hover:bg-red-500/10 font-bold text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
                        >
                            Cancelar geração
                        </button>
                    )}
                </div>
                <div
                    className="mt-3 h-2 rounded-full bg-slate-800 overflow-hidden"
                    role="progressbar"
                    aria-label={processingLabel}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={isGeneratingAudio && generatingAudioIndex !== null && audioSegmentTotal > 0
                        ? Math.round(((generatingAudioIndex + 1) / audioSegmentTotal) * 100)
                        : isGeneratingVisuals && visualsProgress && visualsProgress.total > 0
                            ? Math.round((visualsProgress.done / visualsProgress.total) * 100)
                            : undefined}
                >
                    <div
                        className={`h-full bg-orange-500 rounded-full transition-all duration-500 ${isGeneratingScript ? 'w-1/3 animate-pulse' : ''}`}
                        style={isGeneratingScript ? undefined : { width: `${isGeneratingAudio && generatingAudioIndex !== null && audioSegmentTotal > 0 ? ((generatingAudioIndex + 1) / audioSegmentTotal) * 100 : isGeneratingVisuals && visualsProgress && visualsProgress.total > 0 ? (visualsProgress.done / visualsProgress.total) * 100 : 8}%` }}
                    />
                </div>
            </div>
        )}

        {/* MAIN WORKSPACE — tab components */}
        {/* Each tab is a separate component in ProjectEditorTabs.tsx */}
        <div className="w-full relative">

            {activeTab === 'script' && (
                <ScriptTab
                    video={video}
                    project={project}
                    isAutoFillingNarrator={isAutoFillingNarrator}
                    generatingNarratorIndex={generatingNarratorIndex}
                    previewingSegmentAudio={previewingSegmentAudio}
                    onOpenConfig={() => setIsConfigModalOpen(true)}
                    onAutoFillNarrator={handleAutoFillNarrator}
                    onGenerateSingleNarrator={requestGenerateSingleNarrator}
                    onPreviewSegment={handlePreviewSegment}
                    onUpdateScriptSegment={handleUpdateScriptSegment}
                />
            )}

            {activeTab === 'audio' && (
                <AudioTab
                    video={video}
                    isPlaying={isPlaying}
                    playbackTime={playbackTime}
                    totalDurationState={totalDurationState}
                    onPlay={playAudio}
                    onStop={stopPlayback}
                    onOpenConfig={() => setIsConfigModalOpen(true)}
                    onNextTab={() => setActiveTab('video')}
                    onPreviewVoice={handlePreviewVoice}
                    isPreviewingVoice={isPreviewingVoice}
                />
            )}

            {activeTab === 'video' && (
                <VisualsTab
                    video={video}
                    isShort={isShort}
                    isGeneratingVisuals={isGeneratingVisuals}
                    generatingIndex={generatingIndex}
                    onGenerateAll={() => requestGenerateAllVisuals(false)}
                    onRegenerateAll={() => requestGenerateAllVisuals(true)}
                    onRegenerateSingle={requestGenerateSingleVisual}
                    onOpenStudio={() => setActiveTab('studio')}
                />
            )}

            {(activeTab === 'studio' || (activeTab === 'video' && !!video.visualScenes?.length)) && (
                <StudioTab
                    video={video}
                    isShort={isShort}
                    isSquare={isSquare}
                    playerClass={playerClass}
                    isPlaying={isPlaying}
                    playbackTime={playbackTime}
                    totalDurationState={totalDurationState}
                    isMusicEnabled={isMusicEnabled}
                    musicVolume={musicVolume}
                    isGeneratingMusic={isGeneratingMusic}
                    currentSegmentIndex={currentSegmentIndex}
                    lastValidImage={lastValidImage}
                    studioCanvasRef={studioCanvasRef}
                    onPlay={playAudio}
                    onStop={stopPlayback}
                    onToggleMusic={() => setIsMusicEnabled(!isMusicEnabled)}
                    onMusicVolumeChange={setMusicVolume}
                    onGenerateMusic={handleGenerateMusic}
                />
            )}

            {activeTab === 'publish' && (
                <PublishTab
                    video={video}
                    project={project}
                    isRenderingVideo={isRenderingVideo}
                    renderStatus={renderStatus}
                    renderProgress={renderProgress}
                    isUploading={isUploading}
                    uploadProgress={uploadProgress}
                    uploadError={uploadError}
                    thumbnailError={thumbnailError}
                    isGeneratingThumbnail={isGeneratingThumbnail}
                    isGeneratingMetadata={isGeneratingMetadata}
                    scheduledDate={scheduledDate}
                    onRenderAndDownload={() => handleRenderAndDownload(true)}
                    onRealUpload={handleRealUpload}
                    onGenerateThumbnail={requestGenerateThumbnail}
                    onGenerateMetadata={requestGenerateMetadata}
                    onScheduledDateChange={setScheduledDate}
                    onDismissUploadError={() => setUploadError(null)}
                    onDismissThumbnailError={() => setThumbnailError(null)}
                    onShowTroubleshooting={() => setShowTroubleshooting(true)}
                    onShowThumbnailTroubleshooting={() => setShowThumbnailTroubleshooting(true)}
                    onUpdateVideoMetadata={(field, value) =>
                        updateVideo(project.id, video.id, { videoMetadata: { ...video.videoMetadata!, [field]: value } })
                    }
                    onClearYoutubeUrl={() => updateVideo(project.id, video.id, { youtubeUrl: undefined })}
                />
            )}

        </div>

                {/* FLOATING STATUS BAR */}
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50">
            <div className="bg-[#0B1121]/80 backdrop-blur-xl border border-white/10 rounded-full shadow-2xl px-6 py-2 flex items-center gap-4">
                 <div className="flex items-center gap-2 text-xs font-mono">
                     <div className={`w-2 h-2 rounded-full ${isProcessing ? 'bg-orange-500 animate-pulse' : 'bg-green-500'}`}></div>
                     <span aria-live="polite" className={isProcessing ? 'text-orange-300' : 'text-slate-300'}>{isProcessing ? processingLabel : 'Pronto'}</span>
                 </div>
                 {activeTab==='script' && (
                     <>
                         <div className="h-4 w-px bg-white/10"></div>
                         <button type="button" onClick={()=>setIsConfigModalOpen(true)} aria-label="Configurações do roteiro" title="Configurações do roteiro" className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center hover:bg-white/10 rounded-full text-slate-300 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"><Settings className="w-5 h-5" aria-hidden="true"/></button>
                     </>
                 )}
            </div>
        </div>

        {/* SUCCESS MODAL */}
        {showSuccessModal && (
            <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/90 backdrop-blur-md animate-in fade-in duration-300">
                <div className="bg-[#0B1121] border border-green-500/20 rounded-3xl p-8 max-w-md w-full shadow-2xl text-center space-y-6">
                    <div className="w-20 h-20 bg-green-500/10 rounded-full flex items-center justify-center mx-auto border border-green-500/20">
                        <CheckCircle className="w-10 h-10 text-green-500" />
                    </div>
                    <div>
                        <h2 className="text-2xl font-bold text-white">Vídeo Postado!</h2>
                        <p className="text-slate-400 text-sm mt-2">Seu vídeo foi enviado com sucesso para o YouTube.</p>
                    </div>
                    
                    <div className="bg-black/40 p-4 rounded-2xl border border-white/5 space-y-3">
                        <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Link do Vídeo</p>
                        <div className="flex items-center gap-2 bg-slate-900 p-2 rounded-lg border border-white/5">
                            <span className="text-xs text-slate-300 truncate flex-1">{showSuccessModal.url}</span>
                            <button 
                                onClick={() => {
                                    navigator.clipboard.writeText(showSuccessModal.url);
                                    // Could add a temporary "Copied!" state here
                                }}
                                className="p-1.5 hover:bg-white/10 rounded-md text-slate-400 hover:text-white transition-colors"
                            >
                                <Copy className="w-4 h-4" />
                            </button>
                        </div>
                    </div>

                    <div className="flex flex-col gap-3">
                        <a 
                            href={showSuccessModal.url} 
                            target="_blank" 
                            rel="noopener noreferrer"
                            className="w-full py-4 bg-white text-black rounded-2xl font-bold flex items-center justify-center gap-2 hover:bg-slate-200 transition-all"
                        >
                            <ExternalLink className="w-5 h-5" /> Abrir no YouTube
                        </a>
                        <button 
                            onClick={() => setShowSuccessModal(null)}
                            className="w-full py-3 text-slate-400 hover:text-white font-medium transition-colors"
                        >
                            Fechar
                        </button>
                    </div>
                </div>
            </div>
        )}

        {/* THUMBNAIL TROUBLESHOOTING MODAL */}
        {showThumbnailTroubleshooting && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-300">
                <div role="dialog" aria-modal="true" aria-labelledby="thumbnail-guide-title" className="bg-[#0F1629] border border-white/10 rounded-3xl p-8 max-w-2xl w-full shadow-2xl space-y-6 max-h-[90vh] overflow-y-auto custom-scrollbar">
                    <div className="flex items-center justify-between gap-4">
                        <div className="flex items-center gap-4">
                            <div className="p-3 bg-orange-500/10 rounded-2xl border border-orange-500/20">
                                <ImageIcon className="w-8 h-8 text-orange-400" aria-hidden="true" />
                            </div>
                            <div>
                                <h2 id="thumbnail-guide-title" className="text-2xl font-bold text-white">Diagnóstico de Thumbnail</h2>
                                <p className="text-slate-300 text-sm">A thumbnail nasce de um frame/cena do vídeo. Veja o que pode falhar:</p>
                            </div>
                        </div>
                        <button type="button" autoFocus onClick={() => setShowThumbnailTroubleshooting(false)} aria-label="Fechar diagnóstico de thumbnail" className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center hover:bg-white/10 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">
                            <X className="w-6 h-6 text-slate-300" aria-hidden="true" />
                        </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="p-5 bg-black/40 rounded-2xl border border-white/5 space-y-3">
                            <h3 className="text-xs font-bold text-orange-300 uppercase tracking-widest flex items-center gap-2">
                                <Film className="w-4 h-4" aria-hidden="true" /> 1. Sem cena do vídeo
                            </h3>
                            <p className="text-sm text-slate-300 leading-relaxed">
                                A base da thumbnail é uma cena/frame do próprio vídeo. Se os visuais ainda não foram gerados, não há frame para usar — gere as cenas na aba Visuais primeiro.
                            </p>
                        </div>

                        <div className="p-5 bg-black/40 rounded-2xl border border-white/5 space-y-3">
                            <h3 className="text-xs font-bold text-blue-300 uppercase tracking-widest flex items-center gap-2">
                                <Zap className="w-4 h-4" aria-hidden="true" /> 2. Fallback de imagem (Gemini)
                            </h3>
                            <p className="text-sm text-slate-300 leading-relaxed">
                                Gerar imagem no Gemini é só o plano B, quando não há cena aproveitável. A cota de imagem é pequena e pode bloquear esse fallback — mas ela não é a causa principal quando já existem cenas.
                            </p>
                            <div className="p-3 bg-orange-500/5 border border-orange-500/10 rounded-lg">
                                <p className="text-xs text-orange-200">Dica: com cenas geradas, a thumbnail usa o frame do vídeo e dispensa a cota de imagem.</p>
                            </div>
                        </div>

                        <div className="p-5 bg-black/40 rounded-2xl border border-white/5 space-y-3">
                            <h3 className="text-xs font-bold text-amber-300 uppercase tracking-widest flex items-center gap-2">
                                <Shield className="w-4 h-4" aria-hidden="true" /> 3. Filtros de segurança
                            </h3>
                            <p className="text-sm text-slate-300 leading-relaxed">
                                No fallback, o Google pode recusar temas sensíveis. Simplificar o título do vídeo costuma destravar a geração do texto e da imagem reserva.
                            </p>
                        </div>

                        <div className="p-5 bg-black/40 rounded-2xl border border-white/5 space-y-3">
                            <h3 className="text-xs font-bold text-green-300 uppercase tracking-widest flex items-center gap-2">
                                <Activity className="w-4 h-4" aria-hidden="true" /> 4. Conexão ou imagem que não carrega
                            </h3>
                            <p className="text-sm text-slate-300 leading-relaxed">
                                Se a imagem da cena não carregar no navegador (rede ou origem bloqueada), a montagem no canvas falha. Recarregue a página e tente de novo.
                            </p>
                        </div>
                    </div>

                    <div className="flex flex-wrap gap-3">
                        <button
                            type="button"
                            onClick={() => {
                                clearExhaustedKeys();
                                setEditorNotice({ kind: 'success', message: 'Status das chaves resetado. Tente gerar a thumbnail novamente.' });
                                setShowThumbnailTroubleshooting(false);
                            }}
                            className="flex-1 min-h-[44px] py-3 px-4 bg-orange-600 hover:bg-orange-500 text-white rounded-xl text-sm font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-300"
                        >
                            Resetar chaves e tentar novamente
                        </button>
                        <button
                            type="button"
                            onClick={() => setShowThumbnailTroubleshooting(false)}
                            className="min-h-[44px] px-6 py-3 bg-white/5 hover:bg-white/10 text-slate-200 border border-white/10 rounded-xl text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
                        >
                            Fechar
                        </button>
                    </div>
                </div>
            </div>
        )}

        {/* TROUBLESHOOTING MODAL */}
        {showTroubleshooting && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-300">
                <div className="bg-[#0F1629] border border-white/10 rounded-3xl p-8 max-w-2xl w-full shadow-2xl space-y-6 max-h-[90vh] overflow-y-auto custom-scrollbar">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-4">
                            <div className="p-3 bg-red-500/10 rounded-2xl border border-red-500/20">
                                <AlertTriangle className="w-8 h-8 text-red-400" />
                            </div>
                            <div>
                                <h2 className="text-2xl font-bold text-white">Diagnóstico de Upload</h2>
                                <p className="text-slate-400 text-sm">Por que o envio para o YouTube pode falhar?</p>
                            </div>
                        </div>
                        <button onClick={() => setShowTroubleshooting(false)} className="p-2 hover:bg-white/10 rounded-full transition-colors">
                            <X className="w-6 h-6 text-slate-400" />
                        </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="p-5 bg-black/40 rounded-2xl border border-white/5 space-y-3">
                            <h3 className="text-xs font-bold text-red-400 uppercase tracking-widest flex items-center gap-2">
                                <Shield className="w-3 h-3" /> 1. Permissões (Escopos)
                            </h3>
                            <p className="text-[11px] text-slate-400 leading-relaxed">
                                Ao conectar seu canal, você <strong>DEVE</strong> marcar a caixa de seleção que autoriza o app a "Gerenciar seus vídeos do YouTube".
                            </p>
                            <div className="p-2 bg-red-500/5 border border-red-500/10 rounded-lg">
                                <p className="text-[10px] text-red-300 italic">Dica: Se não marcou, desconecte e conecte novamente nas Configurações.</p>
                            </div>
                        </div>

                        <div className="p-5 bg-black/40 rounded-2xl border border-white/5 space-y-3">
                            <h3 className="text-xs font-bold text-blue-400 uppercase tracking-widest flex items-center gap-2">
                                <Globe className="w-3 h-3" /> 2. Origens JavaScript (CORS)
                            </h3>
                            <p className="text-[11px] text-slate-400 leading-relaxed">
                                No Google Cloud Console, este domínio deve estar listado em <strong>"Origens JavaScript autorizadas"</strong>.
                            </p>
                            <code className="text-[9px] block bg-black/60 p-2 rounded border border-white/10 text-blue-300 break-all">
                                {window.location.origin}
                            </code>
                        </div>

                        <div className="p-5 bg-black/40 rounded-2xl border border-white/5 space-y-3">
                            <h3 className="text-xs font-bold text-amber-400 uppercase tracking-widest flex items-center gap-2">
                                <Zap className="w-3 h-3" /> 3. Limites de Cota (Quota)
                            </h3>
                            <p className="text-[11px] text-slate-400 leading-relaxed">
                                Projetos novos têm cota limitada (~10.000 unidades/dia). Um upload consome ~1.600 unidades.
                            </p>
                            <p className="text-[10px] text-slate-500">Se receber erro 403 Quota, você atingiu o limite diário do Google.</p>
                        </div>

                        <div className="p-5 bg-black/40 rounded-2xl border border-white/5 space-y-3">
                            <h3 className="text-xs font-bold text-green-400 uppercase tracking-widest flex items-center gap-2">
                                <CheckCircle className="w-3 h-3" /> 4. Status da Conta
                            </h3>
                            <ul className="text-[11px] text-slate-400 space-y-1 list-disc pl-4">
                                <li>Canal verificado por telefone?</li>
                                <li>Sem avisos de direitos autorais?</li>
                                <li>Funcionalidade de upload ativa?</li>
                            </ul>
                        </div>
                    </div>

                    <div className="p-5 bg-slate-900/50 rounded-2xl border border-white/5 space-y-4">
                        <h3 className="text-sm font-bold text-white">Checklist Prático</h3>
                        <div className="space-y-2">
                            <div className="flex items-center gap-3 text-[11px] text-slate-300">
                                <div className="w-4 h-4 rounded border border-white/20 flex items-center justify-center text-[8px]">1</div>
                                <span>O Client ID termina em <code>.apps.googleusercontent.com</code>?</span>
                            </div>
                            <div className="flex items-center gap-3 text-[11px] text-slate-300">
                                <div className="w-4 h-4 rounded border border-white/20 flex items-center justify-center text-[8px]">2</div>
                                <span>O escopo <code>youtube.upload</code> está ativo na biblioteca de APIs?</span>
                            </div>
                            <div className="flex items-center gap-3 text-[11px] text-slate-300">
                                <div className="w-4 h-4 rounded border border-white/20 flex items-center justify-center text-[8px]">3</div>
                                <span>O vídeo respeita os formatos aceitos (MP4, WebM)?</span>
                            </div>
                        </div>
                    </div>

                    <div className="flex gap-3">
                        <button 
                            onClick={() => {
                                if (project) updateProject(project.id, { isYoutubeConnected: false, youtubeChannelData: undefined });
                                alert("Sessão limpa. Reconecte o canal na aba Settings do projeto.");
                                setShowTroubleshooting(false);
                            }}
                            className="flex-1 py-3 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold transition-all"
                        >
                            Resetar Conexão e Tentar Novamente
                        </button>
                        <button 
                            onClick={() => setShowTroubleshooting(false)}
                            className="px-6 py-3 bg-white/5 hover:bg-white/10 text-slate-300 border border-white/10 rounded-xl text-xs transition-all"
                        >
                            Fechar
                        </button>
                    </div>
                </div>
            </div>
        )}

        {/* CONFIG MODAL (Portal) */}
        {showCorsHelp && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-300">
                <div className="bg-[#0F1629] border border-white/10 rounded-3xl p-8 max-w-lg w-full shadow-2xl space-y-6">
                    <div className="flex items-center gap-4">
                        <div className="p-3 bg-red-500/10 rounded-2xl border border-red-500/20">
                            <AlertTriangle className="w-8 h-8 text-red-400" />
                        </div>
                        <div>
                            <h2 className="text-2xl font-bold text-white">Erro de CORS Detectado</h2>
                            <p className="text-slate-400 text-sm">O Google bloqueou a conexão do seu domínio.</p>
                        </div>
                    </div>

                    <div className="space-y-4 bg-black/40 p-5 rounded-2xl border border-white/5">
                        <div className="p-3 bg-blue-500/5 border border-blue-500/10 rounded-xl mb-4">
                            <p className="text-[10px] font-bold text-blue-400 uppercase tracking-widest mb-2">Diagnóstico de Configuração</p>
                            <div className="space-y-2">
                                <div>
                                    <label className="text-[9px] text-slate-500 block">Client ID em uso:</label>
                                    <div className="flex flex-col gap-1">
                                        <code className={`text-[10px] break-all bg-black/30 p-1 rounded ${googleClientId && !googleClientId.endsWith('.apps.googleusercontent.com') ? 'text-red-400 border border-red-500/20' : 'text-slate-300'}`}>
                                            {googleClientId || 'Não configurado'}
                                        </code>
                                        {googleClientId && !googleClientId.endsWith('.apps.googleusercontent.com') && (
                                            <p className="text-[8px] text-red-400 flex items-center gap-1">
                                                <AlertTriangle className="w-2 h-2" /> Este ID parece inválido. Deve terminar em .apps.googleusercontent.com
                                            </p>
                                        )}
                                    </div>
                                </div>
                                <p className="text-[9px] text-slate-400 italic">Certifique-se de que este Client ID é o mesmo onde você adicionou o domínio.</p>
                            </div>
                        </div>

                        <div className="space-y-3">
                            <p className="text-sm text-slate-300 leading-relaxed">
                                Para permitir o upload diretamente do seu navegador, você precisa autorizar este domínio no Console do Google Cloud:
                            </p>
                            
                            <ul className="text-[11px] text-slate-400 space-y-2 list-disc pl-4">
                                <li>Verifique se não há <strong>espaços em branco</strong> antes ou depois do domínio no Console.</li>
                                <li>Desative extensões de <strong>AdBlock</strong> ou <strong>Privacidade</strong> temporariamente.</li>
                                <li>O Google pode levar até <strong>5 minutos</strong> para aplicar as mudanças de CORS.</li>
                            </ul>
                        </div>
                        
                        <div className="pt-2">
                            <button 
                                onClick={() => {
                                    if (project) updateProject(project.id, { isYoutubeConnected: false, youtubeChannelData: undefined });
                                    alert("Sessão limpa. Reconecte o canal na aba Settings do projeto.");
                                    setShowCorsHelp(false);
                                }}
                                className="w-full py-2 bg-white/5 hover:bg-white/10 text-slate-300 border border-white/10 rounded-xl text-[10px] transition-all"
                            >
                                Limpar Sessão e Tentar Novamente
                            </button>
                        </div>
                        
                        <div className="space-y-2">
                            <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Seu Domínio Atual</label>
                            <div className="flex gap-2">
                                <input 
                                    readOnly 
                                    value={window.location.origin} 
                                    className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-green-400 font-mono text-xs"
                                />
                                <button 
                                    onClick={() => {
                                        navigator.clipboard.writeText(window.location.origin);
                                        alert("Copiado!");
                                    }}
                                    className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 transition-colors"
                                >
                                    <Copy className="w-4 h-4" />
                                </button>
                            </div>
                        </div>

                        <div className="pt-2">
                            <p className="text-xs text-slate-400 mb-3">
                                1. Vá em <a href="https://console.cloud.google.com/apis/credentials" target="_blank" className="text-blue-400 hover:underline">Google Cloud Console</a>.<br/>
                                2. Edite seu <b>ID do cliente OAuth 2.0</b>.<br/>
                                3. Adicione o domínio acima em <b>"Origens JavaScript autorizadas"</b>.<br/>
                                4. Clique em <b>Salvar</b> e aguarde 2-5 minutos.
                            </p>
                        </div>
                    </div>

                    <div className="flex gap-3">
                        <button 
                            onClick={() => setShowCorsHelp(false)}
                            className="flex-1 py-3 bg-white text-black font-bold rounded-xl hover:bg-slate-200 transition-colors"
                        >
                            Entendi, vou configurar
                        </button>
                    </div>
                </div>
            </div>
        )}

        {(activeTab === 'script' || activeTab === 'audio') && isConfigModalOpen && createPortal(
            <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setIsConfigModalOpen(false)}></div>
                <div role="dialog" aria-modal="true" aria-labelledby="editor-config-title" className="relative bg-[#0F1629] border border-white/10 rounded-2xl w-full max-w-md shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-200">
                    <div className="bg-white/5 p-4 border-b border-white/5 flex justify-between items-center">
                        <h3 id="editor-config-title" className="font-bold text-white flex items-center gap-2"><Sliders className="w-5 h-5" aria-hidden="true" /> {activeTab === 'script' ? 'Configuração do roteiro' : 'Configuração da voz'}</h3>
                        <button type="button" autoFocus onClick={() => setIsConfigModalOpen(false)} aria-label="Fechar configuração" className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-full hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"><X className="w-5 h-5 text-slate-300" aria-hidden="true" /></button>
                    </div>
                    <div className="p-6 space-y-4">
                        {activeTab === 'script' && (
                             <>
                                <label htmlFor="editor-script-tone" className="block text-xs font-bold text-slate-300 uppercase">Tom do roteiro</label>
                                <select id="editor-script-tone" value={scriptTone} onChange={(e) => setScriptTone(e.target.value)} className="w-full min-h-[44px] bg-black/40 border border-white/10 rounded-lg p-2 text-white text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">{TONE_OPTIONS.map(tone=><option key={tone} value={tone}>{tone}</option>)}</select>
                                <label htmlFor="editor-script-context" className="block text-xs font-bold text-slate-300 uppercase">Contexto adicional</label>
                                <textarea id="editor-script-context" value={scriptContext} onChange={(e)=>setScriptContext(e.target.value)} placeholder="Detalhes que o roteiro deve considerar (opcional)" className="w-full bg-black/40 border border-white/10 rounded-lg p-3 text-white text-sm h-24 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400" />
                                <button type="button" onClick={requestGenerateScript} disabled={isGeneratingScript} className="w-full min-h-[44px] bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white py-3 rounded-lg font-bold mt-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-300">{isGeneratingScript ? 'Gerando roteiro…' : video.script?.segments?.length ? 'Regenerar roteiro' : 'Gerar roteiro'}</button>
                             </>
                        )}
                        {(activeTab === 'audio') && (
                             <>
                                <label htmlFor="editor-voice" className="block text-xs font-bold text-slate-300 uppercase">Voz</label>
                                <select id="editor-voice" value={selectedVoice} onChange={(e) => setSelectedVoice(e.target.value)} className="w-full min-h-[44px] bg-black/40 border border-white/10 rounded-lg p-2 text-white text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">{VOICE_OPTIONS.map(voice=><option key={voice.id} value={voice.id}>{voice.label}</option>)}</select>
                                <button type="button" onClick={handlePreviewVoice} disabled={isPreviewingVoice} aria-label="Ouvir prévia da voz selecionada" className="w-full min-h-[44px] border border-white/15 hover:bg-white/5 disabled:opacity-50 text-slate-100 py-3 rounded-lg font-bold flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">
                                    {isPreviewingVoice ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : <Volume2 className="w-5 h-5" aria-hidden="true" />}
                                    {isPreviewingVoice ? 'Tocando prévia…' : 'Ouvir prévia da voz'}
                                </button>
                                <button type="button" onClick={requestGenerateAudio} disabled={isGeneratingAudio} className="w-full min-h-[44px] bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white py-3 rounded-lg font-bold mt-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-300">{isGeneratingAudio ? 'Gerando áudio…' : video.audioUrl ? 'Regenerar áudio' : 'Gerar áudio'}</button>
                             </>
                        )}
                    </div>
                </div>
            </div>,
            document.body
        )}

        {pendingConfirm && createPortal(
            <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
                <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setPendingConfirm(null)}></div>
                <div role="alertdialog" aria-modal="true" aria-labelledby="editor-confirm-title" aria-describedby="editor-confirm-message" className="relative bg-[#0F1629] border border-white/10 rounded-2xl w-full max-w-md shadow-2xl p-6 space-y-4 animate-in fade-in zoom-in duration-200">
                    <h3 id="editor-confirm-title" className="text-lg font-bold text-white">{pendingConfirm.title}</h3>
                    <p id="editor-confirm-message" className="text-sm text-slate-300 leading-relaxed">{pendingConfirm.message}</p>
                    <div className="flex flex-wrap gap-3 pt-2">
                        <button
                            type="button"
                            autoFocus
                            onClick={() => setPendingConfirm(null)}
                            className="flex-1 min-h-[44px] px-4 py-3 rounded-xl border border-white/15 text-slate-100 hover:bg-white/5 font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
                        >
                            Cancelar
                        </button>
                        <button
                            type="button"
                            onClick={() => { const confirm = pendingConfirm; setPendingConfirm(null); confirm.onConfirm(); }}
                            className="flex-1 min-h-[44px] px-4 py-3 rounded-xl bg-orange-600 hover:bg-orange-500 text-white font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-300"
                        >
                            {pendingConfirm.confirmLabel}
                        </button>
                    </div>
                </div>
            </div>,
            document.body
        )}
    </div>
  );
};
