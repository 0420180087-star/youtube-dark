import React, { useCallback, useState } from 'react';
import { ConfirmDialog } from './ConfirmDialog';

export interface ConfirmOptions {
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
}

interface PendingConfirm {
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
}

/**
 * useConfirm — `window.confirm` acessível e assíncrono.
 *
 * Uso:
 *   const { confirm, dialog } = useConfirm();
 *   if (await confirm({ title, description, confirmLabel })) { ... }
 *   // renderize {dialog} uma vez dentro da tela
 */
export const useConfirm = () => {
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setPending((current) => {
          current?.resolve(false);
          return { options, resolve };
        });
      }),
    [],
  );

  const finish = useCallback(
    (value: boolean) => {
      if (!pending) return;
      const { resolve } = pending;
      setPending(null);
      resolve(value);
    },
    [pending],
  );

  const dialog = (
    <ConfirmDialog
      open={Boolean(pending)}
      onOpenChange={(open) => { if (!open) finish(false); }}
      title={pending?.options.title ?? ''}
      description={pending?.options.description ?? ''}
      confirmLabel={pending?.options.confirmLabel ?? ''}
      cancelLabel={pending?.options.cancelLabel}
      destructive={pending?.options.destructive}
      onConfirm={() => finish(true)}
    />
  );

  return { confirm, dialog };
};
