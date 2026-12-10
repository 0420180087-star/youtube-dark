# DarkStream AI

Aplicativo privado de automação de vídeos para YouTube: cria projetos por tema, gera roteiro, narração, cenas e thumbnail com IA, renderiza o vídeo e publica (ou agenda) no canal conectado — inclusive com a página fechada, via GitHub Actions.

Cada projeto pode conectar o canal de **qualquer conta Google**; o acesso ao painel continua restrito à conta dona.

> **Acesso restrito ao dono.** O app inteiro fica atrás de login Google com verificação de e-mail no servidor (`OWNER_EMAIL`). Não há cadastro público.

---

## Status

Programa de modernização concluído em 7 fases:

| Fase | Entrega | Situação |
|---|---|---|
| 1 | Segurança, owner gate, CORS, cron e workflows | ✅ publicada |
| 2 | Design system dark-only, fontes self-hosted, contraste | ✅ publicada |
| 3 | Componentes compartilhados, toasts e confirmação acessível | ✅ publicada |
| 4 | Estrutura de páginas, título por rota e cabeçalhos padrão | ✅ publicada |
| 5 | Datas no fuso de São Paulo e telas padronizadas | ✅ publicada |
| 6 | Acessibilidade: botões, rótulos, nomes e overlays | ✅ publicada |
| 7 | Documentação (README, design system e QA de acessibilidade) | ✅ concluída |

Validação atual: **0 erros de lint**, **162 testes em 20 arquivos** e build de produção OK. Lighthouse da tela de login: **acessibilidade 1.0**, boas práticas 1.0 e SEO 1.0.

---

## Stack

- **React 18 + TypeScript + Vite 5**
- **Tailwind CSS 3** com tokens semânticos em HSL (tema escuro único)
- **Radix UI / shadcn** para diálogos, toasts e primitivas acessíveis
- **React Router 6** (SPA com `basename` para o GitHub Pages)
- **Supabase** (Postgres, Edge Functions e RLS) como backend
- **Google Gemini** para texto, áudio e imagens; **Pexels** para B-roll
- **GitHub Actions** como runner principal da automação
- **Vitest + Testing Library** para testes

Sem CDN de fontes, sem rastreadores e sem chamadas externas novas além das APIs já usadas (Google, Supabase, Gemini, Pexels, YouTube).

---

## Rodando localmente

Pré-requisito: **Node.js 22**.

```bash
npm ci
npm run dev
```

O Vite sobe em `http://localhost:8080`. Para simular o caminho de produção:

```bash
npm run build
npm run preview
```

> O `base` do Vite vem de `VITE_BASE_URL`. Em produção ele vale `/youtube-dark/`; localmente, sem a variável, cai em `/`.

### Scripts

| Script | O que faz |
|---|---|
| `npm run dev` | servidor de desenvolvimento |
| `npm run build` | build de produção em `dist/` |
| `npm run build:dev` | build em modo development |
| `npm run preview` | serve o `dist/` localmente |
| `npm run lint` | ESLint (0 erros; `no-explicit-any` é warning) |
| `npm test` | Vitest em modo run |
| `npm run test:watch` | Vitest em modo watch |

---

## Variáveis de ambiente

O modelo completo está em [`.env.example`](.env.example). As variáveis `VITE_*` são **embutidas no JavaScript público** — nunca coloque segredo nelas.

| Variável | Onde é usada | Observação |
|---|---|---|
| `VITE_BASE_URL` | build do frontend | `/youtube-dark/` em produção |
| `VITE_SUPABASE_URL` | frontend | URL do projeto Supabase |
| `VITE_SUPABASE_ANON_KEY` | frontend | chave anon (pública, protegida por RLS) |
| `VITE_GOOGLE_CLIENT_ID` | frontend + Edge Functions | Client ID OAuth (público) |
| `YOUTUBE_CLIENT_SECRET` | Edge Functions + Actions | **segredo** |
| `SUPABASE_SERVICE_KEY` | Edge Functions + Actions | **segredo** |
| `SUPABASE_ACCESS_TOKEN` | deploy | **segredo** |
| `ALLOWED_ORIGIN` | Edge Functions | `https://0420180087-star.github.io` |
| `OWNER_EMAIL` | Edge Functions | único e-mail autorizado |
| `SUPABASE_DB_URL` | deploy (opcional) | habilita SQLs de automação via `psql` |

As chaves Gemini e Pexels **não** ficam no bundle: são cadastradas em **Configurações** e gravadas em `user_settings`, lidas apenas pelo servidor.

---

## Deploy

- **Frontend:** GitHub Pages, publicado pelo workflow [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) a cada push na `main`.
- **Base path:** `VITE_BASE_URL=/youtube-dark/`.
- **SPA:** `public/404.html` faz o redirecionamento de rotas profundas de volta para o app.
- **Backend:** o mesmo workflow aplica migrations e publica as Edge Functions no Supabase (quando os secrets existem).
- **Automação:** [`.github/workflows/auto-post.yml`](.github/workflows/auto-post.yml) roda o pipeline com a página fechada; o `pg_cron` do Supabase acorda o workflow a cada 10 minutos.

Passo a passo completo de banco, Pages, secrets e OAuth: **[SETUP.md](SETUP.md)**.

---

## Estrutura

```text
src/
  components/      shell, cards, painéis e componentes compartilhados
  context/         AuthContext (login/YouTube) e ProjectContext (dados/autopilot)
  hooks/           hooks reutilizáveis (toast)
  lib/             strings pt-BR, datas (America/Sao_Paulo), títulos de página, contraste
  pages/           Dashboard, ProjectsList, ProjectHub, ProjectEditor, Scheduler, Settings…
  services/        Gemini, YouTube, automação, Supabase, segurança e agentes
  test/            setup do Vitest
supabase/          schema, migrations e Edge Functions
scripts/           runner headless da automação
docs/              design system e QA de acessibilidade
```

---

## Qualidade e acessibilidade

- **Lint:** `npm run lint` — 0 erros; `@typescript-eslint/no-explicit-any` fica como warning.
- **Testes:** `npm test` — lógica pura (datas, títulos, contraste, automação, agentes) e componentes de feedback.
- **Build:** `npm run build` — chunk principal separado de `vendor`, `supabase` e `toaster` (lazy).
- **Acessibilidade:** foco visível global, `prefers-reduced-motion`, skip link, um único `<h1>` por tela, diálogos Radix com foco preso, overlays marcados como decorativos.

Detalhes: [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md) e [docs/QA-ACESSIBILIDADE.md](docs/QA-ACESSIBILIDADE.md).

---

## Documentação

- [SETUP.md](SETUP.md) — banco, Pages, secrets e OAuth
- [AGENTES-LOCAIS.md](AGENTES-LOCAIS.md) — agentes locais (OpenCode/Hermes)
- [SECURITY-REVIEW.md](SECURITY-REVIEW.md) — revisão de segurança
- [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md) — tokens, tipografia e componentes
- [docs/QA-ACESSIBILIDADE.md](docs/QA-ACESSIBILIDADE.md) — auditoria e checklist manual

---

## Segurança

- Owner gate no servidor: todas as funções restritas recusam chamadas sem credencial (401) e aceitam apenas `OWNER_EMAIL`.
- Canais de qualquer conta Google: cada projeto pode conectar o canal de uma conta diferente; o painel e as funções continuam restritos ao dono.
- Chaves de API por usuário em `user_settings`, nunca no bundle público.
- `ALLOWED_ORIGIN` restrito ao domínio do GitHub Pages.
- SPA redirect do `404.html` só restaura destinos da mesma origem (sem open redirect).
- Segredos nunca são impressos em logs nem commitados.

Projeto privado, sem licença de redistribuição.
