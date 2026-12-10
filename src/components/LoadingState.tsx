import React from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '../lib/utils';
import { strings } from '../lib/strings';

interface LoadingStateProps {
  message?: string;
  className?: string;
}

/** LoadingState — carregamento anunciado para leitores de tela. */
export const LoadingState: React.FC<LoadingStateProps> = ({
  message = strings.common.loading,
  className,
}) => (
  <div
    role="status"
    aria-live="polite"
    className={cn('flex min-h-[60vh] flex-col items-center justify-center gap-4 text-muted-foreground', className)}
  >
    <Loader2 aria-hidden="true" className="h-8 w-8 animate-spin text-brand" />
    <span className="text-sm">{message}</span>
  </div>
);
