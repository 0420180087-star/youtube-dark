# QA de Acessibilidade — DarkStream AI

Registro da auditoria da Fase 6 e checklist para as próximas mudanças.

Data da última auditoria: **11/12/2026**.

## Escopo e método

| Verificação | Como foi feita | Resultado |
|---|---|---|
| Lighthouse (tela de login) | Chrome headless via CDP, build de produção | Acessibilidade **1.0**, boas práticas **1.0**, SEO **1.0** |
| Lighthouse (telas autenticadas) | não executado | sem sessão do dono no navegador de auditoria |
| Scanner heurístico de JSX | script local sobre `src/**/*.tsx` | 0 botões sem `type`, 0 imagens sem `alt`, 0 links `target="_blank"` sem `rel` |
| Contraste de tokens | `src/lib/designSystem.test.ts` + `src/lib/contrast.ts` | AA em 15 pares; AAA nos 3 pares de leitura longa |
| Testes automatizados | `npm test` | **162 testes / 20 arquivos** |
| Inspeção manual | teclado, foco, zoom e leitor de tela do sistema | itens abaixo |

## Correções aplicadas na Fase 6

### Botões

- **69 botões** sem `type` receberam `type="button"` em 8 arquivos, preservando os `type="submit"` dos formulários existentes.
- Botões só de ícone ganharam nome acessível:
  - atualizar/gerar thumbnail (`aria-label="Gerar nova thumbnail"`);
  - limpar link do YouTube (`aria-label="Limpar link do YouTube"`);
  - copiar domínio no guia de CORS (`aria-label="Copiar domínio"`).

### Formulários

- Editor de metadados do YouTube: `Título`, `Descrição`, `Visibilidade`, `Categoria` e `Tags` agora têm `label htmlFor` + `id` (`publish-title`, `publish-description`, `publish-visibility`, `publish-category`, `publish-tags`).
- Campo readonly do domínio atual ganhou `label htmlFor="cors-domain"`.
- O textarea do narrador já tinha `label htmlFor` — falso positivo do scanner, nenhuma mudança necessária.
- O agendamento já tinha label, `aria-describedby` e dica de fuso.

### Links e overlays

- Link do Google Cloud Console ganhou `rel="noopener noreferrer"` (já havia outros links externos com `rel`).
- **10 backdrops clicáveis** receberam `aria-hidden="true"`: `CreateProjectModal`, `Layout` (menu mobile), `ProjectEditor` e 7 diálogos do `ProjectHub`. Eles continuam fechando com clique, mas saem da árvore de acessibilidade; o fechamento por teclado fica no botão fechar e no `Escape`.

### Textos

- O painel de publicação do editor foi traduzido para pt-BR (rótulos e estados: “Exportação local”, “Baixar arquivo final”, “Visibilidade”, “Formato”, opções “Público/Não listado/Privado” etc.).

### Base já existente (fases anteriores)

- `lang="pt-BR"` no `index.html`.
- Skip link “Pular para o conteúdo”.
- Um único `<h1>` por página, via `PageHeader` ou cabeçalho próprio.
- Foco visível global em `:focus-visible`.
- `prefers-reduced-motion` desliga animações e transições.
- Diálogos de confirmação em Radix (foco preso, Esc, retorno de foco).
- Modais próprios com `role="dialog"`, `aria-modal`, `aria-labelledby`, foco inicial e retorno de foco.
- Toasts anunciados por `aria-live` (Radix Toast).

## Checklist manual

Execute antes de publicar mudanças de UI:

### Teclado

- [ ] Tab percorre todos os controles na ordem visual.
- [ ] Nenhum controle fica inacessível por teclado.
- [ ] O foco é sempre visível (anel laranja).
- [ ] `Escape` fecha menus, modais e diálogos.
- [ ] O foco volta ao gatilho ao fechar um diálogo.

### Leitor de tela

- [ ] O título da aba reflete a rota (`Página · DarkStream AI`).
- [ ] Botões só de ícone são anunciados pelo nome.
- [ ] Campos de formulário são anunciados com o rótulo correto.
- [ ] Mensagens de erro e carregamento são anunciadas (`role="status"`/`aria-live`).
- [ ] Backdrops decorativos não aparecem na navegação.

### Visão e movimento

- [ ] Zoom de 200% mantém o conteúdo utilizável.
- [ ] Textos principais têm contraste AA; leitura longa tem AAA.
- [ ] Com “reduzir movimento” ativo, animações ficam praticamente instantâneas.
- [ ] Informação nunca depende só de cor (há texto ou ícone junto).

### Mobile (390 px)

- [ ] Alvos de toque têm pelo menos 44×44 px.
- [ ] O menu abre, fecha e não prende o foco.
- [ ] Não há rolagem horizontal (`scrollWidth = 390`).
- [ ] Modais cabem na tela e continuam roláveis.

## Como reproduzir

```bash
npm ci
npm run build
npm run preview        # serve o dist localmente
npm test               # inclui o teste de contraste do design system
npm run lint
```

Lighthouse: abra a tela de login no Chrome e rode a auditoria de acessibilidade (DevTools → Lighthouse). Para as telas internas, é necessário autenticar com a conta do dono.

Scanner heurístico usado na Fase 6: varredura de `src/**/*.tsx` procurando:

- `<button>` sem `type`;
- botão só de ícone sem `aria-label`/`aria-labelledby`/`title`;
- `<input|select|textarea>` sem `id` + `label htmlFor` e sem `aria-label`;
- `<img>` sem `alt`;
- `<a target="_blank">` sem `rel`;
- `<div|span onClick>` sem `role`/`tabIndex` (overlays são exceção quando `aria-hidden`).

## Limitações conhecidas

- **Lighthouse autenticado não executado:** o navegador de auditoria não tem sessão do dono. A auditoria interna é estática (scanner) + testes de contraste + inspeção manual.
- **Scanner é heurístico:** não substitui leitor de tela real (NVDA/VoiceOver) nem testes com usuários.
- **Modais próprios:** têm foco inicial, `Escape` e retorno de foco, mas não implementam ciclo completo de foco preso como o Radix. Ao criar novos diálogos, prefira `ConfirmDialog`/Radix.
- **Cores legadas:** algumas telas grandes ainda usam classes cruas; isso não afeta os testes de contraste dos tokens, mas pode gerar variações locais de tom.

## Pendências recomendadas

1. Rodar Lighthouse autenticado nas telas Dashboard, Projetos, Agendador e Configurações com a conta do dono.
2. Testar o fluxo completo (criar projeto → gerar vídeo → agendar) com NVDA ou VoiceOver.
3. Migrar os diálogos restantes feitos à mão para Radix Dialog, eliminando a dívida de foco preso.
