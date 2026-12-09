import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import {
  downloadVideoToTemp,
  fetchVideoList,
  runYtDlp,
} from './ytdlp.mjs';

const PORT = Number(process.env.PORT || 7860);
const REPOST_SECRET = String(process.env.REPOST_SECRET || '').trim();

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

async function handleDownload(body, res) {
  const dl = await downloadVideoToTemp({
    url: body.url,
    maxDurationSec: body.maxDurationSec,
  });

  try {
    const titleB64 = Buffer.from(dl.meta.title, 'utf8').toString('base64');
    const descB64 = Buffer.from(dl.meta.description, 'utf8').toString('base64');
    const uploaderB64 = Buffer.from(dl.meta.uploader, 'utf8').toString('base64');

    res.writeHead(200, {
      'content-type': 'video/mp4',
      'content-length': String(dl.size),
      'cache-control': 'no-store',
      'x-video-title-b64': titleB64,
      'x-video-desc-b64': descB64,
      'x-video-uploader-b64': uploaderB64,
      'x-video-duration': String(dl.duration || 0),
      'x-video-views': String(dl.meta.view_count || 0),
    });

    await new Promise((resolve, reject) => {
      const stream = fs.createReadStream(dl.fullPath);
      stream.on('error', reject);
      res.on('error', reject);
      res.on('close', resolve);
      stream.on('end', resolve);
      stream.pipe(res);
    });
  } finally {
    await fsp.rm(dl.tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && reqUrl.pathname === '/') {
      return json(res, 200, {
        ok: true,
        service: 'rm-repost-worker',
        version: '1.1.0',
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
      const data = await fetchVideoList(body);
      return json(res, 200, data);
    }

    if (req.method === 'POST' && reqUrl.pathname === '/download') {
      const body = await readJsonBody(req);
      return await handleDownload(body, res);
    }

    return json(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    if (!res.headersSent) {
      return json(res, Number(err?.statusCode || 400), { ok: false, error: err?.message || 'Worker error' });
    }
    res.destroy();
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`RM Repost Worker listening on port ${PORT}`);
});
