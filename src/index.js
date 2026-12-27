import {
  constantTimeEqual,
  decryptText,
  encryptText,
  sha256Hex,
  signToken,
  verifyToken,
} from './crypto.js';
import { ensureSchema, logEvent, prepareEventStmt } from './db.js';
import {
  buildGoogleOAuthUrl,
  exchangeGoogleCode,
  getDriveConnectionInfo,
  listSharedFolders,
} from './drive.js';
import {
  exchangeUserTokenForLongLived,
  fetchTokenIdentity,
  fetchUserPages,
  testUploadRelay,
  validateRelayUrl,
} from './facebook.js';
import {
  fetchZernioFacebookPages,
  formatZernioPageId,
} from './zernio.js';
import {
  claimGithubRepostJob,
  completeGithubRepostJob,
  detectRepostPlatform,
  dispatchGithubRepostJob,
  executeRepostItem,
  getRepostEngineConfig,
  scopeKeyForLicense,
  syncRepostSource,
  testGithubRunner,
  testRepostEngine,
  validateGithubBranch,
  validateGithubRepo,
  validateRepostSourceUrl,
} from './repost.js';
import {
  postNowForPage,
  previewNextPostForPage,
  pruneExpiredHistory,
  regenerateTodayPlanForPage,
  runCron,
  syncDriveQueueForPage,
} from './scheduler.js';
import { getLocalParts, isValidTimeZone, minutesToHHMM, parseSlotMinutes } from './timezone.js';

const SESSION_COOKIE = 'pp_session';
const GOOGLE_STATE_COOKIE = 'pp_google_state';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

function isHttpsTransport(request, env) {
  const url = new URL(request.url);
  return url.protocol === 'https:' || env?.PREVIEW_MODE === '1';
}

function getSessionCookieOptions(request, env) {
  const url = new URL(request.url);
  if (env?.PREVIEW_MODE === '1') {
    return {
      sameSite: 'None',
      secure: true,
      partitioned: true,
    };
  }
  return {
    sameSite: 'Strict',
    secure: url.protocol === 'https:',
    partitioned: false,
  };
}

function parseCookies(request) {
  const header = request.headers.get('cookie') || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function makeCookieHeader(name, value, { maxAge, path = '/', sameSite = 'Strict', secure = true, partitioned = false }) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, 'HttpOnly', `SameSite=${sameSite}`];
  if (typeof maxAge === 'number') parts.push(`Max-Age=${maxAge}`);
  if (secure) parts.push('Secure');
  if (partitioned && secure) parts.push('Partitioned');
  return parts.join('; ');
}

function withSecurityHeaders(response, { noStore = true } = {}) {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  if (noStore) {
    headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    headers.set('Pragma', 'no-cache');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    ...extraHeaders,
  });
  return withSecurityHeaders(new Response(JSON.stringify(data), { status, headers }));
}

function errorResponse(message, status = 400, extra = {}) {
  return jsonResponse({ error: message, ...extra }, status);
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function licenseScopeSql(col, licenseId) {
  return licenseId != null ? { sql: `${col} = ?`, params: [licenseId] } : { sql: `${col} IS NULL`, params: [] };
}

function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

function generateLicenseKey() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const groups = [];
  for (let g = 0; g < 4; g++) {
    let seg = '';
    for (let i = 0; i < 4; i++) {
      seg += alphabet[bytes[g * 4 + i] % alphabet.length];
    }
    groups.push(seg);
  }
  return `RM-${groups.join('-')}`;
}

async function resolveAuthContext(request, env) {
  if (!env.SESSION_SECRET) return null;
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const payload = await verifyToken(token, env.SESSION_SECRET);
  if (!payload) return null;

  const role = payload.role || (payload.sub === 'admin' ? 'admin' : null);
  if (role === 'admin') {
    return { role: 'admin', licenseId: null, label: 'Super Admin', maxPages: null, license: null };
  }

  if (role === 'license' && payload.licenseId) {
    const lic = await env.DB.prepare(
      `SELECT id, label, max_pages, status, expires_at, global_pause, google_email
       FROM licenses WHERE id = ?`
    )
      .bind(Number(payload.licenseId))
      .first();
    if (!lic || lic.status !== 'active') return null;
    if (lic.expires_at) {
      const expMs = Date.parse(lic.expires_at);
      if (!Number.isNaN(expMs) && expMs <= Date.now()) return null;
    }
    return {
      role: 'license',
      licenseId: lic.id,
      label: lic.label || `License #${lic.id}`,
      maxPages: Number(lic.max_pages || 20),
      license: lic,
    };
  }

  return null;
}

async function handleLogin(request, env) {
  if (!env.SESSION_SECRET) {
    return errorResponse('SESSION_SECRET secret is not configured', 503);
  }

  const ip = getClientIp(request);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const attemptRow = await env.DB.prepare(
    `SELECT failures, locked_until FROM login_attempts WHERE ip = ?`
  )
    .bind(ip)
    .first();

  if (attemptRow?.locked_until) {
    const lockedUntilMs = Date.parse(attemptRow.locked_until);
    if (!Number.isNaN(lockedUntilMs) && lockedUntilMs > nowMs) {
      const retryAfterSeconds = Math.ceil((lockedUntilMs - nowMs) / 1000);
      return errorResponse('Too many failed login attempts. Try again later.', 429, {
        retryAfterSeconds,
      });
    }
  }

  const body = await readJsonBody(request);
  const rawInput =
    typeof body?.password === 'string'
      ? body.password
      : typeof body?.key === 'string'
        ? body.key
        : '';
  const trimmedInput = rawInput.trim();

  let auth = null;
  let licenseRejectReason = null;

  if (env.ADMIN_PASSWORD && rawInput && (await constantTimeEqual(rawInput, env.ADMIN_PASSWORD))) {
    auth = { role: 'admin', licenseId: null, label: 'Super Admin', maxPages: null };
  } else if (trimmedInput) {
    const keyHash = await sha256Hex(trimmedInput);
    const lic = await env.DB.prepare(
      `SELECT id, label, max_pages, status, expires_at FROM licenses WHERE key_hash = ?`
    )
      .bind(keyHash)
      .first();
    if (lic) {
      if (lic.status !== 'active') {
        licenseRejectReason = 'This license key has been disabled.';
      } else if (lic.expires_at && Date.parse(lic.expires_at) <= nowMs) {
        licenseRejectReason = 'This license key has expired.';
      } else {
        auth = {
          role: 'license',
          licenseId: lic.id,
          label: lic.label || `License #${lic.id}`,
          maxPages: Number(lic.max_pages || 20),
        };
      }
    }
  }

  if (licenseRejectReason) {
    await logEvent(env.DB, {
      level: 'warn',
      eventType: 'license_login_rejected',
      message: `${licenseRejectReason} (IP: ${ip})`,
      details: { ip },
    });
    return errorResponse(licenseRejectReason, 403);
  }

  if (!auth) {
    const prevFailures =
      attemptRow?.locked_until && Date.parse(attemptRow.locked_until) <= nowMs
        ? 0
        : Number(attemptRow?.failures || 0);
    const nextFailures = prevFailures + 1;
    const lockedUntil =
      nextFailures >= LOGIN_MAX_FAILURES ? new Date(nowMs + LOGIN_LOCKOUT_MS).toISOString() : null;

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO login_attempts (ip, failures, locked_until, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(ip) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until, updated_at = excluded.updated_at`
      ).bind(ip, nextFailures, lockedUntil, nowIso),
      prepareEventStmt(env.DB, {
        level: 'warn',
        eventType: 'login_failed',
        message: `Failed login attempt (${nextFailures}/${LOGIN_MAX_FAILURES})`,
        details: { ip },
      }),
    ]);

    if (lockedUntil) {
      return errorResponse('Too many failed login attempts. Locked for 15 minutes.', 429, {
        retryAfterSeconds: Math.ceil(LOGIN_LOCKOUT_MS / 1000),
      });
    }
    return errorResponse('Invalid license key', 401);
  }

  const token = await signToken(
    {
      sub: auth.role,
      role: auth.role,
      licenseId: auth.licenseId,
      iat: nowMs,
      exp: nowMs + SESSION_TTL_MS,
    },
    env.SESSION_SECRET
  );

  await env.DB.batch([
    env.DB.prepare(`DELETE FROM login_attempts WHERE ip = ?`).bind(ip),
    prepareEventStmt(env.DB, {
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'login_success',
      message: auth.role === 'admin' ? 'Super Admin signed in' : `License "${auth.label}" signed in`,
      details: { ip, role: auth.role },
    }),
  ]);

  const { sameSite, secure, partitioned } = getSessionCookieOptions(request, env);
  const cookie = makeCookieHeader(SESSION_COOKIE, token, {
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
    path: '/',
    sameSite,
    secure,
    partitioned,
  });

  return jsonResponse(
    {
      ok: true,
      role: auth.role,
      licenseId: auth.licenseId,
      label: auth.label,
      maxPages: auth.maxPages,
    },
    200,
    { 'Set-Cookie': cookie }
  );
}

async function handleLogout(request, env) {
  const { sameSite, secure, partitioned } = getSessionCookieOptions(request, env);
  const cookie = makeCookieHeader(SESSION_COOKIE, '', {
    maxAge: 0,
    path: '/',
    sameSite,
    secure,
    partitioned,
  });
  return jsonResponse({ ok: true }, 200, { 'Set-Cookie': cookie });
}

async function handleDriveOAuthLink(request, env, auth) {
  if (!env.SESSION_SECRET) {
    return errorResponse('SESSION_SECRET secret is not configured', 503);
  }
  const nowMs = Date.now();
  const bridgeToken = await signToken(
    {
      purpose: 'google_drive_bridge',
      role: auth.role,
      licenseId: auth.licenseId ?? null,
      iat: nowMs,
      exp: nowMs + 5 * 60_000,
    },
    env.SESSION_SECRET
  );
  const origin = new URL(request.url).origin;
  return jsonResponse({
    url: `${origin}/auth/google/start?bridge=${encodeURIComponent(bridgeToken)}`,
  });
}

function escapeBasicHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function desktopOAuthResultPage({ ok, message, clearCookieHeader }) {
  const title = ok ? 'Google Drive Connected' : 'Google Drive Connection Issue';
  const badgeColor = ok ? '#10b981' : '#ef4444';
  const badgeText = ok ? 'Connected' : 'Action Needed';
  const bodyNote = ok
    ? 'Your Google Drive account is now linked to RM Automation. You can close this browser tab and return to the RM Automation desktop app.'
    : message || 'Could not complete Google Drive sign-in. Close this tab and try again from the RM Automation desktop app.';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeBasicHtml(title)} — RM Automation</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#090d16;color:#f1f5f9;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px;}
    .card{max-width:440px;width:100%;background:#111827;border:1px solid #222e46;border-radius:16px;padding:28px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,.45);}
    .badge{display:inline-block;padding:5px 12px;border-radius:8px;font-size:12px;font-weight:700;background:rgba(255,255,255,.06);color:${badgeColor};border:1px solid ${badgeColor};margin-bottom:14px;}
    h1{margin:0 0 10px;font-size:20px;font-weight:700;}
    p{margin:0 0 20px;color:#94a3b8;font-size:14px;line-height:1.55;}
    button{background:#3b82f6;color:#fff;border:0;border-radius:10px;padding:10px 18px;font-size:14px;font-weight:600;cursor:pointer;}
    button:hover{background:#2563eb;}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${escapeBasicHtml(badgeText)}</div>
    <h1>${escapeBasicHtml(title)}</h1>
    <p>${escapeBasicHtml(bodyNote)}</p>
    <button type="button" onclick="window.close()">Close This Tab</button>
  </div>
</body>
</html>`;

  return withSecurityHeaders(
    new Response(html, {
      status: ok ? 200 : 400,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        ...(clearCookieHeader ? { 'Set-Cookie': clearCookieHeader } : {}),
      },
    })
  );
}

async function handleGoogleStart(request, env) {
  const url = new URL(request.url);
  let auth = await resolveAuthContext(request, env);
  let isDesktop = url.searchParams.get('desktop') === '1';

  const bridgeParam = url.searchParams.get('bridge');
  if (!auth && bridgeParam && env.SESSION_SECRET) {
    const verifiedBridge = await verifyToken(bridgeParam, env.SESSION_SECRET);
    if (verifiedBridge && verifiedBridge.purpose === 'google_drive_bridge') {
      if (verifiedBridge.role === 'admin') {
        auth = { role: 'admin', licenseId: null, label: 'Super Admin', maxPages: null, license: null };
        isDesktop = true;
      } else if (verifiedBridge.role === 'license' && verifiedBridge.licenseId) {
        const lic = await env.DB.prepare(
          `SELECT id, label, max_pages, status, expires_at FROM licenses WHERE id = ?`
        )
          .bind(Number(verifiedBridge.licenseId))
          .first();
        if (lic && lic.status === 'active' && (!lic.expires_at || Date.parse(lic.expires_at) > Date.now())) {
          auth = {
            role: 'license',
            licenseId: lic.id,
            label: lic.label || `License #${lic.id}`,
            maxPages: Number(lic.max_pages || 20),
            license: lic,
          };
          isDesktop = true;
        }
      }
    }
  }

  if (!auth) {
    return Response.redirect(`${url.origin}/?google_error=unauthorized`, 302);
  }

  const nowMs = Date.now();
  const nonceBytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = Array.from(nonceBytes, (b) => b.toString(16).padStart(2, '0')).join('');

  const state = await signToken(
    {
      nonce,
      role: auth.role,
      licenseId: auth.licenseId,
      desktop: isDesktop ? 1 : 0,
      iat: nowMs,
      exp: nowMs + 10 * 60_000,
    },
    env.SESSION_SECRET
  );

  let authUrl;
  try {
    authUrl = buildGoogleOAuthUrl(env, url.origin, state);
  } catch (err) {
    if (isDesktop) {
      return desktopOAuthResultPage({ ok: false, message: err.message });
    }
    return Response.redirect(
      `${url.origin}/?tab=accounts&google_error=${encodeURIComponent(err.message)}`,
      302
    );
  }

  const stateCookie = makeCookieHeader(GOOGLE_STATE_COOKIE, nonce, {
    maxAge: 600,
    path: '/auth/google',
    sameSite: 'Lax',
    secure: isHttpsTransport(request, env),
  });

  return withSecurityHeaders(
    new Response(null, {
      status: 302,
      headers: {
        Location: authUrl,
        'Set-Cookie': stateCookie,
      },
    })
  );
}

async function handleGoogleCallback(request, env) {
  const url = new URL(request.url);
  const origin = url.origin;
  const secureFlag = isHttpsTransport(request, env);
  const clearStateCookie = makeCookieHeader(GOOGLE_STATE_COOKIE, '', {
    maxAge: 0,
    path: '/auth/google',
    sameSite: 'Lax',
    secure: secureFlag,
  });

  const redirectPreStateErr = (msg) =>
    withSecurityHeaders(
      new Response(null, {
        status: 302,
        headers: {
          Location: `${origin}/?tab=accounts&google_error=${encodeURIComponent(msg)}`,
          'Set-Cookie': clearStateCookie,
        },
      })
    );

  const googleErr = url.searchParams.get('error_description') || url.searchParams.get('error');
  if (googleErr) {
    return redirectPreStateErr(googleErr);
  }

  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const cookies = parseCookies(request);
  const rawStateCookie = cookies[GOOGLE_STATE_COOKIE];

  const verifiedState = state && env.SESSION_SECRET ? await verifyToken(state, env.SESSION_SECRET) : null;
  const isDesktop = verifiedState?.desktop === 1;
  const redirectErr = (msg) => {
    if (isDesktop) {
      return desktopOAuthResultPage({ ok: false, message: msg, clearCookieHeader: clearStateCookie });
    }
    return withSecurityHeaders(
      new Response(null, {
        status: 302,
        headers: {
          Location: `${origin}/?tab=accounts&google_error=${encodeURIComponent(msg)}`,
          'Set-Cookie': clearStateCookie,
        },
      })
    );
  };

  if (!code || !verifiedState || !rawStateCookie || verifiedState.nonce !== rawStateCookie) {
    return redirectErr('Invalid or expired Google OAuth state. Please try connecting again.');
  }

  const targetLicenseId = verifiedState.role === 'license' && verifiedState.licenseId ? Number(verifiedState.licenseId) : null;
  if (verifiedState.role === 'license') {
    if (!targetLicenseId) {
      return redirectErr('Invalid license workspace in OAuth state.');
    }
    const licRow = await env.DB.prepare(`SELECT id, status, expires_at FROM licenses WHERE id = ?`)
      .bind(targetLicenseId)
      .first();
    if (!licRow || licRow.status !== 'active' || (licRow.expires_at && Date.parse(licRow.expires_at) <= Date.now())) {
      return redirectErr('License is inactive or expired.');
    }
  }

  try {
    const exchanged = await exchangeGoogleCode(env, origin, code);
    const nowIso = new Date().toISOString();
    let encryptedRefresh = null;

    if (exchanged.refreshToken) {
      encryptedRefresh = await encryptText(exchanged.refreshToken, env.ENCRYPTION_KEY);
    } else {
      // Ensure we already have a refresh token stored for this workspace
      if (targetLicenseId) {
        const existing = await env.DB.prepare(
          `SELECT google_encrypted_refresh_token FROM licenses WHERE id = ?`
        )
          .bind(targetLicenseId)
          .first();
        if (!existing?.google_encrypted_refresh_token) {
          throw new Error(
            'Google did not return an offline refresh token. Remove app access in Google Security Settings and sign in again.'
          );
        }
      } else {
        const existing = await env.DB.prepare(
          `SELECT value FROM settings WHERE key = 'google_oauth_refresh_token'`
        ).first();
        if (!existing?.value) {
          throw new Error(
            'Google did not return an offline refresh token. Remove app access in Google Security Settings and sign in again.'
          );
        }
      }
    }

    const encryptedAccess = await encryptText(exchanged.accessToken, env.ENCRYPTION_KEY);
    const accessExpiresAt = Date.now() + Math.max(300_000, (Number(exchanged.expiresIn || 3600) - 600) * 1000);
    const cacheKey = `google_oauth:${targetLicenseId ? String(targetLicenseId) : 'admin'}`;

    const stmts = [
      env.DB.prepare(
        `INSERT INTO cached_tokens (cache_key, token, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at`
      ).bind(cacheKey, encryptedAccess, accessExpiresAt),
      prepareEventStmt(env.DB, {
        licenseId: targetLicenseId,
        level: 'info',
        eventType: 'google_drive_connected',
        message: `Connected Google Drive (${exchanged.email})`,
        details: { email: exchanged.email },
      }),
    ];

    if (targetLicenseId) {
      stmts.unshift(
        env.DB.prepare(
          `UPDATE licenses
           SET google_email = ?,
               google_encrypted_refresh_token = COALESCE(?, google_encrypted_refresh_token),
               google_connected_at = ?,
               updated_at = ?
           WHERE id = ?`
        ).bind(exchanged.email, encryptedRefresh, nowIso, nowIso, targetLicenseId)
      );
    } else {
      stmts.unshift(
        env.DB.prepare(
          `INSERT INTO settings (key, value) VALUES ('google_oauth_email', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        ).bind(exchanged.email),
        env.DB.prepare(
          `INSERT INTO settings (key, value) VALUES ('google_oauth_connected_at', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        ).bind(nowIso)
      );
      if (encryptedRefresh) {
        stmts.unshift(
          env.DB.prepare(
            `INSERT INTO settings (key, value) VALUES ('google_oauth_refresh_token', ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`
          ).bind(encryptedRefresh)
        );
      }
    }

    await env.DB.batch(stmts);

    if (isDesktop) {
      return desktopOAuthResultPage({ ok: true, clearCookieHeader: clearStateCookie });
    }

    return withSecurityHeaders(
      new Response(null, {
        status: 302,
        headers: {
          Location: `${origin}/?tab=accounts&google_connected=1`,
          'Set-Cookie': clearStateCookie,
        },
      })
    );
  } catch (err) {
    await logEvent(env.DB, {
      licenseId: targetLicenseId,
      level: 'error',
      eventType: 'google_drive_failed',
      message: `Google Drive OAuth callback failed: ${err.message}`,
    });
    return redirectErr(err.message);
  }
}

async function handleDashboard(env, auth) {
  const nowMs = Date.now();
  const sparkDates = [];
  for (let i = 6; i >= 0; i--) {
    sparkDates.push(new Date(nowMs - i * 24 * 3600_000).toISOString().slice(0, 10));
  }
  const lookbackDate = sparkDates[0];

  const pageScope = licenseScopeSql('p.license_id', auth.licenseId);
  const accScope = licenseScopeSql('license_id', auth.licenseId);
  const srvScope = licenseScopeSql('us.license_id', auth.licenseId);
  const srvPgScope = licenseScopeSql('pg.license_id', auth.licenseId);
  const rsScope = licenseScopeSql('rs.license_id', auth.licenseId);
  const rqScope = licenseScopeSql('rq.license_id', auth.licenseId);
  const cutoff48hIso = new Date(nowMs - 48 * 3600_000).toISOString();

  const [settingsRes, pagesRes, planRes, blockedRes, accountsRes, serversRes, repostSourcesRes, repostRecentQueueRes] = await env.DB.batch([
    env.DB.prepare(`SELECT value FROM settings WHERE key = 'global_pause'`),
    env.DB.prepare(
      `SELECT
         p.id, p.account_id, p.fb_page_id, p.name, p.picture_url,
         p.captions_folder_id, p.captions_folder_name,
         p.media_folder_id, p.media_folder_name,
         p.timezone, p.slots, p.jitter_minutes, p.daily_cap,
         p.min_gap_minutes, p.ramp_up_enabled, p.ramp_start, p.ramp_step_days,
         p.last_drive_sync_at, p.last_drive_sync_error,
         p.upload_server_id,
         COALESCE(us.name, '') AS upload_server_name,
         COALESCE(us.relay_url, p.upload_relay_url, '') AS upload_relay_url,
         COALESCE(p.upload_relay_url, '') AS custom_relay_url,
         CASE WHEN COALESCE(p.encrypted_relay_secret, '') != '' THEN 1 ELSE 0 END AS has_upload_relay_secret,
         p.status, p.last_error, p.created_at, p.updated_at,
         a.name AS account_name, a.status AS account_status, a.token_kind AS account_token_kind
       FROM pages p
       JOIN accounts a ON a.id = p.account_id
       LEFT JOIN upload_servers us
         ON us.id = p.upload_server_id
        AND ((us.license_id IS NULL AND p.license_id IS NULL) OR us.license_id = p.license_id)
       WHERE ${pageScope.sql}
       ORDER BY p.name ASC`
    ).bind(...pageScope.params),
    env.DB.prepare(
      `SELECT pl.id, pl.page_id, pl.local_date, pl.slot_time, pl.planned_local, pl.planned_utc,
              pl.status, pl.attempts, pl.next_attempt_utc, pl.fb_post_id, pl.file_id, pl.file_name, pl.caption_number,
              substr(pl.caption_text, 1, 140) AS caption_preview,
              pl.error, pl.finished_at, pl.cleanup_pending
       FROM plan pl
       JOIN pages p ON p.id = pl.page_id
       WHERE ${pageScope.sql} AND pl.local_date >= ?
       ORDER BY pl.planned_utc ASC`
    ).bind(...pageScope.params, lookbackDate),
    env.DB.prepare(
      `SELECT bf.page_id, COUNT(*) AS cnt
       FROM blocked_files bf
       JOIN pages p ON p.id = bf.page_id
       WHERE ${pageScope.sql}
       GROUP BY bf.page_id`
    ).bind(...pageScope.params),
    env.DB.prepare(
      `SELECT id, name, status, last_error, token_kind FROM accounts WHERE ${accScope.sql}`
    ).bind(...accScope.params),
    env.DB.prepare(
      `SELECT us.id, us.name, us.relay_url,
              CASE WHEN COALESCE(us.encrypted_relay_secret, '') != '' THEN 1 ELSE 0 END AS has_secret,
              COALESCE(us.is_default, 0) AS is_default,
              us.created_at, us.updated_at,
              (SELECT COUNT(*) FROM pages pg WHERE pg.upload_server_id = us.id AND ${srvPgScope.sql}) AS page_count
       FROM upload_servers us
       WHERE ${srvScope.sql}
       ORDER BY us.is_default DESC, us.name ASC, us.id DESC`
    ).bind(...srvPgScope.params, ...srvScope.params),
    env.DB.prepare(
      `SELECT rs.id, rs.page_id, rs.name, rs.platform, rs.source_url, rs.status, rs.instant_mode,
              rs.slots, rs.timezone, rs.daily_cap, rs.last_error, rs.last_posted_at,
              (SELECT COUNT(*) FROM repost_queue rq WHERE rq.source_id = rs.id AND rq.status = 'queued') AS queued_count
       FROM repost_sources rs
       WHERE ${rsScope.sql}
       ORDER BY rs.id DESC`
    ).bind(...rsScope.params),
    env.DB.prepare(
      `SELECT rq.source_id, rq.page_id, rq.status, rq.posted_at, rq.claimed_at, rq.next_attempt_utc, rq.created_at
       FROM repost_queue rq
       WHERE ${rqScope.sql}
         AND (
           (rq.status = 'posted' AND rq.posted_at >= ?)
           OR rq.status = 'posting'
           OR (rq.status = 'failed' AND (rq.created_at >= ? OR rq.claimed_at >= ? OR rq.next_attempt_utc >= ?))
         )`
    ).bind(...rqScope.params, cutoff48hIso, cutoff48hIso, cutoff48hIso, cutoff48hIso),
  ]);

  const ownerGlobalPause = settingsRes.results?.[0]?.value === '1';
  const licenseGlobalPause = auth.license ? Number(auth.license.global_pause) === 1 : false;
  const globalPause = auth.role === 'license' ? licenseGlobalPause : ownerGlobalPause;

  const blockedMap = new Map();
  for (const row of blockedRes.results || []) {
    blockedMap.set(row.page_id, Number(row.cnt));
  }

  const dailyPosted = new Map(sparkDates.map((d) => [d, 0]));
  const dailyFailed = new Map(sparkDates.map((d) => [d, 0]));
  const dailyPlanned = new Map(sparkDates.map((d) => [d, 0]));

  const plansByPageDate = new Map();
  for (const r of planRes.results || []) {
    const key = `${r.page_id}:${r.local_date}`;
    if (!plansByPageDate.has(key)) plansByPageDate.set(key, []);
    plansByPageDate.get(key).push(r);
    if (dailyPlanned.has(r.local_date)) {
      dailyPlanned.set(r.local_date, dailyPlanned.get(r.local_date) + 1);
      if (r.status === 'posted') dailyPosted.set(r.local_date, dailyPosted.get(r.local_date) + 1);
      if (r.status === 'failed') dailyFailed.set(r.local_date, dailyFailed.get(r.local_date) + 1);
    }
  }

  const pageTzById = new Map((pagesRes.results || []).map((p) => [Number(p.id), p.timezone || 'America/New_York']));
  const repostStatsBySource = new Map();
  for (const rs of repostSourcesRes.results || []) {
    const tz = rs.timezone || pageTzById.get(Number(rs.page_id)) || 'America/New_York';
    const localParts = getLocalParts(nowMs, tz);
    repostStatsBySource.set(Number(rs.id), {
      tz,
      localDate: localParts.localDate,
      localTime: localParts.localTime,
      postedToday: 0,
      postingCount: 0,
      failedToday: 0,
    });
  }
  for (const rq of repostRecentQueueRes.results || []) {
    const st = repostStatsBySource.get(Number(rq.source_id));
    if (!st) continue;
    if (rq.status === 'posting') {
      st.postingCount++;
    } else if (rq.status === 'posted' && rq.posted_at) {
      const ms = Date.parse(rq.posted_at);
      if (!Number.isNaN(ms)) {
        const dStr = getLocalParts(ms, st.tz).localDate;
        if (dStr === st.localDate) st.postedToday++;
        if (dailyPosted.has(dStr)) {
          dailyPosted.set(dStr, dailyPosted.get(dStr) + 1);
          dailyPlanned.set(dStr, dailyPlanned.get(dStr) + 1);
        }
      }
    } else if (rq.status === 'failed') {
      const refIso = rq.claimed_at || rq.created_at || rq.next_attempt_utc;
      const ms = refIso ? Date.parse(refIso) : NaN;
      if (!Number.isNaN(ms)) {
        const dStr = getLocalParts(ms, st.tz).localDate;
        if (dStr === st.localDate) st.failedToday++;
        if (dailyFailed.has(dStr)) dailyFailed.set(dStr, dailyFailed.get(dStr) + 1);
      }
    }
  }

  const repostByPage = new Map();
  for (const rs of repostSourcesRes.results || []) {
    const pid = Number(rs.page_id);
    if (!repostByPage.has(pid)) repostByPage.set(pid, []);
    const st = repostStatsBySource.get(Number(rs.id));
    let rsSlots = [];
    try {
      rsSlots = JSON.parse(rs.slots || '[]');
    } catch {
      rsSlots = [];
    }
    const sortedSlots = Array.isArray(rsSlots) ? [...rsSlots].sort() : [];
    const cap = Math.max(1, Number(rs.daily_cap || sortedSlots.length || 3));
    const queuedCount = Number(rs.queued_count || 0);
    const postedToday = st?.postedToday || 0;
    const postingCount = st?.postingCount || 0;
    const failedToday = st?.failedToday || 0;
    const pendingToday =
      rs.status === 'active'
        ? Math.max(0, Math.min(queuedCount, cap - postedToday)) + postingCount
        : postingCount;

    let nextSlotLocal = null;
    if (rs.status === 'active' && queuedCount > 0 && postedToday < cap && sortedSlots.length > 0 && st) {
      const nowHHMM = st.localTime.slice(0, 5);
      const upcoming = sortedSlots.find((s) => s > nowHHMM);
      if (upcoming) nextSlotLocal = `${st.localDate}T${upcoming}:00`;
    }

    repostByPage.get(pid).push({
      id: Number(rs.id),
      name: rs.name,
      platform: rs.platform,
      source_url: rs.source_url,
      status: rs.status,
      instant_mode: Number(rs.instant_mode || 0),
      slots: sortedSlots,
      daily_cap: cap,
      queued_count: queuedCount,
      posted_today: postedToday,
      pending_today: pendingToday,
      failed_today: failedToday,
      next_slot_local: nextSlotLocal,
      last_error: rs.last_error || null,
    });
  }

  const isAdmin = auth.role === 'admin';
  const pages = (pagesRes.results || []).map((p) => {
    const localParts = getLocalParts(nowMs, p.timezone);
    const todaySlots = plansByPageDate.get(`${p.id}:${localParts.localDate}`) || [];
    const nextPending = todaySlots.find((s) => s.status === 'pending' || s.status === 'posting') || null;
    let parsedSlots = [];
    try {
      parsedSlots = JSON.parse(p.slots || '[]');
    } catch {
      parsedSlots = [];
    }
    const pageReposts = repostByPage.get(Number(p.id)) || [];
    const repostPostedToday = pageReposts.reduce((s, r) => s + r.posted_today, 0);
    const repostPendingToday = pageReposts.reduce((s, r) => s + r.pending_today, 0);
    const repostFailedToday = pageReposts.reduce((s, r) => s + r.failed_today, 0);
    const repostNextLocal =
      pageReposts
        .map((r) => r.next_slot_local)
        .filter(Boolean)
        .sort()[0] || null;

    return {
      ...p,
      slots: parsedSlots,
      ramp_up_enabled: Boolean(p.ramp_up_enabled),
      upload_server_id: isAdmin && p.upload_server_id ? Number(p.upload_server_id) : null,
      upload_server_name: isAdmin ? p.upload_server_name || '' : '',
      upload_relay_url: isAdmin ? p.upload_relay_url || '' : '',
      custom_relay_url: isAdmin ? p.custom_relay_url || '' : '',
      has_upload_relay_secret: isAdmin ? Boolean(p.has_upload_relay_secret) : false,
      local_date: localParts.localDate,
      local_time: localParts.localTime,
      today_slots: todaySlots,
      repost_sources: pageReposts,
      repost_posted_today: repostPostedToday,
      repost_pending_today: repostPendingToday,
      repost_failed_today: repostFailedToday,
      repost_next_local: repostNextLocal,
      next_planned: nextPending
        ? {
            planned_local: nextPending.planned_local,
            planned_utc: nextPending.planned_utc,
            status: nextPending.status,
            attempts: nextPending.attempts,
            next_attempt_utc: nextPending.next_attempt_utc,
          }
        : null,
      blocked_count: blockedMap.get(p.id) || 0,
    };
  });

  const needsAttentionPages = pages.filter(
    (p) =>
      p.status === 'needs_attention' ||
      p.account_status === 'needs_attention' ||
      (p.repost_sources || []).some((r) => r.status === 'needs_attention')
  );

  const uploadServers = isAdmin
    ? (serversRes.results || []).map((s) => ({
        id: Number(s.id),
        name: s.name,
        relay_url: s.relay_url,
        has_secret: Boolean(s.has_secret),
        is_default: Boolean(s.is_default),
        page_count: Number(s.page_count || 0),
        created_at: s.created_at,
        updated_at: s.updated_at,
      }))
    : [];

  return jsonResponse({
    globalPause,
    ownerGlobalPause: auth.role === 'license' ? ownerGlobalPause : false,
    nowUtc: new Date(nowMs).toISOString(),
    pages,
    needsAttentionCount: needsAttentionPages.length,
    accounts: accountsRes.results || [],
    uploadServers,
    sparklines: {
      dates: sparkDates,
      posted: sparkDates.map((d) => dailyPosted.get(d) || 0),
      failed: sparkDates.map((d) => dailyFailed.get(d) || 0),
      planned: sparkDates.map((d) => dailyPlanned.get(d) || 0),
    },
  });
}

async function handleListAccounts(env, auth) {
  const scope = licenseScopeSql('a.license_id', auth.licenseId);
  const res = await env.DB.prepare(
    `SELECT a.id, a.fb_user_id, a.name, a.token_kind, a.token_expires_at, a.status, a.last_error,
            a.created_at, a.updated_at, COUNT(p.id) AS page_count
     FROM accounts a
     LEFT JOIN pages p ON p.account_id = a.id
     WHERE ${scope.sql}
     GROUP BY a.id
     ORDER BY a.created_at DESC`
  )
    .bind(...scope.params)
    .all();

  return jsonResponse({ accounts: res.results || [] });
}

async function handleManualAccount(request, env, auth) {
  const body = await readJsonBody(request);
  const rawToken = typeof body?.token === 'string' ? body.token.trim() : '';
  const rawLabel = typeof body?.label === 'string' ? body.label.trim().slice(0, 80) : '';
  const mode = body?.mode === 'page' ? 'page' : body?.mode === 'zernio' ? 'zernio' : 'user';
  if (!rawToken) {
    return errorResponse(mode === 'zernio' ? 'Zernio API key is required' : 'Access token is required', 400);
  }

  if (mode === 'zernio') {
    let fbPages;
    try {
      fbPages = await fetchZernioFacebookPages(rawToken);
    } catch (err) {
      return errorResponse(`Zernio API key verification failed: ${err.message}`, 400);
    }

    const keyHash = await sha256Hex(rawToken);
    const syntheticAccId = `lic${auth.licenseId || 0}:zernio:${keyHash.slice(0, 16)}`;
    const existingAcc = await env.DB.prepare(`SELECT id, license_id FROM accounts WHERE fb_user_id = ?`)
      .bind(syntheticAccId)
      .first();
    if (existingAcc && (existingAcc.license_id ?? null) !== (auth.licenseId ?? null)) {
      return errorResponse('This Zernio API key is already connected under another license.', 409);
    }

    const displayName =
      rawLabel ||
      (fbPages.length === 1
        ? `Zernio · ${fbPages[0].name}`
        : `Zernio API (${keyHash.slice(0, 6)})`);
    const nowIso = new Date().toISOString();
    const encrypted = await encryptText(rawToken, env.ENCRYPTION_KEY);

    await env.DB.prepare(
      `INSERT INTO accounts (fb_user_id, license_id, token_kind, name, encrypted_token, token_expires_at, status, last_error, created_at, updated_at)
       VALUES (?, ?, 'zernio', ?, ?, NULL, 'active', NULL, ?, ?)
       ON CONFLICT(fb_user_id) DO UPDATE SET
         name = excluded.name,
         token_kind = 'zernio',
         encrypted_token = excluded.encrypted_token,
         status = 'active',
         last_error = NULL,
         updated_at = excluded.updated_at`
    )
      .bind(syntheticAccId, auth.licenseId, displayName, encrypted, nowIso, nowIso)
      .run();

    const account = await env.DB.prepare(
      `SELECT id, fb_user_id, name, token_kind, token_expires_at, status, last_error, created_at, updated_at
       FROM accounts WHERE fb_user_id = ?`
    )
      .bind(syntheticAccId)
      .first();

    await logEvent(env.DB, {
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'zernio_account_connected',
      message: `Connected Zernio workspace "${displayName}" (${fbPages.length} Facebook Page(s) found)`,
      details: { accountId: account?.id, pageCount: fbPages.length },
    });

    return jsonResponse({ mode: 'zernio', account, pageCount: fbPages.length });
  }

  let finalToken = rawToken;
  let expiresIn = null;

  if (mode === 'user' && env.META_APP_ID && env.META_APP_SECRET) {
    try {
      const exchanged = await exchangeUserTokenForLongLived(env, rawToken);
      finalToken = exchanged.accessToken;
      expiresIn = exchanged.expiresIn;
    } catch {
      // Keep pasted token directly if already long-lived or exchange is not applicable
    }
  }

  let identity;
  try {
    identity = await fetchTokenIdentity(env, finalToken, mode);
  } catch (err) {
    return errorResponse(`Facebook token verification failed: ${err.message}`, 400);
  }

  const nowIso = new Date().toISOString();
  const encrypted = await encryptText(finalToken, env.ENCRYPTION_KEY);

  if (mode === 'page') {
    const existingPage = await env.DB.prepare(`SELECT id, license_id FROM pages WHERE fb_page_id = ?`)
      .bind(identity.id)
      .first();

    if (existingPage && (existingPage.license_id ?? null) !== (auth.licenseId ?? null)) {
      return errorResponse('This Facebook Page is already connected under another license.', 409);
    }

    if (!existingPage && auth.role === 'license') {
      const cntRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM pages WHERE license_id = ?`)
        .bind(auth.licenseId)
        .first();
      if (Number(cntRow?.cnt || 0) >= auth.maxPages) {
        return errorResponse(
          `License page limit reached (${auth.maxPages}). Ask the administrator to increase your limit.`,
          403
        );
      }
    }

    const syntheticAccId = `lic${auth.licenseId || 0}:page:${identity.id}`;
    await env.DB.prepare(
      `INSERT INTO accounts (fb_user_id, license_id, token_kind, name, encrypted_token, token_expires_at, status, last_error, created_at, updated_at)
       VALUES (?, ?, 'page_direct', ?, ?, NULL, 'active', NULL, ?, ?)
       ON CONFLICT(fb_user_id) DO UPDATE SET
         name = excluded.name,
         token_kind = 'page_direct',
         encrypted_token = excluded.encrypted_token,
         status = 'active',
         last_error = NULL,
         updated_at = excluded.updated_at`
    )
      .bind(syntheticAccId, auth.licenseId, identity.name, encrypted, nowIso, nowIso)
      .run();

    const account = await env.DB.prepare(
      `SELECT id, fb_user_id, name, token_kind, token_expires_at, status, last_error, created_at, updated_at
       FROM accounts WHERE fb_user_id = ?`
    )
      .bind(syntheticAccId)
      .first();

    await env.DB.prepare(
      `INSERT INTO pages (account_id, license_id, fb_page_id, name, picture_url, encrypted_page_token, status, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)
       ON CONFLICT(fb_page_id) DO UPDATE SET
         account_id = excluded.account_id,
         name = excluded.name,
         picture_url = COALESCE(NULLIF(excluded.picture_url, ''), pages.picture_url),
         encrypted_page_token = excluded.encrypted_page_token,
         status = CASE WHEN pages.status = 'needs_attention' THEN 'active' ELSE pages.status END,
         last_error = NULL,
         updated_at = excluded.updated_at`
    )
      .bind(account.id, auth.licenseId, identity.id, identity.name, identity.pictureUrl || '', encrypted, nowIso, nowIso)
      .run();

    const page = await env.DB.prepare(
      `SELECT id, account_id, fb_page_id, name, picture_url, status FROM pages WHERE fb_page_id = ?`
    )
      .bind(identity.id)
      .first();

    await logEvent(env.DB, {
      pageId: page?.id || null,
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'fb_page_token_connected',
      message: `Connected single Page "${identity.name}" (${identity.id}) via Page token`,
      details: { accountId: account?.id, fbPageId: identity.id },
    });

    return jsonResponse({ mode: 'page', account, page });
  }

  // Mode 1: Account / User Token (fetches all Pages via /me/accounts)
  try {
    await fetchUserPages(env, finalToken);
  } catch (err) {
    return errorResponse(err.message, 400);
  }

  const existingAcc = await env.DB.prepare(`SELECT id, license_id FROM accounts WHERE fb_user_id = ?`)
    .bind(identity.id)
    .first();
  if (existingAcc && (existingAcc.license_id ?? null) !== (auth.licenseId ?? null)) {
    return errorResponse('This Facebook account is already connected under another license.', 409);
  }

  const expiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;

  await env.DB.prepare(
    `INSERT INTO accounts (fb_user_id, license_id, token_kind, name, encrypted_token, token_expires_at, status, last_error, created_at, updated_at)
     VALUES (?, ?, 'user', ?, ?, ?, 'active', NULL, ?, ?)
     ON CONFLICT(fb_user_id) DO UPDATE SET
       name = excluded.name,
       token_kind = 'user',
       encrypted_token = excluded.encrypted_token,
       token_expires_at = COALESCE(excluded.token_expires_at, accounts.token_expires_at),
       status = 'active',
       last_error = NULL,
       updated_at = excluded.updated_at`
  )
    .bind(identity.id, auth.licenseId, identity.name, encrypted, expiresAt, nowIso, nowIso)
    .run();

  const account = await env.DB.prepare(
    `SELECT id, fb_user_id, name, token_kind, token_expires_at, status, last_error, created_at, updated_at
     FROM accounts WHERE fb_user_id = ?`
  )
    .bind(identity.id)
    .first();

  await logEvent(env.DB, {
    licenseId: auth.licenseId,
    level: 'info',
    eventType: 'fb_account_manual',
    message: `Connected Facebook account "${identity.name}" (${identity.id}) via User token`,
    details: { accountId: account?.id },
  });

  return jsonResponse({ mode: 'user', account });
}

async function handleCheckAccount(env, auth, accountId) {
  const row = await env.DB.prepare(`SELECT * FROM accounts WHERE id = ?`).bind(accountId).first();
  if (!row || (row.license_id ?? null) !== (auth.licenseId ?? null)) {
    return errorResponse('Account not found', 404);
  }

  const nowIso = new Date().toISOString();
  try {
    const token = await decryptText(row.encrypted_token, env.ENCRYPTION_KEY);
    if (row.token_kind === 'zernio') {
      const zPages = await fetchZernioFacebookPages(token);
      const stmts = [
        env.DB.prepare(
          `UPDATE accounts SET status = 'active', last_error = NULL, updated_at = ? WHERE id = ?`
        ).bind(nowIso, accountId),
      ];
      for (const p of zPages) {
        stmts.push(
          env.DB.prepare(
            `UPDATE pages SET status = CASE WHEN status = 'needs_attention' THEN 'active' ELSE status END,
                              name = ?,
                              picture_url = COALESCE(NULLIF(?, ''), picture_url),
                              last_error = NULL, updated_at = ?
             WHERE account_id = ? AND fb_page_id = ?`
          ).bind(p.name, p.picture_url || '', nowIso, accountId, formatZernioPageId(p.id))
        );
      }
      await env.DB.batch(stmts);
      return jsonResponse({ ok: true, status: 'active', name: row.name, pageCount: zPages.length });
    }
    const kind = row.token_kind === 'page_direct' ? 'page' : 'user';
    const identity = await fetchTokenIdentity(env, token, kind);

    const stmts = [
      env.DB.prepare(
        `UPDATE accounts SET name = ?, status = 'active', last_error = NULL, updated_at = ? WHERE id = ?`
      ).bind(identity.name, nowIso, accountId),
    ];
    if (kind === 'page') {
      stmts.push(
        env.DB.prepare(
          `UPDATE pages SET status = CASE WHEN status = 'needs_attention' THEN 'active' ELSE status END,
                           name = ?,
                           picture_url = COALESCE(NULLIF(?, ''), picture_url),
                           last_error = NULL, updated_at = ?
           WHERE account_id = ?`
        ).bind(identity.name, identity.pictureUrl || '', nowIso, accountId)
      );
    } else {
      try {
        const fbPages = await fetchUserPages(env, token);
        for (const p of fbPages) {
          if (p.picture_url) {
            stmts.push(
              env.DB.prepare(
                `UPDATE pages SET picture_url = ?, name = ?, updated_at = ? WHERE account_id = ? AND fb_page_id = ?`
              ).bind(p.picture_url, p.name, nowIso, accountId, p.id)
            );
          }
        }
      } catch {
        // Non-fatal if /me/accounts refresh fails
      }
    }
    await env.DB.batch(stmts);
    return jsonResponse({ ok: true, status: 'active', name: identity.name });
  } catch (err) {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE accounts SET status = 'needs_attention', last_error = ?, updated_at = ? WHERE id = ?`
      ).bind(err.message, nowIso, accountId),
      prepareEventStmt(env.DB, {
        licenseId: auth.licenseId,
        level: 'error',
        eventType: 'account_token_check_failed',
        message: `Account ${row.name} token health check failed: ${err.message}`,
      }),
    ]);
    return jsonResponse({ ok: false, status: 'needs_attention', error: err.message });
  }
}

async function handleAccountFbPages(env, auth, accountId) {
  const row = await env.DB.prepare(`SELECT * FROM accounts WHERE id = ?`).bind(accountId).first();
  if (!row || (row.license_id ?? null) !== (auth.licenseId ?? null)) {
    return errorResponse('Account not found', 404);
  }

  try {
    const token = await decryptText(row.encrypted_token, env.ENCRYPTION_KEY);
    if (row.token_kind === 'page_direct') {
      const pageInfo = await fetchTokenIdentity(env, token, 'page');
      const existingPage = await env.DB.prepare(`SELECT id FROM pages WHERE fb_page_id = ? AND account_id = ?`)
        .bind(pageInfo.id, accountId)
        .first();
      return jsonResponse({
        pages: [
          {
            fb_page_id: pageInfo.id,
            name: pageInfo.name,
            picture_url: pageInfo.pictureUrl || '',
            tasks: [],
            alreadyAdded: Boolean(existingPage),
            existingPageId: existingPage?.id || null,
          },
        ],
      });
    }

    if (row.token_kind === 'zernio') {
      const zPages = await fetchZernioFacebookPages(token);
      const scope = licenseScopeSql('license_id', auth.licenseId);
      const existingRes = await env.DB.prepare(`SELECT id, fb_page_id FROM pages WHERE ${scope.sql}`)
        .bind(...scope.params)
        .all();
      const existingMap = new Map();
      for (const p of existingRes.results || []) {
        existingMap.set(p.fb_page_id, p.id);
      }
      return jsonResponse({
        pages: zPages.map((p) => {
          const prefixedId = formatZernioPageId(p.id);
          return {
            fb_page_id: prefixedId,
            name: p.name,
            picture_url: p.picture_url || '',
            tasks: [],
            alreadyAdded: existingMap.has(prefixedId),
            existingPageId: existingMap.get(prefixedId) || null,
          };
        }),
      });
    }

    const fbPages = await fetchUserPages(env, token);
    const scope = licenseScopeSql('license_id', auth.licenseId);
    const existingRes = await env.DB.prepare(`SELECT id, fb_page_id FROM pages WHERE ${scope.sql}`)
      .bind(...scope.params)
      .all();
    const existingMap = new Map();
    for (const p of existingRes.results || []) {
      existingMap.set(p.fb_page_id, p.id);
    }

    return jsonResponse({
      pages: fbPages.map((p) => ({
        fb_page_id: p.id,
        name: p.name,
        picture_url: p.picture_url || '',
        tasks: p.tasks,
        alreadyAdded: existingMap.has(p.id),
        existingPageId: existingMap.get(p.id) || null,
      })),
    });
  } catch (err) {
    return errorResponse(`Could not list Facebook Pages: ${err.message}`, 400);
  }
}

async function handleAddAccountPages(request, env, auth, accountId) {
  const account = await env.DB.prepare(`SELECT * FROM accounts WHERE id = ?`).bind(accountId).first();
  if (!account || (account.license_id ?? null) !== (auth.licenseId ?? null)) {
    return errorResponse('Account not found', 404);
  }

  const body = await readJsonBody(request);
  const selectedIds = Array.isArray(body?.fbPageIds) ? body.fbPageIds.map(String) : [];
  if (selectedIds.length === 0) {
    return errorResponse('Select at least one Page', 400);
  }

  const selectedSet = new Set(selectedIds);
  const userToken = await decryptText(account.encrypted_token, env.ENCRYPTION_KEY);

  let matched = [];
  if (account.token_kind === 'zernio') {
    const zPages = await fetchZernioFacebookPages(userToken);
    matched = zPages
      .map((p) => ({
        id: formatZernioPageId(p.id),
        name: p.name,
        picture_url: p.picture_url || '',
        access_token: userToken,
      }))
      .filter((p) => selectedSet.has(p.id));
  } else if (account.token_kind === 'page_direct') {
    const pageInfo = await fetchTokenIdentity(env, userToken, 'page');
    if (selectedSet.has(pageInfo.id)) {
      matched = [{ id: pageInfo.id, name: pageInfo.name, picture_url: pageInfo.pictureUrl || '', access_token: userToken }];
    }
  } else {
    const fbPages = await fetchUserPages(env, userToken);
    matched = fbPages.filter((p) => selectedSet.has(p.id));
  }

  if (matched.length === 0) {
    return errorResponse('None of the selected Pages were returned by Facebook', 400);
  }

  // Check ownership conflicts across licenses & count new pages against maxPages
  let newAdditions = 0;
  for (const p of matched) {
    const existing = await env.DB.prepare(`SELECT id, license_id FROM pages WHERE fb_page_id = ?`)
      .bind(p.id)
      .first();
    if (existing) {
      if ((existing.license_id ?? null) !== (auth.licenseId ?? null)) {
        return errorResponse(`Page "${p.name}" is already connected under another license.`, 409);
      }
    } else {
      newAdditions++;
    }
  }

  if (auth.role === 'license' && newAdditions > 0) {
    const cntRow = await env.DB.prepare(`SELECT COUNT(*) AS cnt FROM pages WHERE license_id = ?`)
      .bind(auth.licenseId)
      .first();
    const currentCount = Number(cntRow?.cnt || 0);
    if (currentCount + newAdditions > auth.maxPages) {
      return errorResponse(
        `License limit allows max ${auth.maxPages} Page(s) (currently ${currentCount}).`,
        403
      );
    }
  }

  const nowIso = new Date().toISOString();
  const stmts = [];
  for (const p of matched) {
    const encryptedPageToken = await encryptText(p.access_token, env.ENCRYPTION_KEY);
    stmts.push(
      env.DB.prepare(
        `INSERT INTO pages (account_id, license_id, fb_page_id, name, picture_url, encrypted_page_token, status, last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?)
         ON CONFLICT(fb_page_id) DO UPDATE SET
           account_id = excluded.account_id,
           name = excluded.name,
           picture_url = COALESCE(NULLIF(excluded.picture_url, ''), pages.picture_url),
           encrypted_page_token = excluded.encrypted_page_token,
           status = CASE WHEN pages.status = 'needs_attention' THEN 'active' ELSE pages.status END,
           last_error = NULL,
           updated_at = excluded.updated_at`
      ).bind(account.id, auth.licenseId, p.id, p.name, p.picture_url || '', encryptedPageToken, nowIso, nowIso)
    );
  }
  stmts.push(
    prepareEventStmt(env.DB, {
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'pages_added',
      message: `Added/updated ${matched.length} Page(s) from account ${account.name}`,
      details: { accountId: account.id, fbPageIds: matched.map((m) => m.id) },
    })
  );

  await env.DB.batch(stmts);
  return jsonResponse({ ok: true, addedCount: matched.length });
}

async function handleDeleteAccount(env, auth, accountId) {
  const row = await env.DB.prepare(`SELECT id, name, license_id FROM accounts WHERE id = ?`)
    .bind(accountId)
    .first();
  if (!row || (row.license_id ?? null) !== (auth.licenseId ?? null)) {
    return errorResponse('Account not found', 404);
  }

  await env.DB.batch([
    env.DB.prepare(`DELETE FROM accounts WHERE id = ?`).bind(accountId),
    prepareEventStmt(env.DB, {
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'account_deleted',
      message: `Deleted Facebook account ${row.name}`,
    }),
  ]);
  return jsonResponse({ ok: true });
}

async function handleDriveInfo(env, auth) {
  const info = await getDriveConnectionInfo(env, auth.licenseId);
  return jsonResponse(info);
}

async function handleDriveFolders(env, auth) {
  try {
    const folders = await listSharedFolders(env, auth.licenseId);
    return jsonResponse({ folders });
  } catch (err) {
    return errorResponse(err.message, 400);
  }
}

async function handleDriveDisconnect(env, auth) {
  const nowIso = new Date().toISOString();
  const cacheKey = `google_oauth:${auth.licenseId ? String(auth.licenseId) : 'admin'}`;
  const stmts = [
    env.DB.prepare(`DELETE FROM cached_tokens WHERE cache_key = ?`).bind(cacheKey),
    prepareEventStmt(env.DB, {
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'google_drive_disconnected',
      message: 'Disconnected Google Drive account',
    }),
  ];

  if (auth.licenseId) {
    stmts.unshift(
      env.DB.prepare(
        `UPDATE licenses
         SET google_email = NULL, google_encrypted_refresh_token = NULL, google_connected_at = NULL, updated_at = ?
         WHERE id = ?`
      ).bind(nowIso, auth.licenseId)
    );
  } else {
    stmts.unshift(
      env.DB.prepare(
        `DELETE FROM settings WHERE key IN ('google_oauth_email', 'google_oauth_refresh_token', 'google_oauth_connected_at')`
      )
    );
  }

  await env.DB.batch(stmts);
  const info = await getDriveConnectionInfo(env, auth.licenseId);
  return jsonResponse(info);
}

async function verifyOwnedPage(env, auth, pageId) {
  const page = await env.DB.prepare(`SELECT * FROM pages WHERE id = ?`).bind(pageId).first();
  if (!page || (page.license_id ?? null) !== (auth.licenseId ?? null)) {
    return null;
  }
  return page;
}

async function handleGetPage(env, auth, pageId) {
  const owned = await verifyOwnedPage(env, auth, pageId);
  if (!owned) return errorResponse('Page not found', 404);

  const [pageRes, blockedRes, recentPlansRes, recentEventsRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT p.id, p.account_id, p.fb_page_id, p.name, p.picture_url,
              p.captions_folder_id, p.captions_folder_name,
              p.media_folder_id, p.media_folder_name,
              p.timezone, p.slots, p.jitter_minutes, p.daily_cap,
              p.min_gap_minutes, p.ramp_up_enabled, p.ramp_start, p.ramp_step_days,
              p.last_drive_sync_at, p.last_drive_sync_error,
              p.upload_server_id,
              COALESCE(us.name, '') AS upload_server_name,
              COALESCE(us.relay_url, '') AS pool_relay_url,
              COALESCE(p.upload_relay_url, '') AS upload_relay_url,
              CASE WHEN COALESCE(p.encrypted_relay_secret, '') != '' THEN 1 ELSE 0 END AS has_upload_relay_secret,
              p.status, p.last_error, p.created_at, p.updated_at,
              a.name AS account_name, a.status AS account_status
       FROM pages p
       JOIN accounts a ON a.id = p.account_id
       LEFT JOIN upload_servers us
         ON us.id = p.upload_server_id
        AND ((us.license_id IS NULL AND p.license_id IS NULL) OR us.license_id = p.license_id)
       WHERE p.id = ?`
    ).bind(pageId),
    env.DB.prepare(
      `SELECT id, file_id, file_name, reason, attempts, created_at FROM blocked_files WHERE page_id = ?`
    ).bind(pageId),
    env.DB.prepare(
      `SELECT id, local_date, slot_time, planned_local, planned_utc, status, attempts, fb_post_id, file_name, caption_number, error, finished_at
       FROM plan WHERE page_id = ? ORDER BY id DESC LIMIT 30`
    ).bind(pageId),
    env.DB.prepare(
      `SELECT id, level, event_type, message, created_at FROM events WHERE page_id = ? ORDER BY id DESC LIMIT 30`
    ).bind(pageId),
  ]);

  const page = pageRes.results?.[0];
  if (!page) return errorResponse('Page not found', 404);

  let parsedSlots = [];
  try {
    parsedSlots = JSON.parse(page.slots || '[]');
  } catch {
    parsedSlots = [];
  }

  const isAdmin = auth.role === 'admin';
  return jsonResponse({
    page: {
      ...page,
      slots: parsedSlots,
      ramp_up_enabled: Boolean(page.ramp_up_enabled),
      upload_server_id: isAdmin && page.upload_server_id ? Number(page.upload_server_id) : null,
      upload_server_name: isAdmin ? page.upload_server_name || '' : '',
      pool_relay_url: isAdmin ? page.pool_relay_url || '' : '',
      upload_relay_url: isAdmin ? page.upload_relay_url || '' : '',
      has_upload_relay_secret: isAdmin ? Boolean(page.has_upload_relay_secret) : false,
    },
    blockedFiles: blockedRes.results || [],
    recentPlans: recentPlansRes.results || [],
    recentEvents: recentEventsRes.results || [],
  });
}

async function handleUpdatePage(request, env, auth, pageId) {
  const existing = await verifyOwnedPage(env, auth, pageId);
  if (!existing) return errorResponse('Page not found', 404);

  const body = await readJsonBody(request);
  if (!body) return errorResponse('Invalid JSON body', 400);

  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name;
  const timezone =
    typeof body.timezone === 'string' && isValidTimeZone(body.timezone.trim())
      ? body.timezone.trim()
      : existing.timezone;

  let slotsJson = existing.slots;
  if (Array.isArray(body.slots)) {
    const cleanSlots = [];
    const seen = new Set();
    for (const s of body.slots) {
      const mins = parseSlotMinutes(String(s));
      if (mins !== null) {
        const hhmm = minutesToHHMM(mins);
        if (!seen.has(hhmm)) {
          seen.add(hhmm);
          cleanSlots.push(hhmm);
        }
      }
    }
    cleanSlots.sort();
    slotsJson = JSON.stringify(cleanSlots);
  }

  const jitter =
    body.jitter_minutes != null ? Math.max(0, Math.min(180, Math.round(Number(body.jitter_minutes)))) : existing.jitter_minutes;
  const parsedCleanSlots = (() => {
    try {
      return JSON.parse(slotsJson || '[]');
    } catch {
      return [];
    }
  })();
  const dailyCap =
    body.auto_cap === true
      ? Math.max(1, parsedCleanSlots.length || 1)
      : body.daily_cap != null
        ? Math.max(1, Math.min(50, Math.round(Number(body.daily_cap))))
        : existing.daily_cap;
  const minGap =
    body.min_gap_minutes != null ? Math.max(0, Math.min(720, Math.round(Number(body.min_gap_minutes)))) : existing.min_gap_minutes;
  const rampEnabled =
    body.ramp_up_enabled != null ? (body.ramp_up_enabled ? 1 : 0) : existing.ramp_up_enabled;
  const rampStart =
    body.ramp_start != null ? Math.max(1, Math.min(50, Math.round(Number(body.ramp_start)))) : existing.ramp_start;
  const rampStepDays =
    body.ramp_step_days != null ? Math.max(1, Math.min(30, Math.round(Number(body.ramp_step_days)))) : existing.ramp_step_days;

  const captionsFolderId =
    body.captions_folder_id != null ? String(body.captions_folder_id).trim() : existing.captions_folder_id;
  const captionsFolderName =
    body.captions_folder_name != null ? String(body.captions_folder_name).trim() : existing.captions_folder_name;
  const mediaFolderId =
    body.media_folder_id != null ? String(body.media_folder_id).trim() : existing.media_folder_id;
  const mediaFolderName =
    body.media_folder_name != null ? String(body.media_folder_name).trim() : existing.media_folder_name;

  let uploadServerId = existing.upload_server_id ? Number(existing.upload_server_id) : null;
  let uploadRelayUrl = existing.upload_relay_url || '';
  let encryptedRelaySecret = existing.encrypted_relay_secret || null;

  if (auth.role === 'admin') {
    if (Object.prototype.hasOwnProperty.call(body, 'upload_server_id')) {
      if (body.upload_server_id === null || body.upload_server_id === '' || Number(body.upload_server_id) <= 0) {
        uploadServerId = null;
      } else {
        const candidateId = Number(body.upload_server_id);
        if (!Number.isInteger(candidateId) || candidateId <= 0) {
          return errorResponse('Invalid upload_server_id', 400);
        }
        const srv = await env.DB.prepare(`SELECT id, license_id FROM upload_servers WHERE id = ?`)
          .bind(candidateId)
          .first();
        if (!srv || (srv.license_id ?? null) !== (auth.licenseId ?? null)) {
          return errorResponse('Selected upload server not found', 404);
        }
        uploadServerId = srv.id;
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, 'upload_relay_url')) {
      try {
        uploadRelayUrl = validateRelayUrl(body.upload_relay_url);
      } catch (err) {
        return errorResponse(err.message, 400);
      }
    }

    if (body.clear_relay_secret === true || uploadRelayUrl === '') {
      encryptedRelaySecret = null;
    } else if (typeof body.upload_relay_secret === 'string' && body.upload_relay_secret.trim()) {
      encryptedRelaySecret = await encryptText(body.upload_relay_secret.trim(), env.ENCRYPTION_KEY);
    }
  }

  const allowedStatuses = new Set(['active', 'paused', 'needs_attention']);
  const status = allowedStatuses.has(body.status) ? body.status : existing.status;
  const lastError = status === 'active' ? null : existing.last_error;
  const nowIso = new Date().toISOString();
  const oldLocalDate = getLocalParts(Date.now(), existing.timezone).localDate;

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE pages SET
         name = ?, captions_folder_id = ?, captions_folder_name = ?,
         media_folder_id = ?, media_folder_name = ?,
         timezone = ?, slots = ?, jitter_minutes = ?, daily_cap = ?,
         min_gap_minutes = ?, ramp_up_enabled = ?, ramp_start = ?, ramp_step_days = ?,
         upload_server_id = ?, upload_relay_url = ?, encrypted_relay_secret = ?,
         status = ?, last_error = ?, updated_at = ?
       WHERE id = ?`
    ).bind(
      name,
      captionsFolderId,
      captionsFolderName,
      mediaFolderId,
      mediaFolderName,
      timezone,
      slotsJson,
      jitter,
      dailyCap,
      minGap,
      rampEnabled,
      rampStart,
      rampStepDays,
      uploadServerId,
      uploadRelayUrl,
      encryptedRelaySecret,
      status,
      lastError,
      nowIso,
      pageId
    ),
    prepareEventStmt(env.DB, {
      pageId,
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'page_updated',
      message: `Updated settings for Page "${name}"`,
    }),
  ]);

  const updated = await env.DB.prepare(`SELECT * FROM pages WHERE id = ?`).bind(pageId).first();
  if (updated && updated.status === 'active') {
    await regenerateTodayPlanForPage(env, updated, oldLocalDate);
    if (updated.captions_folder_id && updated.media_folder_id) {
      await syncDriveQueueForPage(env, updated, { force: true }).catch(() => null);
    }
  }

  return jsonResponse({ ok: true });
}

async function handleDeletePage(env, auth, pageId) {
  const row = await verifyOwnedPage(env, auth, pageId);
  if (!row) return errorResponse('Page not found', 404);

  await env.DB.batch([
    env.DB.prepare(`DELETE FROM pages WHERE id = ?`).bind(pageId),
    prepareEventStmt(env.DB, {
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'page_deleted',
      message: `Deleted Page "${row.name}"`,
    }),
  ]);
  return jsonResponse({ ok: true });
}

async function handlePausePage(request, env, auth, pageId) {
  const page = await verifyOwnedPage(env, auth, pageId);
  if (!page) return errorResponse('Page not found', 404);

  const body = await readJsonBody(request);
  const nextStatus = body?.paused ? 'paused' : 'active';
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE pages SET status = ?, last_error = CASE WHEN ? = 'active' THEN NULL ELSE last_error END, updated_at = ? WHERE id = ?`
    ).bind(nextStatus, nextStatus, nowIso, pageId),
    prepareEventStmt(env.DB, {
      pageId,
      licenseId: auth.licenseId,
      level: 'info',
      eventType: nextStatus === 'paused' ? 'page_paused' : 'page_resumed',
      message: `Page "${page.name}" ${nextStatus === 'paused' ? 'paused' : 'resumed'}`,
    }),
  ]);

  if (nextStatus === 'active') {
    const refreshed = await env.DB.prepare(`SELECT * FROM pages WHERE id = ?`).bind(pageId).first();
    const localDate = getLocalParts(Date.now(), refreshed.timezone).localDate;
    const countRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM plan WHERE page_id = ? AND local_date = ?`
    )
      .bind(pageId, localDate)
      .first();
    if (!countRow || Number(countRow.cnt) === 0) {
      await regenerateTodayPlanForPage(env, refreshed);
    }
  }

  return jsonResponse({ ok: true, status: nextStatus });
}

async function handleRetryFailed(env, auth, pageId) {
  const page = await verifyOwnedPage(env, auth, pageId);
  if (!page) return errorResponse('Page not found', 404);

  const localDate = getLocalParts(Date.now(), page.timezone).localDate;
  const nowIso = new Date().toISOString();

  const res = await env.DB.batch([
    env.DB.prepare(
      `UPDATE plan
       SET status = 'pending', attempts = 0, next_attempt_utc = ?, error = NULL, claimed_at = NULL, finished_at = NULL
       WHERE page_id = ? AND local_date = ? AND status = 'failed'`
    ).bind(nowIso, pageId, localDate),
    env.DB.prepare(
      `UPDATE pages
       SET status = CASE WHEN status = 'needs_attention' THEN 'active' ELSE status END,
           last_error = NULL,
           updated_at = ?
       WHERE id = ?`
    ).bind(nowIso, pageId),
    prepareEventStmt(env.DB, {
      pageId,
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'retry_failed_requested',
      message: `Reset failed slots for "${page.name}" to pending`,
    }),
  ]);

  return jsonResponse({ ok: true, resetCount: res[0]?.meta?.changes || 0 });
}

async function handleUnblockFiles(request, env, auth, pageId) {
  const page = await verifyOwnedPage(env, auth, pageId);
  if (!page) return errorResponse('Page not found', 404);

  const body = await readJsonBody(request);
  const fileId = typeof body?.fileId === 'string' && body.fileId ? body.fileId : null;

  let res;
  if (fileId) {
    res = await env.DB.batch([
      env.DB.prepare(`DELETE FROM blocked_files WHERE page_id = ? AND file_id = ?`).bind(pageId, fileId),
      prepareEventStmt(env.DB, {
        pageId,
        licenseId: auth.licenseId,
        level: 'info',
        eventType: 'file_unblocked',
        message: `Unblocked file ${fileId}`,
      }),
    ]);
  } else {
    res = await env.DB.batch([
      env.DB.prepare(`DELETE FROM blocked_files WHERE page_id = ?`).bind(pageId),
      prepareEventStmt(env.DB, {
        pageId,
        licenseId: auth.licenseId,
        level: 'info',
        eventType: 'all_files_unblocked',
        message: `Unblocked all blocked files for Page #${pageId}`,
      }),
    ]);
  }
  return jsonResponse({ ok: true, unblockedCount: res[0]?.meta?.changes || 0 });
}

async function handlePostsFeed(request, env, auth) {
  const url = new URL(request.url);
  const pageId = url.searchParams.get('pageId');
  const status = url.searchParams.get('status');
  const limit = Math.min(200, Math.max(20, Number(url.searchParams.get('limit') || 120)));

  const nowMs = Date.now();
  await pruneExpiredHistory(env.DB, nowMs).catch(() => null);
  const cutoff7dIso = new Date(nowMs - 7 * 86400_000).toISOString();

  const scope = licenseScopeSql('p.license_id', auth.licenseId);
  const where = [scope.sql, 'pl.planned_utc >= ?'];
  const params = [...scope.params, cutoff7dIso];

  if (pageId && /^\d+$/.test(pageId)) {
    where.push('pl.page_id = ?');
    params.push(Number(pageId));
  }
  if (status && ['pending', 'posting', 'posted', 'failed', 'skipped', 'missed'].includes(status)) {
    where.push('pl.status = ?');
    params.push(status);
  }

  const whereSql = `WHERE ${where.join(' AND ')}`;
  params.push(limit);

  const res = await env.DB.prepare(
    `SELECT pl.id, pl.page_id, pl.local_date, pl.slot_time, pl.planned_local, pl.planned_utc,
            pl.status, pl.attempts, pl.next_attempt_utc, pl.fb_post_id, pl.file_id, pl.file_name,
            pl.caption_number, substr(pl.caption_text, 1, 200) AS caption_preview,
            pl.error, pl.finished_at,
            p.name AS page_name, p.fb_page_id, p.picture_url AS page_picture_url, p.timezone AS page_timezone
     FROM plan pl
     JOIN pages p ON p.id = pl.page_id
     ${whereSql}
     ORDER BY
       CASE WHEN pl.status IN ('posting', 'pending') THEN 0 ELSE 1 END ASC,
       CASE WHEN pl.status IN ('posting', 'pending') THEN pl.planned_utc END ASC,
       pl.planned_utc DESC
     LIMIT ?`
  )
    .bind(...params)
    .all();

  return jsonResponse({ posts: res.results || [] });
}

async function handleSyncWorkspacePosts(request, env, auth) {
  const body = await readJsonBody(request);
  const targetPageId = body?.pageId ? Number(body.pageId) : null;
  const scope = licenseScopeSql('p.license_id', auth.licenseId);

  let pages = [];
  if (targetPageId) {
    const owned = await verifyOwnedPage(env, auth, targetPageId);
    if (!owned) return errorResponse('Page not found', 404);
    pages = [owned];
  } else {
    const res = await env.DB.prepare(
      `SELECT p.* FROM pages p
       JOIN accounts a ON a.id = p.account_id
       WHERE ${scope.sql} AND p.status = 'active' AND a.status = 'active'
         AND p.captions_folder_id != '' AND p.media_folder_id != ''
       ORDER BY COALESCE(p.last_drive_sync_at, '') ASC
       LIMIT 6`
    )
      .bind(...scope.params)
      .all();
    pages = res.results || [];
  }

  let syncedPages = 0;
  let filledSlots = 0;
  const results = [];

  for (const page of pages) {
    const localDate = getLocalParts(Date.now(), page.timezone).localDate;
    const countRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM plan WHERE page_id = ? AND local_date = ?`
    )
      .bind(page.id, localDate)
      .first();
    if (!countRow || Number(countRow.cnt) === 0) {
      await regenerateTodayPlanForPage(env, page);
    }

    const res = await syncDriveQueueForPage(env, page, { force: true });
    if (res.synced) {
      syncedPages++;
      filledSlots += Number(res.filledCount || 0);
    }
    results.push({ pageId: page.id, pageName: page.name, ...res });
  }

  return jsonResponse({ ok: true, syncedPages, filledSlots, results });
}

async function handleEvents(request, env, auth) {
  const url = new URL(request.url);
  const pageId = url.searchParams.get('pageId');
  const level = url.searchParams.get('level');
  const date = url.searchParams.get('date');
  const limit = Math.min(200, Math.max(10, Number(url.searchParams.get('limit') || 100)));

  const nowMs = Date.now();
  await pruneExpiredHistory(env.DB, nowMs).catch(() => null);
  const cutoff7dIso = new Date(nowMs - 7 * 86400_000).toISOString();

  const scope = licenseScopeSql('e.license_id', auth.licenseId);
  const where = [scope.sql, 'e.created_at >= ?'];
  const params = [...scope.params, cutoff7dIso];

  if (pageId && /^\d+$/.test(pageId)) {
    where.push('e.page_id = ?');
    params.push(Number(pageId));
  }
  if (level && ['info', 'warn', 'error'].includes(level)) {
    where.push('e.level = ?');
    params.push(level);
  }
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    where.push('e.created_at >= ? AND e.created_at <= ?');
    params.push(`${date}T00:00:00.000Z`, `${date}T23:59:59.999Z`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  params.push(limit);

  const res = await env.DB.prepare(
    `SELECT e.id, e.page_id, p.name AS page_name, e.level, e.event_type, e.message, e.details, e.created_at
     FROM events e
     LEFT JOIN pages p ON p.id = e.page_id
     ${whereSql}
     ORDER BY e.id DESC
     LIMIT ?`
  )
    .bind(...params)
    .all();

  return jsonResponse({ events: res.results || [] });
}

// --- Super Admin License Management ---

async function handleListLicenses(env) {
  const res = await env.DB.prepare(
    `SELECT l.id, l.key_prefix, l.encrypted_key, l.label, l.max_pages, l.status, l.expires_at, l.global_pause,
            l.google_email, l.google_connected_at, l.created_at, l.updated_at,
            (SELECT COUNT(*) FROM accounts a WHERE a.license_id = l.id) AS account_count,
            (SELECT COUNT(*) FROM pages p WHERE p.license_id = l.id) AS page_count,
            (SELECT COUNT(*) FROM repost_sources rs WHERE rs.license_id = l.id) AS repost_count,
            (SELECT COUNT(*) FROM plan pl JOIN pages pg ON pg.id = pl.page_id WHERE pg.license_id = l.id AND pl.status = 'posted') AS posted_count
     FROM licenses l
     ORDER BY l.id DESC`
  ).all();

  const licenses = await Promise.all(
    (res.results || []).map(async (row) => {
      let rawKey = null;
      if (row.encrypted_key) {
        try {
          rawKey = await decryptText(row.encrypted_key, env.ENCRYPTION_KEY);
        } catch {
          rawKey = null;
        }
      }
      const { encrypted_key: _drop, ...safeRow } = row;
      return {
        ...safeRow,
        raw_key: rawKey,
        account_count: Number(row.account_count || 0),
        page_count: Number(row.page_count || 0),
        repost_count: Number(row.repost_count || 0),
        posted_count: Number(row.posted_count || 0),
      };
    })
  );
  return jsonResponse({ licenses });
}

async function handleCreateLicense(request, env) {
  const body = await readJsonBody(request);
  const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 120) : '';
  const maxPages = Math.max(1, Math.min(500, Math.round(Number(body?.maxPages ?? 20))));
  const expiresDaysRaw = body?.expiresDays;
  const expiresDays =
    expiresDaysRaw != null && Number(expiresDaysRaw) > 0
      ? Math.min(3650, Math.round(Number(expiresDaysRaw)))
      : null;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = expiresDays ? new Date(nowMs + expiresDays * 86400_000).toISOString() : null;

  const rawKey = generateLicenseKey();
  const keyHash = await sha256Hex(rawKey);
  const keyPrefix = `${rawKey.slice(0, 7)}••••${rawKey.slice(-4)}`;
  const encryptedKey = await encryptText(rawKey, env.ENCRYPTION_KEY);

  const insertRes = await env.DB.prepare(
    `INSERT INTO licenses (key_hash, key_prefix, encrypted_key, label, max_pages, status, expires_at, global_pause, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, 0, ?, ?)`
  )
    .bind(keyHash, keyPrefix, encryptedKey, label, maxPages, expiresAt, nowIso, nowIso)
    .run();

  const licenseId = insertRes.meta?.last_row_id;
  const license = await env.DB.prepare(
    `SELECT id, key_prefix, label, max_pages, status, expires_at, global_pause, google_email, created_at, updated_at
     FROM licenses WHERE id = ?`
  )
    .bind(licenseId)
    .first();

  await logEvent(env.DB, {
    level: 'info',
    eventType: 'license_created',
    message: `Created License Key #${licenseId}${label ? ` (${label})` : ''}, max ${maxPages} pages`,
    details: { licenseId, label, maxPages, expiresAt },
  });

  return jsonResponse({ license: { ...license, raw_key: rawKey }, rawKey }, 201);
}

async function handleUpdateLicense(request, env, licenseId) {
  const existing = await env.DB.prepare(`SELECT * FROM licenses WHERE id = ?`).bind(licenseId).first();
  if (!existing) return errorResponse('License not found', 404);

  const body = await readJsonBody(request);
  if (!body) return errorResponse('Invalid JSON body', 400);

  const label =
    typeof body.label === 'string' ? body.label.trim().slice(0, 120) : existing.label;
  const maxPages =
    body.maxPages != null
      ? Math.max(1, Math.min(500, Math.round(Number(body.maxPages))))
      : existing.max_pages;
  const status =
    body.status === 'active' || body.status === 'disabled' ? body.status : existing.status;

  let expiresAt = existing.expires_at;
  if (body.neverExpires === true) {
    expiresAt = null;
  } else if (body.extendDays != null && Number(body.extendDays) > 0) {
    const baseMs =
      existing.expires_at && Date.parse(existing.expires_at) > Date.now()
        ? Date.parse(existing.expires_at)
        : Date.now();
    expiresAt = new Date(baseMs + Math.round(Number(body.extendDays)) * 86400_000).toISOString();
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE licenses SET label = ?, max_pages = ?, status = ?, expires_at = ?, updated_at = ? WHERE id = ?`
    ).bind(label, maxPages, status, expiresAt, nowIso, licenseId),
    prepareEventStmt(env.DB, {
      level: status === 'disabled' ? 'warn' : 'info',
      eventType: 'license_updated',
      message: `Updated License #${licenseId} (${label || existing.key_prefix}): status=${status}, maxPages=${maxPages}`,
      details: { licenseId, status, maxPages, expiresAt },
    }),
  ]);

  return jsonResponse({ ok: true });
}

async function handleDeleteLicense(env, licenseId) {
  const existing = await env.DB.prepare(`SELECT id, label, key_prefix FROM licenses WHERE id = ?`)
    .bind(licenseId)
    .first();
  if (!existing) return errorResponse('License not found', 404);

  await env.DB.batch([
    env.DB.prepare(`DELETE FROM events WHERE license_id = ?`).bind(licenseId),
    env.DB.prepare(`DELETE FROM pages WHERE license_id = ?`).bind(licenseId),
    env.DB.prepare(`DELETE FROM accounts WHERE license_id = ?`).bind(licenseId),
    env.DB.prepare(`DELETE FROM cached_tokens WHERE cache_key = ?`).bind(`google_oauth:${licenseId}`),
    env.DB.prepare(`DELETE FROM licenses WHERE id = ?`).bind(licenseId),
    prepareEventStmt(env.DB, {
      level: 'warn',
      eventType: 'license_deleted',
      message: `Deleted License #${licenseId} (${existing.label || existing.key_prefix}) and all its workspace data`,
    }),
  ]);

  return jsonResponse({ ok: true });
}

// --- Distributed Upload Servers Pool (Scoped per Workspace/License) ---

async function verifyOwnedServer(env, auth, serverId) {
  const row = await env.DB.prepare(`SELECT * FROM upload_servers WHERE id = ?`).bind(serverId).first();
  if (!row || (row.license_id ?? null) !== (auth.licenseId ?? null)) {
    return null;
  }
  return row;
}

async function handleListServers(env, auth) {
  const srvScope = licenseScopeSql('us.license_id', auth.licenseId);
  const pgScope = licenseScopeSql('pg.license_id', auth.licenseId);
  const res = await env.DB.prepare(
    `SELECT us.id, us.name, us.relay_url,
            CASE WHEN COALESCE(us.encrypted_relay_secret, '') != '' THEN 1 ELSE 0 END AS has_secret,
            COALESCE(us.is_default, 0) AS is_default,
            us.created_at, us.updated_at,
            (SELECT COUNT(*) FROM pages pg WHERE pg.upload_server_id = us.id AND ${pgScope.sql}) AS page_count
     FROM upload_servers us
     WHERE ${srvScope.sql}
     ORDER BY us.is_default DESC, us.name ASC, us.id DESC`
  )
    .bind(...pgScope.params, ...srvScope.params)
    .all();

  return jsonResponse({
    servers: (res.results || []).map((s) => ({
      id: Number(s.id),
      name: s.name,
      relay_url: s.relay_url,
      has_secret: Boolean(s.has_secret),
      is_default: Boolean(s.is_default),
      page_count: Number(s.page_count || 0),
      created_at: s.created_at,
      updated_at: s.updated_at,
    })),
  });
}

async function handleCreateServer(request, env, auth) {
  const body = await readJsonBody(request);
  if (!body) return errorResponse('Invalid JSON body', 400);

  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
  if (!name) return errorResponse('Server name is required', 400);

  let relayUrl = '';
  try {
    relayUrl = validateRelayUrl(body.relay_url);
  } catch (err) {
    return errorResponse(err.message, 400);
  }
  if (!relayUrl) return errorResponse('Upload Server HTTPS URL is required', 400);

  const rawSecret = typeof body.relay_secret === 'string' ? body.relay_secret.trim() : '';
  const encryptedSecret = rawSecret ? await encryptText(rawSecret, env.ENCRYPTION_KEY) : null;
  const isDefault = Boolean(body.is_default) ? 1 : 0;
  const nowIso = new Date().toISOString();

  if (isDefault) {
    await env.DB.prepare(`UPDATE upload_servers SET is_default = 0 WHERE license_id IS NULL`).run();
  }

  const insertRes = await env.DB.prepare(
    `INSERT INTO upload_servers (license_id, name, relay_url, encrypted_relay_secret, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(auth.licenseId, name, relayUrl, encryptedSecret, isDefault, nowIso, nowIso)
    .run();

  const newId = Number(insertRes.meta?.last_row_id);
  await logEvent(env.DB, {
    licenseId: auth.licenseId,
    level: 'info',
    eventType: 'upload_server_created',
    message: `Added upload server "${name}" (${relayUrl})`,
    details: { serverId: newId, relayUrl, isDefault: Boolean(isDefault) },
  });

  return jsonResponse(
    {
      server: {
        id: newId,
        name,
        relay_url: relayUrl,
        has_secret: Boolean(encryptedSecret),
        is_default: Boolean(isDefault),
        page_count: 0,
        created_at: nowIso,
        updated_at: nowIso,
      },
    },
    201
  );
}

async function handleUpdateServer(request, env, auth, serverId) {
  const existing = await verifyOwnedServer(env, auth, serverId);
  if (!existing) return errorResponse('Upload server not found', 404);

  const body = await readJsonBody(request);
  if (!body) return errorResponse('Invalid JSON body', 400);

  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : existing.name;
  let relayUrl = existing.relay_url;
  if (Object.prototype.hasOwnProperty.call(body, 'relay_url')) {
    try {
      relayUrl = validateRelayUrl(body.relay_url);
    } catch (err) {
      return errorResponse(err.message, 400);
    }
    if (!relayUrl) return errorResponse('Upload Server HTTPS URL is required', 400);
  }

  let encryptedSecret = existing.encrypted_relay_secret || null;
  if (body.clear_secret === true) {
    encryptedSecret = null;
  } else if (typeof body.relay_secret === 'string' && body.relay_secret.trim()) {
    encryptedSecret = await encryptText(body.relay_secret.trim(), env.ENCRYPTION_KEY);
  }

  const isDefault = Object.prototype.hasOwnProperty.call(body, 'is_default')
    ? (body.is_default ? 1 : 0)
    : Number(existing.is_default || 0);

  const nowIso = new Date().toISOString();
  const stmts = [];
  if (isDefault === 1) {
    stmts.push(env.DB.prepare(`UPDATE upload_servers SET is_default = 0 WHERE license_id IS NULL AND id != ?`).bind(serverId));
  }
  stmts.push(
    env.DB.prepare(
      `UPDATE upload_servers SET name = ?, relay_url = ?, encrypted_relay_secret = ?, is_default = ?, updated_at = ? WHERE id = ?`
    ).bind(name, relayUrl, encryptedSecret, isDefault, nowIso, serverId),
    prepareEventStmt(env.DB, {
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'upload_server_updated',
      message: `Updated upload server "${name}" (${relayUrl})`,
      details: { serverId, isDefault: Boolean(isDefault) },
    })
  );
  await env.DB.batch(stmts);

  return jsonResponse({
    ok: true,
    server: {
      id: serverId,
      name,
      relay_url: relayUrl,
      has_secret: Boolean(encryptedSecret),
      is_default: Boolean(isDefault),
      updated_at: nowIso,
    },
  });
}

async function handleDeleteServer(env, auth, serverId) {
  const existing = await verifyOwnedServer(env, auth, serverId);
  if (!existing) return errorResponse('Upload server not found', 404);

  const scope = licenseScopeSql('license_id', auth.licenseId);
  await env.DB.batch([
    env.DB.prepare(`UPDATE pages SET upload_server_id = NULL WHERE upload_server_id = ? AND ${scope.sql}`).bind(
      serverId,
      ...scope.params
    ),
    env.DB.prepare(`DELETE FROM upload_servers WHERE id = ?`).bind(serverId),
    prepareEventStmt(env.DB, {
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'upload_server_deleted',
      message: `Deleted upload server "${existing.name}"`,
    }),
  ]);

  return jsonResponse({ ok: true });
}

// --- Auto-Repost Sources & Engine Settings ---

async function verifyOwnedRepostSource(env, auth, sourceId) {
  const row = await env.DB.prepare(`SELECT * FROM repost_sources WHERE id = ?`).bind(sourceId).first();
  if (!row || (row.license_id ?? null) !== (auth.licenseId ?? null)) {
    return null;
  }
  return row;
}

function normalizeRepostSlots(rawSlots, fallback = ['09:00', '15:00', '21:00']) {
  if (!Array.isArray(rawSlots)) return fallback;
  const clean = [];
  const seen = new Set();
  for (const s of rawSlots) {
    const mins = parseSlotMinutes(String(s));
    if (mins !== null) {
      const hhmm = minutesToHHMM(mins);
      if (!seen.has(hhmm)) {
        seen.add(hhmm);
        clean.push(hhmm);
      }
    }
  }
  clean.sort();
  return clean.length > 0 ? clean : fallback;
}

function deriveRepostSourceName(rawUrl, providedName) {
  const trimmed = typeof providedName === 'string' ? providedName.trim().slice(0, 80) : '';
  if (trimmed) return trimmed;
  try {
    const u = new URL(rawUrl);
    const segs = u.pathname.split('/').filter(Boolean);
    const handle = segs.find((s) => s.startsWith('@')) || segs[0] || u.hostname;
    return `${handle}`.slice(0, 80);
  } catch {
    return 'Repost Source';
  }
}

function derivePublicOrigin(request) {
  try {
    const u = new URL(request.url);
    return u.protocol === 'https:' ? u.origin : '';
  } catch {
    return '';
  }
}

function formatEnginePublicView(cfg) {
  return {
    configured: cfg.configured,
    runner_mode: cfg.runnerMode || 'github',
    engine_url: cfg.engineUrl || '',
    has_secret: Boolean(cfg.hasSecret),
    github_repo: cfg.githubRepo || '',
    github_branch: cfg.githubBranch || 'main',
    has_github_token: Boolean(cfg.hasGithubToken),
    has_ytdlp_cookies: Boolean(cfg.hasYtdlpCookies),
    app_origin: cfg.appOrigin || '',
    updated_at: cfg.updatedAt || null,
  };
}

async function handleGetRepostEngine(env, auth) {
  const cfg = await getRepostEngineConfig(env, auth.licenseId);
  return jsonResponse(formatEnginePublicView(cfg));
}

async function handleSaveRepostEngine(request, env, auth) {
  const body = await readJsonBody(request);
  if (!body) return errorResponse('Invalid JSON body', 400);

  const scopeKey = scopeKeyForLicense(auth.licenseId);
  const existing = await env.DB.prepare(
    `SELECT runner_mode, engine_url, encrypted_engine_secret,
            github_repo, github_branch, encrypted_github_token,
            encrypted_ytdlp_cookies, app_origin
     FROM repost_settings WHERE scope_key = ?`
  )
    .bind(scopeKey)
    .first();

  const runnerMode = body.runner_mode === 'http' ? 'http' : 'github';
  let engineUrl = String(existing?.engine_url || '').trim();
  let githubRepo = String(existing?.github_repo || '').trim();
  let githubBranch = String(existing?.github_branch || 'main').trim() || 'main';

  try {
    if (Object.prototype.hasOwnProperty.call(body, 'engine_url')) {
      engineUrl = validateRelayUrl(body.engine_url || '').replace(/\/+$/, '');
    }
    if (Object.prototype.hasOwnProperty.call(body, 'github_repo')) {
      githubRepo = validateGithubRepo(body.github_repo || '');
    }
    if (Object.prototype.hasOwnProperty.call(body, 'github_branch')) {
      githubBranch = validateGithubBranch(body.github_branch || 'main');
    }
  } catch (err) {
    return errorResponse(err.message, 400);
  }

  let encryptedSecret = existing?.encrypted_engine_secret || null;
  if (body.clear_secret === true) {
    encryptedSecret = null;
  } else if (typeof body.engine_secret === 'string' && body.engine_secret.trim()) {
    encryptedSecret = await encryptText(body.engine_secret.trim(), env.ENCRYPTION_KEY);
  }

  let encryptedGithubToken = existing?.encrypted_github_token || null;
  if (body.clear_github_token === true) {
    encryptedGithubToken = null;
  } else if (typeof body.github_token === 'string' && body.github_token.trim()) {
    encryptedGithubToken = await encryptText(body.github_token.trim(), env.ENCRYPTION_KEY);
  }

  let encryptedYtdlpCookies = existing?.encrypted_ytdlp_cookies || null;
  let cookiesNewlySaved = false;
  if (body.clear_ytdlp_cookies === true) {
    encryptedYtdlpCookies = null;
  } else if (typeof body.ytdlp_cookies === 'string' && body.ytdlp_cookies.trim()) {
    const rawCookies = body.ytdlp_cookies.trim();
    if (rawCookies.length > 65_000) {
      return errorResponse('YouTube cookies text is too large (max 64 KB).', 400);
    }
    encryptedYtdlpCookies = await encryptText(rawCookies, env.ENCRYPTION_KEY);
    cookiesNewlySaved = true;
  }

  const nowIso = new Date().toISOString();
  const appOrigin = derivePublicOrigin(request) || String(existing?.app_origin || '').trim();

  if (!engineUrl && !githubRepo && !encryptedGithubToken && !encryptedYtdlpCookies) {
    await env.DB.prepare(`DELETE FROM repost_settings WHERE scope_key = ?`).bind(scopeKey).run();
    const emptyCfg = await getRepostEngineConfig(env, auth.licenseId);
    return jsonResponse(formatEnginePublicView(emptyCfg));
  }

  const stmts = [
    env.DB.prepare(
      `INSERT INTO repost_settings (
         scope_key, license_id, runner_mode, engine_url, encrypted_engine_secret,
         github_repo, github_branch, encrypted_github_token, encrypted_ytdlp_cookies, app_origin, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope_key) DO UPDATE SET
         runner_mode = excluded.runner_mode,
         engine_url = excluded.engine_url,
         encrypted_engine_secret = excluded.encrypted_engine_secret,
         github_repo = excluded.github_repo,
         github_branch = excluded.github_branch,
         encrypted_github_token = excluded.encrypted_github_token,
         encrypted_ytdlp_cookies = excluded.encrypted_ytdlp_cookies,
         app_origin = CASE WHEN excluded.app_origin != '' THEN excluded.app_origin ELSE repost_settings.app_origin END,
         updated_at = excluded.updated_at`
    ).bind(
      scopeKey,
      auth.licenseId,
      runnerMode,
      engineUrl,
      encryptedSecret,
      githubRepo,
      githubBranch,
      encryptedGithubToken,
      encryptedYtdlpCookies,
      appOrigin,
      nowIso
    ),
    prepareEventStmt(env.DB, {
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'repost_engine_updated',
      message:
        runnerMode === 'github'
          ? `Saved GitHub Cloud Runner (${githubRepo || 'pending'})`
          : `Saved Repost Engine URL (${engineUrl})`,
    }),
  ];

  if (cookiesNewlySaved) {
    stmts.push(
      env.DB.prepare(
        `UPDATE repost_queue
         SET status = 'queued', attempts = 0, next_attempt_utc = NULL, error = NULL, claimed_at = NULL
         WHERE status = 'failed'
           AND (error LIKE '%not a bot%' OR error LIKE '%cookies%')
           AND (? IS NULL OR license_id = ?)`
      ).bind(auth.licenseId, auth.licenseId),
      env.DB.prepare(
        `UPDATE repost_sources
         SET last_error = NULL, updated_at = ?
         WHERE (last_error LIKE '%not a bot%' OR last_error LIKE '%cookies%')
           AND (? IS NULL OR license_id = ?)`
      ).bind(nowIso, auth.licenseId, auth.licenseId)
    );
  }

  await env.DB.batch(stmts);

  const savedCfg = await getRepostEngineConfig(env, auth.licenseId);
  return jsonResponse(formatEnginePublicView(savedCfg));
}

async function handleTestRepostEngine(request, env, auth) {
  const body = (await readJsonBody(request)) || {};
  const saved = await getRepostEngineConfig(env, auth.licenseId);
  const mode = body.runner_mode === 'http' || body.runner_mode === 'github' ? body.runner_mode : saved.runnerMode;

  try {
    if (mode === 'github') {
      const githubRepo =
        typeof body.github_repo === 'string' && body.github_repo.trim()
          ? body.github_repo.trim()
          : saved.githubRepo;
      const githubBranch =
        typeof body.github_branch === 'string' && body.github_branch.trim()
          ? body.github_branch.trim()
          : saved.githubBranch || 'main';
      let githubToken = typeof body.github_token === 'string' ? body.github_token.trim() : '';
      if (!githubToken && body.clear_github_token !== true) {
        githubToken = saved.githubToken || '';
      }
      const result = await testGithubRunner({ githubRepo, githubBranch, githubToken });
      return jsonResponse(result);
    }

    const engineUrl =
      typeof body.engine_url === 'string' && body.engine_url.trim() ? body.engine_url.trim() : saved.engineUrl;
    let engineSecret = typeof body.engine_secret === 'string' ? body.engine_secret.trim() : '';
    if (!engineSecret && body.clear_secret !== true) {
      engineSecret = saved.engineSecret || '';
    }
    const result = await testRepostEngine({ engineUrl, engineSecret });
    return jsonResponse(result);
  } catch (err) {
    return errorResponse(err.message, 400);
  }
}

async function handleListRepostSources(env, auth) {
  const scope = licenseScopeSql('rs.license_id', auth.licenseId);
  const qScope = licenseScopeSql('rq.license_id', auth.licenseId);
  const nowMs = Date.now();
  const cutoff48hIso = new Date(nowMs - 48 * 3600_000).toISOString();

  const [engineCfg, sourcesRes, previewQueueRes, recentQueueRes] = await Promise.all([
    getRepostEngineConfig(env, auth.licenseId),
    env.DB.prepare(
      `SELECT rs.*,
              p.name AS page_name, p.picture_url AS page_picture_url, p.status AS page_status,
              p.timezone AS page_timezone, p.upload_relay_url,
              COALESCE(us.name, '') AS upload_server_name,
              COALESCE(us.relay_url, p.upload_relay_url, '') AS effective_relay_url,
              (SELECT COUNT(*) FROM repost_queue rq WHERE rq.source_id = rs.id AND rq.status = 'queued') AS queued_count,
              (SELECT COUNT(*) FROM repost_queue rq WHERE rq.source_id = rs.id AND rq.status = 'posted') AS posted_items_count,
              (SELECT COUNT(*) FROM repost_queue rq WHERE rq.source_id = rs.id AND rq.status = 'failed') AS failed_count
       FROM repost_sources rs
       JOIN pages p ON p.id = rs.page_id
       LEFT JOIN upload_servers us
         ON us.id = p.upload_server_id
        AND ((us.license_id IS NULL AND p.license_id IS NULL) OR us.license_id = p.license_id)
       WHERE ${scope.sql}
       ORDER BY rs.id DESC`
    )
      .bind(...scope.params)
      .all(),
    env.DB.prepare(
      `SELECT rq.id, rq.source_id, rq.video_id, rq.video_url, rq.title, rq.view_count, rq.duration_sec, rq.thumbnail_url, rq.media_kind, rq.instant_pending, rq.status, rq.attempts, rq.error
       FROM repost_queue rq
       WHERE ${qScope.sql} AND rq.status IN ('queued', 'posting')
       ORDER BY rq.sort_rank ASC, rq.id ASC
       LIMIT 160`
    )
      .bind(...qScope.params)
      .all(),
    env.DB.prepare(
      `SELECT rq.source_id, rq.status, rq.posted_at, rq.claimed_at, rq.next_attempt_utc, rq.created_at
       FROM repost_queue rq
       WHERE ${qScope.sql}
         AND (
           (rq.status = 'posted' AND rq.posted_at >= ?)
           OR rq.status = 'posting'
           OR (rq.status = 'failed' AND (rq.created_at >= ? OR rq.claimed_at >= ? OR rq.next_attempt_utc >= ?))
         )`
    )
      .bind(...qScope.params, cutoff48hIso, cutoff48hIso, cutoff48hIso, cutoff48hIso)
      .all(),
  ]);

  const queueBySource = new Map();
  for (const item of previewQueueRes.results || []) {
    if (!queueBySource.has(item.source_id)) queueBySource.set(item.source_id, []);
    const list = queueBySource.get(item.source_id);
    if (list.length < 6) list.push(item);
  }

  const todayStatsMap = new Map();
  for (const s of sourcesRes.results || []) {
    const tz = s.timezone || s.page_timezone || 'America/New_York';
    todayStatsMap.set(Number(s.id), {
      tz,
      localDate: getLocalParts(nowMs, tz).localDate,
      postedToday: 0,
      failedToday: 0,
      postingCount: 0,
    });
  }
  for (const rq of recentQueueRes.results || []) {
    const st = todayStatsMap.get(Number(rq.source_id));
    if (!st) continue;
    if (rq.status === 'posting') {
      st.postingCount++;
    } else if (rq.status === 'posted' && rq.posted_at) {
      const ms = Date.parse(rq.posted_at);
      if (!Number.isNaN(ms) && getLocalParts(ms, st.tz).localDate === st.localDate) {
        st.postedToday++;
      }
    } else if (rq.status === 'failed') {
      const ms = Date.parse(rq.claimed_at || rq.created_at || rq.next_attempt_utc || '');
      if (!Number.isNaN(ms) && getLocalParts(ms, st.tz).localDate === st.localDate) {
        st.failedToday++;
      }
    }
  }

  const isAdmin = auth.role === 'admin';
  const sources = (sourcesRes.results || []).map((s) => {
    let slots = [];
    try {
      slots = JSON.parse(s.slots || '[]');
    } catch {
      slots = [];
    }
    const st = todayStatsMap.get(Number(s.id));
    const queuedCount = Number(s.queued_count || 0);
    const postedToday = st?.postedToday || 0;
    const cap = Math.max(1, Number(s.daily_cap || (Array.isArray(slots) ? slots.length : 3) || 3));
    const pendingToday =
      s.status === 'active'
        ? Math.max(0, Math.min(queuedCount, cap - postedToday)) + (st?.postingCount || 0)
        : st?.postingCount || 0;

    return {
      ...s,
      media_mode: ['auto', 'video_only', 'photo_only'].includes(s.media_mode) ? s.media_mode : 'auto',
      instant_mode: Number(s.instant_mode || 0),
      instant_seeded: Number(s.instant_seeded || 0),
      upload_relay_url: isAdmin ? s.upload_relay_url || '' : '',
      upload_server_name: isAdmin ? s.upload_server_name || '' : '',
      effective_relay_url: isAdmin ? s.effective_relay_url || '' : '',
      slots,
      queued_count: queuedCount,
      posted_items_count: Number(s.posted_items_count || 0),
      failed_count: Number(s.failed_count || 0),
      posted_today_count: postedToday,
      pending_today_count: pendingToday,
      failed_today_count: st?.failedToday || 0,
      preview_items: queueBySource.get(s.id) || [],
    };
  });

  return jsonResponse({
    engine: isAdmin ? formatEnginePublicView(engineCfg) : { configured: Boolean(engineCfg.configured) },
    sources,
  });
}

async function handleCreateRepostSource(request, env, auth) {
  const body = await readJsonBody(request);
  if (!body) return errorResponse('Invalid JSON body', 400);

  const pageId = Number(body.page_id);
  if (!Number.isInteger(pageId) || pageId <= 0) {
    return errorResponse('Select a target Facebook Page', 400);
  }
  const ownedPage = await verifyOwnedPage(env, auth, pageId);
  if (!ownedPage) return errorResponse('Selected Facebook Page not found', 404);

  let sourceUrl = '';
  try {
    sourceUrl = validateRepostSourceUrl(body.source_url);
  } catch (err) {
    return errorResponse(err.message, 400);
  }

  const detectedPlatform = detectRepostPlatform(sourceUrl);
  const allowedPlatforms = new Set(['youtube', 'tiktok', 'instagram', 'facebook', 'other']);
  const platform = allowedPlatforms.has(body.platform) ? body.platform : detectedPlatform;
  const name = deriveRepostSourceName(sourceUrl, body.name);
  const sortOrder = ['oldest', 'newest', 'viral'].includes(body.sort_order) ? body.sort_order : 'newest';
  const maxDurationSec = Math.max(15, Math.min(600, Math.round(Number(body.max_duration_sec || 300))));
  const allowedMediaModes = new Set(['auto', 'video_only', 'photo_only']);
  const mediaMode = allowedMediaModes.has(body.media_mode) ? body.media_mode : 'auto';
  const instantMode = body.instant_mode === true || Number(body.instant_mode) === 1 ? 1 : 0;
  const allowedCaptions = new Set(['clean_original', 'original', 'custom_only', 'original_plus_custom']);
  const captionMode = allowedCaptions.has(body.caption_mode) ? body.caption_mode : 'clean_original';
  const customCaption = typeof body.custom_caption === 'string' ? body.custom_caption.trim().slice(0, 2000) : '';
  const slots = normalizeRepostSlots(body.slots, ['09:00', '15:00', '21:00']);
  const timezone =
    typeof body.timezone === 'string' && isValidTimeZone(body.timezone.trim())
      ? body.timezone.trim()
      : ownedPage.timezone || 'America/New_York';
  const jitter = body.jitter_minutes != null ? Math.max(0, Math.min(45, Math.round(Number(body.jitter_minutes)))) : 10;
  const dailyCap =
    body.daily_cap != null
      ? Math.max(1, Math.min(50, Math.round(Number(body.daily_cap))))
      : instantMode === 1
        ? 25
        : Math.max(1, slots.length);
  const status = body.status === 'paused' ? 'paused' : 'active';
  const nowIso = new Date().toISOString();

  const instantSince = instantMode === 1 ? nowIso : null;

  const insertRes = await env.DB.prepare(
    `INSERT INTO repost_sources (
       license_id, page_id, name, platform, source_url, sort_order, max_duration_sec,
       media_mode, instant_mode, instant_seeded, instant_since,
       caption_mode, custom_caption, slots, timezone, jitter_minutes, daily_cap, status,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      auth.licenseId,
      pageId,
      name,
      platform,
      sourceUrl,
      sortOrder,
      maxDurationSec,
      mediaMode,
      instantMode,
      instantSince,
      captionMode,
      customCaption,
      JSON.stringify(slots),
      timezone,
      jitter,
      dailyCap,
      status,
      nowIso,
      nowIso
    )
    .run();

  const newId = Number(insertRes.meta?.last_row_id);
  const created = await env.DB.prepare(`SELECT * FROM repost_sources WHERE id = ?`).bind(newId).first();
  let syncResult = null;
  if (created) {
    syncResult = await syncRepostSource(env, created, {
      appOrigin: derivePublicOrigin(request),
    }).catch((err) => ({ ok: false, error: err.message }));
  }

  await logEvent(env.DB, {
    pageId,
    licenseId: auth.licenseId,
    level: 'info',
    eventType: 'repost_source_created',
    message: `Added Repost source "${name}" (${sortOrder}, ${mediaMode}${instantMode ? ', Instant' : ''}) -> Page "${ownedPage.name}"`,
    details: { sourceId: newId, sourceUrl, sortOrder, mediaMode, instantMode },
  });

  return jsonResponse({ id: newId, source: created, sync: syncResult }, 201);
}

async function handleUpdateRepostSource(request, env, auth, sourceId) {
  const existing = await verifyOwnedRepostSource(env, auth, sourceId);
  if (!existing) return errorResponse('Repost source not found', 404);

  const body = await readJsonBody(request);
  if (!body) return errorResponse('Invalid JSON body', 400);

  let pageId = existing.page_id;
  if (body.page_id != null && Number(body.page_id) !== existing.page_id) {
    const ownedPage = await verifyOwnedPage(env, auth, Number(body.page_id));
    if (!ownedPage) return errorResponse('Selected Facebook Page not found', 404);
    pageId = ownedPage.id;
  }

  let sourceUrl = existing.source_url;
  if (Object.prototype.hasOwnProperty.call(body, 'source_url')) {
    try {
      sourceUrl = validateRepostSourceUrl(body.source_url);
    } catch (err) {
      return errorResponse(err.message, 400);
    }
  }

  const platform =
    sourceUrl !== existing.source_url
      ? detectRepostPlatform(sourceUrl)
      : existing.platform;
  const name =
    typeof body.name === 'string' && body.name.trim()
      ? body.name.trim().slice(0, 80)
      : existing.name;
  const sortOrder = ['oldest', 'newest', 'viral'].includes(body.sort_order) ? body.sort_order : existing.sort_order;
  const maxDurationSec =
    body.max_duration_sec != null
      ? Math.max(15, Math.min(600, Math.round(Number(body.max_duration_sec))))
      : existing.max_duration_sec;
  const allowedMediaModes = new Set(['auto', 'video_only', 'photo_only']);
  const mediaMode = allowedMediaModes.has(body.media_mode)
    ? body.media_mode
    : allowedMediaModes.has(existing.media_mode)
      ? existing.media_mode
      : 'auto';
  const prevInstantMode = Number(existing.instant_mode || 0);
  const instantMode = Object.prototype.hasOwnProperty.call(body, 'instant_mode')
    ? body.instant_mode === true || Number(body.instant_mode) === 1
      ? 1
      : 0
    : prevInstantMode;
  const instantTurnedOn = prevInstantMode === 0 && instantMode === 1;

  const allowedCaptions = new Set(['clean_original', 'original', 'custom_only', 'original_plus_custom']);
  const captionMode = allowedCaptions.has(body.caption_mode) ? body.caption_mode : existing.caption_mode;
  const customCaption =
    typeof body.custom_caption === 'string' ? body.custom_caption.trim().slice(0, 2000) : existing.custom_caption;

  let existingSlots = ['09:00', '15:00', '21:00'];
  try {
    existingSlots = JSON.parse(existing.slots || '[]');
  } catch {
    existingSlots = ['09:00', '15:00', '21:00'];
  }
  const slots = Array.isArray(body.slots) ? normalizeRepostSlots(body.slots, existingSlots) : existingSlots;
  const timezone =
    typeof body.timezone === 'string' && isValidTimeZone(body.timezone.trim())
      ? body.timezone.trim()
      : existing.timezone;
  const jitter =
    body.jitter_minutes != null ? Math.max(0, Math.min(45, Math.round(Number(body.jitter_minutes)))) : existing.jitter_minutes;
  const dailyCap =
    body.daily_cap != null ? Math.max(1, Math.min(50, Math.round(Number(body.daily_cap)))) : existing.daily_cap;
  const status = ['active', 'paused', 'needs_attention'].includes(body.status) ? body.status : existing.status;
  const lastError = status === 'active' ? null : existing.last_error;
  const nowIso = new Date().toISOString();

  const mediaModeChanged = mediaMode !== (existing.media_mode || 'auto');
  const needsQueueRebuild =
    sourceUrl !== existing.source_url ||
    sortOrder !== existing.sort_order ||
    maxDurationSec !== Number(existing.max_duration_sec) ||
    mediaModeChanged;

  const needsInstantRebaseline = instantMode === 1 && (instantTurnedOn || needsQueueRebuild);
  const finalInstantSeeded =
    instantMode === 0 ? 0 : needsInstantRebaseline ? 0 : Number(existing.instant_seeded || 0);
  const finalInstantSince =
    instantMode === 0 ? null : needsInstantRebaseline ? nowIso : existing.instant_since || nowIso;

  const stmts = [
    env.DB.prepare(
      `UPDATE repost_sources SET
         page_id = ?, name = ?, platform = ?, source_url = ?, sort_order = ?, max_duration_sec = ?,
         media_mode = ?, instant_mode = ?, instant_seeded = ?, instant_since = ?,
         caption_mode = ?, custom_caption = ?, slots = ?, timezone = ?, jitter_minutes = ?, daily_cap = ?,
         status = ?, last_error = ?, updated_at = ?
       WHERE id = ?`
    ).bind(
      pageId,
      name,
      platform,
      sourceUrl,
      sortOrder,
      maxDurationSec,
      mediaMode,
      instantMode,
      finalInstantSeeded,
      finalInstantSince,
      captionMode,
      customCaption,
      JSON.stringify(slots),
      timezone,
      jitter,
      dailyCap,
      status,
      lastError,
      nowIso,
      sourceId
    ),
  ];

  if (needsQueueRebuild) {
    stmts.push(
      env.DB.prepare(`DELETE FROM repost_queue WHERE source_id = ? AND status = 'queued'`).bind(sourceId)
    );
  } else if (instantTurnedOn || instantMode === 0) {
    stmts.push(
      env.DB.prepare(`UPDATE repost_queue SET instant_pending = 0 WHERE source_id = ? AND status = 'queued'`).bind(sourceId)
    );
  }

  await env.DB.batch(stmts);

  let syncResult = null;
  if (needsQueueRebuild || (instantTurnedOn && status === 'active')) {
    const updated = await env.DB.prepare(`SELECT * FROM repost_sources WHERE id = ?`).bind(sourceId).first();
    if (updated) {
      syncResult = await syncRepostSource(env, updated, {
        appOrigin: derivePublicOrigin(request),
      }).catch((err) => ({ ok: false, error: err.message }));
    }
  }

  return jsonResponse({ ok: true, instant_mode: instantMode, media_mode: mediaMode, sync: syncResult });
}

async function handleDeleteRepostSource(env, auth, sourceId) {
  const existing = await verifyOwnedRepostSource(env, auth, sourceId);
  if (!existing) return errorResponse('Repost source not found', 404);

  await env.DB.batch([
    env.DB.prepare(`DELETE FROM repost_sources WHERE id = ?`).bind(sourceId),
    prepareEventStmt(env.DB, {
      pageId: existing.page_id,
      licenseId: auth.licenseId,
      level: 'info',
      eventType: 'repost_source_deleted',
      message: `Deleted Repost source "${existing.name}"`,
    }),
  ]);
  return jsonResponse({ ok: true });
}

async function handleSyncRepostSource(request, env, auth, sourceId) {
  const existing = await verifyOwnedRepostSource(env, auth, sourceId);
  if (!existing) return errorResponse('Repost source not found', 404);

  try {
    const res = await syncRepostSource(env, existing, {
      appOrigin: derivePublicOrigin(request),
      forceCloud: true,
    });
    return jsonResponse(res);
  } catch (err) {
    return errorResponse(err.message, 400);
  }
}

async function handleGetRepostQueue(env, auth, sourceId) {
  const existing = await verifyOwnedRepostSource(env, auth, sourceId);
  if (!existing) return errorResponse('Repost source not found', 404);

  const itemsRes = await env.DB.prepare(
    `SELECT id, source_id, video_id, video_url, title, view_count, duration_sec, upload_date, thumbnail_url,
            media_kind, instant_pending, status, attempts, next_attempt_utc, fb_post_id, error, sort_rank, created_at, posted_at
     FROM repost_queue
     WHERE source_id = ?
     ORDER BY
       CASE WHEN status IN ('posting', 'queued') THEN 0 ELSE 1 END ASC,
       CASE WHEN status IN ('posting', 'queued') THEN sort_rank END ASC,
       id DESC
     LIMIT 120`
  )
    .bind(sourceId)
    .all();

  return jsonResponse({ source: existing, items: itemsRes.results || [] });
}

async function handleRepostPostNow(request, env, auth, sourceId) {
  const src = await verifyOwnedRepostSource(env, auth, sourceId);
  if (!src) return errorResponse('Repost source not found', 404);

  const page = await env.DB.prepare(
    `SELECT p.*, a.status AS account_status,
            COALESCE(us.relay_url, '') AS pool_relay_url,
            COALESCE(us.encrypted_relay_secret, '') AS pool_encrypted_relay_secret,
            COALESCE(us_def.relay_url, '') AS default_relay_url,
            COALESCE(us_def.encrypted_relay_secret, '') AS default_encrypted_relay_secret
     FROM pages p
     JOIN accounts a ON a.id = p.account_id
     LEFT JOIN upload_servers us
       ON us.id = p.upload_server_id
      AND ((us.license_id IS NULL AND p.license_id IS NULL) OR us.license_id = p.license_id)
     LEFT JOIN upload_servers us_def
       ON us_def.id = (SELECT id FROM upload_servers WHERE license_id IS NULL AND is_default = 1 ORDER BY id DESC LIMIT 1)
     WHERE p.id = ?`
  )
    .bind(src.page_id)
    .first();

  if (!page) return errorResponse('Target Facebook Page not found', 404);
  if (page.account_status !== 'active') {
    return errorResponse('Parent Facebook account is not active. Reconnect it first.', 400);
  }

  const appOrigin = derivePublicOrigin(request);
  const engineCfg = await getRepostEngineConfig(env, auth.licenseId);

  let nextItem = await env.DB.prepare(
    `SELECT * FROM repost_queue
     WHERE source_id = ? AND status = 'queued'
     ORDER BY sort_rank ASC, id ASC
     LIMIT 1`
  )
    .bind(sourceId)
    .first();

  if (!nextItem) {
    let syncRes;
    try {
      syncRes = await syncRepostSource(env, src, { appOrigin, forceCloud: true });
    } catch (err) {
      return errorResponse(err.message, 400);
    }
    if (syncRes?.dispatched) {
      return jsonResponse({ status: 'dispatched', jobId: syncRes.jobId, jobType: 'sync' });
    }
    nextItem = await env.DB.prepare(
      `SELECT * FROM repost_queue
       WHERE source_id = ? AND status = 'queued'
       ORDER BY sort_rank ASC, id ASC
       LIMIT 1`
    )
      .bind(sourceId)
      .first();
  }

  if (!nextItem) {
    return errorResponse('No queued short videos left in this channel.', 400);
  }

  const nowIso = new Date().toISOString();
  const claim = await env.DB.prepare(
    `UPDATE repost_queue SET status = 'posting', claimed_at = ? WHERE id = ? AND status = 'queued'`
  )
    .bind(nowIso, nextItem.id)
    .run();

  if ((claim.meta?.changes || 0) !== 1) {
    return errorResponse('Another worker claimed this video. Try again in a moment.', 409);
  }

  if (engineCfg.runnerMode === 'github') {
    try {
      const disp = await dispatchGithubRepostJob(env, {
        licenseId: auth.licenseId,
        source: src,
        queueItem: nextItem,
        jobType: 'repost',
        appOrigin,
      });
      return jsonResponse({
        status: 'dispatched',
        jobId: disp.jobId,
        jobType: 'repost',
        videoId: nextItem.video_id,
        title: nextItem.title,
      });
    } catch (err) {
      await env.DB.prepare(
        `UPDATE repost_queue SET status = 'queued', claimed_at = NULL, error = ? WHERE id = ?`
      )
        .bind(err.message, nextItem.id)
        .run();
      return errorResponse(err.message, 400);
    }
  }

  try {
    const result = await executeRepostItem(env, src, page, nextItem);
    return jsonResponse(result);
  } catch (err) {
    return errorResponse(err.message, 400);
  }
}

async function handleRetryRepostFailed(env, auth, sourceId) {
  const src = await verifyOwnedRepostSource(env, auth, sourceId);
  if (!src) return errorResponse('Repost source not found', 404);

  const nowIso = new Date().toISOString();
  const res = await env.DB.batch([
    env.DB.prepare(
      `UPDATE repost_queue
       SET status = 'queued', attempts = 0, next_attempt_utc = NULL, error = NULL, claimed_at = NULL
       WHERE source_id = ? AND status = 'failed'`
    ).bind(sourceId),
    env.DB.prepare(
      `UPDATE repost_sources
       SET status = CASE WHEN status = 'needs_attention' THEN 'active' ELSE status END,
           last_error = NULL,
           updated_at = ?
       WHERE id = ?`
    ).bind(nowIso, sourceId),
  ]);

  return jsonResponse({ ok: true, resetCount: res[0]?.meta?.changes || 0 });
}

async function handleSkipRepostQueueItem(request, env, auth, itemId) {
  const row = await env.DB.prepare(`SELECT * FROM repost_queue WHERE id = ?`).bind(itemId).first();
  if (!row || (row.license_id ?? null) !== (auth.licenseId ?? null)) {
    return errorResponse('Queue item not found', 404);
  }
  const body = (await readJsonBody(request)) || {};
  const nextStatus = body.action === 'requeue' ? 'queued' : 'skipped';
  await env.DB.prepare(
    `UPDATE repost_queue SET status = ?, attempts = 0, next_attempt_utc = NULL, claimed_at = NULL WHERE id = ?`
  )
    .bind(nextStatus, itemId)
    .run();

  return jsonResponse({ ok: true, status: nextStatus });
}

const MOBILE_RELEASES_API = 'https://api.github.com/repos/Hamzamulakhail/RM-Automation/releases?per_page=15';

async function handleMobileReleaseInfo(request, ctx) {
  const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const cacheKey = new Request(new URL('/__cache/mobile-release', request.url).toString(), { method: 'GET' });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    } catch {
      // continue to live fetch
    }
  }

  try {
    const res = await fetch(MOBILE_RELEASES_API, {
      headers: {
        'User-Agent': 'RM-Automation-Worker',
        Accept: 'application/vnd.github+json',
      },
    });
    if (!res.ok) {
      return jsonResponse({ available: false }, 200);
    }
    const releases = await res.json();
    if (!Array.isArray(releases)) {
      return jsonResponse({ available: false }, 200);
    }

    let best = null;
    for (const rel of releases) {
      if (rel?.draft || rel?.prerelease) continue;
      const assets = Array.isArray(rel?.assets) ? rel.assets : [];
      const apk = assets.find((a) => String(a?.name || '').toLowerCase().endsWith('.apk'));
      const metaAsset = assets.find((a) => String(a?.name || '').toLowerCase() === 'mobile-latest.json');
      if (!apk || !metaAsset) continue;

      const apkUrl = String(apk.browser_download_url || '');
      const metaUrl = String(metaAsset.browser_download_url || '');
      if (!apkUrl.startsWith('https://github.com/') || !metaUrl.startsWith('https://github.com/')) continue;

      let meta = null;
      try {
        const mr = await fetch(metaUrl, { headers: { 'User-Agent': 'RM-Automation-Worker' } });
        if (mr.ok) meta = await mr.json();
      } catch {
        meta = null;
      }

      const versionCode = Number(meta?.versionCode || 0);
      if (!best || versionCode > best.versionCode) {
        best = {
          available: true,
          version: String(meta?.version || rel.tag_name || '').replace(/^mobile-v/i, ''),
          versionCode,
          apkUrl,
          sizeBytes: Number(meta?.sizeBytes || apk.size || 0),
          tagName: String(rel.tag_name || ''),
          publishedAt: String(meta?.publishedAt || rel.published_at || ''),
        };
      }
      if (best && best.versionCode > 0) break;
    }

    const out = jsonResponse(best || { available: false }, 200);
    out.headers.set('Cache-Control', 'public, max-age=300');
    if (cache && ctx?.waitUntil) {
      ctx.waitUntil(cache.put(cacheKey, out.clone()).catch(() => {}));
    }
    return out;
  } catch {
    return jsonResponse({ available: false }, 200);
  }
}

export default {
  async fetch(request, env, ctx) {
    try {
      await ensureSchema(env.DB);
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method.toUpperCase();

      // Public auth/session endpoints
      if (path === '/api/session' && method === 'GET') {
        const auth = await resolveAuthContext(request, env);
        return jsonResponse({
          authenticated: Boolean(auth),
          role: auth?.role || null,
          licenseId: auth?.licenseId ?? null,
          label: auth?.label || null,
          maxPages: auth?.maxPages ?? null,
        });
      }
      if (path === '/api/login' && method === 'POST') {
        return handleLogin(request, env);
      }
      if (path === '/api/logout' && method === 'POST') {
        return handleLogout(request, env);
      }
      if (path === '/api/app/mobile-release' && method === 'GET') {
        return handleMobileReleaseInfo(request, ctx);
      }

      // Redirect /privacy-policy alias cleanly to /privacy (served by static assets)
      if (path === '/privacy-policy' && (method === 'GET' || method === 'HEAD')) {
        return Response.redirect(`${url.origin}/privacy`, 301);
      }

      // Google Drive OAuth endpoints
      if (path === '/auth/google/start' && method === 'GET') {
        return handleGoogleStart(request, env);
      }
      if (path === '/auth/google/callback' && method === 'GET') {
        return handleGoogleCallback(request, env);
      }

      // GitHub Cloud Runner Callbacks (authenticated via signed single-use job token)
      if (path === '/api/repost/runner/claim' && method === 'POST') {
        const body = (await readJsonBody(request)) || {};
        const res = await claimGithubRepostJob(request, env, body);
        if (res.error) return errorResponse(res.error, res.status || 401);
        return jsonResponse(res);
      }
      if (path === '/api/repost/runner/complete' && method === 'POST') {
        const body = (await readJsonBody(request)) || {};
        const res = await completeGithubRepostJob(request, env, body);
        if (res.error) return errorResponse(res.error, res.status || 401);
        return jsonResponse(res);
      }

      // Protected /api/* routes (Super Admin OR Active License)
      if (path.startsWith('/api/')) {
        const auth = await resolveAuthContext(request, env);
        if (!auth) {
          return errorResponse('Unauthorized', 401);
        }

        if (path === '/api/dashboard' && method === 'GET') {
          return handleDashboard(env, auth);
        }

        if (path === '/api/settings/global-pause' && method === 'POST') {
          const body = await readJsonBody(request);
          const paused = Boolean(body?.paused);
          const nowIso = new Date().toISOString();

          if (auth.licenseId) {
            await env.DB.batch([
              env.DB.prepare(`UPDATE licenses SET global_pause = ?, updated_at = ? WHERE id = ?`).bind(
                paused ? 1 : 0,
                nowIso,
                auth.licenseId
              ),
              prepareEventStmt(env.DB, {
                licenseId: auth.licenseId,
                level: paused ? 'warn' : 'info',
                eventType: paused ? 'global_paused' : 'global_resumed',
                message: paused ? 'Workspace pause enabled' : 'Workspace pause disabled',
              }),
            ]);
          } else {
            await env.DB.batch([
              env.DB.prepare(
                `INSERT INTO settings (key, value) VALUES ('global_pause', ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value`
              ).bind(paused ? '1' : '0'),
              prepareEventStmt(env.DB, {
                level: paused ? 'warn' : 'info',
                eventType: paused ? 'global_paused' : 'global_resumed',
                message: paused ? 'Global pause enabled (kill switch)' : 'Global pause disabled',
              }),
            ]);
          }
          return jsonResponse({ globalPause: paused });
        }

        if (path === '/api/accounts' && method === 'GET') {
          return handleListAccounts(env, auth);
        }
        if (path === '/api/accounts/manual' && method === 'POST') {
          return handleManualAccount(request, env, auth);
        }

        let m;
        if ((m = /^\/api\/accounts\/(\d+)\/check$/.exec(path)) && method === 'POST') {
          return handleCheckAccount(env, auth, Number(m[1]));
        }
        if ((m = /^\/api\/accounts\/(\d+)\/fb-pages$/.exec(path)) && method === 'GET') {
          return handleAccountFbPages(env, auth, Number(m[1]));
        }
        if ((m = /^\/api\/accounts\/(\d+)\/pages$/.exec(path)) && method === 'POST') {
          return handleAddAccountPages(request, env, auth, Number(m[1]));
        }
        if ((m = /^\/api\/accounts\/(\d+)$/.exec(path)) && method === 'DELETE') {
          return handleDeleteAccount(env, auth, Number(m[1]));
        }

        if (path === '/api/drive/info' && method === 'GET') {
          return handleDriveInfo(env, auth);
        }
        if (path === '/api/drive/oauth-link' && method === 'POST') {
          return handleDriveOAuthLink(request, env, auth);
        }
        if (path === '/api/drive/folders' && method === 'GET') {
          return handleDriveFolders(env, auth);
        }
        if (path === '/api/drive/disconnect' && method === 'POST') {
          return handleDriveDisconnect(env, auth);
        }

        if ((m = /^\/api\/pages\/(\d+)$/.exec(path))) {
          const pageId = Number(m[1]);
          if (method === 'GET') return handleGetPage(env, auth, pageId);
          if (method === 'PATCH') return handleUpdatePage(request, env, auth, pageId);
          if (method === 'DELETE') return handleDeletePage(env, auth, pageId);
        }
        if ((m = /^\/api\/pages\/(\d+)\/pause$/.exec(path)) && method === 'POST') {
          return handlePausePage(request, env, auth, Number(m[1]));
        }
        if ((m = /^\/api\/pages\/(\d+)\/preview$/.exec(path)) && method === 'POST') {
          const pageId = Number(m[1]);
          const owned = await verifyOwnedPage(env, auth, pageId);
          if (!owned) return errorResponse('Page not found', 404);
          try {
            const preview = await previewNextPostForPage(env, pageId);
            return jsonResponse(preview);
          } catch (err) {
            return errorResponse(err.message, 400);
          }
        }
        if ((m = /^\/api\/pages\/(\d+)\/post-now$/.exec(path)) && method === 'POST') {
          const pageId = Number(m[1]);
          const owned = await verifyOwnedPage(env, auth, pageId);
          if (!owned) return errorResponse('Page not found', 404);
          try {
            const result = await postNowForPage(env, pageId);
            return jsonResponse(result);
          } catch (err) {
            return errorResponse(err.message, 400);
          }
        }
        if ((m = /^\/api\/pages\/(\d+)\/retry-failed$/.exec(path)) && method === 'POST') {
          return handleRetryFailed(env, auth, Number(m[1]));
        }
        if ((m = /^\/api\/pages\/(\d+)\/blocked-files$/.exec(path)) && method === 'GET') {
          const pageId = Number(m[1]);
          const owned = await verifyOwnedPage(env, auth, pageId);
          if (!owned) return errorResponse('Page not found', 404);
          const res = await env.DB.prepare(
            `SELECT id, file_id, file_name, reason, attempts, created_at FROM blocked_files WHERE page_id = ? ORDER BY id DESC`
          )
            .bind(pageId)
            .all();
          return jsonResponse({ blockedFiles: res.results || [] });
        }
        if ((m = /^\/api\/pages\/(\d+)\/sync$/.exec(path)) && method === 'POST') {
          const pageId = Number(m[1]);
          const owned = await verifyOwnedPage(env, auth, pageId);
          if (!owned) return errorResponse('Page not found', 404);
          const localDate = getLocalParts(Date.now(), owned.timezone).localDate;
          const cntRow = await env.DB.prepare(
            `SELECT COUNT(*) AS cnt FROM plan WHERE page_id = ? AND local_date = ?`
          )
            .bind(pageId, localDate)
            .first();
          if ((!cntRow || Number(cntRow.cnt) === 0) && owned.status === 'active') {
            await regenerateTodayPlanForPage(env, owned);
          }
          const result = await syncDriveQueueForPage(env, owned, { force: true });
          return jsonResponse({ ok: true, ...result });
        }
        if ((m = /^\/api\/pages\/(\d+)\/unblock$/.exec(path)) && method === 'POST') {
          return handleUnblockFiles(request, env, auth, Number(m[1]));
        }
        if ((m = /^\/api\/pages\/(\d+)\/test-relay$/.exec(path)) && method === 'POST') {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          const pageId = Number(m[1]);
          const owned = await verifyOwnedPage(env, auth, pageId);
          if (!owned) return errorResponse('Page not found', 404);
          const body = (await readJsonBody(request)) || {};
          const reqServerId =
            Object.prototype.hasOwnProperty.call(body, 'upload_server_id') && body.upload_server_id
              ? Number(body.upload_server_id)
              : null;

          let relayUrl = '';
          let relaySecret = '';
          if (reqServerId) {
            const srv = await verifyOwnedServer(env, auth, reqServerId);
            if (!srv) return errorResponse('Upload server not found', 404);
            relayUrl = srv.relay_url;
            if (srv.encrypted_relay_secret) {
              relaySecret = await decryptText(srv.encrypted_relay_secret, env.ENCRYPTION_KEY).catch(() => '');
            }
          } else {
            relayUrl =
              typeof body.upload_relay_url === 'string' && body.upload_relay_url.trim()
                ? body.upload_relay_url.trim()
                : owned.upload_relay_url || '';
            relaySecret = typeof body.upload_relay_secret === 'string' ? body.upload_relay_secret.trim() : '';
            if (!relaySecret && owned.encrypted_relay_secret) {
              relaySecret = await decryptText(owned.encrypted_relay_secret, env.ENCRYPTION_KEY).catch(() => '');
            }
          }
          try {
            const result = await testUploadRelay({ uploadRelayUrl: relayUrl, uploadRelaySecret: relaySecret });
            return jsonResponse(result);
          } catch (err) {
            return errorResponse(err.message, 400);
          }
        }

        if (path === '/api/servers' && method === 'GET') {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          return handleListServers(env, auth);
        }
        if (path === '/api/servers' && method === 'POST') {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          return handleCreateServer(request, env, auth);
        }
        if (path === '/api/servers/test' && method === 'POST') {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          const body = (await readJsonBody(request)) || {};
          try {
            const result = await testUploadRelay({
              uploadRelayUrl: typeof body.relay_url === 'string' ? body.relay_url.trim() : '',
              uploadRelaySecret: typeof body.relay_secret === 'string' ? body.relay_secret.trim() : '',
            });
            return jsonResponse(result);
          } catch (err) {
            return errorResponse(err.message, 400);
          }
        }
        if ((m = /^\/api\/servers\/(\d+)\/test$/.exec(path)) && method === 'POST') {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          const srv = await verifyOwnedServer(env, auth, Number(m[1]));
          if (!srv) return errorResponse('Upload server not found', 404);
          const body = (await readJsonBody(request)) || {};
          const relayUrl =
            typeof body.relay_url === 'string' && body.relay_url.trim() ? body.relay_url.trim() : srv.relay_url;
          let relaySecret = typeof body.relay_secret === 'string' ? body.relay_secret.trim() : '';
          if (!relaySecret && body.clear_secret !== true && srv.encrypted_relay_secret) {
            relaySecret = await decryptText(srv.encrypted_relay_secret, env.ENCRYPTION_KEY).catch(() => '');
          }
          try {
            const result = await testUploadRelay({ uploadRelayUrl: relayUrl, uploadRelaySecret: relaySecret });
            return jsonResponse(result);
          } catch (err) {
            return errorResponse(err.message, 400);
          }
        }
        if ((m = /^\/api\/servers\/(\d+)$/.exec(path))) {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          const serverId = Number(m[1]);
          if (method === 'PATCH') return handleUpdateServer(request, env, auth, serverId);
          if (method === 'DELETE') return handleDeleteServer(env, auth, serverId);
        }

        // Auto-Repost Endpoints
        if (path === '/api/repost/engine' && method === 'GET') {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          return await handleGetRepostEngine(env, auth);
        }
        if (path === '/api/repost/engine' && method === 'PUT') {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          return await handleSaveRepostEngine(request, env, auth);
        }
        if (path === '/api/repost/engine/test' && method === 'POST') {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          return await handleTestRepostEngine(request, env, auth);
        }
        if (path === '/api/repost/sources' && method === 'GET') {
          return await handleListRepostSources(env, auth);
        }
        if (path === '/api/repost/sources' && method === 'POST') {
          return await handleCreateRepostSource(request, env, auth);
        }
        if ((m = /^\/api\/repost\/sources\/(\d+)$/.exec(path))) {
          const sourceId = Number(m[1]);
          if (method === 'PATCH') return await handleUpdateRepostSource(request, env, auth, sourceId);
          if (method === 'DELETE') return await handleDeleteRepostSource(env, auth, sourceId);
        }
        if ((m = /^\/api\/repost\/sources\/(\d+)\/sync$/.exec(path)) && method === 'POST') {
          return await handleSyncRepostSource(request, env, auth, Number(m[1]));
        }
        if ((m = /^\/api\/repost\/sources\/(\d+)\/queue$/.exec(path)) && method === 'GET') {
          return await handleGetRepostQueue(env, auth, Number(m[1]));
        }
        if ((m = /^\/api\/repost\/sources\/(\d+)\/post-now$/.exec(path)) && method === 'POST') {
          return await handleRepostPostNow(request, env, auth, Number(m[1]));
        }
        if ((m = /^\/api\/repost\/sources\/(\d+)\/retry-failed$/.exec(path)) && method === 'POST') {
          return await handleRetryRepostFailed(env, auth, Number(m[1]));
        }
        if ((m = /^\/api\/repost\/queue\/(\d+)\/skip$/.exec(path)) && method === 'POST') {
          return await handleSkipRepostQueueItem(request, env, auth, Number(m[1]));
        }

        if (path === '/api/posts' && method === 'GET') {
          return handlePostsFeed(request, env, auth);
        }
        if (path === '/api/posts/sync' && method === 'POST') {
          return handleSyncWorkspacePosts(request, env, auth);
        }
        if (path === '/api/events' && method === 'GET') {
          return handleEvents(request, env, auth);
        }

        // Super Admin only: License Key Management
        if (path === '/api/licenses' && method === 'GET') {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          return handleListLicenses(env);
        }
        if (path === '/api/licenses' && method === 'POST') {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          return handleCreateLicense(request, env);
        }
        if ((m = /^\/api\/licenses\/(\d+)$/.exec(path))) {
          if (auth.role !== 'admin') return errorResponse('Forbidden', 403);
          const licId = Number(m[1]);
          if (method === 'PATCH') return handleUpdateLicense(request, env, licId);
          if (method === 'DELETE') return handleDeleteLicense(env, licId);
        }

        return errorResponse('API route not found', 404);
      }

      if (env.ASSETS) {
        const assetRes = await env.ASSETS.fetch(request);
        const noStore =
          path === '/' ||
          path === '/index.html' ||
          path === '/sw.js' ||
          path === '/version.json' ||
          path === '/manifest.webmanifest' ||
          path === '/style.css' ||
          path === '/studio.css' ||
          path === '/mobile.css' ||
          path === '/app.js' ||
          path.startsWith('/js/');
        return withSecurityHeaders(assetRes, { noStore });
      }
      return withSecurityHeaders(new Response('Not Found', { status: 404 }));
    } catch (err) {
      console.error('Unhandled worker error:', err);
      return errorResponse('Unexpected server error', 500);
    }
  },

  async scheduled(event, env, ctx) {
    await ensureSchema(env.DB);
    ctx.waitUntil(runCron(env));
  },
};
