export const ZERNIO_API_BASE = 'https://api.zernio.com/v2';

export function isZernioPageId(fbPageId) {
  return String(fbPageId || '').startsWith('zernio:');
}

export function formatZernioPageId(zernioAccountId) {
  return `zernio:${String(zernioAccountId || '').trim()}`;
}

export function extractZernioAccountId(fbPageId) {
  const raw = String(fbPageId || '').trim();
  return raw.startsWith('zernio:') ? raw.slice('zernio:'.length).trim() : raw;
}

function makeZernioError(httpStatus, payload, fallbackMessage = '') {
  const errObj = payload && typeof payload === 'object' ? payload : {};
  const rawMsg =
    (typeof errObj.error === 'string' && errObj.error) ||
    errObj?.error?.message ||
    errObj?.message ||
    fallbackMessage ||
    `Zernio API HTTP ${httpStatus}`;
  const isAuthError = httpStatus === 401 || httpStatus === 403;
  const retriable = !isAuthError && (httpStatus === 0 || httpStatus === 429 || httpStatus >= 500);
  const err = new Error(`Zernio #${httpStatus}: ${rawMsg}`);
  err.fbInfo = {
    code: httpStatus || null,
    subcode: null,
    message: err.message,
    retriable,
    nonRetriable: isAuthError || (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 429),
    isTokenError: isAuthError,
  };
  return err;
}

export async function fetchZernioFacebookPages(apiKey) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw makeZernioError(400, null, 'Zernio API key is required');
  }

  let res;
  try {
    res = await fetch(`${ZERNIO_API_BASE}/accounts?platform=facebook`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cleanKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (networkErr) {
    throw makeZernioError(0, null, `Network error reaching Zernio: ${networkErr.message}`);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw makeZernioError(res.status, data);
  }

  const list = Array.isArray(data?.accounts)
    ? data.accounts
    : Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data)
        ? data
        : [];

  return list
    .filter((acc) => !acc?.platform || String(acc.platform).toLowerCase() === 'facebook')
    .map((acc) => {
      const id = String(acc.id || acc._id || acc.accountId || '').trim();
      const name = String(
        acc.selectedPageName || acc.displayName || acc.name || acc.username || `Facebook Page ${id}`
      ).trim();
      const pictureUrl = String(acc.profilePicture || acc.pictureUrl || acc.picture_url || acc.avatarUrl || '').trim();
      return {
        id,
        name,
        username: String(acc.username || '').trim(),
        picture_url: pictureUrl,
        isActive: acc.isActive !== false && acc.status !== 'disconnected',
      };
    })
    .filter((p) => p.id);
}

export async function uploadBlobToZernio(apiKey, blob, filename, contentType) {
  const cleanKey = String(apiKey || '').trim();
  const safeName = String(filename || 'media.bin').replace(/[^\w.\-]/g, '_') || 'media.bin';
  const safeType = String(contentType || blob?.type || 'application/octet-stream').trim();

  let startRes;
  try {
    startRes = await fetch(`${ZERNIO_API_BASE}/media/uploads`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
        Accept: 'application/json',
      },
      body: JSON.stringify({
        filename: safeName,
        contentType: safeType,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (networkErr) {
    throw makeZernioError(0, null, `Network error starting Zernio upload: ${networkErr.message}`);
  }

  const startData = await startRes.json().catch(() => ({}));
  if (!startRes.ok) {
    throw makeZernioError(startRes.status, startData, 'Failed to start Zernio media upload');
  }

  const uploadUrl = startData?.uploadUrl || startData?.data?.uploadUrl || '';
  const publicUrl = startData?.url || startData?.publicUrl || startData?.data?.url || startData?.data?.publicUrl || '';
  const uploadId = startData?.uploadId || startData?.id || startData?.data?.uploadId || startData?.data?.id || '';

  if (!uploadUrl || !publicUrl) {
    throw makeZernioError(502, startData, 'Zernio did not return uploadUrl and public media URL');
  }

  let putRes;
  try {
    putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': safeType,
      },
      body: blob,
      signal: AbortSignal.timeout(180_000),
    });
  } catch (networkErr) {
    throw makeZernioError(0, null, `Network error uploading media bytes to Zernio: ${networkErr.message}`);
  }

  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => '');
    throw makeZernioError(putRes.status, { message: errText || `Upload PUT failed (${putRes.status})` });
  }

  if (uploadId) {
    const completeRes = await fetch(
      `${ZERNIO_API_BASE}/media/uploads/${encodeURIComponent(String(uploadId))}/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: '{}',
        signal: AbortSignal.timeout(20_000),
      }
    ).catch(() => null);

    if (completeRes && completeRes.ok) {
      const completeData = await completeRes.json().catch(() => ({}));
      return String(completeData?.url || completeData?.publicUrl || completeData?.data?.url || publicUrl);
    }
    if (completeRes && completeRes.status !== 404 && completeRes.status !== 405) {
      const errData = await completeRes.json().catch(() => ({}));
      throw makeZernioError(completeRes.status, errData, 'Failed to finalize Zernio media upload');
    }
  }

  return String(publicUrl);
}

export async function postViaZernio({ zernioAccountId, apiKey, content = '', mediaItems = [] }) {
  const cleanKey = String(apiKey || '').trim();
  const cleanAccountId = extractZernioAccountId(zernioAccountId);
  if (!cleanAccountId) {
    throw makeZernioError(400, null, 'Missing Zernio Facebook account ID');
  }

  const body = {
    content: String(content || ''),
    platforms: [{ platform: 'facebook', accountId: cleanAccountId }],
    publishNow: true,
  };
  if (Array.isArray(mediaItems) && mediaItems.length > 0) {
    body.mediaItems = mediaItems;
  }

  let res;
  try {
    res = await fetch(`${ZERNIO_API_BASE}/posts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (networkErr) {
    throw makeZernioError(0, null, `Network error publishing via Zernio: ${networkErr.message}`);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw makeZernioError(res.status, data);
  }

  const post = data?.post || data?.data || data || {};
  const platforms = Array.isArray(post?.platforms) ? post.platforms : [];
  const fbRes = platforms.find((p) => String(p?.platform || '').toLowerCase() === 'facebook') || platforms[0];
  if (fbRes && String(fbRes.status || '').toLowerCase() === 'failed') {
    throw makeZernioError(400, { message: fbRes.error || fbRes.errorMessage || 'Facebook rejected the post via Zernio' });
  }

  return String(
    fbRes?.platformPostId || post?.id || post?._id || data?.jobId || data?.id || 'zernio-accepted'
  );
}
