import { base64UrlDecodeToString, decryptText } from './crypto.js';
import { prepareEventStmt } from './db.js';
import {
  classifyFacebookError,
  postVideoToPage,
  validateRelayUrl,
} from './facebook.js';
import { getLocalParts, parseSlotMinutes } from './timezone.js';

const REPOST_BACKOFF_MINUTES = [3, 15, 45, 180];
const MAX_REPOST_ATTEMPTS = 4;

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

export async function getRepostEngineConfig(env, licenseId) {
  const scopeKey = scopeKeyForLicense(licenseId);
  const row = await env.DB.prepare(
    `SELECT engine_url, encrypted_engine_secret, updated_at FROM repost_settings WHERE scope_key = ?`
  )
    .bind(scopeKey)
    .first();

  if (!row || !row.engine_url) {
    return { configured: false, engineUrl: '', engineSecret: '', hasSecret: false, updatedAt: row?.updated_at || null };
  }

  let engineSecret = '';
  if (row.encrypted_engine_secret) {
    engineSecret = await decryptText(row.encrypted_engine_secret, env.ENCRYPTION_KEY).catch(() => '');
  }

  return {
    configured: true,
    engineUrl: row.engine_url.replace(/\/+$/, ''),
    engineSecret,
    hasSecret: Boolean(row.encrypted_engine_secret),
    updatedAt: row.updated_at,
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

function parseHumanCount(text) {
  const s = String(text || '').toUpperCase().replace(/,/g, '').trim();
  const m = /([\d.]+)\s*([KMB])?/.exec(s);
  if (!m) return 0;
  const num = Number(m[1]) || 0;
  const mul = m[2] === 'B' ? 1e9 : m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1;
  return Math.round(num * mul);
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
        thumbnail: vm?.thumbnail?.sources?.[0]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      });
    }
    return;
  }

  if (node.reelItemRenderer) {
    const r = node.reelItemRenderer;
    const videoId = r.videoId || '';
    if (videoId) {
      out.push({
        id: videoId,
        url: `https://www.youtube.com/shorts/${videoId}`,
        title: (r.headline?.simpleText || '').trim(),
        duration: 0,
        view_count: parseHumanCount(r.viewCountText?.simpleText || ''),
        upload_date: '',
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

      out.push({
        id: videoId,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        title: (v.title?.runs?.map((x) => x.text).join('') || v.title?.simpleText || '').trim(),
        duration: dur,
        view_count: parseHumanCount(v.viewCountText?.simpleText || v.shortViewCountText?.simpleText || ''),
        upload_date: '',
        thumbnail: v.thumbnail?.thumbnails?.[0]?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      });
    }
    return;
  }

  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') collectYouTubeRenderers(val, out);
  }
}

async function fetchYouTubeDirectPreview(sourceUrl, { sort = 'newest', maxItems = 40, maxDurationSec = 300 } = {}) {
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
    throw new Error('Could not parse YouTube channel videos. Connect the free Repost Engine for full platform access.');
  }

  const initialData = JSON.parse(match[1]);
  const collected = [];
  collectYouTubeRenderers(initialData, collected);

  const seen = new Set();
  let deduped = [];
  for (const item of collected) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (item.duration > 0 && item.duration > maxDurationSec) continue;
    deduped.push(item);
  }

  if (sort === 'viral') {
    deduped.sort((a, b) => b.view_count - a.view_count);
  } else if (sort === 'oldest') {
    deduped.reverse();
  }

  return {
    ok: true,
    channelTitle: initialData?.metadata?.channelMetadataRenderer?.title || '',
    items: deduped.slice(0, maxItems),
  };
}

export async function fetchSourceVideoList(env, source, engineConfig) {
  const maxDurationSec = Math.max(15, Math.min(600, Number(source.max_duration_sec || 300)));
  const sort = ['oldest', 'newest', 'viral'].includes(source.sort_order) ? source.sort_order : 'newest';
  const platform = source.platform && source.platform !== 'auto' ? source.platform : detectRepostPlatform(source.source_url);

  if (engineConfig?.configured && engineConfig.engineUrl) {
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
        maxItems: 50,
        maxDurationSec,
        onlyShorts: platform === 'youtube' && source.source_url.includes('/shorts'),
      }),
      signal: AbortSignal.timeout(85_000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || `Repost Engine /list error (HTTP ${res.status})`);
    }
    return data;
  }

  if (platform === 'youtube') {
    return fetchYouTubeDirectPreview(source.source_url, {
      sort,
      maxItems: 40,
      maxDurationSec,
    });
  }

  throw new Error('Configure your free Repost Engine URL above to scan TikTok, Instagram, or other platforms.');
}

export async function syncRepostSource(env, source) {
  const engineConfig = await getRepostEngineConfig(env, source.license_id ?? null);
  const nowIso = new Date().toISOString();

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

  const items = Array.isArray(listData?.items) ? listData.items : [];
  const stmts = [];
  items.forEach((item, idx) => {
    const videoId = String(item.id || '').trim();
    const videoUrl = String(item.url || '').trim();
    if (!videoId || !videoUrl) return;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO repost_queue (
           source_id, license_id, page_id, video_id, video_url, title,
           view_count, duration_sec, upload_date, thumbnail_url, status, sort_rank, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)
         ON CONFLICT(source_id, video_id) DO UPDATE SET
           sort_rank = CASE WHEN repost_queue.status = 'queued' THEN excluded.sort_rank ELSE repost_queue.sort_rank END,
           view_count = CASE WHEN excluded.view_count > 0 THEN excluded.view_count ELSE repost_queue.view_count END,
           title = CASE WHEN excluded.title != '' THEN excluded.title ELSE repost_queue.title END,
           thumbnail_url = CASE WHEN excluded.thumbnail_url != '' THEN excluded.thumbnail_url ELSE repost_queue.thumbnail_url END`
      ).bind(
        source.id,
        source.license_id ?? null,
        source.page_id,
        videoId,
        videoUrl,
        String(item.title || '').slice(0, 500),
        Number(item.view_count || 0) || 0,
        Number(item.duration || 0) || 0,
        String(item.upload_date || ''),
        String(item.thumbnail || ''),
        idx,
        nowIso
      )
    );
  });

  stmts.push(
    env.DB.prepare(
      `UPDATE repost_sources SET last_checked_at = ?, last_error = NULL, updated_at = ? WHERE id = ?`
    ).bind(nowIso, nowIso, source.id)
  );

  for (let i = 0; i < stmts.length; i += 25) {
    await env.DB.batch(stmts.slice(i, i + 25));
  }

  return {
    ok: true,
    channelTitle: listData?.channelTitle || '',
    foundCount: items.length,
    engineUsed: Boolean(engineConfig?.configured),
  };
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
  if (!engineConfig?.configured || !engineConfig.engineUrl) {
    const msg = 'Repost Engine URL is not configured yet. Connect your free Repost Engine in the Repost tab.';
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

  // Step 1: Download watermark-free MP4 from the user's free Repost Engine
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
    const nonRetriable = dlRes.status === 400 || dlRes.status === 413;
    return handleRepostFailure(env, source, item, {
      message: errMsg,
      retriable: !nonRetriable,
    });
  }

  const downloadedMeta = {
    title: decodeHeaderB64(dlRes.headers.get('x-video-title-b64')),
    description: decodeHeaderB64(dlRes.headers.get('x-video-desc-b64')),
  };
  const blob = await dlRes.blob();
  if (!blob || blob.size === 0) {
    return handleRepostFailure(env, source, item, {
      message: 'Downloaded video file was empty.',
      retriable: true,
    });
  }

  // Step 2: Upload through the target Facebook Page's assigned Upload Server (or direct)
  const resolvedRelayUrl = String(page.pool_relay_url || page.upload_relay_url || '').trim();
  const resolvedEncryptedSecret = page.pool_relay_url
    ? page.pool_encrypted_relay_secret || ''
    : page.encrypted_relay_secret || '';

  let uploadRelaySecret = '';
  if (resolvedRelayUrl && resolvedEncryptedSecret) {
    uploadRelaySecret = await decryptText(resolvedEncryptedSecret, env.ENCRYPTION_KEY).catch(() => '');
  }

  const caption = buildRepostCaption(item, source, downloadedMeta);
  const safeSlug = String(item.video_id || 'repost').replace(/[^a-zA-Z0-9_-]/g, '');

  try {
    const fbPostId = await postVideoToPage(env, {
      fbPageId: page.fb_page_id,
      pageToken,
      blob,
      filename: `${safeSlug}.mp4`,
      description: caption,
      uploadRelayUrl: resolvedRelayUrl,
      uploadRelaySecret,
    });

    const postedAt = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE repost_queue SET status = 'posted', fb_post_id = ?, posted_at = ?, error = NULL WHERE id = ?`
      ).bind(fbPostId, postedAt, item.id),
      env.DB.prepare(
        `UPDATE repost_sources
         SET posted_count = posted_count + 1, last_posted_at = ?, last_error = NULL, updated_at = ?
         WHERE id = ?`
      ).bind(postedAt, postedAt, source.id),
      prepareEventStmt(env.DB, {
        pageId: page.id,
        licenseId,
        level: 'info',
        eventType: 'repost_published',
        message: `Reposted "${source.name}" (${item.title || item.video_id}) -> FB ${fbPostId}`,
        details: { sourceId: source.id, videoId: item.video_id, fbPostId },
      }),
    ]);

    return { status: 'posted', fbPostId, videoId: item.video_id, title: item.title };
  } catch (postErr) {
    const fbInfo = postErr.fbInfo || classifyFacebookError(postErr.status || 0, null, postErr.message);
    if (fbInfo.nonRetriable) {
      const errAt = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare(`UPDATE repost_queue SET status = 'failed', error = ? WHERE id = ?`).bind(fbInfo.message, item.id),
        env.DB.prepare(`UPDATE repost_sources SET status = 'needs_attention', last_error = ?, updated_at = ? WHERE id = ?`).bind(
          fbInfo.message,
          errAt,
          source.id
        ),
        prepareEventStmt(env.DB, {
          pageId: page.id,
          licenseId,
          level: 'error',
          eventType: 'repost_fb_error',
          message: `Repost failed for "${source.name}": ${fbInfo.message}`,
        }),
      ]);
      return { status: 'failed', error: fbInfo.message };
    }
    return handleRepostFailure(env, source, item, { message: fbInfo.message, retriable: true });
  }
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

  // Reset stuck 'posting' repost items older than 12 minutes
  await env.DB.prepare(
    `UPDATE repost_queue
     SET status = 'queued', claimed_at = NULL, error = 'Reset after timeout'
     WHERE status = 'posting' AND claimed_at IS NOT NULL AND claimed_at < ?`
  )
    .bind(stuckCutoffIso)
    .run();

  const sourcesRes = await env.DB.prepare(
    `SELECT rs.*,
            p.fb_page_id, p.name AS page_name, p.encrypted_page_token,
            p.status AS page_status, p.timezone AS page_timezone,
            p.upload_relay_url, p.encrypted_relay_secret,
            us.relay_url AS pool_relay_url, us.encrypted_relay_secret AS pool_encrypted_relay_secret,
            a.status AS account_status,
            l.status AS license_status, l.expires_at AS license_expires_at, l.global_pause AS license_global_pause,
            (SELECT COUNT(*) FROM repost_queue rq WHERE rq.source_id = rs.id AND rq.status = 'queued') AS queued_count
     FROM repost_sources rs
     JOIN pages p ON p.id = rs.page_id
     JOIN accounts a ON a.id = p.account_id
     LEFT JOIN licenses l ON l.id = rs.license_id
     LEFT JOIN upload_servers us
       ON us.id = p.upload_server_id
      AND ((us.license_id IS NULL AND p.license_id IS NULL) OR us.license_id = p.license_id)
     WHERE rs.status = 'active'`
  ).all();

  const activeSources = (sourcesRes.results || []).filter(
    (s) => s.page_status === 'active' && s.account_status === 'active' && isLicenseRunnable(s, nowMs)
  );
  if (activeSources.length === 0) return;

  // Auto-sync at most 1 source per tick if queue is low (<2) or >6h stale
  const staleCheckIso = new Date(nowMs - 6 * 3600_000).toISOString();
  const syncTarget = activeSources.find(
    (s) => Number(s.queued_count || 0) < 2 || !s.last_checked_at || s.last_checked_at < staleCheckIso
  );
  if (syncTarget) {
    await syncRepostSource(env, syncTarget).catch(() => null);
  }

  // Dispatch at most 1 due repost video per cron tick
  for (const src of activeSources) {
    // Enforce daily cap
    const dayStartUtc = new Date(nowMs - 24 * 3600_000).toISOString();
    const todayCountRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM repost_queue
       WHERE source_id = ? AND status IN ('posted', 'posting') AND posted_at >= ?`
    )
      .bind(src.id, dayStartUtc)
      .first();
    if (Number(todayCountRow?.cnt || 0) >= Math.max(1, Number(src.daily_cap || 3))) {
      continue;
    }

    // Check due backoff retry item first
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

    let slotKeyToMark = null;
    if (!nextItem) {
      const tz = src.timezone || src.page_timezone || 'America/New_York';
      const localParts = getLocalParts(nowMs, tz);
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

    const pageProxy = {
      id: src.page_id,
      fb_page_id: src.fb_page_id,
      name: src.page_name,
      encrypted_page_token: src.encrypted_page_token,
      upload_relay_url: src.upload_relay_url,
      encrypted_relay_secret: src.encrypted_relay_secret,
      pool_relay_url: src.pool_relay_url,
      pool_encrypted_relay_secret: src.pool_encrypted_relay_secret,
    };
    await executeRepostItem(env, src, pageProxy, nextItem).catch(() => null);
    break;
  }
}
