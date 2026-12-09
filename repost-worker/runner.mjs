import fs from 'node:fs';
import fsp from 'node:fs/promises';
import {
  buildRepostCaption,
  downloadVideoToTemp,
  fetchVideoList,
  validateSourceUrl,
} from './ytdlp.mjs';

const JOB_ID = String(process.env.JOB_ID || '').trim();
const JOB_TOKEN = String(process.env.JOB_TOKEN || '').trim();
const RAW_CALLBACK_BASE = String(process.env.CALLBACK_BASE || '').trim().replace(/\/+$/, '');

async function postCallback(callbackBase, path, body) {
  const res = await fetch(`${callbackBase}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${JOB_TOKEN}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.error || `Callback ${path} returned HTTP ${res.status}`);
  }
  return data;
}

async function uploadVideoToFacebook({
  fbPageId,
  pageToken,
  graphVersion = 'v21.0',
  fullPath,
  filename,
  description,
  uploadRelayUrl = '',
  uploadRelaySecret = '',
}) {
  const blob = await fs.openAsBlob(fullPath, { type: 'video/mp4' });
  const form = new FormData();
  form.append('source', blob, filename);
  if (description) form.append('description', description);

  const cleanRelay = uploadRelayUrl ? validateSourceUrl(uploadRelayUrl, { requireHttps: true }) : '';
  const headers = {};
  let targetUrl = '';

  if (cleanRelay) {
    targetUrl = cleanRelay;
    form.append('fbPageId', fbPageId);
    form.append('graphVersion', graphVersion);
    form.append('mediaType', 'video');
    headers['X-FB-Page-Token'] = pageToken;
    if (uploadRelaySecret) {
      headers.Authorization = `Bearer ${uploadRelaySecret}`;
    }
  } else {
    targetUrl = `https://graph-video.facebook.com/${encodeURIComponent(graphVersion)}/${encodeURIComponent(fbPageId)}/videos`;
    form.append('access_token', pageToken);
  }

  const res = await fetch(targetUrl, {
    method: 'POST',
    headers,
    body: form,
    signal: AbortSignal.timeout(180_000),
  });

  const data = await res.json().catch(() => ({}));
  if (cleanRelay && data?.relayError) {
    const err = new Error(`Upload Server error: ${data?.error?.message || `HTTP ${res.status}`}`);
    err.httpStatus = res.status;
    err.nonRetriable = false;
    throw err;
  }

  if (!res.ok || data?.error) {
    const fbErr = data?.error || null;
    const code = fbErr && typeof fbErr.code === 'number' ? fbErr.code : null;
    const subcode = fbErr && typeof fbErr.error_subcode === 'number' ? fbErr.error_subcode : null;
    const rawMsg = fbErr?.message || `Facebook Graph API HTTP ${res.status}`;
    const err = new Error(code !== null ? `FB #${code}${subcode ? `.${subcode}` : ''}: ${rawMsg}` : rawMsg);
    err.httpStatus = res.status;
    err.fbCode = code;
    err.fbSubcode = subcode;
    err.nonRetriable = Boolean(code === 190 || code === 102 || (code !== null && code >= 200 && code <= 299));
    throw err;
  }

  return String(data.id || data.post_id || '');
}

async function main() {
  if (!JOB_ID || !JOB_TOKEN || !RAW_CALLBACK_BASE) {
    throw new Error('Missing JOB_ID, JOB_TOKEN, or CALLBACK_BASE');
  }

  const callbackBase = validateSourceUrl(RAW_CALLBACK_BASE, { requireHttps: true }).replace(/\/+$/, '');
  const claim = await postCallback(callbackBase, '/api/repost/runner/claim', { job_id: JOB_ID });

  try {
    if (claim.job_type === 'sync') {
      const list = await fetchVideoList({
        url: claim.source.source_url,
        platform: claim.source.platform || 'auto',
        sort: claim.source.sort_order || 'newest',
        maxItems: 50,
        maxDurationSec: Number(claim.source.max_duration_sec || 300),
        onlyShorts: claim.source.platform === 'youtube' && String(claim.source.source_url || '').includes('/shorts'),
      });
      await postCallback(callbackBase, '/api/repost/runner/complete', {
        job_id: JOB_ID,
        ok: true,
        channelTitle: list.channelTitle || '',
        items: list.items || [],
      });
      console.log(`Synced ${list.items?.length || 0} video(s).`);
      return;
    }

    if (claim.job_type === 'repost') {
      const dl = await downloadVideoToTemp({
        url: claim.item.video_url,
        maxDurationSec: Number(claim.source.max_duration_sec || 300),
      });
      try {
        const caption = buildRepostCaption(
          claim.item.title,
          claim.source.caption_mode,
          claim.source.custom_caption,
          dl.meta
        );
        const safeSlug = String(claim.item.video_id || 'repost').replace(/[^a-zA-Z0-9_-]/g, '');
        const fbPostId = await uploadVideoToFacebook({
          fbPageId: claim.page.fb_page_id,
          pageToken: claim.page.page_token,
          graphVersion: claim.graph_version || 'v21.0',
          fullPath: dl.fullPath,
          filename: `${safeSlug}.mp4`,
          description: caption,
          uploadRelayUrl: claim.page.upload_relay_url || '',
          uploadRelaySecret: claim.page.upload_relay_secret || '',
        });

        await postCallback(callbackBase, '/api/repost/runner/complete', {
          job_id: JOB_ID,
          ok: true,
          fb_post_id: fbPostId,
        });
        console.log(`Reposted video ${claim.item.video_id} -> FB ${fbPostId}`);
      } finally {
        await fsp.rm(dl.tmpDir, { recursive: true, force: true }).catch(() => {});
      }
      return;
    }

    throw new Error(`Unsupported job_type: ${claim.job_type}`);
  } catch (jobErr) {
    await postCallback(callbackBase, '/api/repost/runner/complete', {
      job_id: JOB_ID,
      ok: false,
      error: jobErr?.message || 'Runner execution failed',
      non_retriable: Boolean(jobErr?.nonRetriable || jobErr?.statusCode === 400 || jobErr?.statusCode === 413),
    }).catch(() => {});
    throw jobErr;
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
