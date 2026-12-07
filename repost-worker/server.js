import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT || 7860);
const REPOST_SECRET = String(process.env.REPOST_SECRET || '').trim();
const YTDLP_COOKIES_B64 = String(process.env.YTDLP_COOKIES_B64 || '').trim();
const MAX_DOWNLOAD_BYTES = 95 * 1024 * 1024;
const DEFAULT_MAX_DURATION = 300;

let cachedCookiesPath = '';

async function getCookiesFilePath() {
  if (!YTDLP_COOKIES_B64) return '';
  if (cachedCookiesPath && fs.existsSync(cachedCookiesPath)) return cachedCookiesPath;
  const target = path.join(os.tmpdir(), 'rm-ytdlp-cookies.txt');
  const decoded = Buffer.from(YTDLP_COOKIES_B64, 'base64').toString('utf8');
  await fsp.writeFile(target, decoded, { mode: 0o600 });
  cachedCookiesPath = target;
  return target;
}

function constantTimeMatch(provided, expected) {
  const hashA = crypto.createHash('sha256').update(String(provided || '')).digest();
  const hashB = crypto.createHash('sha256').update(String(expected || '')).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isAuthorized(req) {
  if (!REPOST_SECRET) return true;
  const auth = String(req.headers.authorization || '').trim();
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!token) return false;
  return constantTimeMatch(token, REPOST_SECRET);
}

function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === 'ip6-localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224) {
      return true;
    }
  }
  if (host.includes(':')) {
    if (host === '::' || host === '::1' || host.startsWith('::ffff:') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

function validateSourceUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed || trimmed.length > 1000) throw new Error('Invalid source URL');
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS URLs are allowed');
  }
  if (isPrivateHost(parsed.hostname)) {
    throw new Error('Private or localhost URLs are not allowed');
  }
  return parsed.toString();
}

function normalizeListTargetUrl(rawUrl, { platform = 'auto', sort = 'newest', onlyShorts = false } = {}) {
  const url = validateSourceUrl(rawUrl);
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const isYouTube = platform === 'youtube' || host.includes('youtube.com') || host.includes('youtu.be');

  if (isYouTube && !parsed.pathname.includes('/watch') && !parsed.pathname.includes('/playlist') && !parsed.pathname.includes('/shorts/')) {
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const hasTab = /\/(videos|shorts|streams|playlists)$/i.test(cleanPath);
    if (!hasTab) {
      parsed.pathname = `${cleanPath}${onlyShorts ? '/shorts' : '/shorts'}`;
    }
  }
  return { normalizedUrl: parsed.toString(), isYouTube };
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, limitBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

async function runYtDlp(args, { timeoutMs = 120_000, maxBuffer = 25 * 1024 * 1024 } = {}) {
  const cookiesPath = await getCookiesFilePath().catch(() => '');
  const finalArgs = ['--no-warnings', '--no-call-home'];
  if (cookiesPath) finalArgs.push('--cookies', cookiesPath);
  finalArgs.push(...args);

  return execFileAsync('yt-dlp', finalArgs, {
    shell: false,
    timeout: timeoutMs,
    maxBuffer,
  });
}

function buildItemUrl(entry, baseUrl) {
  if (entry.webpage_url) return entry.webpage_url;
  if (entry.url && /^https?:\/\//i.test(entry.url)) return entry.url;
  const host = new URL(baseUrl).hostname.toLowerCase();
  if (host.includes('youtube.com') || host.includes('youtu.be')) {
    if (entry.id) return `https://www.youtube.com/shorts/${entry.id}`;
  }
  return entry.url || baseUrl;
}

async function handleList(body) {
  const sort = ['oldest', 'newest', 'viral'].includes(body.sort) ? body.sort : 'newest';
  const maxItems = Math.max(5, Math.min(100, Number(body.maxItems || 40)));
  const maxDurationSec = Math.max(15, Math.min(600, Number(body.maxDurationSec || DEFAULT_MAX_DURATION)));
  const onlyShorts = Boolean(body.onlyShorts);

  const { normalizedUrl, isYouTube } = normalizeListTargetUrl(body.url, {
    platform: body.platform || 'auto',
    sort,
    onlyShorts,
  });

  const scanLimit = sort === 'newest' ? maxItems : Math.min(180, Math.max(maxItems * 3, 80));
  const args = [
    '--flat-playlist',
    '--dump-single-json',
    '--ignore-errors',
    '--playlist-end',
    String(scanLimit),
    normalizedUrl,
  ];

  // If YouTube channel fails on /shorts (e.g. channel only has /videos), fallback smoothly
  let stdout = '';
  try {
    const res = await runYtDlp(args, { timeoutMs: 75_000 });
    stdout = res.stdout;
  } catch (firstErr) {
    if (isYouTube && normalizedUrl.endsWith('/shorts') && !onlyShorts) {
      const fallbackUrl = normalizedUrl.replace(/\/shorts$/, '/videos');
      const fallbackArgs = [...args.slice(0, -1), fallbackUrl];
      const res = await runYtDlp(fallbackArgs, { timeoutMs: 75_000 });
      stdout = res.stdout;
    } else {
      throw firstErr;
    }
  }

  const parsed = JSON.parse(stdout || '{}');
  const rawEntries = Array.isArray(parsed.entries)
    ? parsed.entries
    : parsed.id
      ? [parsed]
      : [];

  let items = rawEntries
    .filter((e) => e && (e.id || e.url || e.webpage_url))
    .map((e, idx) => {
      const dur = Number(e.duration || 0);
      return {
        id: String(e.id || e.display_id || idx),
        url: buildItemUrl(e, normalizedUrl),
        title: String(e.title || e.fulltitle || '').trim(),
        description: String(e.description || '').trim(),
        duration: Number.isFinite(dur) ? Math.round(dur) : 0,
        view_count: Number(e.view_count || 0) || 0,
        upload_date: String(e.upload_date || ''),
        timestamp: Number(e.timestamp || 0) || 0,
        uploader: String(e.uploader || e.channel || parsed.uploader || parsed.channel || '').trim(),
        thumbnail: String(e.thumbnail || e.thumbnails?.[0]?.url || ''),
        _idx: idx,
      };
    })
    .filter((item) => item.duration === 0 || item.duration <= maxDurationSec);

  if (sort === 'viral') {
    items.sort((a, b) => b.view_count - a.view_count || a._idx - b._idx);
  } else if (sort === 'oldest') {
    items.sort((a, b) => {
      if (a.timestamp && b.timestamp && a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
      if (a.upload_date && b.upload_date && a.upload_date !== b.upload_date) return a.upload_date.localeCompare(b.upload_date);
      return b._idx - a._idx;
    });
  } else {
    items.sort((a, b) => {
      if (a.timestamp && b.timestamp && a.timestamp !== b.timestamp) return b.timestamp - a.timestamp;
      if (a.upload_date && b.upload_date && a.upload_date !== b.upload_date) return b.upload_date.localeCompare(a.upload_date);
      return a._idx - b._idx;
    });
  }

  return {
    ok: true,
    channelTitle: String(parsed.title || parsed.channel || parsed.uploader || ''),
    items: items.slice(0, maxItems).map(({ _idx, ...rest }) => rest),
  };
}

async function handleDownload(body, res) {
  const sourceUrl = validateSourceUrl(body.url);
  const maxDurationSec = Math.max(15, Math.min(600, Number(body.maxDurationSec || DEFAULT_MAX_DURATION)));

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rmrepost-'));
  try {
    const metaArgs = ['--dump-single-json', '--no-playlist', sourceUrl];
    const metaOut = await runYtDlp(metaArgs, { timeoutMs: 45_000 });
    const meta = JSON.parse(metaOut.stdout || '{}');
    const duration = Math.round(Number(meta.duration || 0));
    if (duration > maxDurationSec) {
      return json(res, 400, {
        ok: false,
        error: `Video duration (${duration}s) exceeds ${maxDurationSec}s limit.`,
      });
    }

    const outTemplate = path.join(tmpDir, 'video.%(ext)s');
    const dlArgs = [
      '--no-playlist',
      '-S',
      'vcodec:h264,res:1080,ext:mp4:m4a',
      '--format',
      'bv*[ext=mp4][filesize<90M]+ba[ext=m4a]/b[ext=mp4][filesize<90M]/bv*+ba/b',
      '--merge-output-format',
      'mp4',
      '--max-filesize',
      '92M',
      '--output',
      outTemplate,
      sourceUrl,
    ];

    await runYtDlp(dlArgs, { timeoutMs: 180_000 });

    const files = await fsp.readdir(tmpDir);
    const mp4File = files.find((f) => f.endsWith('.mp4')) || files[0];
    if (!mp4File) {
      return json(res, 502, { ok: false, error: 'Downloader produced no output file.' });
    }

    const fullPath = path.join(tmpDir, mp4File);
    const stat = await fsp.stat(fullPath);
    if (stat.size <= 0 || stat.size > MAX_DOWNLOAD_BYTES) {
      return json(res, 413, {
        ok: false,
        error: `Downloaded file size (${Math.round(stat.size / (1024 * 1024))}MB) exceeds limit.`,
      });
    }

    const titleB64 = Buffer.from(String(meta.title || meta.fulltitle || ''), 'utf8').toString('base64');
    const descB64 = Buffer.from(String(meta.description || ''), 'utf8').toString('base64');
    const uploaderB64 = Buffer.from(String(meta.uploader || meta.channel || ''), 'utf8').toString('base64');

    res.writeHead(200, {
      'content-type': 'video/mp4',
      'content-length': String(stat.size),
      'cache-control': 'no-store',
      'x-video-title-b64': titleB64,
      'x-video-desc-b64': descB64,
      'x-video-uploader-b64': uploaderB64,
      'x-video-duration': String(duration || 0),
      'x-video-views': String(Number(meta.view_count || 0) || 0),
    });

    await new Promise((resolve, reject) => {
      const stream = fs.createReadStream(fullPath);
      stream.on('error', reject);
      res.on('error', reject);
      res.on('close', resolve);
      stream.on('end', resolve);
      stream.pipe(res);
    });
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && reqUrl.pathname === '/') {
      return json(res, 200, {
        ok: true,
        service: 'rm-repost-worker',
        version: '1.0.0',
        secretConfigured: Boolean(REPOST_SECRET),
      });
    }

    if (!isAuthorized(req)) {
      return json(res, 401, { ok: false, error: 'Unauthorized: invalid or missing REPOST_SECRET' });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/health') {
      const ver = await runYtDlp(['--version'], { timeoutMs: 10_000 })
        .then((r) => r.stdout.trim())
        .catch(() => 'unknown');
      return json(res, 200, {
        ok: true,
        service: 'rm-repost-worker',
        ytdlpVersion: ver,
        authenticated: true,
      });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/list') {
      const body = await readJsonBody(req);
      const data = await handleList(body);
      return json(res, 200, data);
    }

    if (req.method === 'POST' && reqUrl.pathname === '/download') {
      const body = await readJsonBody(req);
      return await handleDownload(body, res);
    }

    return json(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    if (!res.headersSent) {
      return json(res, 400, { ok: false, error: err?.message || 'Worker error' });
    }
    res.destroy();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`RM Repost Worker listening on port ${PORT}`);
});
