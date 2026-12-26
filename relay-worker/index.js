// RM Automation — Standalone Distributed Upload Relay Worker
// Deploy one instance per free Cloudflare account or VPS so each Facebook Page
// can publish from a separate outbound IP/edge identity while keeping one unified dashboard.

const GRAPH_HOSTS = {
  photo: 'https://graph.facebook.com',
  video: 'https://graph-video.facebook.com',
};

function constantTimeEqual(a, b) {
  const enc = new TextEncoder();
  const ba = enc.encode(String(a || ''));
  const bb = enc.encode(String(b || ''));
  const len = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ba[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return json({
        ok: true,
        service: 'rm-upload-relay',
        version: '1.0.0',
        secretConfigured: Boolean(env.RELAY_SECRET),
      });
    }

    if (request.method !== 'POST') {
      return json({ relayError: true, error: { message: 'Method not allowed' } }, 405);
    }

    if (!env.RELAY_SECRET) {
      return json({ relayError: true, error: { message: 'RELAY_SECRET is not configured on relay worker' } }, 503);
    }
    const authHeader = request.headers.get('Authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token || !constantTimeEqual(token, env.RELAY_SECRET)) {
      return json({ relayError: true, error: { message: 'Unauthorized relay secret' } }, 401);
    }

    if (request.headers.get('X-Relay-Action') === 'health') {
      return json({
        ok: true,
        authenticated: true,
        service: 'rm-upload-relay',
        version: '1.0.0',
      });
    }

    let inForm;
    try {
      inForm = await request.formData();
    } catch {
      return json({ relayError: true, error: { message: 'Expected multipart/form-data body' } }, 400);
    }

    const fbPageId = String(inForm.get('fbPageId') || '').trim();
    const rawMediaType = String(inForm.get('mediaType') || 'photo').trim();
    const mediaType = rawMediaType === 'video' ? 'video' : rawMediaType === 'feed' ? 'feed' : 'photo';
    const rawVersion = String(inForm.get('graphVersion') || 'v21.0').trim();
    const version = /^v\d+\.\d+$/.test(rawVersion) ? rawVersion : 'v21.0';
    const pageToken = (request.headers.get('X-FB-Page-Token') || String(inForm.get('access_token') || '')).trim();

    if (mediaType === 'feed') {
      const attachedMedia = String(inForm.get('attached_media') || '').trim();
      if (!fbPageId || !pageToken || !attachedMedia) {
        return json(
          { relayError: true, error: { message: 'Missing required fields (fbPageId, attached_media, X-FB-Page-Token).' } },
          400
        );
      }
      const feedForm = new FormData();
      feedForm.append('access_token', pageToken);
      const msg = inForm.get('message');
      if (typeof msg === 'string' && msg) feedForm.append('message', msg);
      feedForm.append('attached_media', attachedMedia);

      const feedUrl = `${GRAPH_HOSTS.photo}/${version}/${encodeURIComponent(fbPageId)}/feed`;
      try {
        const fbRes = await fetch(feedUrl, { method: 'POST', body: feedForm });
        const text = await fbRes.text();
        return new Response(text, {
          status: fbRes.status,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      } catch (err) {
        return json(
          { relayError: true, error: { message: `Relay -> Facebook fetch failed: ${err.message}` } },
          502
        );
      }
    }

    const source = inForm.get('source');
    if (!fbPageId || !pageToken || !source || typeof source === 'string') {
      return json(
        { relayError: true, error: { message: 'Missing required fields (fbPageId, source blob, X-FB-Page-Token).' } },
        400
      );
    }

    const outForm = new FormData();
    outForm.append('source', source, source.name || (mediaType === 'video' ? 'video.mp4' : 'image.jpg'));
    outForm.append('access_token', pageToken);

    if (mediaType === 'video') {
      const desc = inForm.get('description');
      if (typeof desc === 'string' && desc) outForm.append('description', desc);
    } else {
      const caption = inForm.get('caption');
      const publishedVal = String(inForm.get('published') || 'true') === 'false' ? 'false' : 'true';
      if (typeof caption === 'string' && caption && publishedVal !== 'false') outForm.append('caption', caption);
      outForm.append('published', publishedVal);
    }

    const endpoint = mediaType === 'video' ? 'videos' : 'photos';
    const targetUrl = `${GRAPH_HOSTS[mediaType]}/${version}/${encodeURIComponent(fbPageId)}/${endpoint}`;

    try {
      const fbRes = await fetch(targetUrl, {
        method: 'POST',
        body: outForm,
      });
      const text = await fbRes.text();
      return new Response(text, {
        status: fbRes.status,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    } catch (err) {
      return json(
        { relayError: true, error: { message: `Relay -> Facebook fetch failed: ${err.message}` } },
        502
      );
    }
  },
};
