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

async function postCallback(callbackBase, path, body, jobToken = JOB_TOKEN) {
  const res = await fetch(`${callbackBase}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${jobToken}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || `Callback ${path} returned HTTP ${res.status}`);
    err.httpStatus = res.status;
    throw err;
  }
  return data;
}

function throwFbGraphError(res, data, cleanRelay) {
  if (cleanRelay && data?.relayError) {
    const err = new Error(`Upload Server error: ${data?.error?.message || `HTTP ${res.status}`}`);
    err.httpStatus = res.status;
    err.nonRetriable = false;
    throw err;
  }

  const fbErr = data?.error || null;
  const code = fbErr && typeof fbErr.code === 'number' ? fbErr.code : null;
  const subcode = fbErr && typeof fbErr.error_subcode === 'number' ? fbErr.error_subcode : null;
  const rawMsg = fbErr?.message || `Facebook Graph API HTTP ${res.status}`;
  const err = new Error(code !== null ? `FB #${code}${subcode ? `.${subcode}` : ''}: ${rawMsg}` : rawMsg);
  err.httpStatus = res.status;
  err.fbCode = code;
  err.fbSubcode = subcode;
  err.isFbError = true;
  err.nonRetriable = Boolean(
    code === 10 || code === 102 || code === 190 || code === 368 || (code !== null && code >= 200 && code <= 299)
  );
  throw err;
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
  if (!res.ok || data?.error) {
    throwFbGraphError(res, data, cleanRelay);
  }

  return String(data.id || data.post_id || '');
}

async function uploadPhotoToFacebook({
  fbPageId,
  pageToken,
  graphVersion = 'v21.0',
  fullPath,
  filename,
  mimeType = 'image/jpeg',
  caption = '',
  published = true,
  uploadRelayUrl = '',
  uploadRelaySecret = '',
}) {
  const blob = await fs.openAsBlob(fullPath, { type: mimeType || 'image/jpeg' });
  const form = new FormData();
  form.append('source', blob, filename);
  if (published === false) {
    form.append('published', 'false');
  } else if (caption) {
    form.append('caption', caption);
  }

  const cleanRelay = uploadRelayUrl ? validateSourceUrl(uploadRelayUrl, { requireHttps: true }) : '';
  const headers = {};
  let targetUrl = '';

  if (cleanRelay) {
    targetUrl = cleanRelay;
    form.append('fbPageId', fbPageId);
    form.append('graphVersion', graphVersion);
    form.append('mediaType', 'photo');
    headers['X-FB-Page-Token'] = pageToken;
    if (uploadRelaySecret) {
      headers.Authorization = `Bearer ${uploadRelaySecret}`;
    }
  } else {
    targetUrl = `https://graph.facebook.com/${encodeURIComponent(graphVersion)}/${encodeURIComponent(fbPageId)}/photos`;
    form.append('access_token', pageToken);
  }

  const res = await fetch(targetUrl, {
    method: 'POST',
    headers,
    body: form,
    signal: AbortSignal.timeout(120_000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    throwFbGraphError(res, data, cleanRelay);
  }

  if (published === false) {
    return String(data.id || '');
  }
  return String(data.post_id || data.id || '');
}

async function uploadPhotoAlbumToFacebook({
  fbPageId,
  pageToken,
  graphVersion = 'v21.0',
  files = [],
  caption = '',
  uploadRelayUrl = '',
  uploadRelaySecret = '',
}) {
  if (!Array.isArray(files) || !files.length) {
    throw new Error('No photos to upload');
  }
  if (files.length === 1) {
    return await uploadPhotoToFacebook({
      fbPageId,
      pageToken,
      graphVersion,
      fullPath: files[0].fullPath,
      filename: files[0].filename,
      mimeType: files[0].mimeType,
      caption,
      published: true,
      uploadRelayUrl,
      uploadRelaySecret,
    });
  }

  const mediaFbIds = [];
  for (const file of files.slice(0, 10)) {
    const id = await uploadPhotoToFacebook({
      fbPageId,
      pageToken,
      graphVersion,
      fullPath: file.fullPath,
      filename: file.filename,
      mimeType: file.mimeType,
      caption: '',
      published: false,
      uploadRelayUrl,
      uploadRelaySecret,
    });
    if (id) mediaFbIds.push(id);
  }
  if (!mediaFbIds.length) {
    throw new Error('Failed to stage album photos on Facebook.');
  }

  const form = new FormData();
  if (caption) form.append('message', caption);
  mediaFbIds.forEach((id, idx) => {
    form.append(`attached_media[${idx}]`, JSON.stringify({ media_fbid: id }));
  });

  const cleanRelay = uploadRelayUrl ? validateSourceUrl(uploadRelayUrl, { requireHttps: true }) : '';
  const headers = {};
  let targetUrl = '';

  if (cleanRelay) {
    targetUrl = cleanRelay;
    form.append('fbPageId', fbPageId);
    form.append('graphVersion', graphVersion);
    form.append('mediaType', 'feed');
    headers['X-FB-Page-Token'] = pageToken;
    if (uploadRelaySecret) {
      headers.Authorization = `Bearer ${uploadRelaySecret}`;
    }
  } else {
    targetUrl = `https://graph.facebook.com/${encodeURIComponent(graphVersion)}/${encodeURIComponent(fbPageId)}/feed`;
    form.append('access_token', pageToken);
  }

  const res = await fetch(targetUrl, {
    method: 'POST',
    headers,
    body: form,
    signal: AbortSignal.timeout(120_000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    throwFbGraphError(res, data, cleanRelay);
  }

  return String(data.id || '');
}

async function runRepostDownloadAndUpload(callbackBase, claim, jobId, jobToken) {
  try {
    const dl = await downloadVideoToTemp({
      url: claim.item.video_url,
      maxDurationSec: Number(claim.source.max_duration_sec || 300),
      mediaMode: claim.source.media_mode || 'auto',
      expectedKind: claim.item.media_kind || '',
      cookiesText: claim.ytdlp_cookies || '',
    });
    try {
      const caption = buildRepostCaption(
        claim.item.title,
        claim.source.caption_mode,
        claim.source.custom_caption,
        dl.meta
      );
      const safeSlug = String(claim.item.video_id || 'repost').replace(/[^a-zA-Z0-9_-]/g, '');
      let fbPostId = '';
      if (dl.kind === 'photo') {
        const namedFiles = (dl.files || []).map((f, idx) => ({
          ...f,
          filename: `${safeSlug}_${idx}.${f.ext || 'jpg'}`,
        }));
        fbPostId = await uploadPhotoAlbumToFacebook({
          fbPageId: claim.page.fb_page_id,
          pageToken: claim.page.page_token,
          graphVersion: claim.graph_version || 'v21.0',
          files: namedFiles,
          caption,
          uploadRelayUrl: claim.page.upload_relay_url || '',
          uploadRelaySecret: claim.page.upload_relay_secret || '',
        });
      } else {
        fbPostId = await uploadVideoToFacebook({
          fbPageId: claim.page.fb_page_id,
          pageToken: claim.page.page_token,
          graphVersion: claim.graph_version || 'v21.0',
          fullPath: dl.fullPath,
          filename: `${safeSlug}.mp4`,
          description: caption,
          uploadRelayUrl: claim.page.upload_relay_url || '',
          uploadRelaySecret: claim.page.upload_relay_secret || '',
        });
      }

      await postCallback(
        callbackBase,
        '/api/repost/runner/complete',
        {
          job_id: jobId,
          ok: true,
          fb_post_id: fbPostId,
        },
        jobToken
      );
      console.log(`Reposted ${dl.kind || 'video'} ${claim.item.video_id} -> FB ${fbPostId}`);
    } finally {
      await fsp.rm(dl.tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  } catch (jobErr) {
    let reported = false;
    try {
      await postCallback(
        callbackBase,
        '/api/repost/runner/complete',
        {
          job_id: jobId,
          ok: false,
          error: jobErr?.message || 'Runner execution failed',
          skipped: Boolean(jobErr?.skipItem),
          non_retriable: Boolean(jobErr?.nonRetriable || jobErr?.statusCode === 400 || jobErr?.statusCode === 413),
          fb_non_retriable: Boolean(jobErr?.isFbError && jobErr?.nonRetriable),
        },
        jobToken
      );
      reported = true;
    } catch {
      reported = false;
    }
    if (jobErr?.skipItem) {
      console.log(`Skipped ${claim?.item?.video_id || jobId}: ${jobErr?.message || 'filtered'}`);
      return;
    }
    console.error(`Repost error (${claim?.item?.video_id || jobId}): ${jobErr?.message || jobErr}`);
    if (!reported) {
      throw jobErr;
    }
  }
}

async function main() {
  if (!JOB_ID || !JOB_TOKEN || !RAW_CALLBACK_BASE) {
    throw new Error('Missing JOB_ID, JOB_TOKEN, or CALLBACK_BASE');
  }

  const callbackBase = validateSourceUrl(RAW_CALLBACK_BASE, { requireHttps: true }).replace(/\/+$/, '');
  let claim;
  try {
    claim = await postCallback(callbackBase, '/api/repost/runner/claim', { job_id: JOB_ID });
  } catch (claimErr) {
    if (claimErr?.httpStatus === 409) {
      console.log(`Job ${JOB_ID} already claimed or expired; skipping.`);
      return;
    }
    throw claimErr;
  }

  if (claim.job_type === 'repost') {
    await runRepostDownloadAndUpload(callbackBase, claim, JOB_ID, JOB_TOKEN);
    return;
  }

  try {
    if (claim.job_type === 'sync') {
      const isInstant = Number(claim.source.instant_mode || 0) === 1;
      const isInstantPoll = isInstant && Number(claim.source.instant_seeded || 0) === 1;
      const userSort = claim.source.sort_order || 'newest';
      const effectiveSort = isInstantPoll ? 'newest' : userSort;
      const includeNewestCount = isInstant && !isInstantPoll && effectiveSort !== 'newest' ? 25 : 0;

      const list = await fetchVideoList({
        url: claim.source.source_url,
        platform: claim.source.platform || 'auto',
        sort: effectiveSort,
        maxItems: isInstantPoll ? 25 : 50,
        maxDurationSec: Number(claim.source.max_duration_sec || 300),
        onlyShorts: claim.source.platform === 'youtube' && String(claim.source.source_url || '').includes('/shorts'),
        mediaMode: claim.source.media_mode || 'auto',
        includeNewestCount,
        sampleVideoUrl: claim.source.sample_video_url || '',
        cookiesText: claim.ytdlp_cookies || '',
      });
      const syncRes = await postCallback(callbackBase, '/api/repost/runner/complete', {
        job_id: JOB_ID,
        ok: true,
        supports_inline_repost: true,
        is_instant_poll: isInstantPoll,
        channelTitle: list.channelTitle || '',
        items: list.items || [],
      });
      console.log(`Synced ${list.items?.length || 0} item(s).`);

      const inlineJobs = Array.isArray(syncRes?.immediate_reposts) ? syncRes.immediate_reposts : [];
      for (const rep of inlineJobs) {
        if (!rep?.job_id || !rep?.job_token || !rep?.claim) continue;
        await runRepostDownloadAndUpload(callbackBase, rep.claim, rep.job_id, rep.job_token).catch((err) => {
          console.error(`Inline instant repost failed (${rep.claim?.item?.video_id}): ${err?.message || err}`);
        });
      }
      return;
    }

    throw new Error(`Unsupported job_type: ${claim.job_type}`);
  } catch (jobErr) {
    let reported = false;
    try {
      await postCallback(callbackBase, '/api/repost/runner/complete', {
        job_id: JOB_ID,
        ok: false,
        error: jobErr?.message || 'Runner execution failed',
        skipped: Boolean(jobErr?.skipItem),
        non_retriable: Boolean(jobErr?.nonRetriable || jobErr?.statusCode === 400 || jobErr?.statusCode === 413),
      });
      reported = true;
    } catch {
      reported = false;
    }
    console.error(`Sync job error (${JOB_ID}): ${jobErr?.message || jobErr}`);
    if (!reported) {
      throw jobErr;
    }
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
