import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { strings } from '../lib/strings';

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * ErrorBoundary — evita que um erro de renderização derrube o app inteiro.
 *
 * Mostra um fallback em pt-BR com recarregar e voltar ao início. Detalhes
 * técnicos vão apenas para o console (nunca para a tela do usuário).
 */
export class ErrorBoundary extends React.Component<React.PropsWithChildren, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Erro de renderização capturado:', error, info.componentStack);
  }

  private reload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) return this.props.children;

    const base = import.meta.env.VITE_BASE_URL || '/';

    return (
      <div className="flex min-h-screen items-center justify-center bg-background bg-page-glow p-4">
        <div className="surface-card w-full max-w-md p-8 text-center">
          <span className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-xl bg-danger/10 text-danger-soft">
            <AlertTriangle aria-hidden="true" className="h-6 w-6" />
          </span>
          <h1 className="font-display text-2xl font-bold text-strong">{strings.errorBoundary.title}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{strings.errorBoundary.body}</p>
          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={this.reload}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-strong"
            >
              {strings.common.reload}
            </button>
            <a
              href={base}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-border bg-surface-raised/60 px-5 py-2.5 text-sm font-semibold text-foreground transition-colors hover:bg-secondary"
            >
              {strings.errorBoundary.home}
            </a>
          </div>
        </div>
      </div>
    );
  }
}
