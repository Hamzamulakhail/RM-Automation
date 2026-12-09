import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MAX_DOWNLOAD_BYTES = 95 * 1024 * 1024;
export const DEFAULT_MAX_DURATION = 300;

let cachedCookiesPath = '';

export async function getCookiesFilePath(cookiesB64 = process.env.YTDLP_COOKIES_B64 || '') {
  const b64 = String(cookiesB64 || '').trim();
  if (!b64) return '';
  if (cachedCookiesPath && fs.existsSync(cachedCookiesPath)) return cachedCookiesPath;
  const target = path.join(os.tmpdir(), 'rm-ytdlp-cookies.txt');
  const decoded = Buffer.from(b64, 'base64').toString('utf8');
  await fsp.writeFile(target, decoded, { mode: 0o600 });
  cachedCookiesPath = target;
  return target;
}

export function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === 'ip6-localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    ) {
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

export function validateSourceUrl(rawUrl, { requireHttps = false } = {}) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed || trimmed.length > 1000) throw new Error('Invalid source URL');
  const parsed = new URL(trimmed);
  if (requireHttps) {
    if (parsed.protocol !== 'https:') throw new Error('Only HTTPS URLs are allowed');
  } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS URLs are allowed');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL cannot contain credentials');
  }
  if (isPrivateHost(parsed.hostname)) {
    throw new Error('Private or localhost URLs are not allowed');
  }
  return parsed.toString();
}

export function normalizeListTargetUrl(rawUrl, { platform = 'auto', onlyShorts = false } = {}) {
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

export async function runYtDlp(args, { timeoutMs = 120_000, maxBuffer = 25 * 1024 * 1024 } = {}) {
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

export async function fetchVideoList({ url, platform = 'auto', sort = 'newest', maxItems = 40, maxDurationSec = DEFAULT_MAX_DURATION, onlyShorts = false }) {
  const safeSort = ['oldest', 'newest', 'viral'].includes(sort) ? sort : 'newest';
  const safeMaxItems = Math.max(5, Math.min(100, Number(maxItems || 40)));
  const safeMaxDur = Math.max(15, Math.min(600, Number(maxDurationSec || DEFAULT_MAX_DURATION)));

  const { normalizedUrl, isYouTube } = normalizeListTargetUrl(url, {
    platform,
    onlyShorts: Boolean(onlyShorts),
  });

  const scanLimit = safeSort === 'newest' ? safeMaxItems : Math.min(180, Math.max(safeMaxItems * 3, 80));
  const args = [
    '--flat-playlist',
    '--dump-single-json',
    '--ignore-errors',
    '--playlist-end',
    String(scanLimit),
    normalizedUrl,
  ];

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

  const items = rawEntries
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
    .filter((item) => item.duration === 0 || item.duration <= safeMaxDur);

  if (safeSort === 'viral') {
    items.sort((a, b) => b.view_count - a.view_count || a._idx - b._idx);
  } else if (safeSort === 'oldest') {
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
    items: items.slice(0, safeMaxItems).map(({ _idx, ...rest }) => rest),
  };
}

export async function downloadVideoToTemp({ url, maxDurationSec = DEFAULT_MAX_DURATION }) {
  const sourceUrl = validateSourceUrl(url);
  const safeMaxDur = Math.max(15, Math.min(600, Number(maxDurationSec || DEFAULT_MAX_DURATION)));

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rmrepost-'));
  try {
    const metaArgs = ['--dump-single-json', '--no-playlist', sourceUrl];
    const metaOut = await runYtDlp(metaArgs, { timeoutMs: 45_000 });
    const meta = JSON.parse(metaOut.stdout || '{}');
    const duration = Math.round(Number(meta.duration || 0));
    if (duration > safeMaxDur) {
      const err = new Error(`Video duration (${duration}s) exceeds ${safeMaxDur}s limit.`);
      err.statusCode = 400;
      throw err;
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
      const err = new Error('Downloader produced no output file.');
      err.statusCode = 502;
      throw err;
    }

    const fullPath = path.join(tmpDir, mp4File);
    const stat = await fsp.stat(fullPath);
    if (stat.size <= 0 || stat.size > MAX_DOWNLOAD_BYTES) {
      const err = new Error(`Downloaded file size (${Math.round(stat.size / (1024 * 1024))}MB) exceeds limit.`);
      err.statusCode = 413;
      throw err;
    }

    return {
      tmpDir,
      fullPath,
      filename: mp4File,
      size: stat.size,
      duration,
      meta: {
        title: String(meta.title || meta.fulltitle || ''),
        description: String(meta.description || ''),
        uploader: String(meta.uploader || meta.channel || ''),
        view_count: Number(meta.view_count || 0) || 0,
      },
    };
  } catch (err) {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export function cleanCaptionText(raw) {
  return String(raw || '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\b(?:follow|subscribe|like\s+and\s+share)\b[^.\n]*[.\n]?/gi, '')
    .replace(/#(fyp|foryou|foryoupage|tiktok|shorts|youtubeshorts|viral|trending)\b/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function buildRepostCaption(itemTitle, captionMode = 'clean_original', customCaption = '', downloadedMeta = null) {
  const mode = captionMode || 'clean_original';
  const custom = String(customCaption || '').trim();
  const origRaw = String(downloadedMeta?.description || downloadedMeta?.title || itemTitle || '').trim();

  if (mode === 'custom_only') return custom;
  if (mode === 'original') return origRaw || custom;

  const cleaned = cleanCaptionText(origRaw);
  if (mode === 'original_plus_custom') {
    if (cleaned && custom) return `${cleaned}\n\n${custom}`;
    return cleaned || custom;
  }
  return cleaned || origRaw || custom;
}
