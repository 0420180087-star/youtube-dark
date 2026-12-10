# Design System — DarkStream AI

Fonte de verdade visual do app. Vale para qualquer tela nova ou alteração de UI.

## Princípios

1. **Tema escuro único.** `:root` já nasce escuro; `.dark` existe apenas para os componentes shadcn. Não há alternância de tema nem CSS para modo claro.
2. **Tokens semânticos, não cores cruas.** Telas novas usam `bg-surface`, `text-strong`, `border-border`, `text-brand` etc. Hex/rgb soltos são legado em telas antigas e não devem servir de exemplo.
3. **pt-BR em toda a interface.** Textos de UI ficam em `src/lib/strings.ts`; mensagens dinâmicas usam as funções do mesmo arquivo.
4. **Mobile-first.** Layout base em 390 px; breakpoints `sm`/`md`/`lg`/`xl` ampliam. Alvos de toque com no mínimo 44×44 px.
5. **Acessibilidade por padrão.** Um `<h1>` por página, foco visível, contraste AA/AAA, `prefers-reduced-motion` respeitado.

## Tokens

Definidos em `src/index.css` no formato HSL (`h s% l%`), o que faz os modificadores de opacidade do Tailwind funcionarem (`bg-brand/10`, `border-brand/20`).

| Token | Uso | Cor de referência |
|---|---|---|
| `--background` | fundo do app | `#020617` |
| `--surface` | cards e superfícies | `#0F1629` |
| `--surface-raised` | faixas e blocos internos | `#151E30` |
| `--text-strong` | títulos e texto principal | `#F8FAFC` |
| `--text-muted` | texto secundário | `#94A3B8` |
| `--text-subtle` | placeholder e texto terciário | `#7C8AA0` |
| `--brand` / `--brand-strong` | ações primárias | `#F97316` / `#EA580C` |
| `--success` | confirmação | `#10B981` |
| `--warning` | atenção | `#F59E0B` |
| `--danger` / `--danger-soft` | erro, exclusão | `#EF4444` / `#FCA5A5` |
| `--info` | informação | `#38BDF8` |
| `--focus-ring` | anel de foco | `#F97316` |
| `--border` / `--input` | bordas e campos | `#1E293B` |

### Classes utilitárias

| Classe | Efeito |
|---|---|
| `surface-card` | card padrão (borda, fundo e sombra) |
| `surface-muted` | superfície secundária |
| `bg-page-glow` | brilho radial de fundo |
| `bg-brand-gradient` | gradiente laranja da marca |
| `shadow-card` / `shadow-glow` | sombras padrão |

Opacidade: `border-border/70`, `bg-surface/60`, `bg-brand/10`. Como os tokens são HSL, esses modificadores são gerados corretamente.

## Tipografia

- **Sans (corpo):** `Inter Variable` — self-hosted via `@fontsource-variable/inter`.
- **Display (títulos):** `Space Grotesk Variable` — self-hosted via `@fontsource-variable/space-grotesk`.
- **Mono:** pilha do sistema (`ui-monospace`, Consolas…).

`h1`, `h2` e `h3` usam a fonte de display automaticamente. Não carregue fontes por CDN.

## Layout e formas

- Raio base: `--radius: 0.75rem` (`rounded-xl`/`rounded-2xl` no uso comum).
- Espaçamento entre seções: `space-y-6` a `space-y-8`.
- Container de páginas: largura fluida com `max-w-*` quando necessário; o shell já controla o scroll.
- Breakpoints de referência: 390 px (mobile), 768 px (tablet), 1024 px, 1440 px (desktop).

## Componentes compartilhados

| Componente | Arquivo | Regra |
|---|---|---|
| `PageHeader` | `src/components/PageHeader.tsx` | cabeçalho padrão com o único `<h1>` da tela; ícone decorativo |
| `EmptyState` | `src/components/EmptyState.tsx` | vazio de lista/busca com `<h2>` e ação opcional |
| `LoadingState` | `src/components/LoadingState.tsx` | carregamento com `role="status"` e `aria-live` |
| `ConfirmDialog` | `src/components/ConfirmDialog.tsx` | confirmação Radix com foco preso, Esc e retorno de foco |
| `useConfirm` | `src/components/useConfirm.tsx` | `await confirm({...})` no lugar de `window.confirm` |
| `ErrorBoundary` | `src/components/ErrorBoundary.tsx` | fallback em pt-BR, sem detalhe técnico na tela |
| `Toaster` | `src/components/ui/toaster.tsx` | toasts Radix carregados com `React.lazy` |

### Exemplo de cabeçalho

```tsx
<PageHeader
  icon={Layers}
  title={strings.projects.title}
  description={strings.projects.description}
  actions={<button type="button" className="...">Novo projeto</button>}
/>
```

### Exemplo de confirmação

```tsx
const { confirm, dialog } = useConfirm();

const ok = await confirm({
  title: 'Excluir projeto?',
  description: 'Esta ação é irreversível.',
  confirmLabel: 'Excluir projeto',
  destructive: true,
});
if (ok) deleteProject(id);

return <>{dialog}</>;
```

## Acessibilidade no design system

- **Foco:** `:focus-visible` global com anel de `--focus-ring`; não remova `outline` sem substituto.
- **Movimento:** `prefers-reduced-motion` zera animações e transições.
- **Contraste:** pares principais testados em `src/lib/designSystem.test.ts` (AA para texto, AAA para leitura longa), usando `src/lib/contrast.ts`.
- **Botões:** sempre declare `type="button"` (exceto `type="submit"` em formulários).
- **Ícones:** decorativos levam `aria-hidden="true"`; botões só de ícone levam `aria-label`.
- **Overlays:** backdrops clicáveis levam `aria-hidden="true"`; o fechamento por teclado fica no botão/Escape.
- **Formulários:** todo campo tem `<label htmlFor>` ou `aria-label`.

## Regras para novas telas

1. Reutilize `PageHeader`, `EmptyState`, `LoadingState` e `ConfirmDialog`.
2. Não use `alert()` nem `window.confirm()`: use toast e `useConfirm`.
3. Datas e horas passam por `src/lib/datetime.ts` (fuso `America/Sao_Paulo`).
4. Títulos de página passam por `src/lib/pageMeta.ts`.
5. Textos novos entram em `src/lib/strings.ts`.
6. Antes de commitar: `npm run lint`, `npm test` e `npm run build`.

## Legado conhecido

As telas maiores (`ProjectHub`, `ProjectEditor`, `ProjectEditorTabs`, `Scheduler`, `Settings`) ainda têm trechos com cores cruas (`slate`, `orange`, hex). A migração é incremental e deve acontecer junto de uma mudança funcional na tela — sem refatoração visual em massa, para não arriscar regressão. Telas novas já devem nascer 100% em tokens.
