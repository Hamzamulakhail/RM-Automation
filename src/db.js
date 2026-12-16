let schemaPromise = null;

export function ensureSchema(db) {
  if (!schemaPromise) {
    schemaPromise = initSchema(db).catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}

async function initSchema(db) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fb_user_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      encrypted_token TEXT NOT NULL,
      token_expires_at TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS pages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      fb_page_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      encrypted_page_token TEXT NOT NULL,
      captions_folder_id TEXT NOT NULL DEFAULT '',
      captions_folder_name TEXT NOT NULL DEFAULT '',
      media_folder_id TEXT NOT NULL DEFAULT '',
      media_folder_name TEXT NOT NULL DEFAULT '',
      timezone TEXT NOT NULL DEFAULT 'America/New_York',
      slots TEXT NOT NULL DEFAULT '["08:00","10:00","12:00","14:00","19:00","21:00"]',
      jitter_minutes INTEGER NOT NULL DEFAULT 20,
      daily_cap INTEGER NOT NULL DEFAULT 6,
      min_gap_minutes INTEGER NOT NULL DEFAULT 60,
      ramp_up_enabled INTEGER NOT NULL DEFAULT 0,
      ramp_start INTEGER NOT NULL DEFAULT 2,
      ramp_step_days INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'active',
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS plan (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_id INTEGER NOT NULL,
      local_date TEXT NOT NULL,
      slot_time TEXT NOT NULL,
      planned_local TEXT NOT NULL,
      planned_utc TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_utc TEXT,
      fb_post_id TEXT,
      file_id TEXT,
      file_name TEXT,
      caption_number INTEGER,
      caption_text TEXT,
      error TEXT,
      claimed_at TEXT,
      finished_at TEXT,
      cleanup_pending INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS blocked_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_id INTEGER NOT NULL,
      file_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      reason TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(page_id, file_id),
      FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_id INTEGER,
      level TEXT NOT NULL DEFAULT 'info',
      event_type TEXT NOT NULL,
      message TEXT NOT NULL,
      details TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS login_attempts (
      ip TEXT PRIMARY KEY,
      failures INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS cached_tokens (
      cache_key TEXT PRIMARY KEY,
      token TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS licenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_hash TEXT NOT NULL UNIQUE,
      key_prefix TEXT NOT NULL DEFAULT '',
      encrypted_key TEXT,
      label TEXT NOT NULL DEFAULT '',
      max_pages INTEGER NOT NULL DEFAULT 20,
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT,
      global_pause INTEGER NOT NULL DEFAULT 0,
      google_email TEXT,
      google_encrypted_refresh_token TEXT,
      google_connected_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS invites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      revoked_at TEXT,
      account_id INTEGER,
      FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS upload_servers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      license_id INTEGER,
      name TEXT NOT NULL,
      relay_url TEXT NOT NULL,
      encrypted_relay_secret TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS repost_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope_key TEXT NOT NULL UNIQUE,
      license_id INTEGER,
      engine_url TEXT NOT NULL DEFAULT '',
      encrypted_engine_secret TEXT,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS repost_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      license_id INTEGER,
      page_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'auto',
      source_url TEXT NOT NULL,
      sort_order TEXT NOT NULL DEFAULT 'newest',
      max_duration_sec INTEGER NOT NULL DEFAULT 300,
      media_mode TEXT NOT NULL DEFAULT 'auto',
      instant_mode INTEGER NOT NULL DEFAULT 0,
      instant_seeded INTEGER NOT NULL DEFAULT 0,
      instant_since TEXT,
      caption_mode TEXT NOT NULL DEFAULT 'clean_original',
      custom_caption TEXT NOT NULL DEFAULT '',
      slots TEXT NOT NULL DEFAULT '["09:00","15:00","21:00"]',
      timezone TEXT NOT NULL DEFAULT 'America/New_York',
      jitter_minutes INTEGER NOT NULL DEFAULT 10,
      daily_cap INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'active',
      last_checked_at TEXT,
      last_posted_at TEXT,
      last_slot_key TEXT,
      last_error TEXT,
      posted_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS repost_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER NOT NULL,
      license_id INTEGER,
      page_id INTEGER NOT NULL,
      video_id TEXT NOT NULL,
      video_url TEXT NOT NULL,
      media_kind TEXT NOT NULL DEFAULT 'video',
      image_urls_json TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      view_count INTEGER NOT NULL DEFAULT 0,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      upload_date TEXT NOT NULL DEFAULT '',
      thumbnail_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      instant_pending INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_utc TEXT,
      fb_post_id TEXT,
      error TEXT,
      sort_rank INTEGER NOT NULL DEFAULT 0,
      claimed_at TEXT,
      created_at TEXT NOT NULL,
      posted_at TEXT,
      UNIQUE(source_id, video_id),
      FOREIGN KEY (source_id) REFERENCES repost_sources(id) ON DELETE CASCADE,
      FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS repost_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_uuid TEXT NOT NULL UNIQUE,
      license_id INTEGER,
      source_id INTEGER NOT NULL,
      queue_item_id INTEGER,
      job_type TEXT NOT NULL,
      nonce_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'dispatched',
      error TEXT,
      expires_at TEXT NOT NULL,
      claimed_at TEXT,
      finished_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (source_id) REFERENCES repost_sources(id) ON DELETE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS idx_pages_status ON pages(status)`,
    `CREATE INDEX IF NOT EXISTS idx_plan_page_date ON plan(page_id, local_date)`,
    `CREATE INDEX IF NOT EXISTS idx_plan_status_utc ON plan(status, planned_utc)`,
    `CREATE INDEX IF NOT EXISTS idx_plan_cleanup ON plan(cleanup_pending)`,
    `CREATE INDEX IF NOT EXISTS idx_blocked_page ON blocked_files(page_id)`,
    `CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at, page_id, level)`,
    `CREATE INDEX IF NOT EXISTS idx_invites_hash ON invites(token_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_licenses_hash ON licenses(key_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_upload_servers_license ON upload_servers(license_id)`,
    `CREATE INDEX IF NOT EXISTS idx_repost_sources_license ON repost_sources(license_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_repost_queue_source ON repost_queue(source_id, status, sort_rank)`,
    `CREATE INDEX IF NOT EXISTS idx_repost_queue_license ON repost_queue(license_id)`,
    `CREATE INDEX IF NOT EXISTS idx_repost_jobs_uuid ON repost_jobs(job_uuid, status)`,
    `CREATE INDEX IF NOT EXISTS idx_repost_jobs_source ON repost_jobs(source_id, status)`,
    `INSERT OR IGNORE INTO settings (key, value) VALUES ('global_pause', '0')`,
  ];

  await db.batch(statements.map((sql) => db.prepare(sql)));

  // Guarded additive column migrations for existing deployments
  const [accCols, pageCols, eventCols, repostSetCols, licCols, srvCols, repostSrcCols, repostQCols] = await db.batch([
    db.prepare(`PRAGMA table_info(accounts)`),
    db.prepare(`PRAGMA table_info(pages)`),
    db.prepare(`PRAGMA table_info(events)`),
    db.prepare(`PRAGMA table_info(repost_settings)`),
    db.prepare(`PRAGMA table_info(licenses)`),
    db.prepare(`PRAGMA table_info(upload_servers)`),
    db.prepare(`PRAGMA table_info(repost_sources)`),
    db.prepare(`PRAGMA table_info(repost_queue)`),
  ]);

  const alterStmts = [];
  const hasCol = (res, name) => (res.results || []).some((r) => r.name === name);

  if (!hasCol(accCols, 'license_id')) {
    alterStmts.push(`ALTER TABLE accounts ADD COLUMN license_id INTEGER`);
  }
  if (!hasCol(accCols, 'token_kind')) {
    alterStmts.push(`ALTER TABLE accounts ADD COLUMN token_kind TEXT NOT NULL DEFAULT 'user'`);
  }
  if (!hasCol(pageCols, 'license_id')) {
    alterStmts.push(`ALTER TABLE pages ADD COLUMN license_id INTEGER`);
  }
  if (!hasCol(pageCols, 'picture_url')) {
    alterStmts.push(`ALTER TABLE pages ADD COLUMN picture_url TEXT`);
  }
  if (!hasCol(pageCols, 'last_drive_sync_at')) {
    alterStmts.push(`ALTER TABLE pages ADD COLUMN last_drive_sync_at TEXT`);
  }
  if (!hasCol(pageCols, 'last_drive_sync_error')) {
    alterStmts.push(`ALTER TABLE pages ADD COLUMN last_drive_sync_error TEXT`);
  }
  if (!hasCol(pageCols, 'upload_relay_url')) {
    alterStmts.push(`ALTER TABLE pages ADD COLUMN upload_relay_url TEXT DEFAULT ''`);
  }
  if (!hasCol(pageCols, 'encrypted_relay_secret')) {
    alterStmts.push(`ALTER TABLE pages ADD COLUMN encrypted_relay_secret TEXT`);
  }
  if (!hasCol(pageCols, 'upload_server_id')) {
    alterStmts.push(`ALTER TABLE pages ADD COLUMN upload_server_id INTEGER`);
  }
  if (!hasCol(eventCols, 'license_id')) {
    alterStmts.push(`ALTER TABLE events ADD COLUMN license_id INTEGER`);
  }
  if (!hasCol(repostSetCols, 'runner_mode')) {
    alterStmts.push(`ALTER TABLE repost_settings ADD COLUMN runner_mode TEXT NOT NULL DEFAULT 'github'`);
  }
  if (!hasCol(repostSetCols, 'github_repo')) {
    alterStmts.push(`ALTER TABLE repost_settings ADD COLUMN github_repo TEXT NOT NULL DEFAULT ''`);
  }
  if (!hasCol(repostSetCols, 'github_branch')) {
    alterStmts.push(`ALTER TABLE repost_settings ADD COLUMN github_branch TEXT NOT NULL DEFAULT 'main'`);
  }
  if (!hasCol(repostSetCols, 'encrypted_github_token')) {
    alterStmts.push(`ALTER TABLE repost_settings ADD COLUMN encrypted_github_token TEXT`);
  }
  if (!hasCol(repostSetCols, 'app_origin')) {
    alterStmts.push(`ALTER TABLE repost_settings ADD COLUMN app_origin TEXT NOT NULL DEFAULT ''`);
  }
  if (!hasCol(repostSetCols, 'encrypted_ytdlp_cookies')) {
    alterStmts.push(`ALTER TABLE repost_settings ADD COLUMN encrypted_ytdlp_cookies TEXT`);
  }
  if (!hasCol(licCols, 'encrypted_key')) {
    alterStmts.push(`ALTER TABLE licenses ADD COLUMN encrypted_key TEXT`);
  }
  if (!hasCol(srvCols, 'is_default')) {
    alterStmts.push(`ALTER TABLE upload_servers ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0`);
  }
  if (!hasCol(repostSrcCols, 'media_mode')) {
    alterStmts.push(`ALTER TABLE repost_sources ADD COLUMN media_mode TEXT NOT NULL DEFAULT 'auto'`);
  }
  const addedInstantSince = !hasCol(repostSrcCols, 'instant_since');
  if (!hasCol(repostSrcCols, 'instant_mode')) {
    alterStmts.push(`ALTER TABLE repost_sources ADD COLUMN instant_mode INTEGER NOT NULL DEFAULT 0`);
  }
  if (!hasCol(repostSrcCols, 'instant_seeded')) {
    alterStmts.push(`ALTER TABLE repost_sources ADD COLUMN instant_seeded INTEGER NOT NULL DEFAULT 0`);
  }
  if (addedInstantSince) {
    alterStmts.push(`ALTER TABLE repost_sources ADD COLUMN instant_since TEXT`);
  }
  if (!hasCol(repostQCols, 'media_kind')) {
    alterStmts.push(`ALTER TABLE repost_queue ADD COLUMN media_kind TEXT NOT NULL DEFAULT 'video'`);
  }
  if (!hasCol(repostQCols, 'image_urls_json')) {
    alterStmts.push(`ALTER TABLE repost_queue ADD COLUMN image_urls_json TEXT NOT NULL DEFAULT ''`);
  }
  if (!hasCol(repostQCols, 'instant_pending')) {
    alterStmts.push(`ALTER TABLE repost_queue ADD COLUMN instant_pending INTEGER NOT NULL DEFAULT 0`);
  }

  for (const sql of alterStmts) {
    try {
      await db.prepare(sql).run();
    } catch {
      // Ignore duplicate column race across concurrent isolates
    }
  }

  if (addedInstantSince) {
    try {
      await db.batch([
        db.prepare(
          `UPDATE repost_sources
           SET instant_seeded = 0,
               instant_since = COALESCE(updated_at, created_at)
           WHERE instant_mode = 1 AND instant_since IS NULL`
        ),
        db.prepare(
          `UPDATE repost_queue
           SET instant_pending = 0
           WHERE status = 'queued' AND attempts = 0 AND instant_pending = 1`
        ),
      ]);
    } catch {
      // Ignore migration backfill race
    }
  }

  await db.batch([
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_accounts_license ON accounts(license_id)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_pages_license ON pages(license_id)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_pages_upload_server ON pages(upload_server_id)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_events_license ON events(license_id)`),
  ]);
}

export function prepareEventStmt(db, { pageId = null, licenseId = null, level = 'info', eventType, message, details = null, createdAt = new Date().toISOString() }) {
  const detailsStr = details == null ? null : (typeof details === 'string' ? details : JSON.stringify(details));
  return db
    .prepare(
      `INSERT INTO events (page_id, license_id, level, event_type, message, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(pageId, licenseId, level, eventType, String(message).slice(0, 1000), detailsStr ? detailsStr.slice(0, 4000) : null, createdAt);
}

export async function logEvent(db, payload) {
  await prepareEventStmt(db, payload).run();
}
