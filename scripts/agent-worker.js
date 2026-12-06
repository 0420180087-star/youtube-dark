#!/usr/bin/env node
/**
 * agent-worker.js — roda no PC do usuario (OpenCode, Hermes ou qualquer agente).
 *
 * Fluxo:
 *   1. puxa um job da fila (agent-gateway) com a chave dsk_...;
 *   2. escreve o material do job em .agent-jobs/<job_id>/ (job.json,
 *      script.json e agent-task.md);
 *   3. chama o agente local para gerar o MP4 (ou espera o arquivo aparecer);
 *   4. envia o MP4 pelo URL assinado e completa o job;
 *   5. o workflow agent-publish publica no YouTube e apaga o arquivo.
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
 * Sem DSK_RENDER_CMD o worker entra em modo assistido: prepara a pasta,
 * imprime o que fazer e espera o arquivo .agent-jobs/<job>/output/video.mp4.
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

function buildTaskMarkdown(job, outFile) {
  const payload = job.payload || {};
  const project = payload.project || {};
  const video = payload.video || {};
  const script = payload.script || {};
  const segments = Array.isArray(script.segments) ? script.segments : [];
  const lines = [
    '# Tarefa de render (DarkStream)',
    '',
    'Projeto: ' + (project.title || job.project_id),
    'Video: ' + (video.title || job.video_id || '(sem id)'),
    'Formato: ' + (video.format || project.format || 'vertical 1080x1920'),
    'Duracao alvo: ' + (video.target_duration || project.default_duration || '15 min'),
    'Idioma: ' + (project.language || 'pt-BR'),
    'Tom: ' + (project.default_tone || 'documental'),
    'Voz: ' + (project.default_voice || 'padrao'),
    '',
    '## Saida obrigatoria',
    '',
    'Salve o MP4 final em:',
    '',
    '    ' + outFile,
    '',
    'O arquivo precisa existir nesse caminho quando o comando terminar.',
    'Nao publique no YouTube: o workflow agent-publish faz isso.',
    '',
    '## Roteiro',
    '',
  ];
  if (segments.length === 0) {
    lines.push('(sem segmentos no payload — use script.json)');
  } else {
    segments.forEach((seg, index) => {
      lines.push('### Cena ' + (index + 1) + (seg.sectionTitle ? ' — ' + seg.sectionTitle : ''));
      if (seg.narratorText) lines.push('Narracao: ' + String(seg.narratorText).replace(/\s+/g, ' ').trim());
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

function runCommand(command, jobDir, outFile) {
  return new Promise((resolve, reject) => {
    const cmd = command
      .replace(/\{job\}/g, '"' + jobDir + '"')
      .replace(/\{out\}/g, '"' + outFile + '"');
    log('Executando:', cmd);
    const child = spawn(cmd, {
      shell: true,
      cwd: jobDir,
      env: { ...process.env, DSK_JOB_DIR: jobDir, DSK_OUT: outFile },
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

async function uploadVideo(jobId, outFile) {
  const ticket = await api('agent_upload_url', { job_id: jobId, filename: 'video.mp4' });
  const signed = absoluteSignedUrl(ticket.signed_url);
  const size = fs.statSync(outFile).size;
  log('Enviando MP4 (' + (size / 1024 / 1024).toFixed(1) + ' MB)...');
  const res = await fetch(signed, {
    method: 'PUT',
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Length': String(size),
      'x-upsert': 'false',
    },
    body: fs.createReadStream(outFile),
    duplex: 'half',
    signal: AbortSignal.timeout(30 * 60_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error('Upload do MP4 falhou: HTTP ' + res.status + ' ' + detail.slice(0, 300));
  }
  return { path: ticket.path, size };
}

async function processJob(job) {
  const jobDir = path.join(WORKDIR, job.id);
  const outDir = path.join(jobDir, 'output');
  const outFile = path.join(outDir, 'video.mp4');
  fs.mkdirSync(outDir, { recursive: true });

  writeJson(path.join(jobDir, 'job.json'), job.payload || {});
  writeJson(path.join(jobDir, 'script.json'), (job.payload && job.payload.script) || {});
  fs.writeFileSync(path.join(jobDir, 'agent-task.md'), buildTaskMarkdown(job, outFile));

  log('Job ' + job.id.slice(0, 8) + ' (' + job.stage + ') preparado em ' + jobDir);

  let canceled = false;
  const heartbeat = setInterval(() => {
    api('agent_heartbeat', { job_id: job.id })
      .then((r) => { if (r && r.canceled) canceled = true; })
      .catch((err) => log('Heartbeat falhou:', err.message));
  }, 60_000);

  try {
    await api('agent_progress', { job_id: job.id, progress: 5, message: 'Job recebido pelo agente local' });

    if (RENDER_CMD) {
      await runCommand(RENDER_CMD, jobDir, outFile);
    } else {
      log('Modo assistido: rode seu agente apontando para', jobDir);
      log('O video deve ser salvo em', outFile);
      const deadline = Date.now() + Math.max(60, LEASE_SECONDS - 180) * 1000;
      await waitForOutput(outFile, deadline, () => canceled);
    }

    if (canceled) throw Object.assign(new Error('Job cancelado pelo dono'), { canceled: true });
    if (!fs.existsSync(outFile)) throw new Error('O agente nao gerou ' + outFile);
    if (fs.statSync(outFile).size === 0) throw new Error('O MP4 gerado esta vazio');

    await api('agent_progress', { job_id: job.id, progress: 80, message: 'Enviando video renderizado' });
    const uploaded = await uploadVideo(job.id, outFile);
    await api('agent_complete', {
      job_id: job.id,
      result: {
        video_path: uploaded.path,
        size_bytes: uploaded.size,
        mime_type: 'video/mp4',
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

async function main() {
  const me = await api('agent_whoami');
  const agent = me.agent || {};
  log('Conectado como', agent.name || '(sem nome)', '(' + agent.kind + ')', '-', agent.user_email);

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

    await processJob(job);
    if (ONCE) break;
  }
}

main().catch((err) => {
  console.error('Worker encerrou com erro:', err && err.message ? err.message : err);
  process.exit(1);
});
