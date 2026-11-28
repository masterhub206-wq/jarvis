import { createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { lookup } from 'node:dns/promises';
import net from 'node:net';

const execFileAsync = promisify(execFile);
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_BYTES || 1610612736);
const PART_BYTES = Number(process.env.PART_BYTES || 62914560);
const DELIVERY_BASE = (process.env.RAILWAY_DELIVERY_URL || '').replace(/\/$/, '');
const DELIVERY_TOKEN = process.env.RAILWAY_DELIVERY_TOKEN || '';

function assertPayload(value) {
  if (!value || typeof value !== 'object') throw new Error('Invalid job payload.');
  if (!/^[0-9a-f-]{36}$/i.test(String(value.jobId || ''))) throw new Error('Invalid job id.');
  const jid = String(value.targetJid || '');
  if (!/^\d{8,16}@s\.whatsapp\.net$/.test(jid) && !/^\d{5,25}-\d{5,25}@g\.us$/.test(jid)) {
    throw new Error('Unsupported WhatsApp destination.');
  }
  if (!Array.isArray(value.links) || value.links.length < 1 || value.links.length > 8) throw new Error('Invalid download options.');
  for (const item of value.links) {
    if (!item || typeof item.label !== 'string' || typeof item.url !== 'string') throw new Error('Invalid download option.');
    validateUrlShape(item.url);
  }
  if (!DELIVERY_BASE.startsWith('https://') || !DELIVERY_TOKEN) throw new Error('Railway delivery secrets are not configured.');
  return value;
}

function validateUrlShape(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || net.isIP(url.hostname)) throw new Error('Only public HTTPS download links are accepted.');
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('Private network destinations are not accepted.');
  return url;
}

function isPrivateAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const p = address.split('.').map(Number);
    return p[0] === 0 || p[0] === 10 || p[0] === 127 ||
      (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || p[0] >= 224;
  }
  if (family === 6) {
    const v = address.toLowerCase();
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.');
  }
  return true;
}

async function validatePublicHost(url) {
  const records = await lookup(url.hostname, { all: true, verbatim: true });
  if (!records.length || records.some(record => isPrivateAddress(record.address))) {
    throw new Error('Download host did not resolve to a public address.');
  }
}

async function fetchWithSafeRedirects(rawUrl, redirects = 0) {
  const url = validateUrlShape(rawUrl);
  if (redirects > 5) throw new Error('Too many download redirects.');
  await validatePublicHost(url);
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(120000) });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location');
    if (!location) throw new Error('Download redirect did not include a location.');
    return fetchWithSafeRedirects(new URL(location, url).toString(), redirects + 1);
  }
  if (!response.ok || !response.body) throw new Error(`Download server returned HTTP ${response.status}.`);
  return response;
}

function safeName(value) {
  return String(value || 'media-file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'media-file';
}

function extensionFromResponse(response, url) {
  const disposition = response.headers.get('content-disposition') || '';
  const utf = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  let name = utf ? decodeURIComponent(utf) : plain;
  if (!name) name = path.basename(new URL(url).pathname);
  const ext = path.extname(name || '').toLowerCase();
  if (/^\.[a-z0-9]{1,8}$/.test(ext)) return ext;
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('matroska')) return '.mkv';
  if (contentType.includes('webm')) return '.webm';
  if (contentType.includes('quicktime')) return '.mov';
  if (contentType.includes('avi')) return '.avi';
  if (contentType.includes('mp4') || contentType.startsWith('video/')) return '.mp4';
  return '.mp4';
}

function mimeFor(ext) {
  return ({ '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.avi': 'video/x-msvideo', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.pdf': 'application/pdf' })[ext] || 'application/octet-stream';
}

function looksLikeMedia(buffer, ext) {
  if (buffer.length < 12) return false;
  if (['.mp4', '.m4v', '.mov'].includes(ext)) return buffer.subarray(4, 8).toString() === 'ftyp';
  if (ext === '.mkv' || ext === '.webm') return buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (ext === '.avi') return buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'AVI ';
  return !buffer.subarray(0, 256).toString('utf8').trimStart().startsWith('<!DOCTYPE html') && !buffer.subarray(0, 256).toString('utf8').trimStart().startsWith('{"success":false');
}

async function downloadToDisk(url, targetPath) {
  const response = await fetchWithSafeRedirects(url);
  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_FILE_BYTES) throw new Error(`File exceeds the configured ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB limit.`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(targetPath, { flags: 'wx' }));
  const info = await stat(targetPath);
  if (info.size < 1024) throw new Error('Downloaded file is empty or too small.');
  if (info.size > MAX_FILE_BYTES) throw new Error('Downloaded file exceeds the configured size limit.');
  const handle = await open(targetPath, 'r');
  const header = Buffer.alloc(512);
  try { await handle.read(header, 0, 512, 0); } finally { await handle.close(); }
  const ext = extensionFromResponse(response, url);
  if (!looksLikeMedia(header, ext)) throw new Error('The provider returned a web page or unsupported file, not a media file.');
  return { size: info.size, ext, mime: mimeFor(ext) };
}

async function splitIfNeeded(inputPath, ext, size, workDir) {
  if (size <= PART_BYTES) return [{ path: inputPath, ext }];
  if (!['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi'].includes(ext)) {
    throw new Error('This file is larger than the WhatsApp delivery part limit and cannot be safely split as video.');
  }
  const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', inputPath]);
  const duration = Number(stdout.trim());
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('FFprobe could not read the video duration.');
  let segmentSeconds = Math.max(20, Math.floor(duration * (PART_BYTES * 0.72 / size)));
  let parts = [];
  for (let attempt = 0; attempt < 4; attempt++) {
    for (const name of await readdir(workDir)) if (name.startsWith('part-')) await rm(path.join(workDir, name), { force: true });
    const pattern = path.join(workDir, 'part-%03d.mkv');
    await execFileAsync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath, '-map', '0', '-c', 'copy', '-f', 'segment', '-segment_format', 'matroska', '-segment_time', String(segmentSeconds), '-reset_timestamps', '1', pattern], { timeout: 900000, maxBuffer: 10 * 1024 * 1024 });
    const names = (await readdir(workDir)).filter(name => /^part-\d+\.mkv$/.test(name)).sort();
    parts = await Promise.all(names.map(async name => ({ path: path.join(workDir, name), ext: '.mkv', size: (await stat(path.join(workDir, name))).size })));
    if (parts.length && parts.every(part => part.size <= PART_BYTES)) return parts;
    segmentSeconds = Math.max(10, Math.floor(segmentSeconds * 0.65));
  }
  throw new Error('FFmpeg could not split the media into WhatsApp-sized parts.');
}

async function postStatus(payload, required = false) {
  const response = await fetch(`${DELIVERY_BASE}/status`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-download-token': DELIVERY_TOKEN },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok && required) throw new Error(`Railway status callback failed (${response.status}).`);
}

async function deliverPart(job, part, index, total, label) {
  const buffer = await readFile(part.path);
  const filename = safeName(`${safeName(job.title)}-${safeName(label)}${total > 1 ? `-part-${index}-of-${total}` : ''}${part.ext}`);
  const caption = `${job.title}\n${label}${total > 1 ? ` · Part ${index}/${total}` : ''}\nJ.A.R.V.I.S. authorized media delivery`;
  let lastError = 'Railway delivery failed.';
  for (let attempt = 1; attempt <= 3; attempt++) {
    const response = await fetch(`${DELIVERY_BASE}/file`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(buffer.length),
        'x-download-token': DELIVERY_TOKEN,
        'x-job-id': job.jobId,
        'x-target-jid': job.targetJid,
        'x-file-name': encodeURIComponent(filename),
        'x-mime-type': mimeFor(part.ext),
        'x-caption': encodeURIComponent(caption),
        'x-part-number': String(index),
        'x-total-parts': String(total)
      },
      body: buffer,
      signal: AbortSignal.timeout(180000)
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok && result.success === true) return;
    lastError = result.message || `Railway delivery failed (${response.status}).`;
    if (response.status < 500 && response.status !== 429) break;
    await new Promise(resolve => setTimeout(resolve, attempt * 2500));
  }
  throw new Error(lastError);
}

async function main() {
  const job = assertPayload(JSON.parse(process.env.DOWNLOAD_PAYLOAD || 'null'));
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'jarvis-download-'));
  let delivered = 0;
  try {
    await postStatus({ jobId: job.jobId, targetJid: job.targetJid, state: 'running', completedFiles: 0, message: 'Worker started.' });
    for (const [linkIndex, link] of job.links.entries()) {
      const targetPath = path.join(workDir, `source-${linkIndex + 1}`);
      console.log(`Processing authorized media option ${linkIndex + 1}/${job.links.length}: ${safeName(link.label)}`);
      const downloaded = await downloadToDisk(link.url, targetPath);
      const parts = await splitIfNeeded(targetPath, downloaded.ext, downloaded.size, workDir);
      for (let i = 0; i < parts.length; i++) {
        await deliverPart(job, parts[i], i + 1, parts.length, link.label);
      }
      delivered++;
      console.log(`Delivered option ${delivered}/${job.links.length}.`);
    }
    await postStatus({ jobId: job.jobId, targetJid: job.targetJid, state: 'completed', completedFiles: delivered, message: `${job.title}\nDelivered ${delivered} file option(s) successfully.` }, true);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Download worker failed.';
    console.error('Download worker failed:', message);
    await postStatus({ jobId: job.jobId, targetJid: job.targetJid, state: 'failed', completedFiles: delivered, message }, false).catch(() => undefined);
    process.exitCode = 1;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Worker failed.');
  process.exitCode = 1;
});
