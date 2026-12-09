# Agentes locais (OpenCode / Hermes)

O DarkStream pode delegar a renderizacao para um agente de IA que roda no seu
PC. A plataforma continua dona do projeto, do roteiro e da publicacao; o agente
so recebe o material, gera o arquivo da etapa e devolve. **OpenCode e o tipo
padrao**; Hermes e qualquer outro agente usam o mesmo contrato.

```
Configuracoes > Agentes locais
   |  cria chave dsk_...  +  enfileira roteiro
   v
agent-gateway (Supabase Edge Function)   <-- worker no PC (agent-worker.js)
   |  fila com claim atomico + lease         |
   |                                         +-- OpenCode / Hermes / comando proprio
   |  bucket privado agent-renders  <--------+   gera output/<etapa>
   v
workflow agent-publish -> YouTube -> apaga o arquivo do bucket
```

## 1. Preparar o banco

**Nao precisa rodar SQL na mao.** O schema dos agentes vive em
[`supabase/agent_gateway.sql`](supabase/agent_gateway.sql) e o deploy o aplica
automaticamente:

1. o workflow `deploy.yml` copia a fonte para
   `supabase/migrations/006_agent_gateway.sql`;
2. roda `supabase db push --include-all --remote --yes`, que aplica a 006 uma
   unica vez (o historico do Supabase impede reaplicacao);
3. de quebra, o passo `Apply agent gateway SQL` ainda tenta o `psql` com
   `SUPABASE_DB_URL` quando esse secret existe (idempotente).

Ele cria:

- `agent_api_keys` - chaves (so o hash SHA-256 fica no banco);
- `agent_jobs` - fila com status, lease_until, preferred_kind e progresso;
- `agent_job_events` - log de cada job;
- bucket privado `agent-renders`.

**Regra de manutencao:** para mudar o schema, edite
`supabase/agent_gateway.sql`. A `006_agent_gateway.sql` e regenerada no deploy,
entao editar a 006 direto nao adianta. Em um projeto novo, sem CI, rode o
`agent_gateway.sql` inteiro no SQL Editor do Supabase.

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
2. escreve `.agent-jobs/<job_id>/` com `job.json`, `script.json` e `agent-task.md`;
3. gera o arquivo da etapa (veja abaixo);
4. envia pelo URL assinado e chama `agent_complete`;
5. em erro, chama `agent_fail` (o job volta para a fila ate max_attempts).

### Etapas e arquivos de saida

| Etapa no painel | O agente deve gerar | Arquivo |
|---|---|---|
| Video completo (`full`) | voz + imagens + montagem | `output/video.mp4` |
| Somente montagem (`render`) | monta o MP4 com os assets existentes | `output/video.mp4` |
| Somente voz (`voice`) | apenas a narracao em audio | `output/voice.mp3` |
| Somente imagens (`images`) | as cenas do roteiro, em .zip | `output/images.zip` |

O `agent-task.md` sempre diz o caminho e o tipo exato esperado.

### Configuracoes e requisitos do projeto

O job carrega a aba do projeto, e o `agent-task.md` imprime tudo:

- descricao do projeto, tema do canal e contexto especifico do video;
- formato em resolucao real (Landscape 16:9 -> 1920x1080, Portrait 9:16 ->
  1080x1920, Square 1:1 -> 1080x1080);
- duracao alvo, idioma, tom, voz e velocidade da narracao;
- duracao maxima por midia e ritmo visual (min./max. imagens a cada 5s + estilo);
- mix de fontes visuais (Gemini x Pexels);
- roteiro completo (narracao, visuais e duracao estimada por cena).

### Gerar o arquivo

**Modo automatico** - o worker usa os agentes que estiverem instalados no PC
(OpenCode e/ou Hermes) **na ordem salva no painel**:

**Configuracoes > Agente local > Prioridade dos agentes**

1. O worker tenta o 1o da lista; se o processo falhar ou nao gerar o arquivo,
   cai para o proximo automaticamente (log: `Agente 1/2: OpenCode`).
2. A ordem e as chaves sao relidas a cada job — mudar no painel vale sem
   reiniciar o worker.
3. Chaves: **Hermes (API local)** guarda URL + chave do API server; **OpenCode
   (CLI local)** guarda a chave `oc_sk_...`. O worker injeta `HERMES_API_URL`/
   `HERMES_API_KEY` e `OPENCODE_API_KEY`/`OPENCODE_ZEN_API_KEY` no agente.
4. `DSK_RENDER_CMD` continua mandando: se definido, ele substitui a fila.

**Modo assistido** (nenhum agente instalado) - o worker prepara a pasta e espera
o arquivo da etapa em `.agent-jobs/<job_id>/output/`. Voce roda o agente
apontando para essa pasta e o worker envia sozinho quando o arquivo existir.

Variaveis opcionais: DSK_WORKDIR (padrao .agent-jobs), DSK_POLL_SECONDS (15),
DSK_LEASE_SECONDS (1800), DSK_ONCE=1 (processa um job e sai).

## 4. Publicacao no YouTube

O workflow `.github/workflows/agent-publish.yml` roda a cada 10 minutos
(e por workflow_dispatch):

- pega jobs `succeeded` ainda nao publicados **das etapas `full` e `render`**
  (voz/imagens sao insumos baixados pelo painel, nao viram video);
- baixa o MP4 do bucket e renova o token do canal do projeto (`project_auth`);
- publica com `videoMetadata` (ou titulo/descricao do roteiro) e aplica capa:
  primeiro a thumbnail que o agente devolveu (`result.thumbnail_path`); se ele
  nao mandou, usa a thumbnail que a plataforma ja gerou para o video;
- grava `youtubeUrl`/`PUBLISHED` no projeto com merge de 3 vias;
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

Acoes do app (Bearer do Google): `create_key`, `list_keys`, `revoke_key`,
`enqueue_job`, `list_jobs`, `job_detail`, `cancel_job`, `signed_download`, `status`.

Acoes do agente (Bearer `dsk_...`): `agent_whoami`, `agent_claim`,
`agent_heartbeat`, `agent_progress`, `agent_upload_url`, `agent_complete`,
`agent_fail`, `agent_log`.

Payload do job: `project` (id, title, description, channel_theme, language,
default_tone, default_voice, narration_speed, default_duration, format,
max_media_duration_seconds, visual_pacing, visual_source_mix,
auto_generate_shorts), `video` (id, title, target_duration, format,
specific_context, thumbnail_url, video_metadata), `format` (label, orientation,
resolution, aspect_ratio), `script`, `script_text` e `instructions` (goal,
output_file, mime_type, output).

Resultado esperado em `agent_complete`: `result.video_path` (obrigatorio, dentro
da pasta do usuario) e, opcionalmente, `result.thumbnail_path`, `size_bytes`,
`mime_type`, `asset_kind`.
