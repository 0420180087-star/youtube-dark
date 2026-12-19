#!/usr/bin/env node
/**
 * agent-worker.js â€” roda no PC do usuario (OpenCode, Hermes ou qualquer agente).
 *
 * Fluxo:
 *   1. puxa um job da fila (agent-gateway) com a chave dsk_...;
 *   2. escreve o material do job em .agent-jobs/<job_id>/ (job.json,
 *      script.json e agent-task.md);
 *   3. chama o agente local para gerar a saida (ou espera o arquivo aparecer);
 *   4. envia a saida pelo URL assinado e completa o job;
 *   5. o workflow agent-publish publica no YouTube (etapas full/render) e
 *      apaga o arquivo.
 *
 * Uso:
 *   DSK_GATEWAY=https://<projeto>.supabase.co/functions/v1/agent-gateway
 *   DSK_KEY=dsk_...
 *   node scripts/agent-worker.js
 *
 * Variaveis opcionais:
 *   DSK_RENDER_CMD   comando que gera o video. Recebe {job} e {out}.
 *                    Ex.: DSK_RENDER_CMD="opencode run --cwd {job} 'gere o video'"
 *   DSK_WORKDIR      pasta de trabalho (padrao: .agent-jobs)
 *   DSK_POLL_SECONDS intervalo com a fila vazia (padrao: 15)
 *   DSK_LEASE_SECONDS duracao da reserva do job (padrao: 1800)
 *   DSK_ONCE=1       processa no maximo um job e sai
 *
 * Sem DSK_RENDER_CMD o worker usa os agentes locais na ordem salva no
 * painel (agent_priority: opencode/hermes), caindo para o proximo quando um
 * falha. Sem nenhum agente instalado entra em modo assistido: prepara a
 * pasta e espera o arquivo .agent-jobs/<job>/output/<saida>.
 *
 * A saida depende da etapa escolhida no painel:
 *   full/render -> video.mp4 | voice -> voice.mp3 | images -> images.zip
 */
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';

const GATEWAY = (process.env.DSK_GATEWAY || '').replace(/\/+$/, '');
const KEY = (process.env.DSK_KEY || '').trim();
const POLL_SECONDS = Math.max(5, Number(process.env.DSK_POLL_SECONDS) || 15);
const LEASE_SECONDS = Math.max(300, Number(process.env.DSK_LEASE_SECONDS) || 1800);
const WORKDIR = path.resolve(process.env.DSK_WORKDIR || '.agent-jobs');
const RENDER_CMD = (process.env.DSK_RENDER_CMD || '').trim();
const ONCE = process.env.DSK_ONCE === '1';

const DEFAULT_HERMES_SKILL = (process.env.HERMES_SKILL || 'video-blender').trim() || 'video-blender';

// Prompt curto: o agente le agent-task.md na propria pasta do job.
const AGENT_PROMPT =
  'Leia o arquivo agent-task.md nesta pasta e execute exatamente a tarefa descrita. ' +
  'Gere os arquivos pedidos dentro de output/ com os nomes indicados. Nao publique no YouTube.';

function findInPath(names) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch { /* ignora diretorios invalidos */ }
    }
  }
  return null;
}

/**
 * Descobre os binarios dos agentes locais instalados no PC. A ORDEM de uso
 * vem do painel (user_settings.agent_priority); aqui so verificamos o que
 * existe de fato na maquina.
 */
function findOpencode() {
  const localApp = process.env.LOCALAPPDATA || '';
  const home = process.env.USERPROFILE || '';
  return (
    process.env.DSK_OPENCODE_CMD ||
    findInPath(['opencode.exe', 'opencode.cmd', 'opencode.bat', 'opencode']) ||
    [
      path.join(localApp, 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe'),
      path.join(localApp, 'Programs', 'opencode', 'opencode.exe'),
      path.join(home, '.opencode', 'bin', 'opencode.exe'),
      path.join(home, '.local', 'bin', 'opencode.exe'),
    ].find((candidate) => candidate && fs.existsSync(candidate)) ||
    ''
  );
}

function findHermes() {
  const localApp = process.env.LOCALAPPDATA || '';
  const home = process.env.USERPROFILE || '';
  return (
    process.env.DSK_HERMES_CMD ||
    findInPath(['hermes.exe', 'hermes.cmd', 'hermes.bat', 'hermes']) ||
    [
      path.join(localApp, 'hermes', 'bin', 'hermes.exe'),
      path.join(home, '.hermes', 'bin', 'hermes.exe'),
    ].find((candidate) => candidate && fs.existsSync(candidate)) ||
    ''
  );
}

const AGENT_BINS = { opencode: findOpencode(), hermes: findHermes() };
const AGENT_LABEL = { opencode: 'OpenCode', hermes: 'Hermes' };

/** "provedor|modelo" -> { provider, model } (o Hermes usa -m e --provider). */
function parseModelSpec(spec) {
  const raw = String(spec || '').trim();
  if (!raw) return { provider: '', model: '' };
  const at = raw.indexOf('|');
  if (at < 0) return { provider: '', model: raw };
  return { provider: raw.slice(0, at).trim(), model: raw.slice(at + 1).trim() };
}

const AGENT_COMMANDS = {
  opencode: (bin) => '"' + bin + '" run --auto "' + AGENT_PROMPT + '"',
  hermes: (bin, modelSpec, skillSpec) => {
    const { provider, model } = parseModelSpec(modelSpec);
    const skill = String(skillSpec || DEFAULT_HERMES_SKILL).trim();
    let flags = '';
    if (model) flags += ' -m "' + model.replace(/"/g, '') + '"';
    if (provider) flags += ' --provider "' + provider.replace(/"/g, '') + '"';
    if (skill) flags += ' -s "' + skill.replace(/"/g, '') + '"';
    return '"' + bin + '" -z "' + AGENT_PROMPT + '" --yolo' + flags;
  },
};

// Ordem de prioridade escolhida no painel (default: OpenCode -> Hermes).
let PRIORITY = ['opencode', 'hermes'];

// Chaves salvas no painel (agent_config) ou vindas do ambiente.
const KEYS = {
  opencode: (process.env.OPENCODE_API_KEY || '').trim(),
  hermes: (process.env.HERMES_API_KEY || '').trim(),
};

const HERMES = {
  url: (process.env.HERMES_API_URL || '').replace(/\/+$/, ''),
  key: KEYS.hermes,
  /** Modelo padrao ("provedor|modelo") salvo no painel. */
  model: (process.env.HERMES_MODEL || '').trim(),
  /** Skill padrao do Hermes (ex.: video-blender). */
  skill: DEFAULT_HERMES_SKILL,
};

/**
 * Fila de agentes: prioridade do painel filtrada pelos que existem na maquina.
 * O job tenta o primeiro; se falhar (ou nao gerar o arquivo), cai no proximo.
 * modelSpec vale so para o Hermes e vem do projeto (hermes_model).
 * preferredOrder vem da escolha do projeto ("quem gera a midia" por etapa).
 */
function buildAgentChain(modelSpec, preferredOrder, skillSpec) {
  if (RENDER_CMD) return [{ kind: 'custom', label: 'comando personalizado', command: RENDER_CMD }];
  const base = (preferredOrder && preferredOrder.length ? preferredOrder : PRIORITY) || ['opencode', 'hermes'];
  const order = base.filter((k) => k === 'opencode' || k === 'hermes');
  for (const kind of PRIORITY) {
    if (!order.includes(kind)) order.push(kind);
  }
  const chain = [];
  for (const kind of order) {
    const bin = AGENT_BINS[kind];
    if (bin && AGENT_COMMANDS[kind]) {
      const spec = kind === 'hermes' ? (modelSpec || HERMES.model) : '';
      const skill = kind === 'hermes' ? (skillSpec || HERMES.skill || DEFAULT_HERMES_SKILL) : '';
      const label = kind === 'hermes'
        ? 'Hermes (' + (parseModelSpec(spec).model || 'modelo padrao') + ', skill ' + (skill || DEFAULT_HERMES_SKILL) + ')'
        : AGENT_LABEL[kind];
      chain.push({ kind, label, command: AGENT_COMMANDS[kind](bin, spec, skill), modelSpec: spec, skill });
    }
  }
  return chain;
}

/**
 * O projeto escolhe quem gera cada etapa ("Quem gera a midia"): devolve a
 * ordem com o agente pedido na frente e os demais como fallback.
 * 'auto'/ausente = null (usa a prioridade do painel).
 */
function projectProviderOrder(job) {
  const payload = job.payload || {};
  const priority = payload.project && payload.project.generation_priority;
  if (!priority || typeof priority !== 'object') return null;
  const stage = String(job.stage || 'full');
  const pick = (value) => (value === 'opencode' || value === 'hermes' ? value : null);
  let wanted = null;
  if (stage === 'full' || stage === 'render') wanted = pick(priority.video) || pick(priority.images);
  else if (stage === 'thumbnail') wanted = pick(priority.thumbnail) || pick(priority.video) || pick(priority.images);
  else if (stage === 'voice') wanted = pick(priority.audio);
  else wanted = pick(priority.images);
  if (!wanted) return null;
  return [wanted, ...PRIORITY.filter((k) => k !== wanted)];
}

const chainLabels = (chain) => (chain.length ? chain.map((a) => a.label).join(' -> ') : 'nenhum (modo assistido)');

// Ferramentas locais que o agente pode usar (Hermes Studio / Blender).
const USER_HOME = process.env.USERPROFILE || '';
const LOCAL_APP = process.env.LOCALAPPDATA || '';
const SKILL_DIR = path.join(USER_HOME, '.config', 'opencode', 'skills', 'video-blender');
const HERMES_TOOLS = path.join(LOCAL_APP, 'Hermes', 'tools');

function firstExistingDir(parent, prefix) {
  try {
    const hit = fs.readdirSync(parent).find((name) => name.startsWith(prefix));
    return hit ? path.join(parent, hit) : '';
  } catch { return ''; }
}

const FFMPEG_DIR = (() => {
  const dir = path.join(HERMES_TOOLS, 'ffmpeg-9.0.1-win32-x64', 'bin');
  if (fs.existsSync(path.join(dir, 'ffmpeg.exe'))) return dir;
  const alt = firstExistingDir(HERMES_TOOLS, 'ffmpeg-');
  return alt ? path.join(alt, 'bin') : '';
})();
const PYTHON_BIN = (() => {
  const exact = path.join(HERMES_TOOLS, 'python-3.14.9+20261021-win32-x64', 'python.exe');
  if (fs.existsSync(exact)) return exact;
  const alt = firstExistingDir(HERMES_TOOLS, 'python-');
  return alt ? path.join(alt, 'python.exe') : '';
})();
const BLENDER_BIN = (() => {
  const exact = path.join(LOCAL_APP, 'Programs', 'Blender Foundation', 'blender-5.3.0-windows-x64', 'blender.exe');
  if (fs.existsSync(exact)) return exact;
  const base = path.join(LOCAL_APP, 'Programs', 'Blender Foundation');
  const alt = firstExistingDir(base, 'blender-');
  return alt ? path.join(alt, 'blender.exe') : '';
})();
const HAS_VIDEO_SKILL = fs.existsSync(path.join(SKILL_DIR, 'SKILL.md'));

const DEFAULT_FORMAT = 'Landscape 16:9';
const FORMAT_SPECS = {
  'Landscape 16:9': { orientation: 'horizontal', resolution: '1920x1080', aspect_ratio: '16:9' },
  'Portrait 9:16 (Shorts)': { orientation: 'vertical', resolution: '1080x1920', aspect_ratio: '9:16' },
  'Square 1:1': { orientation: 'quadrado', resolution: '1080x1080', aspect_ratio: '1:1' },
};

const OUTPUT_SPECS = {
  full: { file: 'video.mp4', mime: 'video/mp4', label: 'video MP4 final' },
  render: { file: 'video.mp4', mime: 'video/mp4', label: 'video MP4 montado' },
  voice: { file: 'voice.mp3', mime: 'audio/mpeg', label: 'audio da narracao' },
  images: { file: 'images.zip', mime: 'application/zip', label: 'pacote de imagens' },
  thumbnail: { file: 'thumbnail.jpg', mime: 'image/jpeg', label: 'thumbnail 1280x720' },
};

const outputSpec = (stage) => OUTPUT_SPECS[stage] || OUTPUT_SPECS.full;

const resolveFormat = (videoFormat, projectFormat) => {
  const label = videoFormat || projectFormat || DEFAULT_FORMAT;
  return { label, ...(FORMAT_SPECS[label] || FORMAT_SPECS[DEFAULT_FORMAT]) };
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);

if (!GATEWAY || !KEY) {
  console.error('Defina DSK_GATEWAY e DSK_KEY antes de rodar o worker.');
  process.exit(1);
}
if (!KEY.startsWith('dsk_')) {
  console.error('DSK_KEY invalida: deve comecar com dsk_ (crie uma em Configuracoes > Agentes locais).');
  process.exit(1);
}

async function api(action, payload = {}) {
  const res = await fetch(GATEWAY, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + KEY,
    },
    body: JSON.stringify({ action, ...payload }),
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((body && body.error ? body.error : action + ' falhou') + ' (HTTP ' + res.status + ')');
  }
  return body;
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function buildTaskMarkdown(job, outFile, spec) {
  const payload = job.payload || {};
  const project = payload.project || {};
  const video = payload.video || {};
  const script = payload.script || {};
  const instructions = payload.instructions || {};
  const segments = Array.isArray(script.segments) ? script.segments : [];
  const fmt = resolveFormat((payload.format && payload.format.label) || video.format, project.format);
  const pacing = project.visual_pacing || {};
  const mix = project.visual_source_mix || {};
  const oneLine = (value) => String(value).replace(/\s+/g, ' ').trim();

  const lines = [
    '# Tarefa de render (DarkStream)',
    '',
    'Projeto: ' + (project.title || job.project_id),
  ];
  if (project.description) lines.push('Descricao do projeto: ' + oneLine(project.description));
  lines.push(
    'Video: ' + (video.title || job.video_id || '(sem id)'),
    'Etapa: ' + (job.stage || 'full') + ' (' + spec.label + ')',
    'Formato: ' + fmt.resolution + ' (' + fmt.aspect_ratio + ', ' + fmt.orientation + ')',
    'Duracao alvo: ' + (video.target_duration || project.default_duration || '15 min'),
    'Idioma: ' + (project.language || 'pt-BR'),
    'Tom: ' + (project.default_tone || 'documental'),
    'Voz: ' + (project.default_voice || 'padrao'),
    'Velocidade da narracao: ' + (project.narration_speed ? project.narration_speed + 'x' : 'padrao'),
    'Duracao maxima por midia: ' + (project.max_media_duration_seconds ? project.max_media_duration_seconds + 's' : 'padrao'),
    'Ritmo visual: ' + (pacing.minImagesPer5Sec != null && pacing.maxImagesPer5Sec != null
      ? pacing.minImagesPer5Sec + '-' + pacing.maxImagesPer5Sec + ' imagens a cada 5s'
      : 'padrao') + (pacing.style ? ' (estilo ' + pacing.style + ')' : ''),
    'Mix de fontes visuais: ' + (mix.geminiPercentage != null
      ? mix.geminiPercentage + '% Gemini / ' + mix.pexelsPercentage + '% Pexels'
      : 'padrao'),
  );
  if (video.specific_context) lines.push('Contexto especifico do video: ' + oneLine(video.specific_context));
  if (project.hermes_model) lines.push('Modelo do Hermes: ' + String(project.hermes_model));
  if (project.hermes_skill) lines.push('Skill do Hermes: ' + String(project.hermes_skill));

  lines.push(
    '',
    '## Saida obrigatoria',
    '',
    'Salve ' + spec.label + ' em:',
    '',
    '    ' + outFile,
    '',
    'Tipo de arquivo: ' + spec.mime + '.',
    'O arquivo precisa existir nesse caminho quando o comando terminar.',
    '',
  );
  if (job.stage === 'thumbnail') {
    lines.push(
      '## Thumbnail (somente a capa)',
      '',
      'Gere uma imagem 1280x720 (16:9) com o gancho do video em texto curto e legivel,',
      'alto contraste e estilo clickbait. Nao gere video nesta etapa.',
      'Salve em: ' + outFile,
      '',
      'Se nao houver ferramenta de imagem disponivel, use PowerShell + System.Drawing',
      '(Windows) para desenhar o fundo e o texto e salvar como JPEG no caminho acima.',
      '',
    );
  }
  if (job.stage === 'full' || job.stage === 'render' || !job.stage) {
    lines.push(
      '## Thumbnail (obrigatoria)',
      '',
      'Gere tambem a capa do video e salve em:',
      '',
      '    ' + path.join(path.dirname(outFile), 'thumbnail.jpg'),
      '',
      'Tamanho 1280x720, JPG/PNG/WEBP, com o titulo/hook do video (texto curto e legivel).',
      'A plataforma aplica essa capa no YouTube ao publicar.',
      '',
    );
  }
  if (job.stage === 'full' || job.stage === 'render' || !job.stage) {
    const skill = String((project && project.hermes_skill) || HERMES.skill || DEFAULT_HERMES_SKILL).trim() || DEFAULT_HERMES_SKILL;
    const skillDir = path.join(USER_HOME, '.config', 'opencode', 'skills', skill);
    const hasSkill = fs.existsSync(path.join(skillDir, 'SKILL.md')) || fs.existsSync(path.join(SKILL_DIR, 'SKILL.md'));
    const effectiveSkillDir = fs.existsSync(path.join(skillDir, 'SKILL.md')) ? skillDir : SKILL_DIR;
    lines.push(
      '## Video (skill Hermes)',
      '',
      'Skill selecionada: ' + skill + (hasSkill ? '' : ' (SKILL.md local nao encontrado; siga o fluxo da skill se ela estiver instalada no Hermes)'),
      'Leia o SKILL.md dela e siga o fluxo: build -> render -> audio -> montagem.',
      'Pasta local da skill (se existir): ' + effectiveSkillDir,
      '',
      'Ferramentas desta maquina:',
      '    Blender: ' + (BLENDER_BIN || '(nao encontrado)'),
      '    ffmpeg/ffprobe: ' + (FFMPEG_DIR || '(nao encontrado)'),
      '    Python: ' + (PYTHON_BIN || '(nao encontrado)'),
      '',
      'Escolha a categoria/preset da skill que combine com o tema.',
      'Narracao em pt-BR: PowerShell + System.Speech com a voz "Microsoft Maria Desktop";',
      'gere um WAV por trecho e una ao video com o ffmpeg.',
      'Salve o MP4 final em ' + outFile + '.',
      '',
    );
  }
  lines.push('Nao publique no YouTube: o workflow agent-publish faz isso (somente etapas full/render).', '');
  if (instructions.goal) {
    lines.push('## Instrucoes da plataforma', '', String(instructions.goal), '');
  }
  lines.push('## Roteiro', '');
  if (segments.length === 0) {
    lines.push('(sem segmentos no payload â€” use script.json)');
  } else {
    segments.forEach((seg, index) => {
      lines.push('### Cena ' + (index + 1) + (seg.sectionTitle ? ' â€” ' + seg.sectionTitle : ''));
      if (seg.narratorText) lines.push('Narracao: ' + oneLine(seg.narratorText));
      if (Array.isArray(seg.visualDescriptions) && seg.visualDescriptions.length) {
        lines.push('Visuais: ' + seg.visualDescriptions.join(' | '));
      }
      if (seg.estimatedDuration) lines.push('Duracao estimada: ' + seg.estimatedDuration + 's');
      lines.push('');
    });
  }
  lines.push('## Arquivos desta pasta');
  lines.push('');
  lines.push('- `job.json`: payload completo recebido da plataforma.');
  lines.push('- `script.json`: somente o roteiro, para prompt/ferramentas.');
  lines.push('- `agent-task.md`: este arquivo.');
  lines.push('');
  return lines.join('\n');
}

function runCommand(command, jobDir, outFile, kind) {
  return new Promise((resolve, reject) => {
    const cmd = command
      .replace(/\{job\}/g, '"' + jobDir + '"')
      .replace(/\{out\}/g, '"' + outFile + '"');
    log('Executando:', cmd);
    const child = spawn(cmd, {
      shell: true,
      cwd: jobDir,
      env: {
        ...process.env,
        DSK_JOB_DIR: jobDir,
        DSK_OUT: outFile,
        DSK_AGENT_KIND: kind || '',
        HERMES_API_URL: HERMES.url || process.env.HERMES_API_URL || '',
        HERMES_API_KEY: KEYS.hermes || process.env.HERMES_API_KEY || '',
        OPENCODE_API_KEY: KEYS.opencode || process.env.OPENCODE_API_KEY || '',
        OPENCODE_ZEN_API_KEY: KEYS.opencode || process.env.OPENCODE_ZEN_API_KEY || '',
        PATH: FFMPEG_DIR ? FFMPEG_DIR + path.delimiter + (process.env.PATH || '') : process.env.PATH,
      },
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('Comando de render saiu com codigo ' + code));
    });
  });
}

async function waitForOutput(outFile, deadline, isCanceled) {
  while (Date.now() < deadline) {
    if (isCanceled()) throw Object.assign(new Error('Job cancelado pelo dono'), { canceled: true });
    if (fs.existsSync(outFile)) {
      const size = fs.statSync(outFile).size;
      if (size > 0) return;
    }
    await sleep(5000);
  }
  throw new Error('Tempo esgotado esperando ' + outFile + ' (modo assistido)');
}

function absoluteSignedUrl(value) {
  const raw = String(value || '');
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('/')) return new URL(raw, GATEWAY).origin + raw;
  return raw;
}

async function uploadAsset(jobId, outFile, spec) {
  const ticket = await api('agent_upload_url', { job_id: jobId, filename: spec.file });
  const signed = absoluteSignedUrl(ticket.signed_url);
  const size = fs.statSync(outFile).size;
  log('Enviando ' + spec.label + ' (' + (size / 1024 / 1024).toFixed(1) + ' MB)...');
  const res = await fetch(signed, {
    method: 'PUT',
    headers: {
      'Content-Type': spec.mime,
      'Content-Length': String(size),
      'x-upsert': 'false',
    },
    body: fs.createReadStream(outFile),
    duplex: 'half',
    signal: AbortSignal.timeout(30 * 60_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error('Upload de ' + spec.file + ' falhou: HTTP ' + res.status + ' ' + detail.slice(0, 300));
  }
  return { path: ticket.path, size };
}

const THUMB_NAMES = ['thumbnail.jpg', 'thumbnail.jpeg', 'thumbnail.png', 'thumbnail.webp'];
const THUMB_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function findThumbnail(outDir) {
  for (const name of THUMB_NAMES) {
    const file = path.join(outDir, name);
    if (fs.existsSync(file) && fs.statSync(file).size > 0) return file;
  }
  return null;
}

async function processJob(job) {
  // SECURITY (revisÃ£o 2026-12-08): o job.id vem do servidor e Ã© usado para
  // montar caminhos no disco e vai para o comando de render (shell). Um id
  // com `../` ou caracteres de shell escaparia da pasta de jobs. O id real
  // Ã© UUID gerado pelo banco â€” recusar qualquer outro formato.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(job.id || ''))) {
    throw new Error('Job com id invÃ¡lido â€” recusado: ' + String(job.id || '').slice(0, 40));
  }
  const jobDir = path.join(WORKDIR, job.id);
  const outDir = path.join(jobDir, 'output');
  const spec = outputSpec(job.stage);
  const outFile = path.join(outDir, spec.file);
  fs.mkdirSync(outDir, { recursive: true });

  writeJson(path.join(jobDir, 'job.json'), job.payload || {});
  writeJson(path.join(jobDir, 'script.json'), (job.payload && job.payload.script) || {});
  fs.writeFileSync(path.join(jobDir, 'agent-task.md'), buildTaskMarkdown(job, outFile, spec));

  log('Job ' + job.id.slice(0, 8) + ' (' + job.stage + ') preparado em ' + jobDir);

  let canceled = false;
  const heartbeat = setInterval(() => {
    api('agent_heartbeat', { job_id: job.id })
      .then((r) => { if (r && r.canceled) canceled = true; })
      .catch((err) => log('Heartbeat falhou:', err.message));
  }, 60_000);

  try {
    await api('agent_progress', { job_id: job.id, progress: 5, message: 'Job recebido pelo agente local' })
      .then((r) => { if (r && r.canceled) canceled = true; });
    if (canceled) throw Object.assign(new Error('Job cancelado pelo dono'), { canceled: true });

    // Modelo/skill do Hermes definidos no projeto (so valem para o agente Hermes).
    const modelSpec = String(
      (job.payload && job.payload.project && job.payload.project.hermes_model) || HERMES.model || ''
    ).trim();
    const skillSpec = String(
      (job.payload && job.payload.project && job.payload.project.hermes_skill) || HERMES.skill || DEFAULT_HERMES_SKILL
    ).trim();
    // Quem o projeto pediu para esta etapa (se pediu) vem na frente.
    const projectOrder = projectProviderOrder(job);
    const chain = buildAgentChain(modelSpec, projectOrder, skillSpec);
    if (modelSpec) log('Modelo do Hermes para este job:', modelSpec);
    log('Skill do Hermes para este job:', skillSpec || DEFAULT_HERMES_SKILL);
    if (projectOrder) log('Projeto pediu este agente primeiro:', projectOrder[0]);
    if (chain.length) {
      const failures = [];
      let ok = false;
      for (let i = 0; i < chain.length; i += 1) {
        const agent = chain[i];
        if (canceled) throw Object.assign(new Error('Job cancelado pelo dono'), { canceled: true });
        log('Agente ' + (i + 1) + '/' + chain.length + ': ' + agent.label);
        // Restos de uma tentativa anterior fariam o proximo parecer bem-sucedido.
        try { if (fs.existsSync(outFile)) fs.unlinkSync(outFile); } catch { /* ignora */ }
        await api('agent_progress', {
          job_id: job.id,
          progress: 10 + i * 5,
          message: 'Tentando ' + agent.label + ' (' + (i + 1) + '/' + chain.length + ')',
        }).then((r) => { if (r && r.canceled) canceled = true; }).catch(() => {});
        try {
          await runCommand(agent.command, jobDir, outFile, agent.kind);
          const size = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
          if (size > 0) { ok = true; break; }
          failures.push(agent.label + ': terminou sem gerar ' + spec.file);
          log('Aviso: ' + agent.label + ' terminou mas nao gerou ' + spec.file + '. Caindo para o proximo.');
        } catch (err) {
          failures.push(agent.label + ': ' + (err && err.message ? err.message : String(err)));
          log('Falha em ' + agent.label + ':', err && err.message ? err.message : String(err));
        }
      }
      if (!ok) {
        throw new Error('Nenhum agente gerou ' + spec.file + ' â€” ' + failures.join(' | '));
      }
    } else {
      log('Modo assistido: rode seu agente apontando para', jobDir);
      log('A saida (' + spec.label + ') deve ser salva em', outFile);
      const deadline = Date.now() + Math.max(60, LEASE_SECONDS - 180) * 1000;
      await waitForOutput(outFile, deadline, () => canceled);
    }

    if (canceled) throw Object.assign(new Error('Job cancelado pelo dono'), { canceled: true });
    if (!fs.existsSync(outFile)) throw new Error('O agente nao gerou ' + outFile);
    if (fs.statSync(outFile).size === 0) throw new Error('O arquivo gerado esta vazio: ' + outFile);

    const uploading = await api('agent_progress', { job_id: job.id, progress: 80, message: 'Enviando ' + spec.label });
    if (uploading && uploading.canceled) throw Object.assign(new Error('Job cancelado pelo dono'), { canceled: true });
    const uploaded = await uploadAsset(job.id, outFile, spec);

    // Thumbnail gerada pelo agente (full/render) â€” o agent-publish aplica no
    // YouTube antes de apagar o arquivo do bucket. No stage 'thumbnail' o
    // proprio arquivo principal JA E a capa.
    const isThumbnailJob = job.stage === 'thumbnail';
    let thumbnailPath = isThumbnailJob ? uploaded.path : null;
    if (!isThumbnailJob && (job.stage === 'full' || job.stage === 'render' || !job.stage)) {
      const thumbFile = findThumbnail(outDir);
      if (thumbFile) {
        const ext = path.extname(thumbFile).toLowerCase();
        const thumbSpec = { file: 'thumbnail' + ext, mime: THUMB_MIME[ext] || 'image/jpeg', label: 'thumbnail' };
        const uploadedThumb = await uploadAsset(job.id, thumbFile, thumbSpec);
        thumbnailPath = uploadedThumb.path;
        log('Thumbnail enviada: ' + thumbnailPath);
      } else {
        log('Aviso: o agente nao gerou output/thumbnail.jpg (o YouTube usara um quadro do video).');
      }
    }

    await api('agent_complete', {
      job_id: job.id,
      result: {
        video_path: isThumbnailJob ? null : uploaded.path,
        thumbnail_path: thumbnailPath,
        asset_path: uploaded.path,
        asset_kind: job.stage || 'full',
        size_bytes: uploaded.size,
        mime_type: spec.mime,
        worker: 'agent-worker',
        finished_by: process.env.DSK_AGENT_NAME || null,
      },
    });
    log('Job ' + job.id.slice(0, 8) + ' concluido: ' + uploaded.path);
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    log('Job ' + job.id.slice(0, 8) + ' falhou:', message);
    if (!(err && err.canceled)) {
      await api('agent_fail', { job_id: job.id, error: message }).catch((e) => log('agent_fail falhou:', e.message));
    }
  } finally {
    clearInterval(heartbeat);
  }
}

let CONFIG_SIG = '';
let HERMES_CHECKED = '';

/**
 * Le as chaves e a ordem dos agentes do painel (agent_config). Chamado no boot
 * e antes de cada job, para que mudar a prioridade no painel valha sem
 * reiniciar o worker.
 */
async function loadAgentConfig() {
  try {
    const cfg = await api('agent_config');
    if (cfg && cfg.hermes_api_url) HERMES.url = String(cfg.hermes_api_url).replace(/\/+$/, '');
    if (cfg && cfg.hermes_api_key) { KEYS.hermes = String(cfg.hermes_api_key); HERMES.key = KEYS.hermes; }
    if (cfg && cfg.opencode_api_key) KEYS.opencode = String(cfg.opencode_api_key);
    if (cfg && cfg.hermes_model) HERMES.model = String(cfg.hermes_model);
    if (cfg && cfg.hermes_skill) HERMES.skill = String(cfg.hermes_skill).trim() || HERMES.skill;
    if (cfg && Array.isArray(cfg.hermes_skills) && cfg.hermes_skills.length && !cfg.hermes_skill && !HERMES.skill) {
      HERMES.skill = String(cfg.hermes_skills[0]).trim() || DEFAULT_HERMES_SKILL;
    }
    if (cfg && Array.isArray(cfg.agent_priority) && cfg.agent_priority.length) {
      const order = cfg.agent_priority.filter((k) => k === 'opencode' || k === 'hermes');
      if (order.length) PRIORITY = order;
    }

    const sig = JSON.stringify([HERMES.url, KEYS.hermes, KEYS.opencode, PRIORITY, HERMES.model, HERMES.skill]);
    if (sig !== CONFIG_SIG) {
      CONFIG_SIG = sig;
      log('Chaves do painel: Hermes=' + (KEYS.hermes ? 'sim' : 'nao') + ' OpenCode=' + (KEYS.opencode ? 'sim' : 'nao'));
      log('Ordem de prioridade:', chainLabels(buildAgentChain()));
      if (HERMES.model) log('Modelo padrao do Hermes:', HERMES.model);
      if (HERMES.skill) log('Skill padrao do Hermes:', HERMES.skill);
    }

    // /health so quando a URL/chave do Hermes muda (evita ping a cada job).
    const hermesSig = HERMES.url + '|' + KEYS.hermes;
    if (KEYS.hermes && HERMES.url && hermesSig !== HERMES_CHECKED) {
      HERMES_CHECKED = hermesSig;
      try {
        const health = await fetch(HERMES.url + '/health', {
          headers: { Authorization: 'Bearer ' + KEYS.hermes },
          signal: AbortSignal.timeout(8000),
        });
        log('Hermes /health:', health.status);
      } catch (err) {
        log('Hermes indisponivel:', err.message);
      }
    }
  } catch (err) {
    log('agent_config indisponivel:', err.message + ' (usando ambiente)');
  }
}

function listHermesSkills() {
  const roots = [
    path.join(process.env.HERMES_HOME || path.join(process.env.LOCALAPPDATA || '', 'hermes'), 'skills', 'media'),
    path.join(USER_HOME, '.config', 'opencode', 'skills'),
  ];
  const found = new Set();
  for (const root of roots) {
    try {
      if (!fs.existsSync(root)) continue;
      for (const name of fs.readdirSync(root)) {
        const dir = path.join(root, name);
        try {
          if (fs.statSync(dir).isDirectory() && fs.existsSync(path.join(dir, 'SKILL.md'))) {
            found.add(name);
          }
        } catch { /* ignora entrada */ }
      }
    } catch { /* ignora raiz */ }
  }
  // Garante a skill padrão mesmo se a pasta não estiver no caminho esperado.
  found.add(DEFAULT_HERMES_SKILL);
  return Array.from(found).sort((a, b) => a.localeCompare(b));
}

/**
 * Publica no painel os modelos e skills que o Hermes oferece NESTA maquina.
 * A API do Hermes roda no PC, entao o Supabase nao consegue listar sozinho.
 */
async function reportHermesModels() {
  try {
    const home = process.env.HERMES_HOME || path.join(process.env.LOCALAPPDATA || '', 'hermes');
    const file = path.join(home, 'provider_models_cache.json');
    let sources = [];
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const provider of Object.keys(raw || {})) {
        const models = Array.isArray(raw[provider] && raw[provider].models) ? raw[provider].models : [];
        if (!models.length) continue;
        sources.push({ provider: String(provider), models: models.slice(0, 500) });
      }
    } else {
      log('Catalogo de modelos do Hermes nao encontrado em', file);
    }
    const skills = listHermesSkills();
    if (!sources.length && !skills.length) return;
    const res = await api('agent_report_models', { sources, skills });
    log('Hermes publicado:', (res && res.models) || 0, 'modelos,', (res && res.skills) || skills.length, 'skills');
  } catch (err) {
    log('Falha ao publicar modelos/skills do Hermes:', err.message);
  }
}

async function main() {
  const me = await api('agent_whoami');
  const agent = me.agent || {};
  log('Conectado como', agent.name || '(sem nome)', '(' + agent.kind + ')', '-', agent.user_email);
  log('Agentes instalados:', 'OpenCode=' + (AGENT_BINS.opencode ? 'sim' : 'nao') + ' Hermes=' + (AGENT_BINS.hermes ? 'sim' : 'nao'));

  await loadAgentConfig();
  await reportHermesModels();

  process.on('SIGINT', () => {
    log('Encerrando worker.');
    process.exit(0);
  });

  while (true) {
    let job = null;
    try {
      const claimed = await api('agent_claim', { lease_seconds: LEASE_SECONDS });
      job = claimed.job || null;
    } catch (err) {
      log('Falha ao buscar job:', err.message);
      if (ONCE) process.exit(1);
      await sleep(POLL_SECONDS * 1000);
      continue;
    }

    if (!job) {
      if (ONCE) { log('Fila vazia.'); break; }
      await sleep(POLL_SECONDS * 1000);
      continue;
    }

    // Pega a ordem/chaves atuais do painel antes de cada job.
    await loadAgentConfig();
    await processJob(job);
    if (ONCE) break;
  }
}

main().catch((err) => {
  console.error('Worker encerrou com erro:', err && err.message ? err.message : err);
  process.exit(1);
});
