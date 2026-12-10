import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Youtube } from 'lucide-react';

const TITLE_MAX = 80;
const DESCRIPTION_MAX = 280;

interface CreateProjectModalProps {
  open: boolean;
  onClose: () => void;
  /** Recebe título e descrição já sem espaços nas pontas. */
  onCreate: (title: string, description: string) => void;
}

/**
 * Modal único de criar projeto (usado no Início e em Projetos).
 * Valida nome vazio/só espaços com erro inline, limita tamanho com contador,
 * fecha com Escape e devolve o foco para quem abriu.
 */
export const CreateProjectModal: React.FC<CreateProjectModalProps> = ({ open, onClose, onCreate }) => {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);
  const previouslyFocused = useRef<Element | null>(null);
  // onClose fora das dependências: re-render do pai não pode apagar o que foi digitado.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    previouslyFocused.current = document.activeElement;
    setTitle('');
    setDescription('');
    setError('');
    // Foco inicial no campo do nome.
    const frame = window.requestAnimationFrame(() => titleInputRef.current?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKey);
      if (previouslyFocused.current instanceof HTMLElement) previouslyFocused.current.focus();
    };
  }, [open]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Dê um nome ao projeto para continuar.');
      titleInputRef.current?.focus();
      return;
    }
    onCreate(cleanTitle, description.trim());
  };

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div aria-hidden="true" className="absolute inset-0 bg-slate-950/80 backdrop-blur-md" onClick={onClose}></div>

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-project-title"
        className="relative bg-[#0B1121] border border-slate-800 rounded-2xl w-full max-w-lg shadow-2xl shadow-black/50 overflow-hidden animate-in fade-in zoom-in duration-200 flex flex-col max-h-[90vh]"
      >
        <div className="bg-slate-900/50 p-6 border-b border-slate-800 flex justify-between items-center">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-orange-500/10 rounded-lg">
              <Youtube aria-hidden="true" className="w-5 h-5 text-orange-400" />
            </div>
            <h2 id="create-project-title" className="text-xl font-bold text-white">Novo projeto</h2>
          </div>
          <button
            type="button"
            aria-label="Fechar"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center -mr-2 text-slate-400 hover:text-white transition-colors rounded-lg"
          >
            <X aria-hidden="true" className="w-6 h-6" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-6 space-y-6 overflow-y-auto">
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor="create-project-name" className="text-sm font-semibold text-slate-300 ml-1">
                Nome do projeto (tema do canal)
              </label>
              <span aria-hidden="true" className="text-xs text-slate-400">{title.length}/{TITLE_MAX}</span>
            </div>
            <input
              ref={titleInputRef}
              id="create-project-name"
              type="text"
              value={title}
              maxLength={TITLE_MAX}
              onChange={(e) => { setTitle(e.target.value); if (error) setError(''); }}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'create-project-error' : undefined}
              className={`w-full bg-slate-950 border rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 focus:border-transparent outline-none transition-all placeholder-slate-500 ${error ? 'border-red-500/60' : 'border-slate-800 hover:border-slate-700'}`}
              placeholder="Ex.: True crime, terror cósmico, sons para dormir"
            />
            {error && (
              <p id="create-project-error" role="alert" className="text-sm text-red-400 ml-1">{error}</p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor="create-project-description" className="text-sm font-semibold text-slate-300 ml-1">
                Descrição (opcional)
              </label>
              <span aria-hidden="true" className="text-xs text-slate-400">{description.length}/{DESCRIPTION_MAX}</span>
            </div>
            <textarea
              id="create-project-description"
              value={description}
              maxLength={DESCRIPTION_MAX}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-white focus:ring-2 focus:ring-orange-500 focus:border-transparent outline-none transition-all h-24 resize-none placeholder-slate-500"
              placeholder="Que tipo de conteúdo este canal vai produzir?"
            />
          </div>

          <div className="bg-slate-900/50 p-4 rounded-lg border border-slate-800 text-sm text-slate-300">
            <p>Você cria os vídeos dentro do projeto depois que ele for criado.</p>
          </div>

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 min-h-[48px] px-4 py-3 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors font-medium"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="flex-1 min-h-[48px] bg-orange-600 hover:bg-orange-500 text-white px-6 py-3 rounded-xl font-bold shadow-lg shadow-orange-600/20 transition-all active:scale-95"
            >
              Criar projeto
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
};
