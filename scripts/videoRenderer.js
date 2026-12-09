/**
 * 🎬 Video Renderer — FFmpeg-based server-side rendering
 * Handles both video URLs (Pexels) and image URLs with Ken Burns effects.
 * Produces platform-ready MP4 output with rhythmic hard cuts and burned captions.
 */

import ffmpeg from 'fluent-ffmpeg';
// fetch é nativo no Node 18+ — node-fetch removido
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { pipeline, Readable, Transform } from 'stream';
import { spawn } from 'child_process';

const streamPipeline = promisify(pipeline);

// Hard cuts preserve the narration's rhythm and avoid a repeated, slow dissolve feel.
export const CROSSFADE_SECONDS = 0;

// Folga depois da última palavra da narração: o vídeo SEMPRE dura pelo menos
// (narração + folga), e o `-shortest` do mix encerra no fim do áudio.
const NARRATION_TAIL_SECONDS = 0.25;

export const getClipDuration = (visual, segment) =>
  Math.max(0.5, Number(visual?.duration) || Number(segment?.estimatedDuration) || 5);

// SECURITY (revisão 2026-12-08): downloads SSRF — as URLs vêm de dados do
// projeto / da IA (visual.url, musicUrl), ou seja, de conteúdo controlado
// pelo usuário. Sem validação, o runner (GitHub Actions) podia ser usado
// para buscar qualquer URL interna (ex.: metadados da nuvem
// 169.254.169.254) ou arquivos gigantes. Só HTTPS, só hosts de mídia
// conhecidos, sem localhost/IP privado, e com teto de tamanho.
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'images.pexels.com',
  'videos.pexels.com',
  'images.unsplash.com',
  'cdn.pixabay.com',
  'storage.googleapis.com',
  'generativelanguage.googleapis.com',
]);
const ALLOWED_DOWNLOAD_SUFFIXES = ['.googleusercontent.com', '.gstatic.com', '.pexels.com'];
const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
const ALLOWED_DATA_MIMES = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml',
  'video/mp4', 'video/webm', 'video/quicktime', 'audio/mpeg', 'audio/mp4', 'audio/wav',
]);

function assertSafeDownloadUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    throw new Error('URL de download inválida');
  }
  if (parsed.protocol !== 'https:') throw new Error('Download só por HTTPS: ' + parsed.protocol);
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host.endsWith('.local') ||
    /^127\./.test(host) || host === '::1' || host === '[::1]' ||
    /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host) ||
    host === '169.254.169.254' || /^0\./.test(host);
  if (isLocal) throw new Error('Download de host interno bloqueado: ' + host);
  const allowed = ALLOWED_DOWNLOAD_HOSTS.has(host) ||
    ALLOWED_DOWNLOAD_SUFFIXES.some((s) => host.endsWith(s));
  if (!allowed) throw new Error('Host de download não permitido: ' + host);
}

// ─── Download file with retries and validation ───────────────────────────────
export async function downloadFile(url, destPath, retries = 3) {
  if (/^data:/i.test(url)) {
    // Aceita parâmetros no mime (ex.: data:image/svg+xml;charset=utf-8,...)
    const match = String(url).match(/^data:([^,]*?)(;base64)?,(.*)$/s);
    if (!match) throw new Error('Invalid data URL');
    const mime = String(match[1] || '').split(';')[0].toLowerCase();
    if (mime && !ALLOWED_DATA_MIMES.has(mime)) throw new Error('Data URL com tipo não permitido: ' + mime);
    const isBase64 = Boolean(match[2]);
    const payload = match[3] || '';
    const buffer = isBase64
      ? Buffer.from(payload, 'base64')
      : Buffer.from(decodeURIComponent(payload), 'utf8');
    if (buffer.length < 100) throw new Error(`Data URL too small: ${buffer.length} bytes`);
    if (buffer.length > MAX_DOWNLOAD_BYTES) throw new Error('Data URL grande demais');
    fs.writeFileSync(destPath, buffer);
    return;
  }

  assertSafeDownloadUrl(url);

  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const declared = Number(res.headers.get('content-length') || 0);
      if (declared > MAX_DOWNLOAD_BYTES) throw new Error(`Arquivo grande demais: ${declared} bytes`);
      const body = typeof res.body?.getReader === 'function' ? Readable.fromWeb(res.body) : res.body;
      let received = 0;
      const counting = new Transform({
        transform(chunk, _enc, cb) {
          received += chunk.length;
          if (received > MAX_DOWNLOAD_BYTES) cb(new Error('Arquivo grande demais (limite 300 MB)'));
          else cb(null, chunk);
        },
      });
      await streamPipeline(body, counting, fs.createWriteStream(destPath));

      // Validate: file must be non-empty. Some generated SVG/JPEG fallbacks are
      // legitimately small, so do not reject them solely for being under 10KB.
      const stat = fs.statSync(destPath);
      if (stat.size < 100) throw new Error(`File too small: ${stat.size} bytes`);
      return;
    } catch (err) {
      clearTimeout(timer);
      try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch {}
      if (attempt === retries) throw err;
      await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
}

function extensionForUrl(url, fallback = '.jpg') {
  const dataMime = String(url || '').match(/^data:([^;,]+)/i)?.[1]?.toLowerCase() || '';
  if (dataMime.includes('svg')) return '.svg';
  if (dataMime.includes('png')) return '.png';
  if (dataMime.includes('webp')) return '.webp';
  if (dataMime.includes('gif')) return '.gif';
  if (dataMime.includes('jpeg') || dataMime.includes('jpg')) return '.jpg';
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    const ext = path.extname(pathname);
    if (['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg', '.mp4', '.mov', '.webm'].includes(ext)) return ext;
  } catch {}
  return fallback;
}

// ─── Check if a file is a valid video (has video stream) ─────────────────────
function probeVideo(filePath) {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) { resolve(false); return; }
      const hasVideo = metadata?.streams?.some(s => s.codec_type === 'video');
      resolve(hasVideo || false);
    });
  });
}

// ─── Get video duration ───────────────────────────────────────────────────────
function getVideoDuration(filePath) {
  return new Promise((resolve) => {
    ffmpeg.ffprobe(filePath, (err, metadata) => {
      if (err) { resolve(null); return; }
      resolve(metadata?.format?.duration || null);
    });
  });
}

// ─── Convert image to video clip with Ken Burns effect ────────────────────────
function imageToVideoClip(imagePath, outputPath, duration, effect = 'zoom-in', width = 1920, height = 1080, visualStyle = 'cinematic') {
  return new Promise((resolve, reject) => {
    // Ken Burns zoom/pan filters. fps=30 makes zoompan generate frames at
    // exactly the output rate (see -r 30 below) — without it, zoompan
    // defaults to an internal 25fps and FFmpeg has to convert 25→30fps for
    // the final encode, which duplicates frames unevenly and reads as
    // judder in the zoom/pan motion.
    const frames = Math.ceil(duration * 30);
    const sourceScale = Math.max(width, height) * 4;
    const motionFilters = {
      'zoom-in':      `scale=${sourceScale}:-2,zoompan=z='min(zoom+0.0015,1.5)':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=30`,
      'zoom-out':     `scale=${sourceScale}:-2,zoompan=z='if(lte(zoom,1.0),1.5,max(1.001,zoom-0.0015))':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=30`,
      'pan-right':    `scale=${sourceScale}:-2,zoompan=z=1.3:x='min(x+1,iw-iw/zoom)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=30`,
      'pan-left':     `scale=${sourceScale}:-2,zoompan=z=1.3:x='max(x-1,0)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=30`,
      'zoom-in-fast': `scale=${sourceScale}:-2,zoompan=z='min(zoom+0.003,1.8)':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=30`,
    };
    const grade = visualStyle === 'vintage'
      ? 'eq=saturation=0.82:contrast=1.06,colorbalance=rs=0.04:gs=0.01:bs=-0.03,noise=alls=2:allf=t+u,vignette=PI/5'
      : 'eq=saturation=1.08:contrast=1.04:brightness=-0.01,vignette=PI/5';
    const filterStr = `${motionFilters[effect] || motionFilters['zoom-in']},scale=${width}:${height},${grade}`;

    ffmpeg()
      .input(imagePath)
      .inputOptions(['-loop', '1'])
      .videoFilter(filterStr)
      .outputOptions([
        '-t', String(duration),
        '-r', '30',
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-an',
      ])
      .output(outputPath)
      .on('end', resolve)
      .on('error', reject)
      .run();
  });
}

// ─── Trim a video to exact duration, keeping full video motion ───────────────
function trimVideo(inputPath, outputPath, duration, width = 1920, height = 1080, visualStyle = 'cinematic') {
  return new Promise((resolve, reject) => {
    ffmpeg()
      .input(inputPath)
      .inputOptions(['-stream_loop', '-1'])
      .outputOptions([
        '-t', String(duration),
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-r', '30',
        '-vf', `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},${visualStyle === 'vintage' ? 'eq=saturation=0.82:contrast=1.06,colorbalance=rs=0.04:gs=0.01:bs=-0.03,noise=alls=2:allf=t+u,' : 'eq=saturation=1.08:contrast=1.04:brightness=-0.01,'}vignette=PI/5`,
        '-an',
      ])
      .output(outputPath)
      .on('end', resolve)
      .on('error', reject)
      .run();
  });
}

// ─── Concatenate clips with crossfade transitions ────────────────────────────
export function concatenateWithCrossfade(clipPaths, outputPath, crossfadeDuration = 0, { minTotalDuration = 0 } = {}) {
  return new Promise((resolve, reject) => {
    if (crossfadeDuration <= 0) return simpleConcat(clipPaths, outputPath, { minTotalDuration }).then(resolve, reject);
    if (clipPaths.length === 1) {
      if (minTotalDuration > 0) {
        // Um clipe só: o simpleConcat reencoda e completa a duração se faltar.
        return simpleConcat(clipPaths, outputPath, { minTotalDuration }).then(resolve, reject);
      }
      // Single clip — just copy it
      fs.copyFileSync(clipPaths[0], outputPath);
      return resolve();
    }

    const cmd = ffmpeg();
    clipPaths.forEach(p => cmd.input(p));

    Promise.all(clipPaths.map(p => getVideoDuration(p))).then(durations => {
      const dur = clipPaths.map((_, i) => Math.max(0.2, Number(durations[i]) || 5));

      // Offset cumulativo que nunca regride: cada transição usa um crossfade
      // seguro (mín. 0.15s, máx. 40% do menor clipe do par).
      let filterComplex = '';
      let currentStream = '[0:v]';
      let timeline = dur[0];

      for (let i = 1; i < clipPaths.length; i++) {
        const safeXfade = Math.max(0.15, Math.min(crossfadeDuration, Math.min(dur[i - 1], dur[i]) * 0.4));
        const offset = Math.max(0, timeline - safeXfade);
        const nextStream = i === clipPaths.length - 1 ? '[vend]' : `[v${i}]`;
        filterComplex += `${currentStream}[${i}:v]xfade=transition=fade:duration=${safeXfade.toFixed(3)}:offset=${offset.toFixed(3)}${nextStream};`;
        currentStream = nextStream;
        timeline = offset + safeXfade + dur[i] - safeXfade; // = offset + dur[i]
      }

      // A linha do tempo termina em `timeline` s. Se a narração for mais longa, congela o último
      // quadro pelo tempo que falta: o vídeo NUNCA pode acabar antes da fala (o -shortest do
      // mix cortaria a narração no meio da frase).
      const pad = minTotalDuration > timeline + 0.05 ? minTotalDuration - timeline : 0;
      if (pad > NARRATION_TAIL_SECONDS + 0.1) {
        console.log(`  ⏱️ Vídeo (${timeline.toFixed(1)}s) mais curto que a narração (${(minTotalDuration - NARRATION_TAIL_SECONDS).toFixed(1)}s) — estendendo o último quadro em ${pad.toFixed(1)}s para não cortar a fala`);
      }
      filterComplex += pad > 0
        ? `[vend]tpad=stop_mode=clone:stop_duration=${pad.toFixed(3)}[outv]`
        : '[vend]null[outv]';

      cmd
        .complexFilter(filterComplex)
        .outputOptions([
          '-map', '[outv]',
          '-c:v', 'libx264',
          '-preset', 'fast',
          '-crf', '20',
          '-pix_fmt', 'yuv420p',
          '-r', '30',
          '-an',
        ])
        .output(outputPath)
        .on('end', resolve)
        .on('error', (err) => {
          // Fallback: simple concat without crossfade
          console.warn('  ⚠️ Crossfade failed, using simple concat:', err.message);
          simpleConcat(clipPaths, outputPath, { minTotalDuration }).then(resolve).catch(reject);
        })
        .run();
    }).catch(reject);
  });
}

// ─── Simple concat fallback (re-encode: stream copy trava com streams diferentes) ──
export function simpleConcat(clipPaths, outputPath, { minTotalDuration = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const listFile = outputPath + '.txt';
    fs.writeFileSync(listFile, clipPaths.map(p => `file '${path.resolve(p)}'`).join('\n'));
    Promise.all(clipPaths.map(p => getVideoDuration(p))).then((durations) => {
      // Mesma regra do crossfade: se o vídeo ficar mais curto que a narração, congela o último quadro.
      const total = durations.reduce((sum, d) => sum + (Number(d) || 0), 0);
      const pad = minTotalDuration > total + 0.05 ? minTotalDuration - total : 0;
      const cmd = ffmpeg()
        .input(listFile)
        .inputOptions(['-f', 'concat', '-safe', '0']);
      if (pad > 0) {
        if (pad > NARRATION_TAIL_SECONDS + 0.1) {
          console.log(`  ⏱️ Vídeo (${total.toFixed(1)}s) mais curto que a narração (${(minTotalDuration - NARRATION_TAIL_SECONDS).toFixed(1)}s) — estendendo o último quadro em ${pad.toFixed(1)}s`);
        }
        cmd.videoFilter(`tpad=stop_mode=clone:stop_duration=${pad.toFixed(3)}`);
      }
      cmd
        .outputOptions(['-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30', '-an'])
        .output(outputPath)
        .on('end', () => { try { fs.unlinkSync(listFile); } catch {} resolve(); })
        .on('error', reject)
        .run();
    }).catch(reject);
  });
}

// ─── Placeholder clip (gradiente animado) via FFmpeg direto ──────────────────
// fluent-ffmpeg rejeita `-f lavfi` (não aparece na lista de formatos dele),
// por isso o spawn direto do binário.
const PLACEHOLDER_COLORS = [
  ['0x152238', '0xd97706'], ['0x1f2937', '0x14b8a6'], ['0x111827', '0xef4444'], ['0x172554', '0xfacc15'],
  ['0x0f172a', '0x2563eb'], ['0x1c1917', '0xf97316'], ['0x0b2b26', '0x22c55e'], ['0x2e1065', '0xa855f7'],
  ['0x1e1b4b', '0x38bdf8'], ['0x450a0a', '0xfb7185'],
];

export function makePlaceholderClip(outputPath, duration, seed = 0, width = 1920, height = 1080) {
  const s = Math.abs(Math.trunc(Number(seed) || 0));
  const [c0, c1] = PLACEHOLDER_COLORS[s % PLACEHOLDER_COLORS.length];
  const layout = Math.floor(s / 10) % 4;
  const coords = [
    `x0=0:y0=0:x1=${width}:y1=${height}`,
    `x0=${width}:y0=0:x1=0:y1=${height}`,
    `x0=${Math.round(width / 2)}:y0=0:x1=${Math.round(width / 2)}:y1=${height}`,
    `x0=0:y0=${Math.round(height / 2)}:x1=${width}:y1=${Math.round(height / 2)}`,
  ][layout];
  const args = [
    '-y', '-f', 'lavfi',
    '-i', `gradients=s=${width}x${height}:r=30:c0=${c0}:c1=${c1}:${coords}:speed=0.015:duration=${duration}`,
    '-t', String(duration),
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '22', '-pix_fmt', 'yuv420p', '-r', '30', '-an',
    outputPath,
  ];
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', d => { stderr += String(d).slice(0, 2000); });
    proc.on('error', reject);
    proc.on('close', code => code === 0
      ? resolve()
      : reject(new Error(`ffmpeg placeholder exit ${code}: ${stderr.slice(-300)}`)));
  });
}

// ─── Mix narration + background music ────────────────────────────────────────
function mixAudio(videoPath, voicePath, musicPath, outputPath, narrationSpeed = 1) {
  return new Promise((resolve, reject) => {
    const cmd = ffmpeg(videoPath).input(voicePath);

    // atempo preserva o tom da voz (não é "chipmunk"); acima de 2x seria
    // preciso encadear filtros, mas o limite do app é 1.4x.
    const speed = Math.max(1, Math.min(1.4, Number(narrationSpeed) || 1));
    const tempo = speed > 1.005 ? `atempo=${speed.toFixed(3)},` : '';

    if (musicPath && fs.existsSync(musicPath)) {
      cmd
        .input(musicPath)
        .complexFilter([
          `[1:a]${tempo}volume=1.0[voice]`,
          '[2:a]volume=0.15,aloop=loop=-1:size=2e+09[music]',
          '[voice][music]amix=inputs=2:duration=first:dropout_transition=2[audio]',
        ])
        .outputOptions(['-map', '0:v', '-map', '[audio]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest']);
    } else {
      cmd
        .complexFilter([`[1:a]${tempo}volume=1.0[audio]`])
        .outputOptions(['-map', '0:v', '-map', '[audio]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest']);
    }

    cmd
      .output(outputPath)
      .on('end', resolve)
      .on('error', reject)
      .run();
  });
}

// ─── Main render function ─────────────────────────────────────────────────────
async function burnSubtitles(videoPath, subtitlePath, outputPath) {
  return new Promise((resolve, reject) => {
    ffmpeg(videoPath)
      .videoFilter(`subtitles=${subtitlePath}`)
      .outputOptions(['-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', '30', '-an'])
      .output(outputPath)
      .on('end', resolve)
      .on('error', reject)
      .run();
  });
}

export async function renderVideo({ visuals, segments, audioBase64, audioMimeType = 'audio/pcm', musicUrl, thumbnailBase64, narrationSpeed = 1, audioDurationSeconds = 0, subtitleScript = '', format = 'Landscape 16:9', width, height, visualStyle = 'cinematic', tmpDir }) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const isPortrait = String(format).includes('9:16');
  const isSquare = String(format).includes('1:1');
  const frameWidth = Number(width) || (isPortrait || isSquare ? 1080 : 1920);
  const frameHeight = Number(height) || (isPortrait ? 1920 : 1080);

  // { index, path } for every scene that ended up with SOME real content
  // (its own, or borrowed from a neighbor). Sorted back into order at the end.
  const resolvedClips = [];
  const pendingIndexes = []; // failed with no earlier clip to borrow from yet

  const clipDuration = (i) => getClipDuration(visuals[i], segments[i] || segments[segments.length - 1] || {});

  // Keep clip durations equal to the shared slot plan; hard cuts do not consume timeline.
  const renderedDuration = (i) => clipDuration(i) + (i < visuals.length - 1 ? CROSSFADE_SECONDS : 0);

  const borrowNeighbor = (i, outPath) => {
    if (resolvedClips.length === 0) return false;
    const donor = resolvedClips[resolvedClips.length - 1];
    try {
      fs.copyFileSync(donor.path, outPath);
      resolvedClips.push({ index: i, path: outPath });
      console.log(`    ♻️ Reaproveitando clipe ${donor.index + 1} para a cena ${i + 1}`);
      return true;
    } catch (copyErr) {
      console.warn(`  ⚠️ Falha ao reaproveitar clipe pra cena ${i + 1}: ${copyErr.message}`);
      return false;
    }
  };

  for (let i = 0; i < visuals.length; i++) {
    const visual = visuals[i];
    const duration = renderedDuration(i);
    const outPath = path.join(tmpDir, `clip_${i}.mp4`);

    if (!visual?.url) {
      console.warn(`  ⚠️ Clipe ${i + 1}: sem URL — tentando reaproveitar clipe adjacente`);
      if (!borrowNeighbor(i, outPath)) pendingIndexes.push(i);
      continue;
    }

    console.log(`  🎬 Processando clipe ${i + 1}/${visuals.length} — ${duration.toFixed(1)}s...`);

    const rawPath = path.join(tmpDir, `raw_${i}`);
    const isSvg = /^data:image\/svg/i.test(visual.url) || extensionForUrl(visual.url, '') === '.svg';

    try {
      if (isSvg) {
        // A resolveVisualSlots-generated SVG data URL can only reach here in
        // the total-outage last-resort case (see visualsPipeline.ts) — the
        // scene it belongs to has no real donor of its own either. Treat it
        // the same as any other failure: borrow a neighbor if one exists.
        throw new Error('SVG placeholder do resolvedor — sem conteúdo real para baixar');
      }

      // Download the file (video or image)
      await downloadFile(visual.url, rawPath);

      // Probe to check if it's a real video
      const isVideo = await probeVideo(rawPath);

      if (isVideo) {
        // It's a Pexels video — trim to needed duration, keep natural motion
        console.log(`    ✅ Vídeo real detectado — trimando para ${duration.toFixed(1)}s`);
        await trimVideo(rawPath, outPath, duration, frameWidth, frameHeight, visualStyle);
      } else {
        // It's an image — apply Ken Burns animation
        console.log(`    🖼️ Imagem detectada — aplicando Ken Burns`);
        // Rename to add extension so ffmpeg handles the real image type correctly
        const imgPath = rawPath + extensionForUrl(visual.url, '.jpg');
        fs.renameSync(rawPath, imgPath);
        await imageToVideoClip(imgPath, outPath, duration, visual.effect || 'zoom-in', frameWidth, frameHeight, visualStyle);
      }

      resolvedClips.push({ index: i, path: outPath });
    } catch (err) {
      console.warn(`  ⚠️ Clipe ${i + 1} falhou: ${err.message}. Tentando reaproveitar clipe adjacente...`);
      if (!borrowNeighbor(i, outPath)) pendingIndexes.push(i);
    }
  }

  // Clips that failed before any real clip existed yet (almost always just
  // the first one or two) borrow from the first clip that DID succeed.
  if (pendingIndexes.length > 0 && resolvedClips.length > 0) {
    const donor = resolvedClips[0];
    for (const i of pendingIndexes) {
      const outPath = path.join(tmpDir, `clip_${i}.mp4`);
      try {
        fs.copyFileSync(donor.path, outPath);
        resolvedClips.push({ index: i, path: outPath });
        console.log(`    ♻️ Reaproveitando clipe ${donor.index + 1} para a cena ${i + 1}`);
      } catch (copyErr) {
        console.warn(`  ⚠️ Falha ao reaproveitar (2ª passada) pra cena ${i + 1}: ${copyErr.message}`);
      }
    }
  }

  // Absolute last resort — only reachable if literally every clip in the
  // whole video failed (a full network outage), so there is nothing left to
  // borrow from at all.
  if (resolvedClips.length === 0) {
    console.error('  ⚠️ Nenhum clipe real processado no vídeo inteiro — usando placeholders de último recurso');
    for (let i = 0; i < visuals.length; i++) {
      const outPath = path.join(tmpDir, `clip_${i}.mp4`);
      try {
        await makePlaceholderClip(outPath, renderedDuration(i), i, frameWidth, frameHeight);
        resolvedClips.push({ index: i, path: outPath });
      } catch (e2) { console.warn(`  ⚠️ Placeholder do clipe ${i + 1} falhou: ${e2.message}`); }
    }
  }

  resolvedClips.sort((a, b) => a.index - b.index);
  const processedClips = resolvedClips.map(c => c.path);

  if (processedClips.length === 0) throw new Error('Nenhum clipe processado com sucesso');

  // Save narration audio
  console.log('  🎙️ Adicionando narração...');
  const voicePath = path.join(tmpDir, 'voice.pcm');
  fs.writeFileSync(voicePath, Buffer.from(audioBase64, 'base64'));

  // Converte áudio para MP3 — formato depende do mimeType retornado pelo Gemini TTS
  // audio/pcm ou audio/L16 → raw PCM s16le 24000Hz mono
  // audio/wav              → WAV padrão, FFmpeg detecta automaticamente
  const voiceConvPath = path.join(tmpDir, 'voice.mp3');
  const isRawPcm = !audioMimeType || audioMimeType.includes('pcm') || audioMimeType.includes('L16');

  await new Promise((resolve, reject) => {
    const cmd = ffmpeg(voicePath);
    if (isRawPcm) {
      cmd.inputOptions(['-f', 's16le', '-ar', '24000', '-ac', '1']);
    }
    cmd
      .outputOptions(['-c:a', 'libmp3lame', '-b:a', '128k'])
      .output(voiceConvPath)
      .on('end', resolve)
      .on('error', (err) => {
        console.warn('  ⚠️ Conversão de áudio falhou, tentando sem inputOptions:', err.message);
        // Fallback: tenta sem forçar formato de entrada
        ffmpeg(voicePath)
          .outputOptions(['-c:a', 'libmp3lame', '-b:a', '128k'])
          .output(voiceConvPath)
          .on('end', resolve)
          .on('error', () => { fs.copyFileSync(voicePath, voiceConvPath); resolve(); })
          .run();
      })
      .run();
  });

  // Duração REAL da narração (já na velocidade final). O vídeo precisa durar pelo menos isso:
  // antes ele durava só a soma dos clipes planejados e o -shortest cortava a fala restante.
  const narrationSpeedUsed = Math.max(1, Math.min(1.4, Number(narrationSpeed) || 1));
  const narrationRaw = Number(await getVideoDuration(voiceConvPath)) || Number(audioDurationSeconds) || 0;
  const narrationSeconds = narrationRaw / narrationSpeedUsed;
  const minTotalDuration = narrationSeconds > 0 ? narrationSeconds + NARRATION_TAIL_SECONDS : 0;

  // Concatenate with hard cuts so narration beats are not softened by repeated dissolves.
  console.log(`  🔗 Concatenando ${processedClips.length} clipes com cortes secos...`);
  const concatPath = path.join(tmpDir, 'concat.mp4');
  await concatenateWithCrossfade(processedClips, concatPath, CROSSFADE_SECONDS, { minTotalDuration });

  const concatSeconds = Number(await getVideoDuration(concatPath)) || 0;
  console.log(`  ⏱️ Duração: vídeo ${concatSeconds.toFixed(1)}s | narração ${narrationSeconds.toFixed(1)}s`);
  if (narrationSeconds > 0 && concatSeconds + 0.1 < narrationSeconds) {
    console.warn(`  ⚠️ O vídeo (${concatSeconds.toFixed(1)}s) ficou mais curto que a narração (${narrationSeconds.toFixed(1)}s) — o final da fala pode ser cortado`);
  }

  // Background music: accept either a remote URL or a local file path already on disk
  let musicPath = null;
  if (musicUrl && !String(musicUrl).startsWith('__')) {
    try {
      if (/^https?:\/\//i.test(musicUrl)) {
        musicPath = path.join(tmpDir, 'music.mp3');
        await downloadFile(musicUrl, musicPath);
        console.log('  🎵 Música de fundo (download) adicionada');
      } else if (fs.existsSync(musicUrl)) {
        musicPath = musicUrl;
        console.log('  🎵 Música de fundo (local) adicionada');
      } else {
        console.warn('  ⚠️ musicUrl inválido — sem música de fundo');
      }
    } catch {
      console.warn('  ⚠️ Música de fundo não disponível');
      musicPath = null;
    }
  }

  // Mix audio over video
  let finalVideoPath = concatPath;
  if (subtitleScript && subtitleScript.includes('Dialogue:')) {
    const subtitlePath = path.join(tmpDir, 'captions.ass');
    const captionedPath = path.join(tmpDir, 'captioned.mp4');
    fs.writeFileSync(subtitlePath, subtitleScript, 'utf8');
    console.log('  💬 Gravando legendas palavra a palavra e diagramas no vídeo...');
    await burnSubtitles(concatPath, subtitlePath, captionedPath);
    finalVideoPath = captionedPath;
  }
  const mixedPath = path.join(tmpDir, 'mixed.mp4');
  await mixAudio(finalVideoPath, voiceConvPath, musicPath, mixedPath, narrationSpeed);

  console.log('  ✅ Renderização concluída!');
  return { videoPath: mixedPath, tmpDir };
}

// Cleanup temp files
export function cleanupTmp(tmpDir) {
  if (fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    console.log('  🧹 Arquivos temporários removidos');
  }
}
