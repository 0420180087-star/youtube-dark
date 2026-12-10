import React from 'react';
import { AlertTriangle } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './ui/alert-dialog';
import { strings } from '../lib/strings';

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  /** Ação destrutiva (excluir): botão vermelho e ícone de alerta. */
  destructive?: boolean;
}

/**
 * ConfirmDialog — confirmação acessível baseada no Radix AlertDialog.
 *
 * Diferente dos diálogos feitos à mão, o Radix prende o foco, fecha com Esc,
 * devolve o foco ao gatilho e anuncia título/descrição para leitores de tela.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = strings.common.cancel,
  onConfirm,
  destructive = false,
}) => (
  <AlertDialog open={open} onOpenChange={onOpenChange}>
    <AlertDialogContent className="max-w-md border-border bg-surface text-foreground">
      <AlertDialogHeader>
        <div className="flex items-start gap-3 text-left">
          {destructive && (
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-danger/10 text-danger-soft">
              <AlertTriangle aria-hidden="true" className="h-5 w-5" />
            </span>
          )}
          <div className="min-w-0">
            <AlertDialogTitle className="text-lg font-bold text-strong">{title}</AlertDialogTitle>
            <AlertDialogDescription className="mt-1 text-sm text-muted-foreground">{description}</AlertDialogDescription>
          </div>
        </div>
      </AlertDialogHeader>
      <AlertDialogFooter className="gap-2">
        <AlertDialogCancel className="min-h-[44px]">{cancelLabel}</AlertDialogCancel>
        <AlertDialogAction
          className={
            destructive
              ? 'min-h-[44px] bg-destructive text-destructive-foreground hover:brightness-110'
              : 'min-h-[44px]'
          }
          onClick={onConfirm}
        >
          {confirmLabel}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);
