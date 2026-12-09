# Revisão de segurança — youtube-dark (DarkStream)

- **Data:** 2026-12-08
- **Repositório:** `0420180087-star/youtube-dark`
- **Método:** revisão estática de todo o código (sem executar o projeto, sem `npm install/build/test`, sem rodar scripts). Leitura de `src/`, `scripts/`, `supabase/`, `.github/workflows/`, `vite.config.ts`, `index.html`, `package.json`, `.env.example`, `.gitignore`.
- **Backup da versão original (intacto, fora do repositório):** `~/workspace/youtube-dark-backup-original-2026-12-08` — 214 arquivos, conferido com `diff -r` (idêntico antes das edições). Para voltar atrás: copie os arquivos do backup por cima de `~/workspace/youtube-dark` (nunca rode os scripts do backup sem revisar).
- **Destino das correções:** branch `main`, mensagem `fix(security): corrigir falhas encontradas na revisão`.

## Resumo

Foram encontradas **3 falhas críticas**, **7 altas**, **8 médias** e algumas baixas. Nenhuma chave real estava escrita no código (só chaves falsas de teste). O problema mais grave era de arquitetura: as tabelas com refresh tokens do YouTube e chaves de API estavam abertas para qualquer pessoa com a chave anon do Supabase — e essa chave é pública, pois vai no JavaScript do site. A segunda falha mais grave: a função que renova o token do YouTube aceitava qualquer pedido só com o e-mail da vítima, sem provar quem estava pedindo.

Todas as falhas corrigíveis sem redesenhar o app foram corrigidas nesta revisão. As que exigem mudança de arquitetura (login com Supabase Auth, criptografia real das chaves no banco) estão listadas como pendentes, com o que fazer.

> **Atenção — rotação de chaves (fazer mesmo com as correções):** as chaves Gemini e Pexels que estavam nos secrets `VITE_GEMINI_API_KEY` / `VITE_PEXELS_API_KEY` foram embutidas no JavaScript público do site em builds anteriores. Qualquer visitante podia extraí-las. **Revogue e gere novas chaves no Google AI Studio e na Pexels**, cadastre-as em Configurações no app e **não** as coloque de novo nos secrets `VITE_*`. Veja "O que a dona precisa fazer" no fim.

---

## Falhas encontradas e correções aplicadas

### CRÍTICA 1 — RLS permissivo em `project_auth` e `user_settings`: tokens e chaves de todos os usuários abertos com a chave anon
- **Severidade:** Crítica
- **Arquivos:** `supabase/migrations/005_fix_automation_pipeline.sql` (policies `app managed rows`, `using (true)`), `supabase/automation_reliability.sql` (grants `select, insert, update, delete ... to anon`), `supabase/bootstrap.sql` (comentário admitia a dívida)
- **Evidência:** a migration 005 criou `create policy "project_auth: app managed rows" ... using (true) with check (true)` e o mesmo para `user_settings`. A chave anon do Supabase é pública (vai no bundle em `VITE_SUPABASE_ANON_KEY`). Qualquer pessoa com ela podia, via PostgREST, ler `youtube_refresh_token` (postar no canal de outra pessoa), `gemini_api_keys`, `pexels_api_key` e `github_token` de todos os usuários, e ainda sobrescrevê-los. As migrations 001/002/004 tinham policies corretas por e-mail; a 005 as derrubou.
- **Correção aplicada:** removidas as policies permissivas de `project_auth` e `user_settings` na migration 005 e no `automation_reliability.sql`; adicionado `REVOKE ALL ... FROM anon, authenticated` e `GRANT ALL ... TO service_role`. O navegador não lê essas tabelas diretamente (confirmado por busca: só `scripts/` com service_role e as Edge Functions as acessam). Criada a migration **`supabase/migrations/007_security_fixes.sql`** com a mesma correção de forma idempotente — é ela que o deploy vai aplicar, pois migrations já aplicadas (002/003/005) não rodam de novo.
- **Pendente:** aplicar no banco (o próximo deploy com `supabase db push` aplica a 007; ou rodar a 007 no SQL Editor). Até lá, o banco de produção continua com a falha.

### CRÍTICA 2 — `refresh-token` sem autenticação: qualquer pessoa renovava o token do YouTube de outra pessoa
- **Severidade:** Crítica
- **Arquivo:** `supabase/functions/refresh-token/index.ts` (leitura do body e busca do `refresh_token` sem nenhuma prova de identidade)
- **Evidência:** a função recebia só `project_id` + `user_email` e devolvia um `access_token` novo com escopo `youtube.upload`. Bastava saber o e-mail da vítima (que está em `user_profiles`, também legível com a chave anon) para postar vídeos no canal dela.
- **Correção aplicada:** a função agora exige `google_token` — um access_token do Google válido, cuja conta tem que ser o próprio `user_email` (verificado via `tokeninfo` + `userinfo`, com checagem de audiência, ver falha Alta 4). Sem ele, retorna 401 `needsLogin`. No frontend, `src/services/youtubeAuthService.ts` passou a enviar o token do login guardado, e `src/context/AuthContext.tsx` tenta renová-lo em silêncio (GIS) antes de pedir o refresh na inicialização.
- **Mudança de comportamento (testar após o deploy):** se o login do Google não puder ser renovado em silêncio, o refresh falha e o app cai no fluxo que já existia (token em cache ou aviso "reconectar o YouTube"). Quem usa o app precisa estar logado no Google no navegador.

### CRÍTICA 3 — Chaves Gemini/Pexels embutidas no JavaScript público do site
- **Severidade:** Crítica
- **Arquivos:** `.github/workflows/deploy.yml` (`VITE_GEMINI_API_KEY` / `VITE_PEXELS_API_KEY` no `env` do build), `.env.example`
- **Evidência:** variáveis `VITE_*` são substituídas no bundle no build. O site é público no GitHub Pages — qualquer visitante abria o JS e copiava as chaves, com cota e custo por conta da dona.
- **Correção aplicada:** removidas as duas variáveis do build no `deploy.yml` (com comentário explicando) e atualizado o `.env.example` avisando para não configurá-las. As chaves continuam funcionando pelo caminho suportado: Configurações no app → `user_settings` (via Edge Function `user-data`, só o servidor lê). Os secrets do runner (`GEMINI_API_KEY` / `PEXELS_API_KEY` sem `VITE_`, usados só no GitHub Actions) foram mantidos — eles não vão para o navegador.
- **Mudança de comportamento:** quem usava o app só com a chave do build, sem salvar chaves em Configurações, vai ver "Nenhuma chave API encontrada" até salvar as chaves no app. Isso é intencional.
- **Pendente (manual):** revogar e gerar novas chaves no Google AI Studio e na Pexels; remover `VITE_GEMINI_API_KEY` e `VITE_PEXELS_API_KEY` dos secrets do GitHub.

### ALTA 1 — `exchange-code` aceitava vincular o canal de um atacante ao projeto da vítima
- **Severidade:** Alta
- **Arquivo:** `supabase/functions/exchange-code/index.ts`
- **Evidência:** a função trocava o `code` e gravava o `refresh_token` no `project_id`/`user_email` informados no body, sem conferir se o código era daquela pessoa. Um atacante com o próprio código OAuth podia informar o projeto da vítima e sequestrar a conexão do canal dela.
- **Correção aplicada:** após a troca, a função chama `userinfo` com o `access_token` novo e só grava se o e-mail for igual ao `user_email` informado (403 caso contrário). Também passou a validar o `redirect_uri`: tem que ser `<ALLOWED_ORIGIN>/oauth/callback` (ou localhost em dev). Resposta do token agora tem `Cache-Control: no-store`.

### ALTA 2 — CORS `*` por padrão em todas as Edge Functions
- **Severidade:** Alta
- **Arquivos:** `supabase/functions/exchange-code/index.ts`, `refresh-token/index.ts`, `get-youtube-config/index.ts`, `user-data/index.ts`, `agent-gateway/index.ts` (`getCorsHeaders`)
- **Evidência:** quando `ALLOWED_ORIGIN` não estava configurado, a função devolvia `Access-Control-Allow-Origin: *`. Qualquer site malicioso podia chamar as funções do navegador da vítima com a chave anon.
- **Correção aplicada:** sem `ALLOWED_ORIGIN` configurado (ou com `*`), a função agora responde `null` em vez de `*`. O deploy já define `ALLOWED_ORIGIN` com a origem do GitHub Pages, então a produção não muda.

### ALTA 3 — Chave Gemini na URL (`?key=`) no runner e no painel de testes
- **Severidade:** Alta
- **Arquivos:** `scripts/automation-runner.js:914,1054`, `src/components/AutomationTestPanel.tsx:155`
- **Evidência:** a chave ia na query string da chamada ao Google. URLs com chave ficam em logs do GitHub Actions, proxies, histórico e `Referer`.
- **Correção aplicada:** chave agora vai no cabeçalho `x-goog-api-key` nos três lugares.

### ALTA 4 — `verifyGoogleToken` aceitava token de qualquer app Google
- **Severidade:** Alta
- **Arquivos:** `supabase/functions/user-data/index.ts`, `supabase/functions/agent-gateway/index.ts`, `scripts/automation-runner.js` (`consumeKeyDrops`)
- **Evidência:** a validação usava só o `userinfo`, que aceita qualquer access token Google com escopo de perfil — inclusive um emitido para outro OAuth client. Um token de outro app servia para se passar pelo usuário no `user-data` (ler/gravar chaves) e no `agent-gateway` (criar chaves de agente, enfileirar jobs).
- **Correção aplicada:** antes do `userinfo`, a função consulta o `tokeninfo` e confere `aud === GOOGLE_CLIENT_ID` (quando configurado). O runner faz a mesma checagem no pacote de chaves.

### ALTA 5 — SSRF em `downloadFile`: o runner baixava qualquer URL
- **Severidade:** Alta
- **Arquivo:** `scripts/videoRenderer.js` (`downloadFile`)
- **Evidência:** `visual.url` e `musicUrl` vêm de dados do projeto/IA e eram buscados sem nenhuma validação — incluindo `http://`, hosts internos (`169.254.169.254`, `localhost`, rede privada) e arquivos sem limite de tamanho.
- **Correção aplicada:** só HTTPS; allowlist de hosts (`images.pexels.com`, `videos.pexels.com`, `images.unsplash.com`, `cdn.pixabay.com`, `storage.googleapis.com`, `generativelanguage.googleapis.com`, `*.googleusercontent.com`, `*.gstatic.com`, `*.pexels.com`); bloqueio de localhost/IP privado/metadata; `data:` só para mime de imagem/vídeo/áudio; limite de 300 MB (checado no `Content-Length` e no stream).
- **Mudança de comportamento:** visual com URL fora da allowlist falha com erro claro em vez de baixar. Se algum provedor legítimo novo for usado, ele precisa entrar na lista.

### ALTA 6 — `agent-publish` publicava (e apagava) vídeo de outro usuário sem validar o caminho
- **Severidade:** Alta
- **Arquivo:** `scripts/agent-publish.js` (`downloadToFile`, `resolveThumbnailBase64`, `publishOne`, `storage.remove`)
- **Evidência:** `job.result.video_path` e `thumbnail_path` (gravados pelo agente local) iam direto para download do bucket e, no fim, para `storage.remove`. Um agente comprometido podia apontar para o vídeo de outro usuário e publicá-lo no canal da vítima — e apagar o arquivo original.
- **Correção aplicada:** `assertOwnedBucketPath` — o caminho tem que começar com `<email-do-dono>/` e não conter `..` nem `\`, validado antes de baixar e antes de apagar. `publishOne` também recusa job cujo `user_email` não seja o dono do projeto. A thumbnail por URL http(s) passou pela mesma allowlist de hosts do `videoRenderer`, com teto de 20 MB.

### ALTA 7 — `enqueue_job` não verificava se o projeto era de quem enfileirava
- **Severidade:** Alta
- **Arquivo:** `supabase/functions/agent-gateway/index.ts` (`enqueue_job`)
- **Evidência:** qualquer usuário autenticado podia enfileirar um job com o `project_id` de outra pessoa; o `agent-publish` publicaria o vídeo dele no canal da vítima.
- **Correção aplicada:** `enqueue_job` agora consulta `projects` e recusa (403) se o projeto não existir ou não pertencer ao e-mail do token. O `agent-publish` ganhou a mesma checagem como segunda barreira.
- **Mudança de comportamento:** projetos que só existem no navegador (nunca sincronizados com o Supabase) não conseguem mais enfileirar jobs de agente. Normalmente os projetos são sincronizados ao salvar; testar após o deploy.

### MÉDIA 1 — Token do Google na query string no `tokeninfo`
- **Severidade:** Média
- **Arquivo:** `src/services/youtubeAuthService.ts` (`isAccessTokenValid`)
- **Evidência:** `fetch(.../tokeninfo?access_token=${token})` — o token ia na URL (logs, histórico, Referer).
- **Correção aplicada:** token agora vai no cabeçalho `Authorization: Bearer`.

### MÉDIA 2 — `signed_download` do `agent-gateway` não validava o caminho do vídeo
- **Severidade:** Média
- **Arquivo:** `supabase/functions/agent-gateway/index.ts` (`signed_download`)
- **Evidência:** o `video_path` vinha do `result` gravado pelo agente e gerava URL assinada sem checar o prefixo — um agente comprometido podia fazer o dono baixar o vídeo de outro usuário.
- **Correção aplicada:** o caminho tem que começar com `<email>/` e não conter `..` (o `agent_complete` já validava na gravação; aqui é a segunda barreira).

### MÉDIA 3 — Funções `SECURITY DEFINER` sem `search_path` fixo
- **Severidade:** Média
- **Arquivos:** `supabase/migrations/002_fix_rls_policies.sql` (`set_session_email`), `supabase/migrations/003_autopilot_lock.sql` e `005_fix_automation_pipeline.sql` (`acquire/release_autopilot_lock`)
- **Evidência:** funções `SECURITY DEFINER` sem `set search_path = public` podem ser sequestradas se alguém criar objetos com o mesmo nome em outro schema do `search_path`.
- **Correção aplicada:** `set search_path = public` nas três migrations e na migration 007 (que é a que o banco vai aplicar de fato).

### MÉDIA 4 — `.gitignore` não ignorava `.env`
- **Severidade:** Média
- **Arquivo:** `.gitignore`
- **Evidência:** só `*.local` era ignorado; um `.env` com chaves reais poderia ser commitado por acidente.
- **Correção aplicada:** adicionados `.env`, `.env.*` (mantendo `!.env.example`), `*.pem`, `*.key`.

### MÉDIA 5 — `auto-post.yml` sem bloco de permissões (token com escrita por padrão)
- **Severidade:** Média
- **Arquivo:** `.github/workflows/auto-post.yml`
- **Correção aplicada:** adicionado `permissions: contents: read`. O `deploy.yml` já tinha permissões restritas e o `agent-publish.yml` já tinha `contents: read`.

### MÉDIA 6 — CSS injection via `dangerouslySetInnerHTML` no gráfico
- **Severidade:** Média
- **Arquivo:** `src/components/ui/chart.tsx` (`ChartStyle`)
- **Evidência:** cores e chaves da `config` eram interpoladas direto num bloco `<style>`. Um valor como `red; } </style><script>...` quebraria o bloco e injetaria HTML.
- **Correção aplicada:** validação com regex — só cores CSS seguras (`#hex`, `rgb()/hsl()`, nome, `var(--...)`, `transparent`) e chaves/id alfanuméricos; o resto é descartado.

### MÉDIA 7 — Open redirect no restore do SPA
- **Severidade:** Média (baixo impacto prático, pois o valor vem do `sessionStorage` da mesma origem)
- **Arquivo:** `index.html`
- **Evidência:** o valor de `spa_redirect` ia direto para `history.replaceState` sem validação de origem.
- **Correção aplicada:** só restaura se a URL tiver a mesma origem do app; destino inválido é ignorado. Adicionado `<meta name="referrer" content="strict-origin-when-cross-origin">`.

### MÉDIA 8 — `user-data` aceitava gravar qualquer coisa como chave
- **Severidade:** Média
- **Arquivo:** `supabase/functions/user-data/index.ts` (`save_settings`)
- **Evidência:** `gemini_api_keys` era gravado sem validar tipo/tamanho/quantidade.
- **Correção aplicada:** máximo de 20 chaves, cada uma com 20–200 caracteres; Pexels com no máximo 200 caracteres. Respostas da função agora têm `Cache-Control: no-store` (as chaves voltavam no `get_settings` e podiam ficar em cache).

### BAIXA 1 — `agent-worker` usava `job.id` sem validar em caminhos e no shell
- **Severidade:** Baixa
- **Arquivo:** `scripts/agent-worker.js` (`processJob`, `runCommand` com `shell: true`)
- **Evidência:** o `job.id` (vindo do servidor) montava pastas no disco e ia para o comando de render. Um id com `../` escaparia da pasta de jobs. O `shell: true` é intencional (o operador configura o comando), então o risco é só o id.
- **Correção aplicada:** `processJob` recusa qualquer `job.id` que não seja UUID.

### BAIXA 2 — Texto enganoso em Configurações sobre a "criptografia" local
- **Severidade:** Baixa (o código já era honesto; a tela não)
- **Arquivos:** `src/pages/Settings.tsx`, `src/services/securityService.ts`
- **Evidência:** a tela dizia "As chaves são criptografadas com AES-GCM antes de serem salvas", mas a chave-mestra fica no mesmo `localStorage` — qualquer XSS/extensão lê chave e texto cifrado juntos. É ofuscação, não segurança (o próprio `securityService.ts` já diz isso no cabeçalho).
- **Correção aplicada:** texto da tela agora explica a limitação e que a proteção real é a cópia na nuvem.

---

## Verificado e considerado OK (não é falha)

- **Nenhuma chave real no código:** busca por padrões `AIza...`, `sk-...`, `ghp_...`, JWT e `dsk_...` não achou segredos reais — só chaves falsas de teste em `src/services/geminiCore.rotation.test.ts` (`AIzaKEY_AAA...`, placeholder).
- **OAuth com `state`:** `AuthContext.triggerYoutubeOAuth` gera `crypto.randomUUID()` e `OAuthCallback` confere o `state` do `sessionStorage` (proteção CSRF). O `code` é removido da URL com `replaceState` logo no início.
- **Chave de agente `dsk_...`:** só o hash SHA-256 vai para o banco; a chave completa aparece uma única vez na criação; revogação é respeitada no `claim`; o `agent_complete` já validava o prefixo da pasta do usuário.
- **Bucket `agent-renders`:** privado, sem policy para anon; acesso só por URL assinada.
- **SVG de fallback:** `src/services/visualSceneService.ts` usa paleta interna e remove `<>&` do texto antes de montar o SVG.
- **Logout não revoga o refresh token:** correto e intencional (comentário em `AuthContext.disconnectYoutube`) — revogar derrubaria a automação.
- **`deploy.yml`:** permissões restritas, `actions/checkout@v4` e `setup-node@v4` pinados por major; sem `pull_request_target`.
- **`.env.example`:** só placeholders vazios, sem valores reais.

---

## Pendente — não corrigido aqui (exige mudança de arquitetura ou ação manual)

### PENDENTE 1 (Crítico, arquitetural) — `projects`, `user_profiles` e `autopilot_logs` continuam com RLS permissivo
- **Arquivos:** `supabase/bootstrap.sql`, `supabase/migrations/005_fix_automation_pipeline.sql`
- **Por quê não corrigi:** o app não usa Supabase Auth (`auth.uid()` é sempre NULL) e o PostgREST não enxerga o e-mail guardado por `set_session_email` entre requisições (PgBouncer, transação por request). Sem autenticação do Supabase, não há como o banco filtrar por usuário — qualquer pessoa com a chave anon pode ler/alterar/apagar projetos de qualquer usuário (roteiros, vídeos, metadados) e perfis. O isolamento hoje depende só do `.eq('user_email', ...)` no código do frontend, que um atacante ignora chamando a API direto.
- **O que fazer:** migrar o login para Supabase Auth (ou mover todas as leituras/escritas de `projects` para Edge Functions com service_role, como já foi feito para `project_auth`/`user_settings`). É o maior trabalho de segurança restante do projeto.

### PENDENTE 2 (Alto) — Chaves e tokens guardados em texto claro no banco
- **Arquivos:** tabelas `user_settings` (`gemini_api_keys`, `pexels_api_key`, `github_token`) e `project_auth` (`youtube_refresh_token`, `youtube_access_token`)
- **Por quê:** quem tiver acesso ao banco (ou à service key) lê tudo. A criptografia do navegador não ajuda aqui — a chave nunca sai do navegador.
- **O que fazer:** criptografar as chaves em repouso com uma chave guardada no Supabase Vault / Edge Function secrets (ex.: `pgcrypto` com chave do Vault), ou usar o Secret Manager do provedor. Não dá para fazer só com mudança de código do app.

### PENDENTE 3 (Alto) — "Criptografia" local é só ofuscação; tokens no `localStorage`
- **Arquivos:** `src/services/securityService.ts`, `src/context/AuthContext.tsx` (access token persistido), `src/pages/Settings.tsx`
- **Por quê não corrigi de verdade:** sem backend com sessão (cookie `httpOnly`), não há lugar seguro para guardar tokens no navegador. Tirar a persistência quebraria o login a cada recarga.
- **O que fazer (quando houver backend com sessão):** guardar access tokens só em memória e refresh tokens só no servidor. Por enquanto: não usar o app em máquina compartilhada e manter o navegador/extensões confiáveis.

### PENDENTE 4 (Médio) — Pacote de chaves (`keyDrop`) pode ser aceito sem prova válida no primeiro cadastro
- **Arquivo:** `scripts/automation-runner.js` (`consumeKeyDrops`)
- **Por quê:** se o token do login expirou antes do cron rodar, o runner aceita o pacote quando a conta ainda não tem chaves E é dona de algum projeto. Como a chave pública RSA é pública (fica em `automation_heartbeat`, legível com a chave anon), qualquer pessoa pode cifrar um pacote para a vítima — e doar as próprias chaves Gemini para a conta dela.
- **O que fazer:** remover o fallback e exigir sempre o token válido (o usuário teria que salvar de novo se a sessão expirasse), ou assinar o pacote com uma chave que só o navegador tem.

### PENDENTE 5 (Médio) — Token do GitHub do vigia guardado em texto claro
- **Arquivo:** `supabase/functions/user-data/index.ts` (`save_github_dispatch`, `dispatch_now`), `supabase/dispatch_cron.sql`
- **Por quê:** o PAT fica em `user_settings.github_token`. Se vazar, dá acesso ao repositório conforme o escopo do token.
- **O que fazer:** usar um token fino (fine-grained PAT) só com `Actions: write` no repositório `0420180087-star/youtube-dark`, com validade curta, e rotacioná-lo periodicamente. Ver PENDENTE 2 para criptografia em repouso.

### PENDENTE 6 (Médio) — Sem rate limiting nas Edge Functions
- **Arquivos:** todas em `supabase/functions/*/index.ts`
- **O que fazer:** ativar rate limiting no Supabase / API gateway, ou limitar por IP/e-mail nas funções. Hoje um atacante pode martelar `refresh-token` e `exchange-code` sem limite (a autenticação nova barra o abuso, mas não o volume).

### PENDENTE 7 (Médio) — Sem CSP / headers de segurança (GitHub Pages não permite)
- **Arquivos:** `index.html`, `vite.config.ts`
- **Por quê não corrigi:** o GitHub Pages não deixa configurar headers. Um CSP via `<meta>` quebraria o Google Identity Services e o Supabase se fosse restritivo demais.
- **O que fazer:** quando sair do GitHub Pages, configurar `Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options` e `Strict-Transport-Security` no servidor/CDN.

### PENDENTE 8 (Baixo) — Dependências desatualizadas / sem manutenção
- **Arquivo:** `package.json`
- **Detalhes:** `vite 5.4.19` (a linha 5 já teve falhas de segurança corrigidas em versões posteriores), `fluent-ffmpeg 2.1.3` (sem manutenção), `form-data 4.0.5`, `ws 8.20.1`, `axios 1.14.0`, `react 18.3.1`. Não rodei `npm audit` (a tarefa proíbe executar comandos do projeto).
- **O que fazer:** rodar `npm audit` e `npm outdated` num ambiente separado, atualizar o que for seguro e testar o build.

### PENDENTE 9 (Baixo) — `youtube-dark-modified.zip` commitado no repositório
- **Arquivo:** `youtube-dark-modified.zip` (377 KB, snapshot de abril/2026)
- **Detalhes:** o conteúdo listado não tem `.env` nem segredos, mas é um snapshot antigo do código dentro do repo — aumenta a superfície e confunde qual é a versão atual.
- **O que fazer:** `git rm youtube-dark-modified.zip` e commit. (O push por snapshot não apaga arquivos, por isso não foi removido aqui.)

### PENDENTE 10 (Baixo) — `npm install` em vez de `npm ci` nos workflows
- **Arquivos:** `.github/workflows/deploy.yml`, `auto-post.yml`, `agent-publish.yml`
- **Por quê não mudei:** o `npm install` tolera divergência entre `package.json` e lockfile; trocar para `npm ci` pode quebrar o deploy se o lockfile estiver dessincronizado. Vale sincronizar o lockfile e trocar depois, com teste.

---

## O que a dona precisa fazer (manual, após o push)

1. **Aplicar no banco:** o próximo deploy (push na `main`) roda `supabase db push` e aplica a migration **007** + republica as Edge Functions com as correções. Confirme no Supabase que a migration 007 aparece como aplicada e que as funções `exchange-code`, `refresh-token`, `user-data` e `agent-gateway` foram republicadas. Se o deploy não aplicar a 007, rode o arquivo `supabase/migrations/007_security_fixes.sql` no SQL Editor.
2. **Rotacionar as chaves Gemini e Pexels** (ver aviso no topo): gere novas no Google AI Studio e na Pexels, cadastre em Configurações no app e apague `VITE_GEMINI_API_KEY` e `VITE_PEXELS_API_KEY` dos secrets do GitHub. O runner usa `GEMINI_API_KEY` / `PEXELS_API_KEY` (sem `VITE_`) — esses continuam valendo, mas se o valor for o mesmo das chaves antigas, troque-os também.
3. **YouTube (opcional, mas recomendado):** como o `refresh-token` era aberto, se quiser segurança total, remova o acesso do app na conta Google (https://myaccount.google.com/permissions) e conecte o canal de novo — isso gera um `refresh_token` novo e invalida o antigo.
4. **Testar depois do deploy:** login, conexão do YouTube, renovação de token ao recarregar a página, salvar chaves em Configurações, enfileirar um job de agente (se usar) e um ciclo do Auto Post. Os pontos de atenção são: refresh exigindo login válido (falha 2) e jobs de agente exigindo projeto sincronizado (falha Alta 7).
5. **Verificar `ALLOWED_ORIGIN`:** no Supabase, o secret tem que ser `https://0420180087-star.github.io` (o deploy já define isso por padrão).
6. **Rodar `npm audit`** e atualizar dependências (Pendente 8).
7. **Remover o zip** do repo (Pendente 9) e planejar os Pendentes 1–3 (Supabase Auth, criptografia em repouso, fim do token em `localStorage`).

---

## Arquivos alterados (23 + este relatório + migration 007)

| Arquivo | O que mudou |
|---|---|
| `supabase/migrations/005_fix_automation_pipeline.sql` | RLS de `project_auth`/`user_settings`: sem policy + revoke; `search_path` nos locks |
| `supabase/migrations/007_security_fixes.sql` | **Novo.** Correção de RLS + `search_path` para o banco de produção aplicar no deploy |
| `supabase/migrations/002_fix_rls_policies.sql` | `search_path` em `set_session_email` |
| `supabase/migrations/003_autopilot_lock.sql` | `search_path` nos locks |
| `supabase/automation_reliability.sql` | Revogado acesso anon a `project_auth`/`user_settings` |
| `supabase/functions/refresh-token/index.ts` | Exige `google_token` com `aud` válido; CORS sem `*`; `no-store` |
| `supabase/functions/exchange-code/index.ts` | Verifica e-mail do token; valida `redirect_uri`; CORS sem `*`; `no-store` |
| `supabase/functions/user-data/index.ts` | `verifyGoogleToken` com `aud`; CORS sem `*`; `no-store`; validação em `save_settings` |
| `supabase/functions/agent-gateway/index.ts` | `verifyGoogleToken` com `aud`; CORS sem `*`; `no-store`; `signed_download` valida path; `enqueue_job` verifica dono do projeto |
| `supabase/functions/get-youtube-config/index.ts` | CORS sem `*` |
| `src/services/youtubeAuthService.ts` | Envia `google_token` no refresh; `tokeninfo` por header, não query |
| `src/context/AuthContext.tsx` | Renovação silenciosa do login antes do refresh no boot |
| `src/components/AutomationTestPanel.tsx` | Chave Gemini por header, não na URL |
| `src/components/ui/chart.tsx` | Sanitiza cores/chaves/id no `<style>` |
| `src/pages/Settings.tsx` | Texto honesto sobre a "criptografia" local |
| `index.html` | Restore do SPA só mesma origem; meta `referrer` |
| `scripts/automation-runner.js` | Chave Gemini por header (2 lugares); `aud` no pacote de chaves |
| `scripts/videoRenderer.js` | Allowlist SSRF + HTTPS + teto de 300 MB em `downloadFile` |
| `scripts/agent-publish.js` | Valida dono do vídeo/thumbnail; allowlist na thumbnail por URL |
| `scripts/agent-worker.js` | `job.id` tem que ser UUID |
| `.github/workflows/deploy.yml` | Build sem `VITE_GEMINI_API_KEY` / `VITE_PEXELS_API_KEY` |
| `.github/workflows/auto-post.yml` | `permissions: contents: read` |
| `.gitignore` | Ignora `.env`, `.env.*`, `*.pem`, `*.key` |
| `.env.example` | Aviso para não configurar as chaves `VITE_*` |
| `SECURITY-REVIEW.md` | Este relatório |

## Como voltar atrás

O backup original está em `~/workspace/youtube-dark-backup-original-2026-12-08` (fora do repositório, não vai para o GitHub). Para reverter um arquivo, copie a versão do backup por cima. Para reverter o banco, as policies antigas estão no histórico do git (migration 005 original) — mas **não** reverta a correção de RLS sem entender o risco (Crítica 1).

---

## Atualização 2026-12-09 — PENDENTE 1 resolvido (e PENDENTE 4)

> Rodada feita localmente a pedido da dona ("se voce conseguir fazer agora já
> faça"). **Ainda não está no ar**: entra no próximo deploy, que aplica a
> migration 008, publica a Edge Function `project-data` e só depois builda o
> frontend novo. Backup do estado anterior a esta rodada:
> `~/workspace/youtube-dark-backup-before-rls-2026-12-09` (fora do repo).

### O que mudou

- **Nova Edge Function `supabase/functions/project-data/index.ts`** — mesmo
  padrão da `user-data`: CORS restrito por `ALLOWED_ORIGIN` (sem `*`),
  `Cache-Control: no-store`, token do Google conferido via `tokeninfo`
  (audiência **tem** que ser `GOOGLE_CLIENT_ID` quando configurado) +
  `userinfo`; o e-mail verificado é a identidade e o `expected_email` do
  body só é aceito se for igual. `service_role` só no servidor. Ações em
  allowlist, limites de ids (200), logs (100) e tamanho (projeto até
  10 MiB de JSON — o frontend já remove os blobs pesados antes de salvar;
  corpo até 12 MiB). Erros em JSON, sem detalhe interno.
- **Frontend não acessa mais as tabelas direto.** Novo serviço
  `src/services/projectDataService.ts` (reusa a obtenção/renovação de token
  do `userDataService`, retornos `{ data, error }` como antes). Migrados:
  `ProjectContext` (leitura lite/full, upsert/sync, metas, lote por ids,
  apagar projeto+logs, lock acquire/release), `AuthContext`
  (`user_profiles`), `Scheduler` e `AutomationTestPanel` (logs/heartbeat/
  lock/vídeo), `AutomationHealth` (schema via ação `health`, sem probe de
  lock no navegador; se a função ainda não estiver publicada, o painel
  mostra aviso, não trava), `keyDropService` (pacote de chaves e leituras
  de heartbeat) e `geminiCore` (evento de cota). `set_session_email` não é
  mais chamada e foi removida do `supabaseClient.ts` (o cliente anon ficou
  só como sinal de "nuvem configurada" para a UI).
- **Migration `008_project_rls_lockdown.sql`** (idempotente): drop de todas
  as policies de `projects`, `user_profiles` e `autopilot_logs`,
  `REVOKE ALL ... FROM anon, authenticated`, `GRANT ALL ... TO
  service_role`, RLS continua ligado. Também revoga o execute público de
  `acquire_autopilot_lock` / `release_autopilot_lock` / `set_session_email`
  (lock agora só via Edge Function com dono conferido, ou runner com
  service_role).
- **`automation_heartbeat` e `automation_quota_events` também entraram no
  lockdown** (decisão desta rodada): o heartbeat expunha linhas
  `keys:<email>` com status por usuário e a cota expunha e-mail + chave
  mascarada de todo mundo para a chave anon. As leituras do painel e a
  escrita de cota do navegador passaram para a `project-data`; o runner já
  escrevia com service_role. A leitura da chave pública do runner continua
  funcionando, mas só para usuário logado.
- **`bootstrap.sql` e `automation_reliability.sql` atualizados** para não
  recriarem policies permissivas nem grants anon (o segundo roda depois do
  `db push` em todo deploy — sem isso ele desfaria a 008).
  `agent_gateway.sql` e `dispatch_cron.sql` foram conferidos e não reabrem
  nada. Migrations antigas não foram reescritas (histórico já aplicado).
- **`deploy.yml`** publica a `project-data` (antes do build do frontend,
  como as outras) com smoke test: sem credencial tem que responder 401.
- **PENDENTE 4 resolvido** em `scripts/automation-runner.js`: acabou o
  fallback que aceitava pacote de chaves sem token válido no "primeiro
  cadastro". Agora o pacote só é aplicado com token válido, audiência
  conferida e e-mail igual; sem `GOOGLE_CLIENT_ID` no runner, recusa com
  mensagem clara. Se o token expirar antes do cron rodar, o pacote é
  recusado (status em Configurações mostra o motivo) e a pessoa entra de
  novo e salva outra vez — o app já força token novo ao salvar.
- Teste de sync (`ProjectContext.sync.test.tsx`) atualizado para mockar o
  `projectDataService` no lugar do cliente Supabase, mantendo os cenários
  de merge. Não foi executado nesta rodada (verificação só estática).

### Riscos / janela do deploy

- A migration 008 roda **antes** do frontend novo no deploy: aba aberta com
  o bundle antigo para de sincronizar até recarregar (dados locais no
  IndexedDB não se perdem). Recarregue a página depois do deploy.
- A sincronização de projetos agora exige sessão de login do app válida
  (igual às chaves): se o token não renovar sozinho, listar/salvar/pull e o
  lock falham com aviso e o app segue local até "Entrar novamente e
  sincronizar".
- Se a `project-data` não estiver publicada ou a sessão expirar, o lock do
  autopilot no navegador **não** é obtido e o pipeline não roda (antes, em
  erro de RPC, ele seguia sem lock). É o comportamento seguro contra
  execução duplicada, mas confira no teste manual.
- Tetos novos: projeto > 10 MiB de JSON (sem blobs) ou mais de 500 projetos
  na conta passam a falhar/truncar na sincronização — bem acima do uso
  atual, registrado aqui para não ser surpresa.

### Testes manuais necessários após o deploy

1. Login e recarregar a página (sessão renova; projetos listam da nuvem).
2. Abrir um projeto, editar algo, esperar o sync e recarregar — mudança
   persiste. Criar projeto novo e apagar um projeto de teste (some da
   nuvem e os logs dele também).
3. Rodar o Auto Post no navegador (lock obtido e liberado no fim) e
   conferir o botão de destravar manual, se aparecer.
4. Scheduler: logs remotos aparecem. Painel de saúde: schema OK, cota e
   heartbeat OK. Painel de teste da automação: heartbeat, lock, logs e
   vídeo atual aparecem.
5. Salvar chaves em Configurações e confirmar que o runner aplica
   (status "ok"); depois, se possível, confirmar que um pacote salvo com
   sessão expirada é recusado com a mensagem de re-login.
6. Um ciclo completo do cron (auto-post) criando/publicando vídeo e
   gravando logs — o runner não mudou de caminho (service_role), mas é o
   teste que fecha a rodada.

### Continua pendente (não mexido nesta rodada)

- PENDENTE 2: criptografia em repouso de `user_settings`/`project_auth`.
- PENDENTE 3: tokens em `localStorage` (migrar para memória/IndexedDB com
  chave não extraível) e CSP/headers na hospedagem.
- Rate limiting nas Edge Functions (hoje só validação + tetos de tamanho).
- PENDENTE 8: dependências (`npm audit`/atualizações).
- PENDENTE 9: remover `youtube-dark-modified.zip` do repo.
- PENDENTE 10: `npm ci` nos workflows (sincronizar lockfile antes).
- Rotação das chaves Gemini/Pexels antigas: a dona decidiu não rotacionar
  em 2026-12-09, aceitando o risco residual registrado no topo deste
  relatório.
