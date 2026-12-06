# Agentes locais (OpenCode / Hermes)

O DarkStream pode delegar a renderizacao para um agente de IA que roda no seu
PC. A plataforma continua dona do projeto, do roteiro e da publicacao; o agente
so recebe o material, gera o MP4 e devolve. **OpenCode e o tipo padrao**; Hermes
e qualquer outro agente usam o mesmo contrato.

`@
Configuracoes > Agentes locais
   |  cria chave dsk_...  +  enfileira roteiro
   v
agent-gateway (Supabase Edge Function)   <-- worker no PC (agent-worker.js)
   |  fila com claim atomico + lease         |
   |                                         +-- OpenCode / Hermes / comando proprio
   |  bucket privado agent-renders  <--------+   gera output/video.mp4
   v
workflow agent-publish -> YouTube -> apaga o MP4 do bucket
`@

## 1. Preparar o banco

No **SQL Editor** do Supabase, rode `supabase/agent_gateway.sql`.
Ele cria:

- `agent_api_keys` - chaves (so o hash SHA-256 fica no banco);
- `agent_jobs` - fila com status, lease_until, preferred_kind e progresso;
- `agent_job_events` - log de cada job;
- bucket privado `agent-renders`.

E idempotente. O deploy.yml tambem tenta aplicar esse arquivo em todo deploy
(quando o secret SUPABASE_DB_URL existe).

## 2. Criar a chave no painel

**Configuracoes > Agentes locais (OpenCode / Hermes)**

1. De um nome (ex.: PC da sala) e escolha o tipo - **OpenCode** ja vem selecionado.
2. Clique em **Gerar chave** e copie o valor `dsk_...` na hora: ele nao aparece de novo.
3. A chave vale so para os seus jobs. Revogar derruba o agente no proximo heartbeat.

## 3. Rodar o worker no PC

Requisitos: Node 18+ e o agente instalado (OpenCode, Hermes, etc.).

```powershell
$env:DSK_GATEWAY = "https://<projeto>.supabase.co/functions/v1/agent-gateway"
$env:DSK_KEY     = "dsk_..."
node scripts/agent-worker.js
```

O worker:

1. faz `agent_claim` (reserva o job mais antigo por DSK_LEASE_SECONDS, padrao 30 min);
2. escreve `.agent-jobs/<job_id>/` com job.json, script.json e agent-task.md;
3. gera o MP4 (veja abaixo);
4. envia pelo URL assinado e chama `agent_complete`;
5. em erro, chama `agent_fail` (o job volta para a fila ate max_attempts).

### Gerar o MP4

**Modo automatico** - informe o comando que o seu agente usa. {job} e a pasta
do job e {out} o arquivo final:

```powershell
# OpenCode (exemplo: ajuste as flags ao seu CLI)
$env:DSK_RENDER_CMD = "opencode run --cwd `"{job}` `"Gere o video descrito em agent-task.md e salve em {out}`"

# Hermes (troque pelo comando real)
$env:DSK_RENDER_CMD = "hermes render --task `"{job}/agent-task.md` --output `"{out}`"
```

**Modo assistido** (sem DSK_RENDER_CMD) - o worker prepara a pasta e espera
`.agent-jobs/<job_id>/output/video.mp4` aparecer. Voce roda o agente
apontando para essa pasta e o worker envia sozinho quando o arquivo existir.

Variaveis opcionais: DSK_WORKDIR (padrao .agent-jobs), DSK_POLL_SECONDS (15),
DSK_LEASE_SECONDS (1800), DSK_ONCE=1 (processa um job e sai).

## 4. Publicacao no YouTube

O workflow `.github/workflows/agent-publish.yml` roda a cada 10
minutos (e por workflow_dispatch):

- pega jobs succeeded ainda nao publicados;
- baixa o MP4 do bucket, renova o token do canal do projeto (project_auth);
- publica com videoMetadata (ou titulo/descricao do roteiro), aplica thumbnail
  se o agente enviou result.thumbnail_path;
- grava youtubeUrl/PUBLISHED no projeto com merge de 3 vias;
- marca o job e **apaga o MP4 e a thumbnail do bucket**.

Falhas viram evento no job e sao repetidas ate 3 vezes.

## 5. Seguranca

- O banco nao tem policy para anon/authenticated: as tabelas so sao lidas pela
  Edge Function com service_role.
- A chave dsk_... identifica o agente; o banco guarda apenas sha256(chave).
- Toda acao do agente e limitada ao user_email da chave e ao agent_id.
- O bucket e privado; upload e download usam URLs assinadas de curta duracao.
- Job cancelado no painel nao e ressuscitado pelo heartbeat do agente.

## 6. Contrato rapido

Acoes do app (Bearer do Google): create_key, list_keys, revoke_key, enqueue_job,
list_jobs, job_detail, cancel_job, signed_download, status.

Acoes do agente (Bearer dsk_...): agent_whoami, agent_claim, agent_heartbeat,
agent_progress, agent_upload_url, agent_complete, agent_fail, agent_log.

Payload enviado no job: project, video, script, script_text e instructions.
O resultado esperado em agent_complete: result.video_path (obrigatorio, dentro
da pasta do usuario) e, opcionalmente, result.thumbnail_path, size_bytes,
duration_seconds.
