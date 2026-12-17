import {
  base64UrlDecodeToString,
  decryptText,
  generateRandomToken,
  sha256Hex,
  signToken,
  verifyToken,
} from './crypto.js';
import { prepareEventStmt } from './db.js';
import {
  classifyFacebookError,
  postPhotoAlbumToPage,
  postPhotoToPage,
  postVideoToPage,
  validateRelayUrl,
} from './facebook.js';
import { getLocalParts, localDateTimeToUtcMs, parseSlotMinutes } from './timezone.js';

const REPOST_BACKOFF_MINUTES = [3, 15, 45, 180];
const MAX_REPOST_ATTEMPTS = 4;
const WORKFLOW_FILE = 'repost-runner.yml';

export function scopeKeyForLicense(licenseId) {
  return licenseId == null ? 'admin' : `lic:${Number(licenseId)}`;
}

function isBlockedHost(hostname) {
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

export function validateRepostSourceUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    throw new Error('Channel or profile URL is required.');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL. Paste a full https:// link.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('URL must start with https:// or http://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL cannot contain username or password.');
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new Error('Private or localhost URLs are not allowed.');
  }
  return parsed.toString();
}

export function validateGithubRepo(rawRepo) {
  let s = typeof rawRepo === 'string' ? rawRepo.trim() : '';
  if (!s) return '';
  s = s.replace(/^https?:\/\/(?:www\.)?github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  const parts = s.split('/').filter(Boolean);
  if (parts.length >= 2) {
    s = `${parts[0]}/${parts[1]}`;
  }
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(s) || s.includes('..')) {
    throw new Error('Enter GitHub repo as username/repo-name (for example: rahimzoy/RM-Automation).');
  }
  return s;
}

export function validateGithubBranch(rawBranch) {
  const b = typeof rawBranch === 'string' ? rawBranch.trim() : '';
  if (!b) return 'main';
  if (!/^[a-zA-Z0-9._/-]{1,80}$/.test(b) || b.includes('..') || b.startsWith('/') || b.endsWith('/')) {
    throw new Error('Invalid GitHub branch name.');
  }
  return b;
}

export function detectRepostPlatform(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host.includes('youtube.com') || host.includes('youtu.be')) return 'youtube';
    if (host.includes('tiktok.com')) return 'tiktok';
    if (host.includes('instagram.com')) return 'instagram';
    if (host.includes('facebook.com') || host.includes('fb.watch')) return 'facebook';
    return 'other';
  } catch {
    return 'other';
  }
}

export async function getRepostEngineConfig(env, licenseId = null) {
  let row = await env.DB.prepare(
    `SELECT runner_mode, engine_url, encrypted_engine_secret,
            github_repo, github_branch, encrypted_github_token, app_origin,
            encrypted_ytdlp_cookies, updated_at
     FROM repost_settings WHERE scope_key = 'admin'`
  ).first();

  if (!row && licenseId != null) {
    const scopeKey = scopeKeyForLicense(licenseId);
    row = await env.DB.prepare(
      `SELECT runner_mode, engine_url, encrypted_engine_secret,
              github_repo, github_branch, encrypted_github_token, app_origin,
              encrypted_ytdlp_cookies, updated_at
       FROM repost_settings WHERE scope_key = ?`
    )
      .bind(scopeKey)
      .first();
  }

  if (!row) {
    return {
      configured: false,
      runnerMode: 'github',
      engineUrl: '',
      engineSecret: '',
      hasSecret: false,
      githubRepo: '',
      githubBranch: 'main',
      githubToken: '',
      hasGithubToken: false,
      ytdlpCookies: '',
      hasYtdlpCookies: false,
      appOrigin: '',
      updatedAt: null,
    };
  }

  const runnerMode = !row.github_repo && row.engine_url ? 'http' : row.runner_mode === 'http' ? 'http' : 'github';
  const engineUrl = String(row.engine_url || '').replace(/\/+$/, '');
  const githubRepo = String(row.github_repo || '').trim();
  const githubBranch = String(row.github_branch || 'main').trim() || 'main';
  const appOrigin = String(row.app_origin || '').replace(/\/+$/, '');

  const [engineSecret, githubToken, ytdlpCookies] = await Promise.all([
    row.encrypted_engine_secret
      ? decryptText(row.encrypted_engine_secret, env.ENCRYPTION_KEY).catch(() => '')
      : Promise.resolve(''),
    row.encrypted_github_token
      ? decryptText(row.encrypted_github_token, env.ENCRYPTION_KEY).catch(() => '')
      : Promise.resolve(''),
    row.encrypted_ytdlp_cookies
      ? decryptText(row.encrypted_ytdlp_cookies, env.ENCRYPTION_KEY).catch(() => '')
      : Promise.resolve(''),
  ]);

  const configured =
    runnerMode === 'github'
      ? Boolean(githubRepo && row.encrypted_github_token)
      : Boolean(engineUrl);

  return {
    configured,
    runnerMode,
    engineUrl,
    engineSecret,
    hasSecret: Boolean(row.encrypted_engine_secret),
    githubRepo,
    githubBranch,
    githubToken,
    hasGithubToken: Boolean(row.encrypted_github_token),
    ytdlpCookies,
    hasYtdlpCookies: Boolean(row.encrypted_ytdlp_cookies),
    appOrigin,
    updatedAt: row.updated_at || null,
  };
}

export async function testRepostEngine({ engineUrl, engineSecret = '' }) {
  const validated = validateRelayUrl(engineUrl).replace(/\/+$/, '');
  if (!validated) {
    throw new Error('Enter the Repost Engine HTTPS URL first.');
  }
  const headers = { 'Content-Type': 'application/json' };
  if (engineSecret) headers.Authorization = `Bearer ${engineSecret}`;

  let res;
  try {
    res = await fetch(`${validated}/health`, {
      method: 'POST',
      headers,
      body: '{}',
      signal: AbortSignal.timeout(70_000),
    });
  } catch (err) {
    throw new Error(`Could not reach Repost Engine: ${err.message}`);
  }

  const data = await res.json().catch(() => null);
  if (res.status === 401 || res.status === 403) {
    throw new Error(data?.error || `Authentication failed (HTTP ${res.status}). Check Repost Secret.`);
  }
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || `Repost Engine returned HTTP ${res.status}.`);
  }

  return {
    ok: true,
    service: data.service || 'rm-repost-worker',
    ytdlpVersion: data.ytdlpVersion || 'ready',
    authenticated: Boolean(data.authenticated ?? true),
  };
}

export async function testGithubRunner({ githubRepo, githubBranch = 'main', githubToken = '' }) {
  const repo = validateGithubRepo(githubRepo);
  const branch = validateGithubBranch(githubBranch);
  if (!repo) {
    throw new Error('Enter your GitHub Repository (e.g. username/RM-Automation) first.');
  }
  if (!githubToken) {
    throw new Error('Enter your GitHub Personal Access Token first.');
  }

  const ghHeaders = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${githubToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'RM-Automation-Worker',
  };

  let wfRes;
  try {
    wfRes = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW_FILE}`,
      { headers: ghHeaders, signal: AbortSignal.timeout(15_000) }
    );
  } catch (err) {
    throw new Error(`Could not contact GitHub API: ${err.message}`);
  }

  const wfData = await wfRes.json().catch(() => null);
  if (wfRes.status === 401 || wfRes.status === 403) {
    throw new Error('GitHub Token rejected or missing Actions (Read & Write) permission.');
  }
  if (wfRes.status === 404) {
    throw new Error(
      `Workflow "${WORKFLOW_FILE}" not found in "${repo}". Make sure you pushed/synced the latest code to GitHub (${branch}).`
    );
  }
  if (!wfRes.ok) {
    throw new Error(wfData?.message || `GitHub API returned HTTP ${wfRes.status}.`);
  }

  const branchRes = await fetch(
    `https://api.github.com/repos/${repo}/branches/${encodeURIComponent(branch)}`,
    { headers: ghHeaders, signal: AbortSignal.timeout(15_000) }
  ).catch(() => null);

  if (branchRes && branchRes.status === 404) {
    throw new Error(`Branch "${branch}" was not found in "${repo}".`);
  }

  return {
    ok: true,
    runnerMode: 'github',
    repo,
    branch,
    workflowName: wfData?.name || WORKFLOW_FILE,
    state: wfData?.state || 'active',
  };
}

function parseHumanCount(text) {
  const s = String(text || '').toUpperCase().replace(/,/g, '').trim();
  const m = /([\d.]+)\s*([KMB])?/.exec(s);
  if (!m) return 0;
  const num = Number(m[1]) || 0;
  const mul = m[2] === 'B' ? 1e9 : m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1;
  return Math.round(num * mul);
}

function parseRelativeAgeToEpochSec(text, nowSec = Math.floor(Date.now() / 1000)) {
  const s = String(text || '').toLowerCase().trim();
  if (!s) return 0;
  if (s.includes('just now') || s.includes('moment')) return nowSec;
  const m = /(\d+)\s*(second|sec|minute|min|hour|hr|day|week|wk|month|mo|year|yr)s?\b/i.exec(s);
  if (!m) return 0;
  const n = Number(m[1]) || 0;
  const unit = m[2].toLowerCase();
  const mult = unit.startsWith('sec')
    ? 1
    : unit.startsWith('min')
      ? 60
      : unit.startsWith('h')
        ? 3600
        : unit.startsWith('d')
          ? 86400
          : unit.startsWith('w')
            ? 7 * 86400
            : unit.startsWith('mo')
              ? 30 * 86400
              : 365 * 86400;
  return Math.max(0, nowSec - n * mult);
}

function collectYouTubeRenderers(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectYouTubeRenderers(item, out);
    return;
  }

  if (node.shortsLockupViewModel) {
    const vm = node.shortsLockupViewModel;
    const videoId = vm?.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId || '';
    const title = vm?.overlayMetadata?.primaryText?.content || '';
    const viewsText = vm?.overlayMetadata?.secondaryText?.content || '';
    if (videoId) {
      out.push({
        id: videoId,
        url: `https://www.youtube.com/shorts/${videoId}`,
        title: title.trim(),
        duration: 0,
        view_count: parseHumanCount(viewsText),
        upload_date: '',
        timestamp: 0,
        thumbnail: vm?.thumbnail?.sources?.[0]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      });
    }
    return;
  }

  if (node.reelItemRenderer) {
    const r = node.reelItemRenderer;
    const videoId = r.videoId || '';
    if (videoId) {
      const pubText = r.publishedTimeText?.simpleText || '';
      out.push({
        id: videoId,
        url: `https://www.youtube.com/shorts/${videoId}`,
        title: (r.headline?.simpleText || '').trim(),
        duration: 0,
        view_count: parseHumanCount(r.viewCountText?.simpleText || ''),
        upload_date: '',
        timestamp: parseRelativeAgeToEpochSec(pubText),
        thumbnail: r.thumbnail?.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      });
    }
    return;
  }

  if (node.videoRenderer) {
    const v = node.videoRenderer;
    const videoId = v.videoId || '';
    if (videoId) {
      const durText = v.lengthText?.simpleText || '';
      let dur = 0;
      const parts = durText.split(':').map((x) => Number(x));
      if (parts.length === 2 && parts.every(Number.isFinite)) dur = parts[0] * 60 + parts[1];
      else if (parts.length === 3 && parts.every(Number.isFinite)) dur = parts[0] * 3600 + parts[1] * 60 + parts[2];
      const pubText = v.publishedTimeText?.simpleText || '';

      out.push({
        id: videoId,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        title: (v.title?.runs?.map((x) => x.text).join('') || v.title?.simpleText || '').trim(),
        duration: dur,
        view_count: parseHumanCount(v.viewCountText?.simpleText || v.shortViewCountText?.simpleText || ''),
        upload_date: '',
        timestamp: parseRelativeAgeToEpochSec(pubText),
        thumbnail: v.thumbnail?.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      });
    }
    return;
  }

  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') collectYouTubeRenderers(val, out);
  }
}

async function fetchYouTubeDirectPreview(
  sourceUrl,
  { sort = 'newest', maxItems = 40, maxDurationSec = 300, includeNewestCount = 0 } = {}
) {
  const parsed = new URL(sourceUrl);
  let targetPath = parsed.pathname.replace(/\/+$/, '');
  if (!/\/(shorts|videos|streams|playlist|watch)$/i.test(targetPath)) {
    targetPath = `${targetPath}/shorts`;
  }
  parsed.pathname = targetPath;

  const res = await fetch(parsed.toString(), {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      'accept-language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Could not fetch YouTube channel page (HTTP ${res.status})`);
  }
  const html = await res.text();
  const match = html.match(/var ytInitialData = (\{.+?\});<\/script>/);
  if (!match) {
    throw new Error('Could not parse YouTube channel videos directly.');
  }

  const initialData = JSON.parse(match[1]);
  const collected = [];
  collectYouTubeRenderers(initialData, collected);

  const seen = new Set();
  const deduped = [];
  for (const item of collected) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (item.duration > 0 && item.duration > maxDurationSec) continue;
    deduped.push(item);
  }

  const safeIncludeNewest = sort === 'newest' ? 0 : Math.max(0, Math.min(40, Number(includeNewestCount || 0)));
  const newestExtras = safeIncludeNewest > 0 ? deduped.slice(0, safeIncludeNewest) : [];

  const sorted = [...deduped];
  if (sort === 'viral') {
    sorted.sort((a, b) => b.view_count - a.view_count);
  } else if (sort === 'oldest') {
    sorted.reverse();
  }

  const primary = sorted.slice(0, maxItems);
  const seenPrimary = new Set(primary.map((it) => String(it.id)));
  const combined = [...primary];
  for (const extra of newestExtras) {
    if (seenPrimary.has(String(extra.id))) continue;
    seenPrimary.add(String(extra.id));
    combined.push({ ...extra, _baseline_extra: true });
  }

  return {
    ok: true,
    channelTitle: initialData?.metadata?.channelMetadataRenderer?.title || '',
    items: combined,
  };
}

function extractItemUploadEpoch(item, platform, videoId, videoUrl) {
  const rawTs = Number(item?.timestamp || 0);
  if (Number.isFinite(rawTs) && rawTs > 1_500_000_000 && rawTs < 4_500_000_000) {
    return { epochSec: rawTs, precise: true };
  }

  const isTikTok = platform === 'tiktok' || /tiktok\.com/i.test(String(videoUrl || ''));
  if (isTikTok && /^\d{15,22}$/.test(String(videoId || ''))) {
    try {
      const snowSec = Number(BigInt(videoId) >> 32n);
      if (Number.isFinite(snowSec) && snowSec > 1_500_000_000 && snowSec < 4_500_000_000) {
        return { epochSec: snowSec, precise: true };
      }
    } catch {
      // ignore invalid BigInt
    }
  }

  const ud = String(item?.upload_date || '').trim();
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(ud);
  if (m) {
    const dayMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number.isFinite(dayMs)) {
      return { epochSec: Math.floor(dayMs / 1000), precise: false };
    }
  }

  return { epochSec: null, precise: false };
}

export async function upsertRepostQueueItems(env, source, listData, { isInstantPoll = false } = {}) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const rawItems = Array.isArray(listData?.items) ? listData.items : [];
  const mediaMode = ['auto', 'video_only', 'photo_only'].includes(source.media_mode) ? source.media_mode : 'auto';
  const platform = source.platform && source.platform !== 'auto' ? source.platform : detectRepostPlatform(source.source_url);
  const isInstant = Number(source.instant_mode || 0) === 1;
  const preserveSortRank = Boolean(isInstantPoll && source.sort_order && source.sort_order !== 'newest');

  const filteredItems = rawItems.filter((item) => {
    const videoId = String(item?.id || '').trim();
    const videoUrl = String(item?.url || '').trim();
    if (!videoId || !videoUrl) return false;
    const isPhoto =
      item?.media_kind === 'photo' || /tiktok\.com\/.*\/photo\/\d+/i.test(videoUrl);
    if (mediaMode === 'video_only' && isPhoto) return false;
    if (mediaMode === 'photo_only' && !isPhoto) return false;
    return true;
  });

  const existingRows = await env.DB.prepare(
    `SELECT id, video_id, status, sort_rank, view_count, title, thumbnail_url,
            media_kind, image_urls_json, instant_pending
     FROM repost_queue WHERE source_id = ?`
  )
    .bind(source.id)
    .all();
  const existingMap = new Map();
  for (const r of existingRows.results || []) {
    existingMap.set(String(r.video_id), r);
  }

  // If instant_seeded is 0 OR no baseline items exist in DB yet, treat this scan as baseline seeding
  const needsBaseline = isInstant && (Number(source.instant_seeded || 0) === 0 || existingMap.size === 0);

  const parsedSinceMs = source.instant_since
    ? Date.parse(source.instant_since)
    : source.updated_at
      ? Date.parse(source.updated_at)
      : NaN;
  const instantSinceSec = Number.isFinite(parsedSinceMs)
    ? Math.floor(parsedSinceMs / 1000)
    : Math.floor(nowMs / 1000) - 3600;
  const minAllowedDaySec = Math.floor((instantSinceSec - 86400) / 86400) * 86400;

  const stmts = [];
  let insertedInstantCount = 0;
  let unknownTsInstantCount = 0;

  filteredItems.forEach((item, idx) => {
    const videoId = String(item.id || '').trim();
    const videoUrl = String(item.url || '').trim();
    const mediaKind =
      item?.media_kind === 'photo' || /tiktok\.com\/.*\/photo\/\d+/i.test(videoUrl)
        ? 'photo'
        : 'video';
    const imageUrlsJson = JSON.stringify(
      Array.isArray(item.image_urls) ? item.image_urls.slice(0, 10) : []
    );
    const prev = existingMap.get(videoId) || null;
    const isNew = !prev;

    // Fast path: during Instant Mode background polls, never rewrite already-known items!
    if (!isNew && isInstantPoll && !needsBaseline) {
      return;
    }

    const effectiveSortRank = item._baseline_extra
      ? 1000 + idx
      : preserveSortRank
        ? 10000 + idx
        : idx;
    const nextTitle = String(item.title || '').slice(0, 500);
    const nextViewCount = Number(item.view_count || 0) || 0;
    const nextDuration = Number(item.duration || 0) || 0;
    const nextUploadDate = String(item.upload_date || '');
    const nextThumbnail = String(item.thumbnail || '');

    if (isNew) {
      let instantPending = 0;
      if (isInstant && !needsBaseline) {
        const ageInfo = extractItemUploadEpoch(item, platform, videoId, videoUrl);
        let eligible = false;
        if (ageInfo.epochSec !== null && ageInfo.precise) {
          eligible = ageInfo.epochSec >= instantSinceSec - 600;
        } else if (ageInfo.epochSec !== null) {
          eligible = ageInfo.epochSec >= minAllowedDaySec && idx < 12;
        } else {
          eligible = idx < 10 && unknownTsInstantCount < 3;
          if (eligible) unknownTsInstantCount += 1;
        }

        if (eligible) {
          instantPending = 1;
          insertedInstantCount += 1;
        }
      }

      stmts.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO repost_queue (
             source_id, license_id, page_id, video_id, video_url, title,
             view_count, duration_sec, upload_date, thumbnail_url,
             media_kind, image_urls_json, instant_pending,
             status, sort_rank, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`
        ).bind(
          source.id,
          source.license_id ?? null,
          source.page_id,
          videoId,
          videoUrl,
          nextTitle,
          nextViewCount,
          nextDuration,
          nextUploadDate,
          nextThumbnail,
          mediaKind,
          imageUrlsJson,
          instantPending,
          effectiveSortRank,
          nowIso
        )
      );
      return;
    }

    // Existing row during full/manual/baseline sync: only write if something actually changed
    const nextSortRank =
      prev.status === 'queued' && !preserveSortRank ? effectiveSortRank : Number(prev.sort_rank || 0);
    const resolvedViewCount = nextViewCount > 0 ? nextViewCount : Number(prev.view_count || 0);
    const resolvedTitle = nextTitle !== '' ? nextTitle : String(prev.title || '');
    const resolvedThumb = nextThumbnail !== '' ? nextThumbnail : String(prev.thumbnail_url || '');
    const resolvedMedia = mediaKind !== '' ? mediaKind : String(prev.media_kind || 'video');
    const resolvedImages =
      imageUrlsJson !== '[]' && imageUrlsJson !== '' ? imageUrlsJson : String(prev.image_urls_json || '[]');
    const resolvedInstantPending = needsBaseline ? 0 : Number(prev.instant_pending || 0);

    const changed =
      nextSortRank !== Number(prev.sort_rank || 0) ||
      resolvedViewCount !== Number(prev.view_count || 0) ||
      resolvedTitle !== String(prev.title || '') ||
      resolvedThumb !== String(prev.thumbnail_url || '') ||
      resolvedMedia !== String(prev.media_kind || 'video') ||
      resolvedImages !== String(prev.image_urls_json || '[]') ||
      resolvedInstantPending !== Number(prev.instant_pending || 0);

    if (!changed) return;

    stmts.push(
      env.DB.prepare(
        `UPDATE repost_queue
         SET sort_rank = ?, view_count = ?, title = ?, thumbnail_url = ?,
             media_kind = ?, image_urls_json = ?, instant_pending = ?
         WHERE id = ?`
      ).bind(
        nextSortRank,
        resolvedViewCount,
        resolvedTitle,
        resolvedThumb,
        resolvedMedia,
        resolvedImages,
        resolvedInstantPending,
        prev.id
      )
    );
  });

  if (needsBaseline && rawItems.length > 0) {
    stmts.push(
      env.DB.prepare(
        `UPDATE repost_sources
         SET last_checked_at = ?, last_error = NULL, instant_seeded = 1,
             instant_since = COALESCE(instant_since, ?), updated_at = ?
         WHERE id = ?`
      ).bind(nowIso, nowIso, nowIso, source.id)
    );
  } else if (isInstantPoll) {
    stmts.push(
      env.DB.prepare(
        `UPDATE repost_sources SET last_checked_at = ?, updated_at = ? WHERE id = ?`
      ).bind(nowIso, nowIso, source.id)
    );
  } else {
    stmts.push(
      env.DB.prepare(
        `UPDATE repost_sources SET last_checked_at = ?, last_error = NULL, updated_at = ? WHERE id = ?`
      ).bind(nowIso, nowIso, source.id)
    );
  }

  for (let i = 0; i < stmts.length; i += 25) {
    await env.DB.batch(stmts.slice(i, i + 25));
  }

  return {
    ok: true,
    channelTitle: listData?.channelTitle || '',
    foundCount: filteredItems.length,
    insertedInstantCount,
  };
}

export async function dispatchGithubRepostJob(env, { licenseId = null, source, queueItem = null, jobType, appOrigin = '' }) {
  if (!env.SESSION_SECRET) {
    throw new Error('SESSION_SECRET is not configured.');
  }

  const engineConfig = await getRepostEngineConfig(env, licenseId);
  if (engineConfig.runnerMode !== 'github' || !engineConfig.githubRepo || !engineConfig.githubToken) {
    throw new Error('GitHub Cloud Runner is not configured yet. Enter your GitHub Repo & Token in Repost settings.');
  }

  let callbackBase = String(appOrigin || engineConfig.appOrigin || '').trim().replace(/\/+$/, '');
  try {
    callbackBase = validateRelayUrl(callbackBase).replace(/\/+$/, '');
  } catch {
    throw new Error('GitHub Cloud Runner requires your deployed https:// Workers URL. Save settings from your live app URL first.');
  }
  if (!callbackBase) {
    throw new Error('Public HTTPS callback URL is missing. Re-save Repost settings from your live workers.dev URL.');
  }

  const jobUuid = generateRandomToken(16);
  const rawNonce = generateRandomToken(24);
  const nonceHash = await sha256Hex(rawNonce);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresMs = nowMs + 15 * 60_000;
  const expiresIso = new Date(expiresMs).toISOString();

  await env.DB.prepare(
    `INSERT INTO repost_jobs (
       job_uuid, license_id, source_id, queue_item_id, job_type, nonce_hash, status, expires_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'dispatched', ?, ?)`
  )
    .bind(jobUuid, licenseId ?? null, source.id, queueItem ? queueItem.id : null, jobType, nonceHash, expiresIso, nowIso)
    .run();

  const jobToken = await signToken(
    { typ: 'repost_job', jobUuid, nonce: rawNonce, exp: expiresMs },
    env.SESSION_SECRET
  );

  let ghRes;
  try {
    ghRes = await fetch(
      `https://api.github.com/repos/${engineConfig.githubRepo}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${engineConfig.githubToken}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'RM-Automation-Worker',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ref: engineConfig.githubBranch || 'main',
          inputs: {
            job_id: jobUuid,
            job_token: jobToken,
            callback_base: callbackBase,
          },
        }),
        signal: AbortSignal.timeout(15_000),
      }
    );
  } catch (netErr) {
    await env.DB.prepare(
      `UPDATE repost_jobs SET status = 'failed', error = ?, finished_at = ? WHERE job_uuid = ?`
    )
      .bind(netErr.message, nowIso, jobUuid)
      .run();
    throw new Error(`Could not trigger GitHub Runner: ${netErr.message}`);
  }

  if (!ghRes.ok) {
    const errJson = await ghRes.json().catch(() => null);
    const msg =
      ghRes.status === 404
        ? `Workflow "${WORKFLOW_FILE}" not found in ${engineConfig.githubRepo}. Push latest code to GitHub first.`
        : ghRes.status === 401 || ghRes.status === 403
          ? 'GitHub Token invalid or missing Actions (Read & Write) permission.'
          : errJson?.message || `GitHub Actions dispatch failed (HTTP ${ghRes.status}).`;

    await env.DB.prepare(
      `UPDATE repost_jobs SET status = 'failed', error = ?, finished_at = ? WHERE job_uuid = ?`
    )
      .bind(msg, nowIso, jobUuid)
      .run();
    throw new Error(msg);
  }

  return { ok: true, dispatched: true, jobId: jobUuid, jobType };
}

export async function fetchSourceVideoList(env, source, engineConfig) {
  const maxDurationSec = Math.max(15, Math.min(600, Number(source.max_duration_sec || 300)));
  const isInstant = Number(source.instant_mode || 0) === 1;
  const isInstantPoll = isInstant && Number(source.instant_seeded || 0) === 1;
  const userSort = ['oldest', 'newest', 'viral'].includes(source.sort_order) ? source.sort_order : 'newest';
  const sort = isInstantPoll ? 'newest' : userSort;
  const includeNewestCount = isInstant && !isInstantPoll && sort !== 'newest' ? 25 : 0;
  const platform = source.platform && source.platform !== 'auto' ? source.platform : detectRepostPlatform(source.source_url);
  const mediaMode = ['auto', 'video_only', 'photo_only'].includes(source.media_mode) ? source.media_mode : 'auto';

  if (engineConfig?.runnerMode === 'http' && engineConfig?.configured && engineConfig.engineUrl) {
    const sampleRow = await env.DB.prepare(
      `SELECT video_url FROM repost_queue WHERE source_id = ? AND video_url != '' ORDER BY id DESC LIMIT 1`
    )
      .bind(source.id)
      .first()
      .catch(() => null);
    const headers = { 'Content-Type': 'application/json' };
    if (engineConfig.engineSecret) {
      headers.Authorization = `Bearer ${engineConfig.engineSecret}`;
    }
    const res = await fetch(`${engineConfig.engineUrl}/list`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        url: source.source_url,
        platform,
        sort,
        maxItems: isInstantPoll ? 25 : 50,
        maxDurationSec,
        onlyShorts: platform === 'youtube' && source.source_url.includes('/shorts'),
        mediaMode,
        includeNewestCount,
        sampleVideoUrl: sampleRow?.video_url || '',
      }),
      signal: AbortSignal.timeout(85_000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || `Repost Engine /list error (HTTP ${res.status})`);
    }
    return { ...data, _isInstantPoll: isInstantPoll };
  }

  if (platform === 'youtube') {
    const data = await fetchYouTubeDirectPreview(source.source_url, {
      sort,
      maxItems: isInstantPoll ? 25 : 40,
      maxDurationSec,
      includeNewestCount,
    });
    return { ...data, _isInstantPoll: isInstantPoll };
  }

  throw new Error('Configure GitHub Cloud Runner (recommended) or a Repost Engine URL above to scan this platform.');
}

export async function syncRepostSource(env, source, { appOrigin = '', forceCloud = false } = {}) {
  const engineConfig = await getRepostEngineConfig(env, source.license_id ?? null);
  const nowIso = new Date().toISOString();
  const platform = source.platform && source.platform !== 'auto' ? source.platform : detectRepostPlatform(source.source_url);

  if (engineConfig?.runnerMode === 'github' && engineConfig.configured) {
    let previewResult = null;
    if (platform === 'youtube' && !forceCloud) {
      const isInstant = Number(source.instant_mode || 0) === 1;
      const isInstantPoll = isInstant && Number(source.instant_seeded || 0) === 1;
      const userSort = ['oldest', 'newest', 'viral'].includes(source.sort_order) ? source.sort_order : 'newest';
      const sort = isInstantPoll ? 'newest' : userSort;
      const includeNewestCount = isInstant && !isInstantPoll && sort !== 'newest' ? 25 : 0;
      const maxDurationSec = Math.max(15, Math.min(600, Number(source.max_duration_sec || 300)));
      const direct = await fetchYouTubeDirectPreview(source.source_url, {
        sort,
        maxItems: isInstantPoll ? 25 : 40,
        maxDurationSec,
        includeNewestCount,
      }).catch(() => null);
      if (direct && Array.isArray(direct.items) && direct.items.length > 0) {
        previewResult = await upsertRepostQueueItems(env, source, direct, { isInstantPoll });
        return { ...previewResult, engineUsed: false, previewUsed: true };
      }
    }

    const effectiveOrigin = appOrigin || engineConfig.appOrigin;
    try {
      const dispatch = await dispatchGithubRepostJob(env, {
        licenseId: source.license_id ?? null,
        source,
        jobType: 'sync',
        appOrigin: effectiveOrigin,
      });
      await env.DB.prepare(
        `UPDATE repost_sources SET last_checked_at = ?, last_error = NULL, updated_at = ? WHERE id = ?`
      )
        .bind(nowIso, nowIso, source.id)
        .run();
      return { ok: true, dispatched: true, jobId: dispatch.jobId, foundCount: 0, engineUsed: true };
    } catch (err) {
      await env.DB.prepare(
        `UPDATE repost_sources SET last_checked_at = ?, last_error = ?, updated_at = ? WHERE id = ?`
      )
        .bind(nowIso, err.message, nowIso, source.id)
        .run();
      throw err;
    }
  }

  let listData;
  try {
    listData = await fetchSourceVideoList(env, source, engineConfig);
  } catch (err) {
    await env.DB.prepare(
      `UPDATE repost_sources SET last_checked_at = ?, last_error = ?, updated_at = ? WHERE id = ?`
    )
      .bind(nowIso, err.message, nowIso, source.id)
      .run();
    throw err;
  }

  const res = await upsertRepostQueueItems(env, source, listData, {
    isInstantPoll: Boolean(listData?._isInstantPoll),
  });
  return { ...res, engineUsed: Boolean(engineConfig?.configured) };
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

export function buildRepostCaption(item, source, downloadedMeta = null) {
  const mode = source.caption_mode || 'clean_original';
  const custom = String(source.custom_caption || '').trim();
  const origRaw = String(downloadedMeta?.description || downloadedMeta?.title || item.title || '').trim();

  if (mode === 'custom_only') return custom;
  if (mode === 'original') return origRaw || custom;

  const cleaned = cleanCaptionText(origRaw);
  if (mode === 'original_plus_custom') {
    if (cleaned && custom) return `${cleaned}\n\n${custom}`;
    return cleaned || custom;
  }
  return cleaned || origRaw || custom;
}

function decodeHeaderB64(val) {
  if (!val) return '';
  try {
    return base64UrlDecodeToString(String(val).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, ''));
  } catch {
    return '';
  }
}

export async function executeRepostItem(env, source, page, item) {
  const nowIso = new Date().toISOString();
  const licenseId = source.license_id ?? null;

  const engineConfig = await getRepostEngineConfig(env, licenseId);
  if (engineConfig.runnerMode !== 'http' || !engineConfig.engineUrl) {
    const msg = 'Repost HTTP Engine URL is not configured.';
    await env.DB.batch([
      env.DB.prepare(`UPDATE repost_queue SET status = 'queued', claimed_at = NULL, error = ? WHERE id = ?`).bind(msg, item.id),
      env.DB.prepare(`UPDATE repost_sources SET last_error = ?, updated_at = ? WHERE id = ?`).bind(msg, nowIso, source.id),
    ]);
    throw new Error(msg);
  }

  let pageToken;
  try {
    pageToken = await decryptText(page.encrypted_page_token, env.ENCRYPTION_KEY);
  } catch (err) {
    await env.DB.batch([
      env.DB.prepare(`UPDATE repost_queue SET status = 'failed', error = ? WHERE id = ?`).bind(err.message, item.id),
      env.DB.prepare(`UPDATE repost_sources SET status = 'needs_attention', last_error = ?, updated_at = ? WHERE id = ?`).bind(
        err.message,
        nowIso,
        source.id
      ),
    ]);
    throw err;
  }

  const dlHeaders = { 'Content-Type': 'application/json' };
  if (engineConfig.engineSecret) {
    dlHeaders.Authorization = `Bearer ${engineConfig.engineSecret}`;
  }

  let dlRes;
  try {
    dlRes = await fetch(`${engineConfig.engineUrl}/download`, {
      method: 'POST',
      headers: dlHeaders,
      body: JSON.stringify({
        url: item.video_url,
        maxDurationSec: Number(source.max_duration_sec || 300),
        mediaMode: source.media_mode || 'auto',
        expectedKind: item.media_kind || '',
      }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (netErr) {
    return handleRepostFailure(env, source, item, {
      message: `Repost Engine download failed: ${netErr.message}`,
      retriable: true,
    });
  }

  if (!dlRes.ok) {
    const errJson = await dlRes.json().catch(() => null);
    const errMsg = errJson?.error || `Repost Engine returned HTTP ${dlRes.status}`;
    if (errJson?.skipItem) {
      await markRepostItemSkipped(env, item, errMsg);
      return { status: 'skipped', error: errMsg };
    }
    const nonRetriable = dlRes.status === 400 || dlRes.status === 413;
    if (nonRetriable) {
      await markRepostItemFailedOnly(env, source, item, errMsg);
      return { status: 'failed', error: errMsg };
    }
    return handleRepostFailure(env, source, item, {
      message: errMsg,
      retriable: true,
    });
  }

  const downloadedMeta = {
    title: decodeHeaderB64(dlRes.headers.get('x-video-title-b64')),
    description: decodeHeaderB64(dlRes.headers.get('x-video-desc-b64')),
  };
  const headerMediaKind = String(dlRes.headers.get('x-media-kind') || '').toLowerCase();
  const contentType = String(dlRes.headers.get('content-type') || '').toLowerCase();

  const resolvedRelayUrl = String(page.pool_relay_url || page.upload_relay_url || page.default_relay_url || '').trim();
  const resolvedEncryptedSecret = page.pool_relay_url
    ? page.pool_encrypted_relay_secret || ''
    : page.upload_relay_url
      ? page.encrypted_relay_secret || ''
      : page.default_encrypted_relay_secret || '';

  let uploadRelaySecret = '';
  if (resolvedRelayUrl && resolvedEncryptedSecret) {
    uploadRelaySecret = await decryptText(resolvedEncryptedSecret, env.ENCRYPTION_KEY).catch(() => '');
  }

  const caption = buildRepostCaption(item, source, downloadedMeta);
  const safeSlug = String(item.video_id || 'repost').replace(/[^a-zA-Z0-9_-]/g, '');

  try {
    let fbPostId = '';
    if (headerMediaKind === 'photo_album' || contentType.includes('application/json')) {
      const albumPayload = await dlRes.json().catch(() => null);
      const rawPhotos = Array.isArray(albumPayload?.photos) ? albumPayload.photos : [];
      if (!rawPhotos.length) {
        return handleRepostFailure(env, source, item, {
          message: 'Downloaded photo album contained no images.',
          retriable: true,
        });
      }
      const photoBlobs = rawPhotos.slice(0, 10).map((p, idx) => {
        const binaryStr = atob(String(p.dataB64 || ''));
        const bytes = new Uint8Array(binaryStr.length);
        for (let i = 0; i < binaryStr.length; i++) bytes[i] = binaryStr.charCodeAt(i);
        const mime = String(p.mimeType || 'image/jpeg');
        const ext = mime.includes('png') ? 'png' : mime.includes('gif') ? 'gif' : 'jpg';
        return {
          blob: new Blob([bytes], { type: mime }),
          filename: p.filename || `${safeSlug}_${idx}.${ext}`,
        };
      });
      fbPostId = await postPhotoAlbumToPage(env, {
        fbPageId: page.fb_page_id,
        pageToken,
        photos: photoBlobs,
        caption,
        uploadRelayUrl: resolvedRelayUrl,
        uploadRelaySecret,
      });
    } else if (headerMediaKind === 'photo' || contentType.startsWith('image/')) {
      const blob = await dlRes.blob();
      if (!blob || blob.size === 0) {
        return handleRepostFailure(env, source, item, {
          message: 'Downloaded image file was empty.',
          retriable: true,
        });
      }
      const ext = String(dlRes.headers.get('x-media-ext') || '').replace(/[^a-z0-9]/gi, '') || (contentType.includes('png') ? 'png' : 'jpg');
      fbPostId = await postPhotoToPage(env, {
        fbPageId: page.fb_page_id,
        pageToken,
        blob,
        filename: `${safeSlug}.${ext}`,
        caption,
        uploadRelayUrl: resolvedRelayUrl,
        uploadRelaySecret,
      });
    } else {
      const blob = await dlRes.blob();
      if (!blob || blob.size === 0) {
        return handleRepostFailure(env, source, item, {
          message: 'Downloaded video file was empty.',
          retriable: true,
        });
      }
      fbPostId = await postVideoToPage(env, {
        fbPageId: page.fb_page_id,
        pageToken,
        blob,
        filename: `${safeSlug}.mp4`,
        description: caption,
        uploadRelayUrl: resolvedRelayUrl,
        uploadRelaySecret,
      });
    }

    await markRepostItemSuccess(env, source, page, item, fbPostId);
    return { status: 'posted', fbPostId, videoId: item.video_id, title: item.title };
  } catch (postErr) {
    const fbInfo = postErr.fbInfo || classifyFacebookError(postErr.status || 0, null, postErr.message);
    if (fbInfo.nonRetriable) {
      await markRepostItemNonRetriable(env, source, page, item, fbInfo.message);
      return { status: 'failed', error: fbInfo.message };
    }
    return handleRepostFailure(env, source, item, { message: fbInfo.message, retriable: true });
  }
}

async function markRepostItemSkipped(env, item, reason) {
  await env.DB.prepare(
    `UPDATE repost_queue
     SET status = 'skipped', instant_pending = 0, claimed_at = NULL, error = ?
     WHERE id = ?`
  )
    .bind(String(reason || 'Skipped by media filter').slice(0, 1000), item.id)
    .run();
}

async function markRepostItemSuccess(env, source, page, item, fbPostId) {
  const postedAt = new Date().toISOString();
  const licenseId = source.license_id ?? null;
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE repost_queue SET status = 'posted', instant_pending = 0, claimed_at = NULL, fb_post_id = ?, posted_at = ?, error = NULL WHERE id = ?`
    ).bind(String(fbPostId || ''), postedAt, item.id),
    env.DB.prepare(
      `UPDATE repost_sources
       SET posted_count = posted_count + 1,
           last_posted_at = ?,
           status = CASE WHEN status = 'needs_attention' THEN 'active' ELSE status END,
           last_error = NULL,
           updated_at = ?
       WHERE id = ?`
    ).bind(postedAt, postedAt, source.id),
    env.DB.prepare(
      `UPDATE pages
       SET status = CASE WHEN status = 'needs_attention' THEN 'active' ELSE status END,
           last_error = NULL,
           updated_at = ?
       WHERE id = ?`
    ).bind(postedAt, page.id),
    prepareEventStmt(env.DB, {
      pageId: page.id,
      licenseId,
      level: 'info',
      eventType: 'repost_published',
      message: `Reposted "${source.name}" (${item.title || item.video_id}) -> FB ${fbPostId}`,
      details: { sourceId: source.id, videoId: item.video_id, fbPostId },
    }),
  ]);
}

async function markRepostItemFailedOnly(env, source, item, message) {
  const errAt = new Date().toISOString();
  const licenseId = source.license_id ?? null;
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE repost_queue SET status = 'failed', instant_pending = 0, claimed_at = NULL, error = ? WHERE id = ?`
    ).bind(message, item.id),
    prepareEventStmt(env.DB, {
      pageId: source.page_id,
      licenseId,
      level: 'warn',
      eventType: 'repost_item_failed',
      message: `Skipped failed item "${item.title || item.video_id}" from "${source.name}": ${message}`,
    }),
  ]);
}

async function markRepostItemNonRetriable(env, source, page, item, message) {
  const errAt = new Date().toISOString();
  const licenseId = source.license_id ?? null;
  await env.DB.batch([
    env.DB.prepare(`UPDATE repost_queue SET status = 'failed', instant_pending = 0, claimed_at = NULL, error = ? WHERE id = ?`).bind(message, item.id),
    env.DB.prepare(`UPDATE repost_sources SET status = 'needs_attention', last_error = ?, updated_at = ? WHERE id = ?`).bind(
      message,
      errAt,
      source.id
    ),
    prepareEventStmt(env.DB, {
      pageId: page.id,
      licenseId,
      level: 'error',
      eventType: 'repost_fb_error',
      message: `Repost failed for "${source.name}": ${message}`,
    }),
  ]);
}

async function handleRepostFailure(env, source, item, { message, retriable }) {
  const nextAttempts = Number(item.attempts || 0) + 1;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const licenseId = source.license_id ?? null;

  if (retriable && nextAttempts < MAX_REPOST_ATTEMPTS) {
    const backoffMins = REPOST_BACKOFF_MINUTES[Math.min(nextAttempts - 1, REPOST_BACKOFF_MINUTES.length - 1)];
    const nextAttemptIso = new Date(nowMs + backoffMins * 60_000).toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE repost_queue
         SET status = 'queued', attempts = ?, next_attempt_utc = ?, error = ?, claimed_at = NULL
         WHERE id = ?`
      ).bind(nextAttempts, nextAttemptIso, message, item.id),
      env.DB.prepare(`UPDATE repost_sources SET last_error = ?, updated_at = ? WHERE id = ?`).bind(message, nowIso, source.id),
      prepareEventStmt(env.DB, {
        pageId: source.page_id,
        licenseId,
        level: 'warn',
        eventType: 'repost_retry_scheduled',
        message: `Repost "${source.name}" attempt ${nextAttempts}/${MAX_REPOST_ATTEMPTS} failed (${message}); retry in ${backoffMins}m`,
      }),
    ]);
    return { status: 'retrying', error: message, nextAttemptUtc: nextAttemptIso };
  }

  await env.DB.batch([
    env.DB.prepare(`UPDATE repost_queue SET status = 'failed', attempts = ?, error = ?, claimed_at = NULL WHERE id = ?`).bind(
      nextAttempts,
      message,
      item.id
    ),
    env.DB.prepare(`UPDATE repost_sources SET last_error = ?, updated_at = ? WHERE id = ?`).bind(message, nowIso, source.id),
    prepareEventStmt(env.DB, {
      pageId: source.page_id,
      licenseId,
      level: 'error',
      eventType: 'repost_item_failed',
      message: `Skipped video "${item.title || item.video_id}" after ${nextAttempts} attempts: ${message}`,
    }),
  ]);
  return { status: 'failed', error: message };
}

async function authenticateRunnerToken(request, env, requestedJobId = '') {
  if (!env.SESSION_SECRET) return null;
  const authHeader = String(request.headers.get('authorization') || '').trim();
  const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;
  const payload = await verifyToken(token, env.SESSION_SECRET);
  if (!payload || payload.typ !== 'repost_job' || !payload.jobUuid || !payload.nonce) return null;
  if (requestedJobId && payload.jobUuid !== requestedJobId) return null;
  const nonceHash = await sha256Hex(payload.nonce);
  return { jobUuid: payload.jobUuid, nonceHash };
}

export async function claimGithubRepostJob(request, env, body) {
  const auth = await authenticateRunnerToken(request, env, body?.job_id);
  if (!auth) {
    return { error: 'Unauthorized runner token', status: 401 };
  }

  const nowIso = new Date().toISOString();
  const claimRes = await env.DB.prepare(
    `UPDATE repost_jobs
     SET status = 'claimed', claimed_at = ?
     WHERE job_uuid = ? AND nonce_hash = ? AND status = 'dispatched' AND expires_at > ?`
  )
    .bind(nowIso, auth.jobUuid, auth.nonceHash, nowIso)
    .run();

  if ((claimRes.meta?.changes || 0) !== 1) {
    return { error: 'Job already claimed, invalid, or expired', status: 409 };
  }

  const job = await env.DB.prepare(`SELECT * FROM repost_jobs WHERE job_uuid = ?`).bind(auth.jobUuid).first();
  if (!job) return { error: 'Job not found', status: 404 };

  const source = await env.DB.prepare(`SELECT * FROM repost_sources WHERE id = ?`).bind(job.source_id).first();
  if (!source) return { error: 'Repost source not found', status: 404 };

  const engineConfig = await getRepostEngineConfig(env, source.license_id ?? job.license_id ?? null);

  if (job.job_type === 'sync') {
    const sampleRow = await env.DB.prepare(
      `SELECT video_url FROM repost_queue WHERE source_id = ? AND video_url != '' ORDER BY id DESC LIMIT 1`
    )
      .bind(source.id)
      .first()
      .catch(() => null);
    return {
      ok: true,
      job_id: job.job_uuid,
      job_type: 'sync',
      ytdlp_cookies: engineConfig.ytdlpCookies || '',
      source: {
        id: source.id,
        name: source.name,
        platform: source.platform,
        source_url: source.source_url,
        sort_order: source.sort_order || 'newest',
        max_duration_sec: source.max_duration_sec,
        media_mode: source.media_mode || 'auto',
        instant_mode: Number(source.instant_mode || 0),
        instant_seeded: Number(source.instant_seeded || 0),
        sample_video_url: sampleRow?.video_url || '',
      },
    };
  }

  const item = await env.DB.prepare(`SELECT * FROM repost_queue WHERE id = ?`).bind(job.queue_item_id).first();
  if (!item) return { error: 'Queued video not found', status: 404 };

  const page = await env.DB.prepare(
    `SELECT p.*,
            COALESCE(us.relay_url, '') AS pool_relay_url,
            COALESCE(us.encrypted_relay_secret, '') AS pool_encrypted_relay_secret,
            COALESCE(us_def.relay_url, '') AS default_relay_url,
            COALESCE(us_def.encrypted_relay_secret, '') AS default_encrypted_relay_secret
     FROM pages p
     LEFT JOIN upload_servers us
       ON us.id = p.upload_server_id
      AND ((us.license_id IS NULL AND p.license_id IS NULL) OR us.license_id = p.license_id)
     LEFT JOIN upload_servers us_def
       ON us_def.id = (SELECT id FROM upload_servers WHERE license_id IS NULL AND is_default = 1 ORDER BY id DESC LIMIT 1)
     WHERE p.id = ?`
  )
    .bind(source.page_id)
    .first();
  if (!page) return { error: 'Target Facebook Page not found', status: 404 };

  const pageToken = await decryptText(page.encrypted_page_token, env.ENCRYPTION_KEY);
  const resolvedRelayUrl = String(page.pool_relay_url || page.upload_relay_url || page.default_relay_url || '').trim();
  const resolvedEncryptedSecret = page.pool_relay_url
    ? page.pool_encrypted_relay_secret || ''
    : page.upload_relay_url
      ? page.encrypted_relay_secret || ''
      : page.default_encrypted_relay_secret || '';
  let uploadRelaySecret = '';
  if (resolvedRelayUrl && resolvedEncryptedSecret) {
    uploadRelaySecret = await decryptText(resolvedEncryptedSecret, env.ENCRYPTION_KEY).catch(() => '');
  }

  return {
    ok: true,
    job_id: job.job_uuid,
    job_type: 'repost',
    graph_version: env.GRAPH_VERSION || 'v21.0',
    ytdlp_cookies: engineConfig.ytdlpCookies || '',
    source: {
      id: source.id,
      name: source.name,
      max_duration_sec: source.max_duration_sec,
      caption_mode: source.caption_mode,
      custom_caption: source.custom_caption,
      media_mode: source.media_mode || 'auto',
    },
    item: {
      id: item.id,
      video_id: item.video_id,
      video_url: item.video_url,
      title: item.title,
      media_kind: item.media_kind || 'video',
    },
    page: {
      id: page.id,
      fb_page_id: page.fb_page_id,
      page_token: pageToken,
      upload_relay_url: resolvedRelayUrl,
      upload_relay_secret: uploadRelaySecret,
    },
  };
}

export async function completeGithubRepostJob(request, env, body) {
  const auth = await authenticateRunnerToken(request, env, body?.job_id);
  if (!auth) {
    return { error: 'Unauthorized runner token', status: 401 };
  }

  const job = await env.DB.prepare(
    `SELECT * FROM repost_jobs WHERE job_uuid = ? AND nonce_hash = ? AND status = 'claimed'`
  )
    .bind(auth.jobUuid, auth.nonceHash)
    .first();
  if (!job) {
    return { error: 'Claimed job not found or already completed', status: 409 };
  }

  const nowIso = new Date().toISOString();
  const ok = Boolean(body?.ok);
  const finalJobStatus = ok ? 'completed' : body?.skipped ? 'completed' : 'failed';

  const jobUpdate = await env.DB.prepare(
    `UPDATE repost_jobs SET status = ?, error = ?, finished_at = ? WHERE id = ? AND status = 'claimed'`
  )
    .bind(finalJobStatus, ok ? null : String(body?.error || 'Runner error').slice(0, 1000), nowIso, job.id)
    .run();

  if ((jobUpdate.meta?.changes || 0) !== 1) {
    return { error: 'Job already finalized', status: 409 };
  }

  const source = await env.DB.prepare(`SELECT * FROM repost_sources WHERE id = ?`).bind(job.source_id).first();
  if (!source) return { ok: true };

  if (job.job_type === 'sync') {
    let immediateReposts = [];
    if (ok) {
      const upsertRes = await upsertRepostQueueItems(
        env,
        source,
        {
          channelTitle: body?.channelTitle || '',
          items: Array.isArray(body?.items) ? body.items : [],
        },
        { isInstantPoll: Boolean(body?.is_instant_poll) }
      );

      // Immediately dispatch (inline in the hot runner or via separate job) without waiting for next cron tick
      if (
        Number(source.instant_mode || 0) === 1 &&
        upsertRes.insertedInstantCount > 0 &&
        source.status === 'active'
      ) {
        try {
          const nowMs = Date.now();
          const tz = source.timezone || 'America/New_York';
          const localParts = getLocalParts(nowMs, tz);
          const dayStartUtc = new Date(localDateTimeToUtcMs(localParts.localDate, 0, tz)).toISOString();
          const todayCountRow = await env.DB.prepare(
            `SELECT COUNT(*) AS cnt FROM repost_queue
             WHERE source_id = ? AND status IN ('posted', 'posting') AND (posted_at >= ? OR claimed_at >= ?)`
          )
            .bind(source.id, dayStartUtc, dayStartUtc)
            .first();
          const effectiveCap = Math.max(1, Math.min(50, Number(source.daily_cap || 3)));
          const instantCeiling = effectiveCap + 5;
          const remainingCap = Math.max(0, instantCeiling - Number(todayCountRow?.cnt || 0));

          if (remainingCap > 0) {
            const pageRow = await env.DB.prepare(
              `SELECT p.*, a.status AS account_status,
                      COALESCE(us.relay_url, '') AS pool_relay_url,
                      COALESCE(us.encrypted_relay_secret, '') AS pool_encrypted_relay_secret,
                      COALESCE(us_def.relay_url, '') AS default_relay_url,
                      COALESCE(us_def.encrypted_relay_secret, '') AS default_encrypted_relay_secret,
                      l.status AS license_status, l.expires_at AS license_expires_at, l.global_pause AS license_global_pause
               FROM pages p
               JOIN accounts a ON a.id = p.account_id
               LEFT JOIN licenses l ON l.id = p.license_id
               LEFT JOIN upload_servers us
                 ON us.id = p.upload_server_id
                AND ((us.license_id IS NULL AND p.license_id IS NULL) OR us.license_id = p.license_id)
               LEFT JOIN upload_servers us_def
                 ON us_def.id = (SELECT id FROM upload_servers WHERE license_id IS NULL AND is_default = 1 ORDER BY id DESC LIMIT 1)
               WHERE p.id = ?`
            )
              .bind(source.page_id)
              .first();
            const runnable =
              pageRow &&
              pageRow.status === 'active' &&
              pageRow.account_status === 'active' &&
              isLicenseRunnable({ ...pageRow, license_id: source.license_id }, nowMs);

            if (runnable) {
              const inlineCap = body?.supports_inline_repost && env.SESSION_SECRET ? Math.min(3, remainingCap) : 1;
              const instantRows = await env.DB.prepare(
                `SELECT * FROM repost_queue
                 WHERE source_id = ? AND status = 'queued' AND attempts = 0 AND instant_pending = 1
                 ORDER BY id ASC
                 LIMIT ?`
              )
                .bind(source.id, inlineCap)
                .all();

              const itemsToRun = instantRows.results || [];
              if (body?.supports_inline_repost && env.SESSION_SECRET && itemsToRun.length > 0) {
                const pageToken = await decryptText(pageRow.encrypted_page_token, env.ENCRYPTION_KEY);
                const resolvedRelayUrl = String(
                  pageRow.pool_relay_url || pageRow.upload_relay_url || pageRow.default_relay_url || ''
                ).trim();
                const resolvedEncryptedSecret = pageRow.pool_relay_url
                  ? pageRow.pool_encrypted_relay_secret || ''
                  : pageRow.upload_relay_url
                    ? pageRow.encrypted_relay_secret || ''
                    : pageRow.default_encrypted_relay_secret || '';
                let uploadRelaySecret = '';
                if (resolvedRelayUrl && resolvedEncryptedSecret) {
                  uploadRelaySecret = await decryptText(resolvedEncryptedSecret, env.ENCRYPTION_KEY).catch(() => '');
                }

                for (const instItem of itemsToRun) {
                  const claim = await env.DB.prepare(
                    `UPDATE repost_queue SET status = 'posting', claimed_at = ? WHERE id = ? AND status = 'queued'`
                  )
                    .bind(nowIso, instItem.id)
                    .run();
                  if ((claim.meta?.changes || 0) !== 1) continue;

                  const repJobUuid = generateRandomToken(16);
                  const repNonce = generateRandomToken(24);
                  const repNonceHash = await sha256Hex(repNonce);
                  const expiresMs = nowMs + 15 * 60_000;
                  const expiresIso = new Date(expiresMs).toISOString();

                  await env.DB.prepare(
                    `INSERT INTO repost_jobs (
                       job_uuid, license_id, source_id, queue_item_id, job_type, nonce_hash, status, claimed_at, expires_at, created_at
                     ) VALUES (?, ?, ?, ?, 'repost', ?, 'claimed', ?, ?, ?)`
                  )
                    .bind(
                      repJobUuid,
                      source.license_id ?? null,
                      source.id,
                      instItem.id,
                      repNonceHash,
                      nowIso,
                      expiresIso,
                      nowIso
                    )
                    .run();

                  const repJobToken = await signToken(
                    { typ: 'repost_job', jobUuid: repJobUuid, nonce: repNonce, exp: expiresMs },
                    env.SESSION_SECRET
                  );

                  immediateReposts.push({
                    job_id: repJobUuid,
                    job_token: repJobToken,
                    claim: {
                      ok: true,
                      job_id: repJobUuid,
                      job_type: 'repost',
                      graph_version: env.GRAPH_VERSION || 'v21.0',
                      source: {
                        id: source.id,
                        name: source.name,
                        max_duration_sec: source.max_duration_sec,
                        caption_mode: source.caption_mode,
                        custom_caption: source.custom_caption,
                        media_mode: source.media_mode || 'auto',
                      },
                      item: {
                        id: instItem.id,
                        video_id: instItem.video_id,
                        video_url: instItem.video_url,
                        title: instItem.title,
                        media_kind: instItem.media_kind || 'video',
                      },
                      page: {
                        id: pageRow.id,
                        fb_page_id: pageRow.fb_page_id,
                        page_token: pageToken,
                        upload_relay_url: resolvedRelayUrl,
                        upload_relay_secret: uploadRelaySecret,
                      },
                    },
                  });
                }
              } else if (itemsToRun[0]) {
                const instantItem = itemsToRun[0];
                const claim = await env.DB.prepare(
                  `UPDATE repost_queue SET status = 'posting', claimed_at = ? WHERE id = ? AND status = 'queued'`
                )
                  .bind(nowIso, instantItem.id)
                  .run();
                if ((claim.meta?.changes || 0) === 1) {
                  const engineCfg = await getRepostEngineConfig(env, source.license_id ?? null);
                  await dispatchGithubRepostJob(env, {
                    licenseId: source.license_id ?? null,
                    source,
                    queueItem: instantItem,
                    jobType: 'repost',
                    appOrigin: engineCfg.appOrigin,
                  }).catch(async (dispErr) => {
                    await env.DB.prepare(
                      `UPDATE repost_queue SET status = 'queued', claimed_at = NULL, error = ? WHERE id = ?`
                    )
                      .bind(dispErr.message, instantItem.id)
                      .run();
                  });
                }
              }
            }
          }
        } catch {
          // Next cron tick will pick up any remaining instant_pending items safely
        }
      }
    } else {
      await env.DB.prepare(
        `UPDATE repost_sources SET last_checked_at = ?, last_error = ?, updated_at = ? WHERE id = ?`
      )
        .bind(nowIso, String(body?.error || 'Sync failed').slice(0, 1000), nowIso, source.id)
        .run();
    }
    return { ok: true, immediate_reposts: immediateReposts };
  }

  if (job.job_type === 'repost') {
    const item = await env.DB.prepare(`SELECT * FROM repost_queue WHERE id = ?`).bind(job.queue_item_id).first();
    if (!item) return { ok: true };
    const page = { id: source.page_id };

    if (ok) {
      await markRepostItemSuccess(env, source, page, item, body?.fb_post_id || '');
    } else if (body?.skipped) {
      await markRepostItemSkipped(env, item, body?.error || 'Skipped by media filter');
    } else {
      const msg = String(body?.error || 'Repost failed').slice(0, 1000);
      const isFbAuthOrPermErr = Boolean(
        body?.fb_non_retriable || (body?.non_retriable && /^FB #(10|102|190|368|2\d\d)\b/.test(msg))
      );
      if (isFbAuthOrPermErr) {
        await markRepostItemNonRetriable(env, source, page, item, msg);
      } else if (body?.non_retriable) {
        await markRepostItemFailedOnly(env, source, item, msg);
      } else {
        await handleRepostFailure(env, source, item, { message: msg, retriable: true });
      }
    }
  }

  return { ok: true };
}

function isLicenseRunnable(row, nowMs) {
  if (row.license_id == null) return true;
  if (row.license_status !== 'active') return false;
  if (Number(row.license_global_pause) === 1) return false;
  if (row.license_expires_at) {
    const expMs = Date.parse(row.license_expires_at);
    if (!Number.isNaN(expMs) && expMs <= nowMs) return false;
  }
  return true;
}

export async function runRepostCron(env, { globalPause = false, nowMs = Date.now() } = {}) {
  if (globalPause) return;

  const nowIso = new Date(nowMs).toISOString();
  const stuckCutoffIso = new Date(nowMs - 12 * 60_000).toISOString();

  // Reset stuck 'posting' repost items, expired runner jobs, and self-heal needs_attention rows whose error already cleared
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE repost_queue
       SET status = 'queued', claimed_at = NULL, error = 'Reset after timeout'
       WHERE status = 'posting' AND claimed_at IS NOT NULL AND claimed_at < ?`
    ).bind(stuckCutoffIso),
    env.DB.prepare(
      `UPDATE repost_jobs
       SET status = 'failed', error = 'Job expired before completion', finished_at = ?
       WHERE status IN ('dispatched', 'claimed') AND expires_at < ?`
    ).bind(nowIso, nowIso),
    env.DB.prepare(
      `UPDATE repost_sources
       SET status = 'active', updated_at = ?
       WHERE status = 'needs_attention' AND (last_error IS NULL OR TRIM(last_error) = '')`
    ).bind(nowIso),
    env.DB.prepare(
      `UPDATE pages
       SET status = 'active', updated_at = ?
       WHERE status = 'needs_attention' AND (last_error IS NULL OR TRIM(last_error) = '')`
    ).bind(nowIso),
  ]);

  const sourcesRes = await env.DB.prepare(
    `SELECT rs.*,
            p.fb_page_id, p.name AS page_name, p.encrypted_page_token,
            p.status AS page_status, p.timezone AS page_timezone,
            p.upload_relay_url, p.encrypted_relay_secret,
            COALESCE(us.relay_url, '') AS pool_relay_url,
            COALESCE(us.encrypted_relay_secret, '') AS pool_encrypted_relay_secret,
            COALESCE(us_def.relay_url, '') AS default_relay_url,
            COALESCE(us_def.encrypted_relay_secret, '') AS default_encrypted_relay_secret,
            a.status AS account_status,
            l.status AS license_status, l.expires_at AS license_expires_at, l.global_pause AS license_global_pause,
            (SELECT COUNT(*) FROM repost_queue rq WHERE rq.source_id = rs.id AND rq.status = 'queued') AS queued_count,
            (SELECT COUNT(*) FROM repost_jobs rj WHERE rj.source_id = rs.id AND rj.job_type = 'sync' AND rj.status IN ('dispatched', 'claimed')) AS pending_sync_jobs
     FROM repost_sources rs
     JOIN pages p ON p.id = rs.page_id
     JOIN accounts a ON a.id = p.account_id
     LEFT JOIN licenses l ON l.id = rs.license_id
     LEFT JOIN upload_servers us
       ON us.id = p.upload_server_id
      AND ((us.license_id IS NULL AND p.license_id IS NULL) OR us.license_id = p.license_id)
     LEFT JOIN upload_servers us_def
       ON us_def.id = (SELECT id FROM upload_servers WHERE license_id IS NULL AND is_default = 1 ORDER BY id DESC LIMIT 1)
     WHERE rs.status = 'active'`
  ).all();

  const activeSources = (sourcesRes.results || []).filter(
    (s) => s.page_status === 'active' && s.account_status === 'active' && isLicenseRunnable(s, nowMs)
  );
  if (activeSources.length === 0) return;

  // Poll Instant Mode channels: YouTube every ~3 min (light direct check), GitHub Runner platforms every ~10 min
  const ytPollCutoffIso = new Date(nowMs - 170_000).toISOString();
  const cloudPollCutoffIso = new Date(nowMs - 580_000).toISOString();
  const instantSyncTargets = activeSources
    .filter((s) => {
      if (Number(s.instant_mode || 0) !== 1 || Number(s.pending_sync_jobs || 0) > 0) return false;
      const plat = s.platform && s.platform !== 'auto' ? s.platform : detectRepostPlatform(s.source_url);
      const cutoff = plat === 'youtube' ? ytPollCutoffIso : cloudPollCutoffIso;
      return !s.last_checked_at || s.last_checked_at < cutoff;
    })
    .sort((a, b) => String(a.last_checked_at || '').localeCompare(String(b.last_checked_at || '')))
    .slice(0, 3);

  for (const instSrc of instantSyncTargets) {
    await syncRepostSource(env, instSrc).catch(() => null);
  }

  // Auto-sync at most 1 regular source per tick if queue is low (<2) or >6h stale (skip if sync job already active)
  const syncedIds = new Set(instantSyncTargets.map((s) => s.id));
  const staleCheckIso = new Date(nowMs - 6 * 3600_000).toISOString();
  const syncTarget = activeSources.find(
    (s) =>
      !syncedIds.has(s.id) &&
      Number(s.pending_sync_jobs || 0) === 0 &&
      (Number(s.queued_count || 0) < 2 || !s.last_checked_at || s.last_checked_at < staleCheckIso)
  );
  if (syncTarget) {
    await syncRepostSource(env, syncTarget).catch(() => null);
  }

  // Dispatch due reposts (up to 3 fast GitHub dispatches or 1 direct HTTP upload per tick)
  let dispatchedCount = 0;
  for (const src of activeSources) {
    const tz = src.timezone || src.page_timezone || 'America/New_York';
    const localParts = getLocalParts(nowMs, tz);
    const dayStartUtc = new Date(localDateTimeToUtcMs(localParts.localDate, 0, tz)).toISOString();
    const todayCountRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM repost_queue
       WHERE source_id = ? AND status IN ('posted', 'posting') AND (posted_at >= ? OR claimed_at >= ?)`
    )
      .bind(src.id, dayStartUtc, dayStartUtc)
      .first();
    const todayCount = Number(todayCountRow?.cnt || 0);
    const effectiveCap = Math.max(1, Math.min(50, Number(src.daily_cap || 3)));
    const instantCeiling = effectiveCap + 5;
    if (todayCount >= instantCeiling) {
      continue;
    }

    let nextItem = await env.DB.prepare(
      `SELECT * FROM repost_queue
       WHERE source_id = ?
         AND status = 'queued'
         AND attempts > 0
         AND next_attempt_utc IS NOT NULL
         AND next_attempt_utc <= ?
       ORDER BY sort_rank ASC, id ASC
       LIMIT 1`
    )
      .bind(src.id, nowIso)
      .first();

    // Priority 2: Instant Mode brand-new uploads bypass scheduled time windows immediately
    if (!nextItem && Number(src.instant_mode || 0) === 1) {
      nextItem = await env.DB.prepare(
        `SELECT * FROM repost_queue
         WHERE source_id = ?
           AND status = 'queued'
           AND attempts = 0
           AND instant_pending = 1
         ORDER BY id ASC
         LIMIT 1`
      )
        .bind(src.id)
        .first();
    }

    let slotKeyToMark = null;
    if (!nextItem) {
      if (todayCount >= effectiveCap) continue;
      const curMins = parseSlotMinutes(localParts.localTime);
      if (curMins === null) continue;

      let slots = [];
      try {
        slots = JSON.parse(src.slots || '[]');
      } catch {
        slots = [];
      }
      if (!Array.isArray(slots) || slots.length === 0) continue;

      const jitter = Math.max(0, Math.min(45, Number(src.jitter_minutes ?? 10)));
      const windowHalf = Math.max(2, jitter);

      let matchedSlot = '';
      for (const s of slots) {
        const m = parseSlotMinutes(String(s));
        if (m === null) continue;
        if (Math.abs(curMins - m) <= windowHalf) {
          matchedSlot = String(s);
          break;
        }
      }
      if (!matchedSlot) continue;

      const slotKey = `${localParts.localDate}:${matchedSlot}`;
      if (src.last_slot_key === slotKey) continue;

      nextItem = await env.DB.prepare(
        `SELECT * FROM repost_queue
         WHERE source_id = ?
           AND status = 'queued'
           AND attempts = 0
         ORDER BY sort_rank ASC, id ASC
         LIMIT 1`
      )
        .bind(src.id)
        .first();
      if (!nextItem) continue;
      slotKeyToMark = slotKey;
    }

    const claim = await env.DB.prepare(
      `UPDATE repost_queue SET status = 'posting', claimed_at = ? WHERE id = ? AND status = 'queued'`
    )
      .bind(nowIso, nextItem.id)
      .run();
    if ((claim.meta?.changes || 0) !== 1) continue;

    if (slotKeyToMark) {
      await env.DB.prepare(`UPDATE repost_sources SET last_slot_key = ? WHERE id = ?`)
        .bind(slotKeyToMark, src.id)
        .run();
    }

    const engineConfig = await getRepostEngineConfig(env, src.license_id ?? null);
    if (engineConfig.runnerMode === 'github') {
      try {
        await dispatchGithubRepostJob(env, {
          licenseId: src.license_id ?? null,
          source: src,
          queueItem: nextItem,
          jobType: 'repost',
          appOrigin: engineConfig.appOrigin,
        });
      } catch (dispErr) {
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE repost_queue SET status = 'queued', claimed_at = NULL, error = ? WHERE id = ?`
          ).bind(dispErr.message, nextItem.id),
          env.DB.prepare(
            `UPDATE repost_sources SET last_error = ?, updated_at = ? WHERE id = ?`
          ).bind(dispErr.message, nowIso, src.id),
        ]);
      }
      dispatchedCount += 1;
      if (dispatchedCount >= 3) break;
      continue;
    }

    const pageProxy = {
      id: src.page_id,
      fb_page_id: src.fb_page_id,
      name: src.page_name,
      encrypted_page_token: src.encrypted_page_token,
      upload_relay_url: src.upload_relay_url,
      encrypted_relay_secret: src.encrypted_relay_secret,
      pool_relay_url: src.pool_relay_url,
      pool_encrypted_relay_secret: src.pool_encrypted_relay_secret,
      default_relay_url: src.default_relay_url,
      default_encrypted_relay_secret: src.default_encrypted_relay_secret,
    };
    await executeRepostItem(env, src, pageProxy, nextItem).catch(() => null);
    break;
  }
}
