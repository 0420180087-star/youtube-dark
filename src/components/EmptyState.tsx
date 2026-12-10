import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../lib/utils';

interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

/**
 * EmptyState — estado vazio padrão (lista sem itens, busca sem resultados).
 * O título é <h2> para não competir com o <h1> do PageHeader.
 */
export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  description,
  action,
  className,
}) => (
  <section
    className={cn(
      'flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-surface/30 px-6 py-14 text-center',
      className,
    )}
  >
    {Icon && (
      <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-border/70 bg-surface-raised/60 text-muted-foreground">
        <Icon aria-hidden="true" className="h-7 w-7" />
      </span>
    )}
    <h2 className="text-lg font-semibold text-strong">{title}</h2>
    {description && <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">{description}</p>}
    {action && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{action}</div>}
  </section>
);
