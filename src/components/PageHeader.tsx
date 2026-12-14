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
      'flex flex-wrap items-center justify-between gap-3',
      className,
    )}
  >
    <div className="flex items-start gap-3">
      {Icon && (
        <span className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand sm:flex">
          <Icon aria-hidden="true" className="h-6 w-6" />
        </span>
      )}
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-bold tracking-tight text-strong md:text-3xl">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground md:text-base">{description}</p>}
      </div>
    </div>
    {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
  </header>
);
