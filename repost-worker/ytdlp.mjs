import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MAX_DOWNLOAD_BYTES = 95 * 1024 * 1024;
export const DEFAULT_MAX_DURATION = 300;

let cachedCookiesHash = '';
let cachedCookiesPath = '';

function decodeCookiesInput(rawInput) {
  const raw = String(rawInput || '').trim();
  if (!raw) return '';
  if (/^#\s*(?:Netscape|HTTP)\s+Cookie/i.test(raw) || raw.includes('\t')) {
    return raw;
  }
  try {
    const decoded = Buffer.from(raw.replace(/\s+/g, ''), 'base64').toString('utf8').trim();
    if (/^#\s*(?:Netscape|HTTP)\s+Cookie/i.test(decoded) || decoded.includes('\t')) {
      return decoded;
    }
  } catch {
    // Fall back to raw text below
  }
  return raw;
}

export async function getCookiesFilePath(cookiesInput = '') {
  const rawSource = String(cookiesInput || process.env.YTDLP_COOKIES_B64 || '').trim();
  if (!rawSource) return '';
  const text = decodeCookiesInput(rawSource);
  if (!text) return '';
  const target = path.join(os.tmpdir(), 'rm-ytdlp-cookies.txt');
  if (cachedCookiesHash === text && cachedCookiesPath && fs.existsSync(cachedCookiesPath)) {
    return cachedCookiesPath;
  }
  await fsp.writeFile(target, `${text}\n`, { mode: 0o600 });
  cachedCookiesHash = text;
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
  const isTikTok = platform === 'tiktok' || host.includes('tiktok.com');
  let isTikTokUser = false;

  if (isYouTube && !parsed.pathname.includes('/watch') && !parsed.pathname.includes('/playlist') && !parsed.pathname.includes('/shorts/')) {
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const hasTab = /\/(videos|shorts|streams|playlists)$/i.test(cleanPath);
    if (!hasTab) {
      parsed.pathname = `${cleanPath}${onlyShorts ? '/shorts' : '/shorts'}`;
    }
  } else if (isTikTok) {
    const userMatch = /^\/(@[A-Za-z0-9_.]+)/.exec(parsed.pathname);
    if (userMatch && !/\/(video|photo)\/\d+/i.test(parsed.pathname)) {
      isTikTokUser = true;
      parsed.pathname = `/${userMatch[1]}`;
      parsed.search = '';
      parsed.hash = '';
    }
  }
  return { normalizedUrl: parsed.toString(), isYouTube, isTikTokUser };
}

export function isYouTubeUrl(rawUrl) {
  return /(?:^|\.)(?:youtube\.com|youtu\.be)$/i.test((() => {
    try {
      return new URL(String(rawUrl || '')).hostname;
    } catch {
      return '';
    }
  })());
}

function formatYtDlpError(err) {
  const stderr = String(err?.stderr || '').trim();
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errorLines = lines.filter((l) => /^ERROR:/i.test(l));
  const detail = errorLines.length
    ? errorLines[errorLines.length - 1]
    : lines.length
      ? lines[lines.length - 1]
      : String(err?.message || 'yt-dlp failed');
  const clean = new Error(detail.slice(0, 600));
  clean.stderr = stderr;
  clean.code = err?.code;
  return clean;
}

export async function runYtDlp(
  args,
  {
    timeoutMs = 120_000,
    maxBuffer = 25 * 1024 * 1024,
    includeCookies = true,
    cookiesText = '',
    playerClient = '',
    forceIpv4 = false,
    jsRuntime = true,
  } = {}
) {
  const cookiesPath = includeCookies ? await getCookiesFilePath(cookiesText).catch(() => '') : '';
  const finalArgs = ['--no-warnings'];
  if (jsRuntime) {
    finalArgs.push('--js-runtimes', 'deno', '--js-runtimes', 'node', '--remote-components', 'ejs:github');
  }
  if (forceIpv4) {
    finalArgs.push('-4');
  }
  if (cookiesPath) finalArgs.push('--cookies', cookiesPath);
  if (playerClient) {
    finalArgs.push('--extractor-args', `youtube:player_client=${playerClient}`);
  }
  finalArgs.push(...args);

  try {
    return await execFileAsync('yt-dlp', finalArgs, {
      shell: false,
      timeout: timeoutMs,
      maxBuffer,
    });
  } catch (err) {
    const stderr = String(err?.stderr || '');
    if (jsRuntime && /no such option:\s*--(?:js-runtimes|remote-components)/i.test(stderr)) {
      return runYtDlp(args, {
        timeoutMs,
        maxBuffer,
        includeCookies,
        cookiesText,
        playerClient,
        forceIpv4,
        jsRuntime: false,
      });
    }
    throw formatYtDlpError(err);
  }
}

export async function runYouTubeYtDlpWithFallback(args, sourceUrl, opts = {}) {
  if (!isYouTubeUrl(sourceUrl)) {
    const res = await runYtDlp(args, opts);
    return { ...res, strategy: null };
  }

  const hasCookies = Boolean(await getCookiesFilePath(opts.cookiesText || '').catch(() => ''));
  const defaultStrategies = hasCookies
    ? [
        { playerClient: '', includeCookies: true, forceIpv4: true },
        { playerClient: 'tv,web_safari', includeCookies: true, forceIpv4: true },
        { playerClient: 'mweb,web', includeCookies: true, forceIpv4: true },
        { playerClient: 'android_vr', includeCookies: false, forceIpv4: true },
        { playerClient: '', includeCookies: false, forceIpv4: true },
      ]
    : [
        { playerClient: 'android_vr', includeCookies: false, forceIpv4: true },
        { playerClient: 'mweb,ios', includeCookies: false, forceIpv4: true },
        { playerClient: 'tv,web_safari', includeCookies: false, forceIpv4: true },
        { playerClient: '', includeCookies: false, forceIpv4: true },
      ];

  const strategies = opts.preferredStrategy
    ? [opts.preferredStrategy, ...defaultStrategies]
    : defaultStrategies;

  const seen = new Set();
  let lastErr = null;
  let cookieErr = null;
  for (const strat of strategies) {
    const key = `${strat.playerClient}|${strat.includeCookies ? 1 : 0}|${strat.forceIpv4 ? 1 : 0}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const res = await runYtDlp(args, {
        ...opts,
        playerClient: strat.playerClient,
        includeCookies: strat.includeCookies,
        forceIpv4: strat.forceIpv4,
      });
      return { ...res, strategy: strat };
    } catch (err) {
      if (strat.includeCookies && hasCookies && !cookieErr) cookieErr = err;
      lastErr = err;
    }
  }
  throw cookieErr || lastErr || new Error('YouTube yt-dlp extraction failed.');
}

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'heic', 'heif', 'bmp']);

export function isTikTokPhotoUrl(rawUrl) {
  return /tiktok\.com\/.*\/photo\/\d+/i.test(String(rawUrl || ''));
}

export function classifyMediaEntry(entry, rawUrl = '') {
  const url = String(entry?.webpage_url || entry?.url || rawUrl || '');
  if (isTikTokPhotoUrl(url)) return 'photo';
  if (entry?.media_kind === 'photo' || entry?._type === 'image') return 'photo';

  const ext = String(entry?.ext || '').toLowerCase().replace(/^\./, '');
  if (ext && IMAGE_EXTENSIONS.has(ext)) return 'photo';

  if (
    (Array.isArray(entry?.image_post_info?.images) && entry.image_post_info.images.length > 0) ||
    (Array.isArray(entry?.imagePost?.images) && entry.imagePost.images.length > 0) ||
    (Array.isArray(entry?.images) && entry.images.length > 0)
  ) {
    return 'photo';
  }

  const formats = Array.isArray(entry?.formats) ? entry.formats : [];
  if (formats.length > 0) {
    const hasVideoFormat = formats.some((f) => {
      if (!f) return false;
      const fExt = String(f.ext || '').toLowerCase();
      if (IMAGE_EXTENSIONS.has(fExt)) return false;
      return Boolean(f.vcodec && f.vcodec !== 'none');
    });
    if (!hasVideoFormat) return 'photo';
  } else if (entry?.vcodec === 'none') {
    return 'photo';
  }

  return 'video';
}

function pickBestUrlFromList(list) {
  if (!Array.isArray(list) || !list.length) return '';
  const cleaned = list.filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim())).map((u) => u.trim());
  if (!cleaned.length) return '';
  const preferred =
    cleaned.find((u) => /\.(jpe?g|png)(?:$|[?#])/i.test(u)) ||
    cleaned.find((u) => !/\.(heic|heif|avif)(?:$|[?#])/i.test(u)) ||
    cleaned[0];
  return preferred || '';
}

export function extractEntryImageUrls(meta) {
  const found = [];
  const pushUrl = (candidate) => {
    const u = typeof candidate === 'string' ? candidate.trim() : '';
    if (!u || !/^https?:\/\//i.test(u)) return;
    try {
      const safe = validateSourceUrl(u);
      if (!found.includes(safe)) found.push(safe);
    } catch {
      // ignore invalid URL
    }
  };

  const handleImageObj = (img) => {
    if (!img) return;
    if (typeof img === 'string') return pushUrl(img);
    const list =
      img?.imageURL?.urlList ||
      img?.imageURL?.url_list ||
      img?.display_image?.url_list ||
      img?.displayImage?.urlList ||
      img?.url_list ||
      img?.urlList;
    const best = pickBestUrlFromList(list);
    if (best) return pushUrl(best);
    if (img.url) pushUrl(img.url);
    if (img.src) pushUrl(img.src);
  };

  const candidates = [
    meta?.image_post_info?.images,
    meta?.imagePost?.images,
    meta?.images,
  ];
  for (const arr of candidates) {
    if (Array.isArray(arr)) {
      for (const item of arr) handleImageObj(item);
    }
  }

  return found.slice(0, 10);
}

function findNestedImagePostUrls(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 8) return [];
  if (Array.isArray(obj?.imagePost?.images) && obj.imagePost.images.length) {
    return extractEntryImageUrls(obj);
  }
  if (Array.isArray(obj?.image_post_info?.images) && obj.image_post_info.images.length) {
    return extractEntryImageUrls(obj);
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      const res = findNestedImagePostUrls(val, depth + 1);
      if (res.length) return res;
    }
  }
  return [];
}

export function extractTikTokImagesFromHtml(html) {
  const raw = String(html || '');
  if (!raw) return [];

  const scriptPatterns = [
    /<script[^>]*id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i,
    /<script[^>]*id=["']SIGI_STATE["'][^>]*>([\s\S]*?)<\/script>/i,
  ];
  for (const re of scriptPatterns) {
    const m = re.exec(raw);
    if (m && m[1]) {
      try {
        const parsed = JSON.parse(m[1].trim());
        const urls = findNestedImagePostUrls(parsed);
        if (urls.length) return urls;
      } catch {
        // try next pattern
      }
    }
  }

  const ogUrls = [];
  const ogRe = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["'][^>]*>/gi;
  let match;
  while ((match = ogRe.exec(raw)) !== null) {
    const candidate = match[1].replace(/&amp;/g, '&').trim();
    if (/^https?:\/\//i.test(candidate) && !/avatar|icon|logo/i.test(candidate)) {
      try {
        const safe = validateSourceUrl(candidate);
        if (!ogUrls.includes(safe)) ogUrls.push(safe);
      } catch {
        // ignore invalid og url
      }
    }
  }
  return ogUrls.slice(0, 10);
}

export async function fetchTikTokPhotoUrls(sourceUrl) {
  const safeUrl = validateSourceUrl(sourceUrl);
  const res = await fetch(safeUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return [];
  const html = await res.text();
  return extractTikTokImagesFromHtml(html);
}

function detectImageMagic(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mimeType: 'image/jpeg', fbCompatible: true };
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { ext: 'png', mimeType: 'image/png', fbCompatible: true };
  }
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') {
    return { ext: 'gif', mimeType: 'image/gif', fbCompatible: true };
  }
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { ext: 'webp', mimeType: 'image/webp', fbCompatible: false };
  }
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (['heic', 'heix', 'hevc', 'mif1', 'msf1', 'avif', 'avis'].includes(brand)) {
      return { ext: brand.startsWith('avif') ? 'avif' : 'heic', mimeType: `image/${brand}`, fbCompatible: false };
    }
  }
  return null;
}

async function downloadValidatedImage(imgUrl, outDir, index) {
  const safeUrl = validateSourceUrl(imgUrl);
  const res = await fetch(safeUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'image/jpeg,image/png,image/webp,image/*,*/*;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Image fetch HTTP ${res.status}`);

  const arrBuf = await res.arrayBuffer();
  const buf = Buffer.from(arrBuf);
  if (buf.length < 1024 || buf.length > 25 * 1024 * 1024) {
    throw new Error('Downloaded image size is invalid');
  }

  const detected = detectImageMagic(buf);
  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  if (!detected && !contentType.startsWith('image/')) {
    throw new Error('Downloaded response is not a valid image');
  }

  const rawExt = detected?.ext || (contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg');
  const rawName = `photo_${index}.${rawExt}`;
  const rawPath = path.join(outDir, rawName);
  await fsp.writeFile(rawPath, buf);

  if (detected && detected.fbCompatible) {
    return {
      fullPath: rawPath,
      filename: rawName,
      ext: detected.ext,
      mimeType: detected.mimeType,
      size: buf.length,
    };
  }

  const jpgName = `photo_${index}.jpg`;
  const jpgPath = path.join(outDir, jpgName);
  try {
    await execFileAsync(
      'ffmpeg',
      ['-y', '-loglevel', 'error', '-i', rawPath, '-frames:v', '1', '-q:v', '2', jpgPath],
      { shell: false, timeout: 25_000 }
    );
    const stat = await fsp.stat(jpgPath);
    if (stat.size >= 1024) {
      await fsp.rm(rawPath, { force: true }).catch(() => {});
      return {
        fullPath: jpgPath,
        filename: jpgName,
        ext: 'jpg',
        mimeType: 'image/jpeg',
        size: stat.size,
      };
    }
  } catch {
    // Fallback below if ffmpeg conversion fails
  }

  if (detected?.ext === 'webp' || rawExt === 'webp') {
    return {
      fullPath: rawPath,
      filename: rawName,
      ext: 'webp',
      mimeType: 'image/webp',
      size: buf.length,
    };
  }

  throw new Error('Unsupported or unreadable image format');
}

export async function verifyVideoHasStream(fullPath) {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height', '-of', 'json', fullPath],
      { shell: false, timeout: 15_000 }
    );
    const parsed = JSON.parse(stdout || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find(
      (s) => s && s.codec_type === 'video' && (Number(s.width || 0) > 0 || Number(s.height || 0) > 0)
    );
    const audioStream = streams.find((s) => s && s.codec_type === 'audio');
    return {
      hasVideo: Boolean(videoStream),
      videoCodec: String(videoStream?.codec_name || '').toLowerCase(),
      audioCodec: String(audioStream?.codec_name || '').toLowerCase(),
      ffprobeChecked: true,
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { hasVideo: true, videoCodec: '', audioCodec: '', ffprobeChecked: false };
    }
    return { hasVideo: false, videoCodec: '', audioCodec: '', ffprobeChecked: true };
  }
}

async function ensureFacebookCompatibleMp4(fullPath, tmpDir, probe) {
  const ext = path.extname(fullPath).toLowerCase();
  const vCodec = String(probe?.videoCodec || '').toLowerCase();
  const aCodec = String(probe?.audioCodec || '').toLowerCase();
  const videoOk = !vCodec || vCodec === 'h264';
  const audioOk = !aCodec || aCodec === 'aac' || aCodec === 'mp3';
  if (ext === '.mp4' && videoOk && audioOk) {
    return fullPath;
  }

  const transcodedPath = path.join(tmpDir, 'fb_ready.mp4');
  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-i',
        fullPath,
        '-c:v',
        videoOk ? 'copy' : 'libx264',
        ...(videoOk ? [] : ['-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p']),
        '-c:a',
        audioOk ? 'copy' : 'aac',
        ...(audioOk ? [] : ['-b:a', '128k']),
        '-movflags',
        '+faststart',
        transcodedPath,
      ],
      { shell: false, timeout: 120_000 }
    );
    const st = await fsp.stat(transcodedPath);
    if (st.size > 0 && st.size <= MAX_DOWNLOAD_BYTES) {
      await fsp.rm(fullPath, { force: true }).catch(() => {});
      return transcodedPath;
    }
  } catch {
    // Keep original file if ffmpeg transcode fails or exceeds limit
  }
  return fullPath;
}

export function filterItemsByMediaMode(items, mediaMode = 'auto') {
  const mode = ['auto', 'video_only', 'photo_only'].includes(mediaMode) ? mediaMode : 'auto';
  const list = Array.isArray(items) ? items : [];
  if (mode === 'video_only') return list.filter((it) => it?.media_kind !== 'photo');
  if (mode === 'photo_only') return list.filter((it) => it?.media_kind === 'photo');
  return list;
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

export function extractTikTokSecUidFromHtml(html) {
  const raw = String(html || '');
  if (!raw) return '';
  const universalMatch = /<script[^>]*id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i.exec(raw);
  if (universalMatch?.[1]) {
    try {
      const parsed = JSON.parse(universalMatch[1].trim());
      const sec = parsed?.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo?.user?.secUid;
      if (typeof sec === 'string' && /^[A-Za-z0-9_-]{20,180}$/.test(sec)) return sec;
    } catch {
      // fall through to regex
    }
  }
  const secMatch = /"secUid"\s*:\s*"(MS4wLjABAAAA[A-Za-z0-9_-]{12,170})"/.exec(raw);
  return secMatch?.[1] || '';
}

export async function resolveTikTokSecUid(targetUrl, sampleVideoUrl = '') {
  try {
    const safeUrl = validateSourceUrl(targetUrl);
    const res = await fetch(safeUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) {
      const html = await res.text();
      const sec = extractTikTokSecUidFromHtml(html);
      if (sec) return sec;
    }
  } catch {
    // Try sample video fallback below
  }

  if (sampleVideoUrl) {
    try {
      const safeSample = validateSourceUrl(sampleVideoUrl);
      const { stdout } = await runYtDlp(['--dump-single-json', '--no-playlist', safeSample], { timeoutMs: 35_000 });
      const meta = JSON.parse(stdout || '{}');
      const cand = String(meta?.channel_id || meta?.sec_uid || '').trim();
      if (/^[A-Za-z0-9_-]{20,180}$/.test(cand)) return cand;
    } catch {
      // ignore sample lookup failure
    }
  }

  return '';
}

export async function fetchVideoList({
  url,
  platform = 'auto',
  sort = 'newest',
  maxItems = 40,
  maxDurationSec = DEFAULT_MAX_DURATION,
  onlyShorts = false,
  mediaMode = 'auto',
  includeNewestCount = 0,
  sampleVideoUrl = '',
  cookiesText = '',
}) {
  const safeSort = ['oldest', 'newest', 'viral'].includes(sort) ? sort : 'newest';
  const safeMaxItems = Math.max(5, Math.min(100, Number(maxItems || 40)));
  const safeIncludeNewest = safeSort === 'newest' ? 0 : Math.max(0, Math.min(40, Number(includeNewestCount || 0)));
  const safeMaxDur = Math.max(15, Math.min(600, Number(maxDurationSec || DEFAULT_MAX_DURATION)));
  const safeMediaMode = ['auto', 'video_only', 'photo_only'].includes(mediaMode) ? mediaMode : 'auto';

  const { normalizedUrl, isYouTube, isTikTokUser } = normalizeListTargetUrl(url, {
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
  let initialErr = null;
  try {
    const res = isYouTube
      ? await runYouTubeYtDlpWithFallback(args, normalizedUrl, { timeoutMs: 75_000, cookiesText })
      : await runYtDlp(args, { timeoutMs: 75_000, cookiesText });
    stdout = res.stdout;
  } catch (firstErr) {
    initialErr = firstErr;
    if (isYouTube && normalizedUrl.endsWith('/shorts') && !onlyShorts) {
      const fallbackUrl = normalizedUrl.replace(/\/shorts$/, '/videos');
      const fallbackArgs = [...args.slice(0, -1), fallbackUrl];
      const res = await runYouTubeYtDlpWithFallback(fallbackArgs, fallbackUrl, { timeoutMs: 75_000, cookiesText });
      stdout = res.stdout;
      initialErr = null;
    } else if (!isTikTokUser) {
      throw firstErr;
    }
  }

  let parsed = {};
  try {
    parsed = JSON.parse(stdout || '{}');
  } catch {
    parsed = {};
  }
  let rawEntries = Array.isArray(parsed.entries)
    ? parsed.entries
    : parsed.id
      ? [parsed]
      : [];

  if (isTikTokUser && (initialErr || rawEntries.length === 0)) {
    const secUid = await resolveTikTokSecUid(normalizedUrl, sampleVideoUrl);
    if (secUid) {
      const fallbackArgs = [...args.slice(0, -1), `tiktokuser:${secUid}`];
      const res = await runYtDlp(fallbackArgs, { timeoutMs: 75_000 });
      stdout = res.stdout;
      parsed = JSON.parse(stdout || '{}');
      rawEntries = Array.isArray(parsed.entries)
        ? parsed.entries
        : parsed.id
          ? [parsed]
          : [];
      initialErr = null;
    } else if (initialErr) {
      throw initialErr;
    }
  } else if (initialErr) {
    throw initialErr;
  }

  const mapped = rawEntries
    .filter((e) => e && (e.id || e.url || e.webpage_url))
    .map((e, idx) => {
      const dur = Number(e.duration || 0);
      const itemUrl = buildItemUrl(e, normalizedUrl);
      const mediaKind = classifyMediaEntry(e, itemUrl);
      const imageUrls = mediaKind === 'photo' ? extractEntryImageUrls(e) : [];
      return {
        id: String(e.id || e.display_id || idx),
        url: itemUrl,
        title: String(e.title || e.fulltitle || '').trim(),
        description: String(e.description || '').trim(),
        duration: Number.isFinite(dur) ? Math.round(dur) : 0,
        view_count: Number(e.view_count || 0) || 0,
        upload_date: String(e.upload_date || ''),
        timestamp: Number(e.timestamp || 0) || 0,
        uploader: String(e.uploader || e.channel || parsed.uploader || parsed.channel || '').trim(),
        thumbnail: String(e.thumbnail || e.thumbnails?.[0]?.url || ''),
        media_kind: mediaKind,
        image_urls: imageUrls,
        _idx: idx,
      };
    })
    .filter((item) => item.media_kind === 'photo' || item.duration === 0 || item.duration <= safeMaxDur);

  const items = filterItemsByMediaMode(mapped, safeMediaMode);

  const newestBaselineItems =
    safeIncludeNewest > 0
      ? [...items]
          .sort((a, b) => {
            if (a.timestamp && b.timestamp && a.timestamp !== b.timestamp) return b.timestamp - a.timestamp;
            if (a.upload_date && b.upload_date && a.upload_date !== b.upload_date) return b.upload_date.localeCompare(a.upload_date);
            return a._idx - b._idx;
          })
          .slice(0, safeIncludeNewest)
      : [];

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

  const primary = items.slice(0, safeMaxItems);
  const seenIds = new Set(primary.map((it) => String(it.id)));
  const combined = primary.map(({ _idx, ...rest }) => rest);
  for (const extra of newestBaselineItems) {
    if (seenIds.has(String(extra.id))) continue;
    seenIds.add(String(extra.id));
    const { _idx, ...rest } = extra;
    combined.push({ ...rest, _baseline_extra: true });
  }

  return {
    ok: true,
    channelTitle: String(parsed.title || parsed.channel || parsed.uploader || ''),
    items: combined,
  };
}

export async function downloadVideoToTemp({
  url,
  maxDurationSec = DEFAULT_MAX_DURATION,
  mediaMode = 'auto',
  expectedKind = '',
  cookiesText = '',
}) {
  const sourceUrl = validateSourceUrl(url);
  const safeMaxDur = Math.max(15, Math.min(600, Number(maxDurationSec || DEFAULT_MAX_DURATION)));
  const safeMediaMode = ['auto', 'video_only', 'photo_only'].includes(mediaMode) ? mediaMode : 'auto';

  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rmrepost-'));
  try {
    let meta = {};
    let preferredStrategy = null;
    try {
      const metaArgs = ['--dump-single-json', '--no-playlist', sourceUrl];
      const metaOut = await runYouTubeYtDlpWithFallback(metaArgs, sourceUrl, { timeoutMs: 45_000, cookiesText });
      preferredStrategy = metaOut.strategy || null;
      meta = JSON.parse(metaOut.stdout || '{}');
    } catch (metaErr) {
      if (!isTikTokPhotoUrl(sourceUrl) && expectedKind !== 'photo') {
        throw metaErr;
      }
    }

    const metaObj = {
      title: String(meta.title || meta.fulltitle || ''),
      description: String(meta.description || ''),
      uploader: String(meta.uploader || meta.channel || ''),
      view_count: Number(meta.view_count || 0) || 0,
    };

    const resolvePhotoBundle = async () => {
      let candidates = extractEntryImageUrls(meta);
      if (!candidates.length) {
        candidates = await fetchTikTokPhotoUrls(sourceUrl).catch(() => []);
      }
      if (!candidates.length && meta?.thumbnail) {
        candidates = [meta.thumbnail];
      }
      if (!candidates.length) {
        const err = new Error('No downloadable image slides found for this photo post.');
        err.statusCode = 400;
        err.skipItem = true;
        throw err;
      }

      const files = [];
      for (let i = 0; i < candidates.length && files.length < 10; i++) {
        try {
          const downloaded = await downloadValidatedImage(candidates[i], tmpDir, i);
          files.push(downloaded);
        } catch {
          // continue attempting remaining image URLs
        }
      }
      if (!files.length) {
        const err = new Error('Failed to download valid image file(s) for photo post.');
        err.statusCode = 502;
        throw err;
      }
      const totalSize = files.reduce((sum, f) => sum + Number(f.size || 0), 0);
      return {
        tmpDir,
        kind: 'photo',
        fullPath: files[0].fullPath,
        filename: files[0].filename,
        mimeType: files[0].mimeType,
        files,
        size: totalSize,
        duration: 0,
        meta: metaObj,
      };
    };

    const metaClassified = classifyMediaEntry(meta, sourceUrl);
    const isPhoto = isTikTokPhotoUrl(sourceUrl) || metaClassified === 'photo' || (expectedKind === 'photo' && !meta?.formats?.some((f) => f?.vcodec && f.vcodec !== 'none'));

    if (isPhoto) {
      if (safeMediaMode === 'video_only') {
        const err = new Error('Skipped photo post because channel is set to Videos Only.');
        err.statusCode = 400;
        err.skipItem = true;
        throw err;
      }
      return await resolvePhotoBundle();
    }

    if (safeMediaMode === 'photo_only') {
      const err = new Error('Skipped video post because channel is set to Photos Only.');
      err.statusCode = 400;
      err.skipItem = true;
      throw err;
    }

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
      'vcodec:h264,acodec:aac,res:1080,ext:mp4:m4a',
      '--format',
      'bv*[ext=mp4][filesize<90M]+ba[ext=m4a]/b[ext=mp4][filesize<90M]/bv*[filesize<90M]+ba/b[filesize<90M]/bv*+ba/b',
      '--merge-output-format',
      'mp4',
      '--max-filesize',
      '92M',
      '--output',
      outTemplate,
      sourceUrl,
    ];

    try {
      await runYouTubeYtDlpWithFallback(dlArgs, sourceUrl, {
        timeoutMs: 180_000,
        preferredStrategy,
        cookiesText,
      });
    } catch (dlErr) {
      if (safeMediaMode !== 'video_only') {
        const fallbackPhotos = await fetchTikTokPhotoUrls(sourceUrl).catch(() => []);
        if (fallbackPhotos.length) {
          return await resolvePhotoBundle();
        }
      }
      throw dlErr;
    }

    const dirFiles = await fsp.readdir(tmpDir);
    const mp4File = dirFiles.find((f) => f.endsWith('.mp4')) || dirFiles[0];
    if (!mp4File) {
      const err = new Error('Downloader produced no output file.');
      err.statusCode = 502;
      throw err;
    }

    let fullPath = path.join(tmpDir, mp4File);
    let stat = await fsp.stat(fullPath);
    if (stat.size <= 0 || stat.size > MAX_DOWNLOAD_BYTES) {
      const err = new Error(`Downloaded file size (${Math.round(stat.size / (1024 * 1024))}MB) exceeds limit.`);
      err.statusCode = 413;
      throw err;
    }

    const probe = await verifyVideoHasStream(fullPath);
    if (!probe.hasVideo) {
      await fsp.rm(fullPath, { force: true }).catch(() => {});
      if (safeMediaMode === 'video_only') {
        const err = new Error('Skipped audio-only slideshow (no video stream detected).');
        err.statusCode = 400;
        err.skipItem = true;
        throw err;
      }
      const fallbackPhotos = await fetchTikTokPhotoUrls(sourceUrl).catch(() => []);
      if (fallbackPhotos.length) {
        return await resolvePhotoBundle();
      }
      const err = new Error('Downloaded file contains no video stream.');
      err.statusCode = 400;
      err.skipItem = true;
      throw err;
    }

    if (isYouTubeUrl(sourceUrl)) {
      fullPath = await ensureFacebookCompatibleMp4(fullPath, tmpDir, probe);
      stat = await fsp.stat(fullPath);
    }

    return {
      tmpDir,
      kind: 'video',
      fullPath,
      filename: path.basename(fullPath),
      mimeType: 'video/mp4',
      size: stat.size,
      duration,
      meta: metaObj,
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
