import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../lib/utils';

interface PageHeaderProps {
  title: string;
  description?: string;
  icon?: LucideIcon;
  actions?: React.ReactNode;
  className?: string;
}

/**
 * PageHeader — cabeçalho padrão das telas do app.
 *
 * Um único <h1> por página (acessibilidade), ícone decorativo com
 * `aria-hidden` e ações alinhadas à direita no desktop / empilhadas no mobile.
 */
export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  description,
  icon: Icon,
  actions,
  className,
}) => (
  <header
    className={cn(
      'flex flex-col gap-4 rounded-2xl border border-border/70 bg-surface/60 p-5 backdrop-blur-sm sm:p-6 md:flex-row md:items-center md:justify-between',
      className,
    )}
  >
    <div className="flex items-start gap-3">
      {Icon && (
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-brand/20 bg-brand/10 text-brand">
          <Icon aria-hidden="true" className="h-6 w-6" />
        </span>
      )}
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-bold tracking-tight text-strong md:text-3xl">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground md:text-base">{description}</p>}
      </div>
    </div>
    {actions && <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row md:justify-end">{actions}</div>}
  </header>
);
