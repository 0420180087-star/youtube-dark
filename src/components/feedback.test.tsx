import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { PageHeader } from './PageHeader';
import { EmptyState } from './EmptyState';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorBoundary } from './ErrorBoundary';
import { useConfirm } from './useConfirm';
import { strings } from '../lib/strings';
import { Layers } from 'lucide-react';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('PageHeader', () => {
  it('usa um único h1 com o título e descreve a página', () => {
    render(<PageHeader icon={Layers} title="Projetos" description="Seus canais" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Projetos' })).toBeInTheDocument();
    expect(screen.getByText('Seus canais')).toBeInTheDocument();
  });
});

describe('EmptyState', () => {
  it('usa h2 e exibe a ação fornecida', () => {
    render(
      <EmptyState
        icon={Layers}
        title="Nada aqui"
        description="Crie o primeiro item."
        action={<button type="button">Criar</button>}
      />,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Nada aqui' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Criar' })).toBeInTheDocument();
  });
});

describe('ConfirmDialog', () => {
  it('chama onConfirm ao confirmar e fecha pelo cancelar', () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Excluir projeto?"
        description="Esta ação é irreversível."
        confirmLabel="Excluir"
        onConfirm={onConfirm}
        destructive
      />,
    );

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Excluir' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: strings.common.cancel }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('useConfirm', () => {
  it('resolve true no confirmar e false no cancelar', async () => {
    let ask: () => Promise<boolean> = async () => false;

    const Harness = () => {
      const { confirm, dialog } = useConfirm();
      const [answer, setAnswer] = React.useState('pendente');
      ask = async () =>
        confirm({ title: 'Continuar?', description: 'Confirme a ação.', confirmLabel: 'Continuar' }).then((value) => {
          setAnswer(String(value));
          return value;
        });
      return (
        <div>
          <button type="button" onClick={() => void ask()}>Perguntar</button>
          <span>{answer}</span>
          {dialog}
        </div>
      );
    };

    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'Perguntar' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(screen.getByText('true')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Perguntar' }));
    fireEvent.click(await screen.findByRole('button', { name: strings.common.cancel }));
    await waitFor(() => expect(screen.getByText('false')).toBeInTheDocument());
  });
});

describe('ErrorBoundary', () => {
  it('mostra o fallback em pt-BR quando um filho quebra', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Boom = () => {
      throw new Error('falha de teste');
    };

    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('heading', { level: 1, name: strings.errorBoundary.title })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: strings.common.reload })).toBeInTheDocument();
  });
});
