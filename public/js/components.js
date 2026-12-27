import {
  buildScheduleSummary,
  esc,
  formatExactUtc,
  formatRelativeTime,
  formatTime12h,
  minutesFromHHMM,
} from './api.js';
import { translate } from './i18n.js';
import { getInitials, icons, illustrations } from './icons.js';

export const COMMON_TIMEZONES = [
  'Asia/Kabul',
  'Asia/Dubai',
  'Asia/Karachi',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Kolkata',
  'UTC',
];

export const ACCENT_PRESETS = [
  { id: 'aurora', c1: '#3b82f6', c2: '#38bdf8' },
  { id: 'violet', c1: '#8b5cf6', c2: '#ec4899' },
  { id: 'emerald', c1: '#10b981', c2: '#06b6d4' },
  { id: 'amber', c1: '#f59e0b', c2: '#ea580c' },
  { id: 'rose', c1: '#f43f5e', c2: '#ec4899' },
];

export function getPlatformMeta(platform) {
  switch (String(platform || '').toLowerCase()) {
    case 'youtube':
      return { key: 'yt', label: 'YouTube', tone: 'yt', icon: icons.youtube() };
    case 'tiktok':
      return { key: 'tt', label: 'TikTok', tone: 'bl', icon: icons.tiktok() };
    case 'instagram':
      return { key: 'ig', label: 'Instagram', tone: 'am', icon: icons.instagram() };
    case 'facebook':
      return { key: 'fb', label: 'Facebook', tone: 'fb', icon: icons.facebook() };
    case 'x':
      return { key: 'x', label: 'X', tone: 'mu', icon: icons.xSocial() };
    case 'vimeo':
      return { key: 'vm', label: 'Vimeo', tone: 'vm', icon: icons.vimeo() };
    default:
      return { key: 'link', label: 'Direct URL', tone: 'ac', icon: icons.link() };
  }
}

export function platformLabel(p) {
  return getPlatformMeta(p).label;
}

function formatChannelHandle(src) {
  if (!src) return '';
  const name = String(src.name || '').trim();
  if (name) return name;
  try {
    const u = new URL(src.source_url || '');
    const seg = u.pathname.split('/').filter(Boolean)[0] || u.hostname;
    return seg;
  } catch {
    return platformLabel(src.platform);
  }
}

export function getPageRepostSources(page, repostSources = []) {
  if (Array.isArray(page?.repost_sources) && page.repost_sources.length > 0) {
    return page.repost_sources;
  }
  return (repostSources || []).filter((r) => Number(r.page_id) === Number(page?.id));
}

export function getPageSourceInfo(page, repostSources = [], lang = 'ps') {
  const t = (k, v) => translate(lang, k, v);
  const hasDrive = Boolean(page?.captions_folder_id && page?.media_folder_id);
  const reposts = getPageRepostSources(page, repostSources);
  const hasRepost = reposts.length > 0;
  const primaryRepost = reposts.find((r) => r.status === 'active') || reposts[0] || null;

  const driveName = page?.media_folder_name || page?.captions_folder_name || 'Drive';
  const repostHandle = primaryRepost
    ? `${formatChannelHandle(primaryRepost)}${reposts.length > 1 ? ` +${reposts.length - 1}` : ''}`
    : '';

  if (hasDrive && hasRepost) {
    return {
      mode: 'both',
      hasDrive: true,
      hasRepost: true,
      reposts,
      primaryRepost,
      chipText: t('sourceBothLabel'),
      chipDetail: `${driveName} + ${repostHandle}`,
      tone: 'ac',
      icon: icons.sparkles(),
    };
  }
  if (hasDrive) {
    return {
      mode: 'drive',
      hasDrive: true,
      hasRepost: false,
      reposts: [],
      primaryRepost: null,
      chipText: `${t('sourceDrivePrefix')}: ${driveName}`,
      chipDetail: `${page.captions_folder_name || 'Captions'} / ${driveName}`,
      tone: 'bl',
      icon: icons.drive(),
    };
  }
  if (hasRepost) {
    const pm = getPlatformMeta(primaryRepost?.platform);
    return {
      mode: 'repost',
      hasDrive: false,
      hasRepost: true,
      reposts,
      primaryRepost,
      chipText: `${t('sourceRepostPrefix')}: ${repostHandle}`,
      chipDetail: `${pm.label} · ${t(`sort_${primaryRepost?.sort_order || 'viral'}`)}`,
      tone: 'bl',
      icon: pm.icon,
    };
  }
  return {
    mode: 'none',
    hasDrive: false,
    hasRepost: false,
    reposts: [],
    primaryRepost: null,
    chipText: t('sourceNoneWarn'),
    chipDetail: t('sourceNoneHint'),
    tone: 'am',
    icon: icons.alertTriangle(),
  };
}

export function getCombinedPageTodayMetrics(page, repostSources = []) {
  const driveSlots = page?.today_slots || [];
  let drivePosted = 0;
  let drivePending = 0;
  let driveFailed = 0;
  for (const s of driveSlots) {
    if (s.status === 'posted') drivePosted++;
    else if (s.status === 'pending' || s.status === 'posting') drivePending++;
    else if (s.status === 'failed') driveFailed++;
  }

  const linkedReposts = getPageRepostSources(page, repostSources);
  const repostPosted =
    page?.repost_posted_today != null
      ? Number(page.repost_posted_today || 0)
      : linkedReposts.reduce((sum, r) => sum + Number(r.posted_today_count || 0), 0);
  const repostPending =
    page?.repost_pending_today != null
      ? Number(page.repost_pending_today || 0)
      : linkedReposts.reduce((sum, r) => sum + Number(r.pending_today_count || 0), 0);
  const repostFailed =
    page?.repost_failed_today != null
      ? Number(page.repost_failed_today || 0)
      : linkedReposts.reduce((sum, r) => sum + Number(r.failed_today_count || 0), 0);

  const posted = drivePosted + repostPosted;
  const pending = drivePending + repostPending;
  const failed = driveFailed + repostFailed;
  const total = posted + pending + failed;

  const hasInstant = linkedReposts.some((r) => r.status === 'active' && Number(r.instant_mode || 0) === 1);
  const nextUtcCandidates = [];
  if (page?.next_planned?.planned_utc) {
    const ms = Date.parse(page.next_planned.planned_utc);
    if (!Number.isNaN(ms)) {
      nextUtcCandidates.push({ ms, local: page.next_planned.planned_local });
    }
  }
  if (page?.repost_next_local && page?.repost_next_utc) {
    const ms = Date.parse(page.repost_next_utc);
    if (!Number.isNaN(ms)) {
      nextUtcCandidates.push({ ms, local: page.repost_next_local });
    }
  }
  nextUtcCandidates.sort((a, b) => a.ms - b.ms);
  const nextLocal = nextUtcCandidates[0]?.local || page?.next_planned?.planned_local || page?.repost_next_local || '';
  const nextMs = nextUtcCandidates[0]?.ms || null;

  const attention =
    page?.status === 'needs_attention' ||
    page?.account_status === 'needs_attention' ||
    linkedReposts.some((r) => r.status === 'needs_attention');

  return {
    posted,
    pending,
    failed,
    total,
    pct: total > 0 ? Math.min(100, Math.round((posted / total) * 100)) : 0,
    hasInstant,
    nextLocal,
    nextMs,
    attention,
  };
}

export function renderAvatar(name, pictureUrl = '', size = 'md', tone = 'ac') {
  const sizeCls = size === 'sm' ? 'av-sm' : size === 'lg' ? 'av-lg' : 'av-md';
  return `
    <span class="lr-av ${sizeCls} tone-${esc(tone)}">
      <span>${esc(getInitials(name))}</span>
      ${
        pictureUrl
          ? `<img src="${esc(pictureUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />`
          : ''
      }
    </span>
  `;
}

export function renderStatusBadge(status, label) {
  let tone = 'd';
  if (status === 'active' || status === 'posted' || status === 'used') tone = 'g';
  else if (status === 'posting' || status === 'info') tone = 'b';
  else if (status === 'pending' || status === 'retrying') tone = 'p';
  else if (status === 'paused' || status === 'warn') tone = 'a';
  else if (status === 'needs_attention' || status === 'failed' || status === 'revoked' || status === 'error') tone = 'r';
  return `<span class="bdg ${tone}">${esc(label)}</span>`;
}

export function renderSkeletonGrid(count = 4) {
  return `<div class="stats">${Array.from({ length: count })
    .map(
      () => `
      <div class="panel skeleton-card" aria-hidden="true">
        <div class="skeleton-line w-40"></div>
        <div class="skeleton-line w-60 h-skel-md"></div>
        <div class="skeleton-line w-80"></div>
      </div>`
    )
    .join('')}</div>`;
}

export function renderPaginationBar(total, pageNum, pageSize, scope, lang) {
  if (total <= pageSize) return '';
  const t = (k, v) => translate(lang, k, v);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const cur = Math.min(Math.max(1, pageNum), totalPages);
  const from = (cur - 1) * pageSize + 1;
  const to = Math.min(total, cur * pageSize);

  return `
    <div class="lst-foot">
      <span class="tabular">${esc(t('showingRange', { from, to, total }))}</span>
      <div class="row-start">
        <button type="button" class="btn sm" data-action="paginate" data-scope="${esc(scope)}" data-page="${cur - 1}" ${cur <= 1 ? 'disabled' : ''}>
          ${esc(t('prevPageBtn'))}
        </button>
        <span class="ltr tabular muted">${cur} / ${totalPages}</span>
        <button type="button" class="btn sm" data-action="paginate" data-scope="${esc(scope)}" data-page="${cur + 1}" ${cur >= totalPages ? 'disabled' : ''}>
          ${esc(t('nextPageBtn'))}
        </button>
      </div>
    </div>
  `;
}

/* ==========================================================================
   Dashboard KPIs (Exact Spec: 1. Connected Pages, 2. Posted Today, 3. Remaining/Pending, 4. Failed Today)
   ========================================================================== */
export function renderDashboardStats(pages, repostSources, lang) {
  const t = (k, v) => translate(lang, k, v);
  let postedToday = 0;
  let plannedToday = 0;
  let pendingToday = 0;
  let failedToday = 0;
  let attentionCount = 0;
  let activeCount = 0;
  let pausedCount = 0;
  let earliestNext = null;

  for (const p of pages || []) {
    if (p.status === 'active') activeCount++;
    else if (p.status === 'paused') pausedCount++;

    const m = getCombinedPageTodayMetrics(p, repostSources);
    postedToday += m.posted;
    pendingToday += m.pending;
    failedToday += m.failed;
    plannedToday += m.total;
    if (m.attention) attentionCount++;
    if (m.nextMs && (!earliestNext || m.nextMs < earliestNext.ms)) {
      earliestNext = { ms: m.nextMs, local: m.nextLocal };
    }
  }

  const nextSub = earliestNext
    ? t('ccNextPostAt', { time: formatTime12h(earliestNext.local) })
    : t('noNextPlanned');
  const failSub =
    attentionCount > 0
      ? t('heroSystemAttention', { n: attentionCount })
      : failedToday > 0
        ? t('ccFailedPostsSub', { n: failedToday })
        : t('ccZeroErrors');

  return `
    <section class="stats" aria-label="KPI Summary">
      <article class="stat tone-bl">
        <div class="stat-lbl"><span class="kpi-full">${esc(t('statConnectedPages'))}</span><span class="kpi-short">${esc(t('kpiPagesShort'))}</span><i></i></div>
        <strong class="ltr tabular" data-countup="${(pages || []).length}">${(pages || []).length}</strong>
        <p>${esc(t('ccActivePausedCount', { active: activeCount, paused: pausedCount }))}</p>
      </article>
      <article class="stat tone-gr">
        <div class="stat-lbl"><span class="kpi-full">${esc(t('statPostsToday'))}</span><span class="kpi-short">${esc(t('kpiPostedShort'))}</span><i></i></div>
        <strong class="ltr tabular" data-countup="${postedToday}">${postedToday}</strong>
        <p>${esc(t('ccOfPlanned', { posted: postedToday, total: plannedToday }))}</p>
      </article>
      <article class="stat tone-ac">
        <div class="stat-lbl"><span class="kpi-full">${esc(t('statRemainingPending'))}</span><span class="kpi-short">${esc(t('kpiPendingShort'))}</span><i></i></div>
        <strong class="ltr tabular" data-countup="${pendingToday}">${pendingToday}</strong>
        <p>${esc(nextSub)}</p>
      </article>
      <article class="stat tone-rd">
        <div class="stat-lbl"><span class="kpi-full">${esc(t('statFailedToday'))}</span><span class="kpi-short">${esc(t('kpiFailedShort'))}</span><i></i></div>
        <strong class="ltr tabular" data-countup="${failedToday}">${failedToday}</strong>
        <p>${esc(failSub)}</p>
      </article>
    </section>
  `;
}

export function buildFlowModel(pages, repostSources, lang) {
  const t = (k, v) => translate(lang, k, v);

  const leftNodes = [
    {
      key: 'drive',
      label: 'Google Drive',
      sub: t('ccPrimarySource'),
      tone: 'bl',
      icon: icons.drive(),
      prime: true,
    },
  ];
  const seenKeys = new Set(['drive']);
  for (const src of repostSources || []) {
    if (leftNodes.length >= 4) break;
    const pm = getPlatformMeta(src.platform);
    if (seenKeys.has(pm.key)) continue;
    seenKeys.add(pm.key);
    leftNodes.push({
      key: pm.key,
      label: src.name ? src.name.slice(0, 22) : pm.label,
      sub: pm.label,
      tone: pm.tone,
      icon: pm.icon,
      prime: false,
    });
  }
  const fallbackPlatforms = [
    { key: 'yt', label: 'YouTube', sub: t('ccYtSub'), tone: 'yt', icon: icons.youtube() },
    { key: 'tt', label: 'TikTok', sub: t('ccTtSub'), tone: 'bl', icon: icons.tiktok() },
    { key: 'ig', label: 'Instagram', sub: t('ccIgSub'), tone: 'am', icon: icons.instagram() },
  ];
  for (const fp of fallbackPlatforms) {
    if (leftNodes.length >= 4) break;
    if (!seenKeys.has(fp.key)) {
      seenKeys.add(fp.key);
      leftNodes.push({ ...fp, prime: false });
    }
  }

  const sortedPages = [...(pages || [])].sort((a, b) => {
    const ar = a.status === 'active' ? 0 : a.status === 'needs_attention' ? 1 : 2;
    const br = b.status === 'active' ? 0 : b.status === 'needs_attention' ? 1 : 2;
    if (ar !== br) return ar - br;
    const ma = getCombinedPageTodayMetrics(a, repostSources);
    const mb = getCombinedPageTodayMetrics(b, repostSources);
    return (ma.nextMs ?? Number.MAX_SAFE_INTEGER) - (mb.nextMs ?? Number.MAX_SAFE_INTEGER);
  });

  const visiblePages = sortedPages.slice(0, 4).map((p, idx) => {
    const metrics = getCombinedPageTodayMetrics(p, repostSources);
    return {
      key: `p${idx}`,
      pageId: p.id,
      name: p.name,
      pictureUrl: p.picture_url || '',
      sub: `${metrics.posted}/${metrics.total || p.daily_cap || 0}`,
      status: p.status,
    };
  });

  const extraPagesCount = Math.max(0, (pages || []).length - visiblePages.length);
  return { leftNodes, visiblePages, extraPagesCount };
}

export function renderAutomationFlowPanel(pages, repostSources, globalPause, lang) {
  const t = (k, v) => translate(lang, k, v);
  const { leftNodes, visiblePages, extraPagesCount } = buildFlowModel(pages, repostSources, lang);

  const leftCount = leftNodes.length;
  const rightNodes = visiblePages.length > 0
    ? visiblePages
    : [{ key: 'p0', pageId: 0, name: t('navPages'), sub: '0/0', pictureUrl: '', status: 'paused' }];
  const rightCount = rightNodes.length;

  const leftTracks = leftNodes
    .map((n, i) => {
      const y = (((i + 0.5) / leftCount) * 310).toFixed(1);
      return `<path class="track" d="M0,${y} C60,${y} 60,155 120,155"/>`;
    })
    .join('');

  const leftGlows = leftNodes
    .map((n, i) => {
      const y = (((i + 0.5) / leftCount) * 310).toFixed(1);
      return `<path id="gl-${esc(n.key)}" class="glow" d="M0,${y} C60,${y} 60,155 120,155" pathLength="100" stroke-dasharray="18 200" stroke-dashoffset="18"/>`;
    })
    .join('');

  const rightTracks = rightNodes
    .map((n, j) => {
      const y = (((j + 0.5) / rightCount) * 310).toFixed(1);
      return `<path class="track" d="M0,155 C60,155 60,${y} 120,${y}"/>`;
    })
    .join('');

  const rightGlows = rightNodes
    .map((n, j) => {
      const y = (((j + 0.5) / rightCount) * 310).toFixed(1);
      return `<path id="go-${esc(n.key)}" class="glow outg" d="M0,155 C60,155 60,${y} 120,${y}" pathLength="100" stroke-dasharray="18 200" stroke-dashoffset="18"/>`;
    })
    .join('');

  return `
    <section class="panel flow-panel" aria-label="${esc(t('ccFlowTitle'))}">
      <div class="ph">
        <div>
          <h2>${esc(t('ccFlowTitle'))}</h2>
          <p>${esc(t('ccFlowSub'))}</p>
        </div>
        <span class="ml bdg ${globalPause ? 'r' : 'g'}">${esc(globalPause ? t('ccPausedBadge') : t('ccLiveBadge'))}</span>
      </div>

      <div class="flow-stage" id="flowStage">
        <div class="flow-col">
          ${leftNodes
            .map(
              (n) => `
            <div class="fn ${n.prime ? 'prime' : ''}" data-src="${esc(n.key)}">
              <span class="fn-ic tone-${esc(n.tone)}">${n.icon}</span>
              <span class="fn-tx">
                <b>${esc(n.label)}</b>
                <small>${esc(n.sub)}</small>
              </span>
            </div>`
            )
            .join('')}
        </div>

        <svg class="wire" viewBox="0 0 120 310" preserveAspectRatio="none" aria-hidden="true">
          ${leftTracks}
          ${leftGlows}
        </svg>

        <div class="flow-vert-wire" id="vWireIn" aria-hidden="true"><i></i></div>

        <div class="eng" id="eng">
          <span class="eng-r"></span>
          <span class="eng-r two"></span>
          <span class="eng-orb"></span>
          <span class="eng-orb two"></span>
          <div class="eng-core">
            ${icons.bolt()}
            <b>${esc(t('ccEngineName'))}</b>
            <small id="engStatus">${esc(globalPause ? t('ccPausedBadge') : t('ccEngineScanning'))}</small>
          </div>
        </div>

        <div class="flow-vert-wire outg" id="vWireOut" aria-hidden="true"><i></i></div>

        <svg class="wire" viewBox="0 0 120 310" preserveAspectRatio="none" aria-hidden="true">
          ${rightTracks}
          ${rightGlows}
        </svg>

        <div class="flow-col">
          ${rightNodes
            .map(
              (p) => `
            <div class="fn fp ${p.pageId ? 'is-clickable' : ''}" data-fp="${esc(p.key)}" ${p.pageId ? `role="button" tabindex="0" data-action="open-drawer" data-id="${p.pageId}" data-drawer-tab="schedule"` : ''}>
              <span class="fn-av">
                <span>${esc(getInitials(p.name))}</span>
                ${p.pictureUrl ? `<img src="${esc(p.pictureUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ''}
              </span>
              <span class="fn-tx">
                <b>${esc(p.name)}</b>
                <small class="ltr tabular">${esc(p.sub)}</small>
              </span>
              <i class="fn-led"></i>
            </div>`
            )
            .join('')}
          ${
            extraPagesCount > 0
              ? `<button type="button" class="flow-more-badge" data-tab="pages">${esc(t('ccFlowMorePages', { n: extraPagesCount }))}</button>`
              : ''
          }
        </div>
      </div>

      <div class="flow-status">
        <span class="bdg ${globalPause ? 'a' : 'p'}" id="fBdg">${esc(globalPause ? t('ccPausedBadge') : t('ccFlowDownloading'))}</span>
        <div class="fs-msg" id="fMsg">${esc(t('ccFlowWaiting'))}</div>
        <div class="pbar"><i id="fBar"></i></div>
        <span class="pct ltr tabular" id="fPct">0%</span>
      </div>
    </section>
  `;
}

/* ==========================================================================
   Pages Directory — Clean SaaS Cards (Full Page Names, Source Chips, Combined Today Counts)
   ========================================================================== */
export function renderPagesDirectory(
  allPages,
  filteredPages,
  pagesSlice,
  curPage,
  pageSize,
  statusFilter,
  searchTerm,
  accounts,
  repostSources,
  lang,
  busyMap,
  isAdmin = false
) {
  const t = (k, v) => translate(lang, k, v);
  const totalCount = allPages.length;
  const activeCount = allPages.filter((p) => p.status === 'active').length;
  const pausedCount = allPages.filter((p) => p.status === 'paused').length;
  const attCount = allPages.filter((p) => getCombinedPageTodayMetrics(p, repostSources).attention).length;

  return `
    <div class="stack view-enter pages-view">
      <div class="vh">
        <div>
          <h1>${esc(t('navPages'))}</h1>
          <p>${esc(t('ccPagesSub'))}</p>
        </div>
        <div class="vh-r">
          ${isAdmin ? `<button type="button" class="btn" id="pagesGoServersBtn">${icons.server()}<span>${esc(t('navServers'))}</span></button>` : ''}
          ${totalCount > 0 ? `<button type="button" class="btn acc" id="pagesGoAccountsBtn">${icons.plus()}<span>${esc(t('addPageAction'))}</span></button>` : ''}
        </div>
      </div>

      <div class="sum-grid">
        <div class="sum-c tone-bl">
          <div class="sum-copy">
            <span><span class="kpi-full">${esc(t('statConnectedPages'))}</span><span class="kpi-short">${esc(t('kpiPagesShort'))}</span></span>
            <small>${esc(t('ccAcrossAccounts', { n: (accounts || []).length }))}</small>
          </div>
          <strong class="ltr tabular">${totalCount}</strong>
        </div>
        <div class="sum-c tone-gr">
          <div class="sum-copy">
            <span><span class="kpi-full">${esc(t('ccTabActive'))}</span><span class="kpi-short">${esc(t('sumShortActive'))}</span></span>
            <small>${esc(t('ccAutomationEnabled'))}</small>
          </div>
          <strong class="ltr tabular">${activeCount}</strong>
        </div>
        <div class="sum-c tone-am">
          <div class="sum-copy">
            <span><span class="kpi-full">${esc(t('ccTabPaused'))}</span><span class="kpi-short">${esc(t('sumShortPaused'))}</span></span>
            <small>${esc(t('ccPublishingStopped'))}</small>
          </div>
          <strong class="ltr tabular">${pausedCount}</strong>
        </div>
        <div class="sum-c tone-rd">
          <div class="sum-copy">
            <span><span class="kpi-full">${esc(t('statAttention'))}</span><span class="kpi-short">${esc(t('sumShortAttention'))}</span></span>
            <small>${esc(attCount > 0 ? t('heroSystemAttention', { n: attCount }) : t('ccZeroErrors'))}</small>
          </div>
          <strong class="ltr tabular">${attCount}</strong>
        </div>
      </div>

      <div class="tb">
        <div class="srch">
          ${icons.search()}
          <input id="pagesSearchInput" type="search" placeholder="${esc(t('ccSearchPagesHint'))}" value="${esc(searchTerm || '')}" />
        </div>
        <div class="tabs" id="pgTabs">
          <button type="button" class="tab ${!statusFilter ? 'on' : ''}" data-action="set-pages-tab" data-val="">${esc(t('ccTabAll'))} <em>${totalCount}</em></button>
          <button type="button" class="tab ${statusFilter === 'active' ? 'on' : ''}" data-action="set-pages-tab" data-val="active">${esc(t('ccTabActive'))} <em>${activeCount}</em></button>
          <button type="button" class="tab ${statusFilter === 'paused' ? 'on' : ''}" data-action="set-pages-tab" data-val="paused">${esc(t('ccTabPaused'))} <em>${pausedCount}</em></button>
          <button type="button" class="tab ${statusFilter === 'attention' ? 'on' : ''}" data-action="set-pages-tab" data-val="attention">${esc(t('ccTabAttention'))} <em>${attCount}</em></button>
        </div>
      </div>

      ${
        totalCount === 0
          ? `<div class="panel empty-state">
              ${illustrations.noPages()}
              <h3>${esc(t('noPagesYet'))}</h3>
              <p class="muted mw-440">${esc(t('noPagesHint'))}</p>
              <button type="button" class="btn acc" id="emptyGoAccountsBtn">${icons.plus()}<span>${esc(t('addFirstPageCta'))}</span></button>
            </div>`
          : filteredPages.length === 0
            ? `<div class="panel empty-state">
                ${illustrations.noSearch()}
                <p class="muted">${esc(t('noFilterMatches'))}</p>
              </div>`
            : `<section class="panel">
                <div class="flat-list no-outer-border" id="pgList">
                  ${pagesSlice
                    .map((p) => {
                      const srcInfo = getPageSourceInfo(p, repostSources, lang);
                      const metrics = getCombinedPageTodayMetrics(p, repostSources);
                      const dotTone = metrics.attention ? 'rd' : p.status === 'paused' ? 'am' : 'gr';
                      const isPaused = p.status === 'paused';
                      const pauseBusy = busyMap.has(`pause:${p.id}`);
                      const postActionAttr = srcInfo.mode === 'repost' && srcInfo.primaryRepost
                        ? `data-action="confirm-repost-now" data-id="${srcInfo.primaryRepost.id}" data-name="${esc(srcInfo.primaryRepost.name || p.name)}"`
                        : `data-action="confirm-post-now" data-id="${p.id}" data-name="${esc(p.name)}"`;
                      const postBusy = srcInfo.mode === 'repost' && srcInfo.primaryRepost
                        ? busyMap.has(`repost-post:${srcInfo.primaryRepost.id}`)
                        : busyMap.has(`post:${p.id}`);
                      const nextLabel = metrics.nextLocal
                        ? formatTime12h(metrics.nextLocal)
                        : metrics.hasInstant
                          ? t('instantOnBadge')
                          : t('noNextPlanned');
                      const activeError = p.last_error || srcInfo.primaryRepost?.last_error || '';

                      return `
                        <div class="flat-row page-row tone-${dotTone}" data-page-id="${p.id}">
                          <div class="flat-row-header">
                            <div class="flat-row-main">
                              ${renderAvatar(p.name, p.picture_url, 'md', dotTone)}
                              <div class="min-w-0 flex-1">
                                <strong class="row-title" dir="auto">${esc(p.name)}</strong>
                                <div class="page-sub-acct muted small-text"><span dir="auto">${esc(p.account_name)}</span><span class="hide-sm" dir="ltr"> · ${esc(p.timezone)}</span></div>
                                <div class="page-meta-chips tabular">
                                  <span class="meta-chip tone-${esc(srcInfo.tone)}">${srcInfo.icon || ''}<span dir="auto">${esc(srcInfo.chipText)}</span></span>
                                  <span class="meta-chip"><span>${metrics.posted}/${metrics.total} ${esc(t('kpiPostedShort'))}</span></span>
                                  <span class="meta-chip"><span dir="ltr">${esc(nextLabel)}</span></span>
                                </div>
                              </div>
                            </div>

                            <div class="flat-row-status">
                              ${renderStatusBadge(metrics.attention ? 'needs_attention' : p.status, t(`status_${metrics.attention ? 'needs_attention' : p.status}`))}
                              <button
                                type="button"
                                class="sw ${isPaused ? '' : 'on'}"
                                data-action="toggle-pause"
                                data-id="${p.id}"
                                data-paused="${isPaused ? '1' : '0'}"
                                aria-label="${esc(isPaused ? t('resumePage') : t('pausePage'))}"
                                ${pauseBusy ? 'disabled' : ''}
                              ></button>
                            </div>
                          </div>

                          ${activeError ? `<div class="field-error page-full-error small-text" dir="auto">${esc(activeError)}</div>` : ''}

                          <div class="flat-row-actions">
                            <button type="button" class="btn sm" data-action="open-drawer" data-id="${p.id}" data-drawer-tab="schedule" title="${esc(t('drawerTabSchedule'))}">
                              ${icons.sliders()}<span>${esc(t('drawerTabSchedule'))}</span>
                            </button>
                            <button type="button" class="btn sm" data-action="open-drawer" data-id="${p.id}" data-drawer-tab="source" title="${esc(t('configureSourceBtn'))}">
                              ${icons.folder()}<span class="desk-only-inline">${esc(t('configureSourceBtn'))}</span><span class="mob-only-inline">${esc(t('sourceShortBtn'))}</span>
                            </button>
                            ${
                              srcInfo.mode !== 'none'
                                ? `<button type="button" class="btn sm" ${postActionAttr} ${postBusy ? 'disabled' : ''} title="${esc(t('postNow'))}">
                                     ${postBusy ? icons.spinner() : icons.send()}<span class="desk-only-inline">${esc(t('postNow'))}</span><span class="mob-only-inline">${esc(t('postNowShortBtn'))}</span>
                                   </button>`
                                : ''
                            }
                            <button type="button" class="btn sm danger" data-action="confirm-delete-page" data-id="${p.id}" data-name="${esc(p.name)}" aria-label="${esc(t('deleteBtn'))}">
                              ${icons.trash()}
                            </button>
                          </div>
                        </div>`;
                    })
                    .join('')}
                </div>
                ${renderPaginationBar(filteredPages.length, curPage, pageSize, 'pages', lang)}
              </section>`
      }
    </div>
  `;
}

function renderScheduleVisualBar(slots, jitterMinutes, lang) {
  const jitter = Math.max(0, Number(jitterMinutes) || 0);
  const pins = (slots || [])
    .map((s) => {
      const m = minutesFromHHMM(s);
      if (m === null) return '';
      const pct = (m / 1440) * 100;
      const jPct = (jitter / 1440) * 100;
      const startPct = Math.max(0, pct - jPct);
      const widthPct = Math.min(100 - startPct, pct + jPct - startPct);
      return `
        ${jitter > 0 ? `<span class="sched-jitter" data-left="${startPct.toFixed(1)}" data-width="${widthPct.toFixed(1)}"></span>` : ''}
        <span class="sched-pin" data-left="${pct.toFixed(1)}" title="${esc(formatTime12h(s))}"></span>
      `;
    })
    .join('');

  return `
    <div class="sched-visual-box">
      <div class="muted small-text">${esc(translate(lang, 'schedule24hBar'))}</div>
      <div class="sched-track ltr">${pins}</div>
      <div class="sched-hours ltr tabular"><span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>12 AM</span></div>
    </div>
  `;
}

function renderStepper(id, label, value, min, max) {
  return `
    <div class="field-wrap">
      <label for="${esc(id)}">${esc(label)}</label>
      <div class="stepper ltr">
        <button type="button" class="stepper-btn" data-action="step" data-target="${esc(id)}" data-delta="-1" data-min="${min}" data-max="${max}" aria-label="Decrease ${esc(label)}">${icons.minus()}</button>
        <input id="${esc(id)}" type="number" min="${min}" max="${max}" class="input ltr tabular" value="${value}" />
        <button type="button" class="stepper-btn" data-action="step" data-target="${esc(id)}" data-delta="1" data-min="${min}" data-max="${max}" aria-label="Increase ${esc(label)}">${icons.plus()}</button>
      </div>
    </div>
  `;
}

export function renderPageDrawer(drawer, driveInfo, driveFolders, uploadServers, repostSources, lang, busyMap, isAdmin = false) {
  if (!drawer) return '';
  const t = (k, v) => translate(lang, k, v);

  if (drawer.loading) {
    return `
      <div class="drawer-backdrop" data-action="close-drawer-backdrop">
        <aside class="drawer" role="dialog" aria-modal="true" aria-label="Page details">
          <div class="drawer-header">
            <div class="skeleton-line w-40"></div>
            <button type="button" class="ico-btn" data-action="close-drawer" aria-label="${esc(t('closeBtn'))}">${icons.close()}</button>
          </div>
          <div class="drawer-body stack">
            <div class="skeleton-line w-80"></div>
            <div class="skeleton-line w-100 h-skel-xl"></div>
          </div>
        </aside>
      </div>
    `;
  }

  const p = drawer.page;
  const activeTab = drawer.tab === 'drive' ? 'source' : drawer.tab;
  const folders = driveFolders || [];
  const capObj = folders.find((f) => f.id === p.captions_folder_id);
  const medObj = folders.find((f) => f.id === p.media_folder_id);
  const hasViewOnly = (capObj && !capObj.canEdit) || (medObj && !medObj.canEdit);
  const isCustomTz = !COMMON_TIMEZONES.includes(p.timezone);
  const saving = busyMap.has(`save:${p.id}`);
  const syncing = busyMap.has(`sync:${p.id}`);
  const linkedReposts = getPageRepostSources(p, repostSources);
  const srcInfo = getPageSourceInfo(p, repostSources, lang);

  let tabContent = '';

  if (activeTab === 'schedule') {
    const effectiveCap = drawer.customCap ? p.daily_cap : Math.max(1, drawer.slots.length || 1);
    const summaryText = buildScheduleSummary(
      {
        slots: drawer.slots,
        jitter: p.jitter_minutes,
        dailyCap: effectiveCap,
        minGap: p.min_gap_minutes,
        rampEnabled: p.ramp_up_enabled,
        rampStart: p.ramp_start,
      },
      lang
    );

    const period = drawer.newSlotPeriod === 'AM' ? 'AM' : 'PM';
    const selHour = Number(drawer.newSlotHour || 8);
    const selMin = Number(drawer.newSlotMinute ?? 0);

    tabContent = `
      <form id="drawerScheduleForm" class="stack">
        ${drawer.formError ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(drawer.formError)}</span></div>` : ''}

        <div class="summary-pill" id="scheduleLiveSummary">
          ${icons.zap()}
          <span>${esc(summaryText)}</span>
        </div>

        ${renderScheduleVisualBar(drawer.slots, p.jitter_minutes, lang)}

        <div class="fg2">
          <div class="field-wrap">
            <label for="editPageName">${esc(t('pageNameLabel'))}</label>
            <input id="editPageName" class="input" value="${esc(p.name)}" required />
          </div>
          <div class="field-wrap">
            <label for="editPageStatus">${esc(t('pageStatusLabel'))}</label>
            <select id="editPageStatus" class="select">
              <option value="active" data-icon="check" data-tone="emerald" ${p.status === 'active' ? 'selected' : ''}>${esc(t('status_active'))}</option>
              <option value="paused" data-icon="pause" data-tone="amber" ${p.status === 'paused' ? 'selected' : ''}>${esc(t('status_paused'))}</option>
            </select>
          </div>
        </div>

        <div class="fg2">
          <div class="field-wrap">
            <label for="editTzSelect">${esc(t('timezoneLabel'))}</label>
            <select id="editTzSelect" class="select ltr" data-search="1" data-icon="clock">
              ${COMMON_TIMEZONES.map((tz) => `<option value="${esc(tz)}" data-icon="clock" ${p.timezone === tz ? 'selected' : ''}>${esc(tz)}</option>`).join('')}
              <option value="__custom__" data-icon="globe" ${isCustomTz ? 'selected' : ''}>${esc(t('customTzOption'))}</option>
            </select>
          </div>
          <div class="field-wrap ${isCustomTz ? '' : 'is-hidden'}" id="customTzWrap">
            <label for="editTzCustom">IANA Timezone</label>
            <input id="editTzCustom" class="input ltr" value="${esc(p.timezone)}" placeholder="Asia/Kabul" />
          </div>
        </div>

        <div class="field-wrap">
          <label>${esc(t('slotsLabel'))}</label>
          <div class="slot-chips">
            ${drawer.slots
              .map(
                (s, idx) => `
              <span class="slot-chip">
                <span class="ltr tabular">${esc(formatTime12h(s))}</span>
                <button type="button" data-action="remove-slot" data-idx="${idx}" aria-label="Remove ${esc(formatTime12h(s))}">×</button>
              </span>`
              )
              .join('')}
          </div>

          <div class="time12-builder ltr">
            <select id="newSlotHour" class="select time12-select" aria-label="${esc(t('hourLabel'))}">
              ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
                .map((h) => `<option value="${h}" ${selHour === h ? 'selected' : ''}>${h}</option>`)
                .join('')}
            </select>
            <span class="time12-colon">:</span>
            <select id="newSlotMinute" class="select time12-select" aria-label="${esc(t('minuteLabel'))}">
              ${Array.from({ length: 60 }, (_, m) => m)
                .map((m) => `<option value="${m}" ${selMin === m ? 'selected' : ''}>${String(m).padStart(2, '0')}</option>`)
                .join('')}
            </select>
            <div class="seg-group" role="group" aria-label="${esc(t('ampmLabel'))}">
              <button type="button" class="seg-btn ${period === 'AM' ? 'active' : ''}" data-action="set-slot-period" data-val="AM">AM</button>
              <button type="button" class="seg-btn ${period === 'PM' ? 'active' : ''}" data-action="set-slot-period" data-val="PM">PM</button>
            </div>
            <button type="button" id="addSlotBtn" class="btn sm">${icons.plus()}<span>${esc(t('addSlotBtn'))}</span></button>
          </div>

          <div class="row-start small-text muted mt-xs">
            <span>${esc(t('scheduleQuickAdd'))}:</span>
            ${['07:00', '09:00', '12:00', '17:00', '20:00', '21:00']
              .filter((q) => !drawer.slots.includes(q))
              .map(
                (q) =>
                  `<button type="button" class="filter-chip ltr tabular" data-action="quick-add-slot" data-slot="${q}">+${esc(formatTime12h(q))}</button>`
              )
              .join('')}
          </div>
          ${drawer.slotError ? `<div class="field-error">${esc(drawer.slotError)}</div>` : ''}
        </div>

        <div class="field-wrap">
          <div class="row">
            <label for="editJitter">${esc(t('slotWindowLabel'))}</label>
            <div class="chip-row">
              ${[0, 5, 10, 15]
                .map(
                  (m) => `
                <button
                  type="button"
                  class="filter-chip ${Number(p.jitter_minutes) === m ? 'active' : ''}"
                  data-action="set-jitter"
                  data-val="${m}"
                >
                  ${m === 0 ? esc(t('exactTimeZero')) : `<span class="ltr tabular">±${m}m</span>`}
                </button>`
                )
                .join('')}
            </div>
          </div>
          ${renderStepper('editJitter', t('jitterLabel'), p.jitter_minutes, 0, 180)}
        </div>

        <details class="adv-panel" id="advSchedulePanel" ${drawer.advOpen ? 'open' : ''}>
          <summary class="adv-summary">${esc(t('advancedSettings'))}</summary>
          <div class="adv-body stack">
            <div class="muted small-text">${esc(t('unlimitedAutoCapHint'))}</div>
            <div class="fg2">
              ${renderStepper('editDailyCap', t('dailyCapLabel'), effectiveCap, 1, 50)}
              ${renderStepper('editMinGap', t('minGapLabel'), p.min_gap_minutes, 0, 720)}
            </div>
            <div class="divider"></div>
            <label class="row-start cursor-pointer">
              <input id="editRampEnabled" type="checkbox" ${p.ramp_up_enabled ? 'checked' : ''} />
              <strong>${esc(t('rampUpLabel'))}</strong>
            </label>
            <div class="fg2">
              ${renderStepper('editRampStart', t('rampStartLabel'), p.ramp_start, 1, 50)}
              ${renderStepper('editRampStep', t('rampStepLabel'), p.ramp_step_days, 1, 30)}
            </div>
          </div>
        </details>

        ${
          isAdmin
            ? `<div class="server-select-box stack-sm">
          <div class="row">
            <label for="editUploadServerSelect" class="row-start label-bold">
              ${icons.server()}
              <span>${esc(t('relaySectionTitle'))}</span>
            </label>
            <button type="button" class="btn sm" data-action="go-servers-from-drawer">
              ${icons.plus()}<span>${esc(t('relayManageServersBtn'))}</span>
            </button>
          </div>
          <p class="muted small-text">${esc(t('relaySectionDesc'))}</p>
          ${(() => {
            const servers = Array.isArray(uploadServers) ? uploadServers : [];
            const mode = drawer.relayMode ?? (p.upload_server_id ? `server:${p.upload_server_id}` : p.upload_relay_url ? 'custom' : '');
            const selectedServerId = mode.startsWith('server:') ? Number(mode.slice(7)) : null;
            const selectedServer = selectedServerId ? servers.find((s) => s.id === selectedServerId) : null;

            return `
              <select id="editUploadServerSelect" class="select" data-search="1">
                <option value="" data-icon="globe" data-tone="emerald" ${mode === '' ? 'selected' : ''}>${esc(t('relayDirectDefault'))}</option>
                ${servers
                  .map(
                    (s) => `
                  <option value="server:${s.id}" data-icon="server" data-tone="sky" data-sub="${esc(s.relay_url.replace(/^https?:\/\//, ''))}" ${mode === `server:${s.id}` ? 'selected' : ''}>
                    ${esc(s.name)}
                  </option>`
                  )
                  .join('')}
                <option value="custom" data-icon="zap" data-tone="amber" ${mode === 'custom' ? 'selected' : ''}>${esc(t('relayCustomOption'))}</option>
              </select>

              ${
                selectedServer
                  ? `<div class="row-start">
                       <div class="code-box ltr flex-1">${esc(selectedServer.relay_url)}</div>
                       <button type="button" id="testRelayBtn" class="btn sm" ${busyMap.has(`test-relay:${p.id}`) ? 'disabled' : ''}>
                         ${busyMap.has(`test-relay:${p.id}`) ? icons.spinner() : icons.zap()}
                         <span>${esc(t('relayTestBtn'))}</span>
                       </button>
                     </div>
                     <div class="muted small-text">${esc(selectedServer.has_secret ? t('serverSecretProtected') : t('serverNoSecret'))} · ${esc(t('relayUsingSavedHint'))}</div>`
                  : mode === 'custom'
                    ? `<div class="stack-sm">
                         <div class="field-wrap">
                           <label for="editRelayUrl">${esc(t('relayUrlLabel'))}</label>
                           <input id="editRelayUrl" type="url" class="input ltr" value="${esc(p.upload_relay_url || '')}" placeholder="${esc(t('relayUrlPlaceholder'))}" />
                         </div>
                         <div class="field-wrap">
                           <label for="editRelaySecret">${esc(t('relaySecretLabel'))}</label>
                           <input id="editRelaySecret" type="password" class="input ltr" value="${esc(drawer.relaySecretInput || '')}" placeholder="${esc(p.has_upload_relay_secret ? t('relaySecretSavedPlaceholder') : t('relaySecretPlaceholder'))}" autocomplete="new-password" />
                         </div>
                         ${
                           p.has_upload_relay_secret
                             ? `<label class="row-start small-text cursor-pointer">
                                  <input id="clearRelaySecretCb" type="checkbox" ${drawer.clearRelaySecret ? 'checked' : ''} />
                                  <span>${esc(t('relayClearSecretBtn'))}</span>
                                </label>`
                             : ''
                         }
                         <div class="row-start">
                           <button type="button" id="testRelayBtn" class="btn sm" ${busyMap.has(`test-relay:${p.id}`) ? 'disabled' : ''}>
                             ${busyMap.has(`test-relay:${p.id}`) ? icons.spinner() : icons.zap()}
                             <span>${esc(t('relayTestBtn'))}</span>
                           </button>
                         </div>
                       </div>`
                    : `<div class="muted small-text">${esc(t('relayUsingDefaultHint'))}</div>`
              }
            `;
          })()}
          ${
            drawer.relayTestResult
              ? `<div class="inline-alert ${drawer.relayTestResult.ok ? 'inline-alert-success' : 'inline-alert-danger'}">
                   ${drawer.relayTestResult.ok ? icons.checkCircle() : icons.xCircle()}
                   <span>${esc(drawer.relayTestResult.message)}</span>
                 </div>`
              : ''
          }
        </div>`
            : ''
        }

        <div class="drawer-sticky-footer">
          <button type="submit" class="btn acc" ${saving ? 'disabled' : ''}>
            ${saving ? icons.spinner() : icons.check()}
            <span>${esc(t('saveBtn'))}</span>
          </button>
          <button type="button" class="btn danger" data-action="confirm-delete-page" data-id="${p.id}" data-name="${esc(p.name)}">
            ${icons.trash()}
            <span>${esc(t('deleteBtn'))}</span>
          </button>
        </div>
      </form>
    `;
  } else if (activeTab === 'source') {
    const driveMode = driveInfo?.mode || 'none';
    const defaultSourceMode = srcInfo.mode === 'none' ? 'drive' : srcInfo.mode;
    const sourceMode = drawer.sourceMode || defaultSourceMode;
    const showDriveSection = sourceMode === 'drive' || sourceMode === 'both';
    const showRepostSection = sourceMode === 'repost' || sourceMode === 'both';

    tabContent = `
      <div class="stack">
        <div class="stack-sm">
          <strong>${esc(t('chooseSourceTitle'))}</strong>
          <p class="muted small-text">${esc(t('chooseSourceDesc'))}</p>
          <div class="seg-group" role="tablist" aria-label="${esc(t('chooseSourceTitle'))}">
            <button type="button" role="tab" aria-selected="${sourceMode === 'drive'}" class="seg-btn ${sourceMode === 'drive' ? 'active' : ''}" data-action="set-drawer-source-mode" data-val="drive">
              ${icons.drive()}<span>${esc(t('sourceModeDrive'))}</span>
            </button>
            <button type="button" role="tab" aria-selected="${sourceMode === 'repost'}" class="seg-btn ${sourceMode === 'repost' ? 'active' : ''}" data-action="set-drawer-source-mode" data-val="repost">
              ${icons.repeat()}<span>${esc(t('sourceModeRepost'))}</span>
            </button>
            <button type="button" role="tab" aria-selected="${sourceMode === 'both'}" class="seg-btn ${sourceMode === 'both' ? 'active' : ''}" data-action="set-drawer-source-mode" data-val="both">
              ${icons.sparkles()}<span>${esc(t('sourceModeBoth'))}</span>
            </button>
          </div>
        </div>

        ${
          showDriveSection
            ? `<div class="server-select-box stack">
                ${
                  driveMode === 'service_account'
                    ? `<div class="stack-sm">
                        <strong>${esc(t('driveStep1Title'))}</strong>
                        <p class="muted small-text">${esc(t('driveStep1Hint'))}</p>
                        <div class="row-start">
                          <div class="code-box ltr flex-1">${esc(driveInfo.serviceAccountEmail)}</div>
                          <button type="button" class="btn sm" id="copySaEmailBtn">${icons.copy()}<span>${esc(t('copyEmailBtn'))}</span></button>
                        </div>
                      </div><div class="divider"></div>`
                    : driveMode === 'none'
                      ? `<div class="inline-alert inline-alert-warn">
                          ${icons.alertTriangle()}
                          <div class="row flex-1">
                            <span>${esc(driveInfo?.error || t('googleNotConnected'))}</span>
                            ${driveInfo?.googleOAuthAvailable ? `<a href="/auth/google/start" data-google-oauth="1" class="btn sm">${icons.google()}<span>${esc(t('signInGoogleBtn'))}</span></a>` : ''}
                          </div>
                        </div>`
                      : ''
                }

                <div class="row">
                  <strong>${esc(t('driveStep2Title'))}</strong>
                  <button type="button" class="btn sm" id="loadFoldersBtn" ${drawer.driveFoldersLoading || !driveInfo?.configured ? 'disabled' : ''}>
                    ${drawer.driveFoldersLoading ? icons.spinner() : icons.refresh()}
                    <span>${esc(t('loadFoldersBtn'))}</span>
                  </button>
                </div>
                ${drawer.driveError ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(drawer.driveError)}</span></div>` : ''}
                ${hasViewOnly ? `<div class="inline-alert inline-alert-warn">${icons.alertTriangle()}<span>${esc(t('viewOnlyWarning'))}</span></div>` : ''}

                <div class="field-wrap">
                  <label for="editCaptionsFolder">${esc(t('captionsFolderLabel'))}</label>
                  <select id="editCaptionsFolder" class="select" data-search="1" data-icon="folder">
                    <option value="">${esc(t('selectFolderOption'))}</option>
                    ${p.captions_folder_id && !capObj ? `<option value="${esc(p.captions_folder_id)}" data-icon="folder" selected>${esc(p.captions_folder_name || p.captions_folder_id)}</option>` : ''}
                    ${folders.map((f) => `<option value="${esc(f.id)}" data-name="${esc(f.name)}" data-icon="folder" data-tone="${f.canEdit ? 'emerald' : 'amber'}" ${p.captions_folder_id === f.id ? 'selected' : ''}>${esc(f.name)}${f.canEdit ? '' : ' (View-only)'}</option>`).join('')}
                  </select>
                </div>

                <div class="field-wrap">
                  <label for="editMediaFolder">${esc(t('mediaFolderLabel'))}</label>
                  <select id="editMediaFolder" class="select" data-search="1" data-icon="folder">
                    <option value="">${esc(t('selectFolderOption'))}</option>
                    ${p.media_folder_id && !medObj ? `<option value="${esc(p.media_folder_id)}" data-icon="folder" selected>${esc(p.media_folder_name || p.media_folder_id)}</option>` : ''}
                    ${folders.map((f) => `<option value="${esc(f.id)}" data-name="${esc(f.name)}" data-icon="folder" data-tone="${f.canEdit ? 'emerald' : 'amber'}" ${p.media_folder_id === f.id ? 'selected' : ''}>${esc(f.name)}${f.canEdit ? '' : ' (View-only)'}</option>`).join('')}
                  </select>
                </div>

                <div>
                  <button type="button" id="saveDriveFoldersBtn" class="btn acc" ${saving ? 'disabled' : ''}>
                    ${saving ? icons.spinner() : icons.check()}
                    <span>${esc(t('saveBtn'))}</span>
                  </button>
                </div>
              </div>`
            : ''
        }

        ${
          showRepostSection
            ? `<div class="server-select-box stack">
                <div class="row">
                  <strong>${esc(t('sourceLinkedRepostsTitle'))} (${linkedReposts.length})</strong>
                  <button type="button" class="btn sm ${sourceMode === 'repost' ? 'acc' : ''}" data-action="open-repost-wizard-for-page" data-id="${p.id}">
                    ${icons.plus()}<span>${esc(t('addRepostForPageBtn'))}</span>
                  </button>
                </div>
                ${
                  linkedReposts.length > 0 && !srcInfo.hasDrive
                    ? `<div class="inline-alert inline-alert-success">${icons.checkCircle()}<span>${esc(t('sourceRepostOnlyReady'))}</span></div>`
                    : ''
                }
                ${
                  linkedReposts.length === 0
                    ? `<div class="muted small-text">${esc(t('sourceNoRepostLinked'))}</div>`
                    : `<div class="flat-list">
                        ${linkedReposts
                          .map((r) => {
                            const pm = getPlatformMeta(r.platform);
                            const isStopped = r.status !== 'active';
                            return `
                              <div class="flat-row">
                                <div class="row-start min-w-0 flex-1">
                                  <span class="sq tone-${esc(pm.tone)}">${pm.icon}</span>
                                  <div class="min-w-0 flex-1">
                                    <strong>${esc(formatChannelHandle(r))}</strong>
                                    <div class="muted small-text ltr tabular">
                                      ${esc(pm.label)} · ${Number(r.posted_items_count || 0)} ${esc(t('repostPostedLabel'))} · ${Number(r.queued_count || 0)} ${esc(t('repostQueuedLabel'))}
                                    </div>
                                  </div>
                                </div>
                                <div class="row-start">
                                  ${renderStatusBadge(r.status, t(`status_${r.status}`))}
                                  <button type="button" class="btn sm" data-action="sync-repost-source" data-id="${r.id}">${icons.refresh()}</button>
                                  <button type="button" class="btn sm" data-action="edit-repost-source" data-id="${r.id}">${icons.edit()}</button>
                                  <button type="button" class="sw ${isStopped ? '' : 'on'}" data-action="toggle-repost-pause" data-id="${r.id}" data-paused="${isStopped ? '1' : '0'}" aria-label="Toggle"></button>
                                </div>
                              </div>`;
                          })
                          .join('')}
                      </div>`
                }
              </div>`
            : ''
        }
      </div>
    `;
  } else if (activeTab === 'preview') {
    const pv = drawer.preview;
    tabContent = `
      <div class="stack">
        <div class="row">
          <strong>${esc(t('previewTitle'))}</strong>
          <div class="row-start">
            <button type="button" class="btn sm" data-action="sync-page-drive" data-id="${p.id}" ${syncing ? 'disabled' : ''}>
              ${syncing ? icons.spinner() : icons.refresh()}
              <span>${esc(t('syncDriveBtn'))}</span>
            </button>
            <button type="button" class="btn sm" id="refreshPreviewBtn" ${drawer.previewLoading ? 'disabled' : ''}>
              ${drawer.previewLoading ? icons.spinner() : icons.eye()}
              <span>${esc(t('runPreviewBtn'))}</span>
            </button>
          </div>
        </div>

        ${
          drawer.previewLoading
            ? `<div class="skeleton-line w-100 h-skel-lg"></div>`
            : drawer.previewError
              ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(drawer.previewError)}</span></div>`
              : pv
                ? `
              <div class="inline-alert ${pv.ready ? 'inline-alert-success' : 'inline-alert-warn'}">
                ${pv.ready ? icons.checkCircle() : icons.alertTriangle()}
                <strong>${esc(pv.ready ? t('previewReady') : t('previewNotReady'))}</strong>
              </div>
              ${pv.warnings?.length ? `<div class="stack-sm"><strong>${esc(t('previewWarnings'))}</strong><ul class="muted small-text warn-list">${pv.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
              ${
                pv.pair
                  ? `<div class="stack-sm server-select-box">
                      <div><strong>${esc(t('previewFile'))}:</strong> <span class="ltr">${esc(pv.pair.fileName)}</span> · <span class="muted">${esc(pv.pair.mediaType)}, ${(pv.pair.sizeBytes / (1024 * 1024)).toFixed(2)} MB</span></div>
                      <div><strong>${esc(t('previewCaptionNum'))}:</strong> <span class="ltr">#${pv.pair.number}</span></div>
                      <div class="code-box pre-wrap">${esc(pv.pair.captionText)}</div>
                    </div>`
                  : ''
              }
              ${pv.orphanFiles?.length ? `<div class="small-text"><strong>${esc(t('previewOrphanFiles'))}:</strong> <span class="ltr muted">${pv.orphanFiles.map((o) => esc(o.name)).join(', ')}</span></div>` : ''}
              ${pv.orphanCaptions?.length ? `<div class="small-text"><strong>${esc(t('previewOrphanCaptions'))}:</strong> <span class="ltr muted">${pv.orphanCaptions.map((c) => `#${c.number}`).join(', ')}</span></div>` : ''}
            `
                : ''
        }

        <div class="divider"></div>
        <div class="row">
          <strong>${esc(t('blockedModalTitle'))} (${drawer.blockedFiles.length})</strong>
          ${drawer.blockedFiles.length > 0 ? `<button type="button" class="btn sm" id="drawerUnblockAllBtn">${esc(t('unblockAllBtn'))}</button>` : ''}
        </div>
        ${
          drawer.blockedFiles.length === 0
            ? `<div class="muted small-text">${esc(t('noBlockedFiles'))}</div>`
            : `<div class="flat-list">${drawer.blockedFiles
                .map(
                  (f) => `
                  <div class="flat-row">
                    <div class="min-w-0">
                      <strong class="ltr">${esc(f.file_name)}</strong>
                      <div class="muted small-text">${esc(f.reason || '')}</div>
                    </div>
                    <button type="button" class="btn sm" data-action="unblock-one" data-file-id="${esc(f.file_id)}">${esc(t('unblockOneBtn'))}</button>
                  </div>`
                )
                .join('')}</div>`
        }
      </div>
    `;
  } else if (activeTab === 'history') {
    const plans = drawer.recentPlans || [];
    const evs = drawer.recentEvents || [];
    tabContent = `
      <div class="stack">
        <div class="row">
          <strong>${esc(t('recentPlansTitle'))}</strong>
          <button type="button" class="btn sm" data-action="retry-failed" data-id="${p.id}">
            ${icons.refresh()}<span>${esc(t('retryFailed'))}</span>
          </button>
        </div>
        ${
          plans.length === 0
            ? `<div class="muted small-text">${esc(t('noHistoryYet'))}</div>`
            : `<div class="flat-list">${plans
                .map((r) => {
                  const st = r.status === 'pending' && Number(r.attempts) > 0 ? 'retrying' : r.status;
                  const lbl = st === 'retrying' ? `${t('slot_retrying')} (${r.attempts}/5)` : t(`slot_${r.status}`);
                  return `
                    <div class="flat-row">
                      <div class="min-w-0">
                        <div class="row-start">
                          <span class="ltr tabular"><strong>${esc(r.local_date)} · ${esc(formatTime12h(r.planned_local))}</strong></span>
                          ${renderStatusBadge(st, lbl)}
                        </div>
                        ${r.file_name ? `<div class="muted small-text ltr">${esc(r.file_name)}</div>` : ''}
                        ${r.error ? `<div class="field-error">${esc(r.error)}</div>` : ''}
                      </div>
                      <span class="muted small-text" title="${esc(formatExactUtc(r.finished_at || r.planned_utc))}">
                        ${esc(formatRelativeTime(r.finished_at || r.planned_utc, lang))}
                      </span>
                    </div>`;
                })
                .join('')}</div>`
        }

        <div class="divider"></div>
        <strong>${esc(t('recentEventsTitle'))}</strong>
        ${
          evs.length === 0
            ? `<div class="muted small-text">${esc(t('noHistoryYet'))}</div>`
            : `<div class="flat-list">${evs
                .map(
                  (ev) => `
                  <div class="flat-row-col">
                    <div class="row">
                      ${renderStatusBadge(ev.level, t(`level_${ev.level}`))}
                      <span class="muted small-text" title="${esc(formatExactUtc(ev.created_at))}">${esc(formatRelativeTime(ev.created_at, lang))}</span>
                    </div>
                    <div class="wrap-anywhere">${esc(ev.message)}</div>
                  </div>`
                )
                .join('')}</div>`
        }
      </div>
    `;
  }

  const drawerTabs = [
    { id: 'schedule', label: t('drawerTabSchedule') },
    { id: 'source', label: t('drawerTabSource') },
    { id: 'preview', label: t('drawerTabPreview') },
    { id: 'history', label: t('drawerTabHistory') },
  ];

  return `
    <div class="drawer-backdrop" data-action="close-drawer-backdrop">
      <aside class="drawer" role="dialog" aria-modal="true" aria-label="${esc(p.name)}">
        <div class="drawer-header">
          <div class="row-start min-w-0 flex-1">
            ${renderAvatar(p.name, p.picture_url, 'md')}
            <div class="min-w-0 flex-1">
              <h2 class="drawer-title">${esc(p.name)}</h2>
              <div class="muted small-text">${esc(p.account_name)} · <span class="ltr">${esc(p.timezone)}</span></div>
            </div>
          </div>
          <button type="button" class="ico-btn" data-action="close-drawer" aria-label="${esc(t('closeBtn'))}">${icons.close()}</button>
        </div>
        <div class="drawer-tabs" role="tablist">
          ${drawerTabs
            .map(
              (tab) => `
              <button
                type="button"
                role="tab"
                aria-selected="${activeTab === tab.id ? 'true' : 'false'}"
                class="drawer-tab ${activeTab === tab.id ? 'active' : ''}"
                data-action="switch-drawer-tab"
                data-tab="${tab.id}"
              >
                ${esc(tab.label)}
              </button>`
            )
            .join('')}
        </div>
        <div class="drawer-body">${tabContent}</div>
      </aside>
    </div>
  `;
}

export function renderPostsView(state, lang, busyMap) {
  const t = (k, v) => translate(lang, k, v);
  const { pages } = state.dashboard;
  const f = state.postFilters || { status: '', pageId: '' };
  const syncingAll = busyMap.has('sync-all-posts');

  const allPosts = state.posts || [];
  const filtered = allPosts.filter((item) => {
    if (f.pageId && String(item.page_id) !== f.pageId) return false;
    if (f.status === 'pending' && item.status !== 'pending' && item.status !== 'posting') return false;
    if (f.status === 'posted' && item.status !== 'posted') return false;
    if (f.status === 'failed' && item.status !== 'failed' && item.status !== 'skipped' && item.status !== 'missed') {
      return false;
    }
    return true;
  });

  const pageSize = 25;
  const curPage = Math.max(1, Math.min(Number(state.postsPageNum || 1), Math.max(1, Math.ceil(filtered.length / pageSize))));
  const slice = filtered.slice((curPage - 1) * pageSize, curPage * pageSize);

  const pendingCnt = allPosts.filter((i) => i.status === 'pending' || i.status === 'posting').length;
  const postedCnt = allPosts.filter((i) => i.status === 'posted').length;
  const failedCnt = allPosts.filter((i) => i.status === 'failed' || i.status === 'skipped' || i.status === 'missed').length;

  return `
    <div class="stack view-enter posts-view">
      <div class="vh">
        <div>
          <h1>${esc(t('navPosts'))}</h1>
          <p>${esc(t('postsSubtitle'))}</p>
        </div>
        <div class="vh-r">
          <button type="button" id="syncAllPostsBtn" class="btn acc" ${syncingAll ? 'disabled' : ''}>
            ${syncingAll ? icons.spinner() : icons.refresh()}
            <span>${esc(t('syncAllDriveBtn'))}</span>
          </button>
        </div>
      </div>

      <div class="tb">
        <div class="tabs" role="tablist">
          ${[
            { id: '', lbl: t('postsFilterAll'), cnt: allPosts.length },
            { id: 'pending', lbl: t('postsFilterPending'), cnt: pendingCnt },
            { id: 'posted', lbl: t('postsFilterPosted'), cnt: postedCnt },
            { id: 'failed', lbl: t('postsFilterFailed'), cnt: failedCnt },
          ]
            .map(
              (tab) => `
            <button type="button" role="tab" class="tab ${f.status === tab.id ? 'on' : ''}" data-action="set-post-status" data-val="${tab.id}">
              ${esc(tab.lbl)} <em>${tab.cnt}</em>
            </button>`
            )
            .join('')}
        </div>

        <select id="postFilterPage" class="select posts-page-filter" data-search="1" aria-label="${esc(t('filterPage'))}">
          <option value="" data-icon="pages">${esc(t('allPages'))}</option>
          ${pages.map((p) => `<option value="${p.id}" data-icon="pages" data-sub="${esc(p.account_name || '')}" ${f.pageId === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
        </select>
      </div>

      <section class="panel">
        <div class="ph">
          <div>
            <h2>${esc(t('postsTitle'))}</h2>
            <p>${esc(t('retentionNote7d'))}</p>
          </div>
          <span class="ml bdg p ltr tabular">${pendingCnt} ${esc(t('postsFilterPending'))}</span>
        </div>

        ${
          filtered.length === 0
            ? `<div class="empty-state">
                ${illustrations.noPages()}
                <h3>${esc(t('postsEmptyTitle'))}</h3>
                <p class="muted mw-440">${esc(t('postsEmptyHint'))}</p>
              </div>`
            : `<div class="tbl-scroll">
                <div class="tbl-h">
                  <div>${esc(t('postsColMedia'))}</div>
                  <div>${esc(t('colFolders'))}</div>
                  <div>${esc(t('postsColPage'))}</div>
                  <div>${esc(t('postsColTime'))}</div>
                  <div>${esc(t('postsColStatus'))}</div>
                </div>
                ${slice
                  .map((post) => {
                    const st = post.status === 'pending' && Number(post.attempts) > 0 ? 'retrying' : post.status;
                    const stLbl =
                      st === 'retrying' ? `${t('slot_retrying')} (${post.attempts}/5)` : t(`slot_${post.status}`);
                    const rel = formatRelativeTime(post.finished_at || post.planned_utc, lang);
                    const time12 = formatTime12h(post.planned_local);
                    const thumbTone = post.status === 'posted' ? 'gr' : post.status === 'failed' ? 'rd' : 'ac';
                    return `
                      <div class="tbl-r">
                        <div class="f-cell">
                          <div class="thumb tone-${thumbTone}">${icons.video()}</div>
                          <div class="min-w-0">
                            <b class="ltr">${esc(post.file_name || t('slotNoFileYet'))}${post.caption_number != null ? ` · #${post.caption_number}` : ''}</b>
                            <span class="${post.error ? 'has-err' : !post.caption_preview ? 'is-waiting-dup' : ''}">${esc(post.error || post.caption_preview || t('waitingDriveShort'))}</span>
                          </div>
                        </div>
                        <div class="t-cell">
                          <b>Google Drive</b>
                          <span>${esc(post.local_date)}</span>
                        </div>
                        <div class="t-cell">
                          <b>${esc(post.page_name)}</b>
                          <span>${esc(post.account_name || '')}</span>
                        </div>
                        <div class="t-cell">
                          <b class="ltr tabular">${esc(time12)}</b>
                          <span>${esc(rel || post.local_date)}</span>
                        </div>
                        <div>${renderStatusBadge(st, stLbl)}</div>
                      </div>`;
                  })
                  .join('')}
              </div>
              ${renderPaginationBar(filtered.length, curPage, pageSize, 'posts', lang)}`
        }
      </section>
    </div>
  `;
}

export function renderAccountsView(state, lang, busyMap) {
  const t = (k, v) => translate(lang, k, v);
  const addingManual = busyMap.has('manual-account');
  const disconnecting = busyMap.has('disconnect-google');
  const tokenMode = state.tokenMode === 'page' ? 'page' : state.tokenMode === 'zernio' ? 'zernio' : 'user';
  const driveInfo = state.driveInfo;
  const driveMode = driveInfo?.mode || 'none';
  const pages = state.dashboard?.pages || [];
  const linkedFoldersCount = pages.filter((p) => p.captions_folder_id && p.media_folder_id).length;

  return `
    <div class="stack view-enter">
      <div class="vh">
        <div>
          <h1>${esc(t('ccDriveHeroTitle'))}</h1>
          <p>${esc(t('ccDriveHeroSub'))}</p>
        </div>
        <div class="vh-r">
          ${
            driveMode === 'oauth' && driveInfo?.googleOAuthAvailable
              ? `<a href="/auth/google/start" data-google-oauth="1" class="btn">${icons.google()}<span>${esc(t('switchGoogleBtn'))}</span></a>`
              : driveInfo?.googleOAuthAvailable
                ? `<a href="/auth/google/start" data-google-oauth="1" class="btn">${icons.google()}<span>${esc(t('signInGoogleBtn'))}</span></a>`
                : ''
          }
        </div>
      </div>

      ${state.googleBanner ? `<div class="inline-alert inline-alert-success">${icons.checkCircle()}<span>${esc(state.googleBanner)}</span></div>` : ''}
      ${state.googleError ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(state.googleError)}</span></div>` : ''}
      ${state.fbOAuthBanner ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(state.fbOAuthBanner)}</span></div>` : ''}

      <div class="drv-top">
        <div class="drv-acc">
          <div class="drv-logo">${icons.drive()}</div>
          <div class="min-w-0 flex-1">
            <h3>${esc(driveMode === 'oauth' ? (driveInfo.googleEmail || 'Google Drive') : driveMode === 'service_account' ? 'Service Account' : t('googleDriveTitle'))}</h3>
            <p>${esc(t('googleDriveDesc'))}</p>
            ${
              driveMode === 'service_account' && driveInfo?.serviceAccountEmail
                ? `<div class="code-box ltr mt-xs">${esc(driveInfo.serviceAccountEmail)}</div>`
                : ''
            }
          </div>
          <div class="row-start drv-acc-actions">
            ${
              driveMode === 'oauth'
                ? `${renderStatusBadge('active', 'Connected')}
                   <button type="button" class="btn sm danger" data-action="confirm-disconnect-google" ${disconnecting ? 'disabled' : ''} aria-label="${esc(t('deleteBtn'))}">
                     ${disconnecting ? icons.spinner() : icons.trash()}
                   </button>`
                : driveMode === 'service_account'
                  ? renderStatusBadge('info', 'Service Account')
                  : renderStatusBadge('warn', t('googleNotConnected'))
            }
          </div>
        </div>
        <div class="ms">
          <span>${esc(t('ccFoldersCount'))}</span>
          <strong class="ltr tabular">${linkedFoldersCount}</strong>
          <small>${esc(t('ccAcrossAccounts', { n: state.accounts.length }))}</small>
        </div>
        <div class="ms">
          <span>${esc(t('ccTempStorage'))}</span>
          <strong>${esc(t('ccTempZero'))}</strong>
          <small>${esc(t('ccZeroLocalHeld'))}</small>
        </div>
      </div>

      <section class="panel">
        <div class="ph">
          <div>
            <h2>${esc(t('fbConnectTitle'))}</h2>
            <p>${esc(tokenMode === 'page' ? t('fbModePageHint') : tokenMode === 'zernio' ? t('fbModeZernioHint') : t('fbModeUserHint'))}</p>
          </div>
          <div class="ml seg-group" role="tablist">
            <button type="button" role="tab" aria-selected="${tokenMode === 'user'}" class="seg-btn ${tokenMode === 'user' ? 'active' : ''}" data-action="set-token-mode" data-val="user">
              ${icons.accounts()}<span>${esc(t('fbModeUser'))}</span>
            </button>
            <button type="button" role="tab" aria-selected="${tokenMode === 'page'}" class="seg-btn ${tokenMode === 'page' ? 'active' : ''}" data-action="set-token-mode" data-val="page">
              ${icons.pages()}<span>${esc(t('fbModePage'))}</span>
            </button>
            <button type="button" role="tab" aria-selected="${tokenMode === 'zernio'}" class="seg-btn ${tokenMode === 'zernio' ? 'active' : ''}" data-action="set-token-mode" data-val="zernio">
              ${icons.key()}<span>${esc(t('fbModeZernio'))}</span>
            </button>
          </div>
        </div>
        <form id="manualTokenForm" class="card-pad stack-sm">
          ${
            tokenMode === 'zernio'
              ? `<input
                  id="manualAccountLabelInput"
                  type="text"
                  maxlength="80"
                  class="input"
                  placeholder="${esc(t('fbZernioLabelPlaceholder'))}"
                />`
              : ''
          }
          <div class="row-start">
            <input
              id="manualTokenInput"
              type="password"
              class="input ltr flex-1 min-w-input"
              placeholder="${esc(tokenMode === 'page' ? t('fbPageTokenPlaceholder') : tokenMode === 'zernio' ? t('fbZernioKeyPlaceholder') : t('fbUserTokenPlaceholder'))}"
            />
            <button type="submit" class="btn acc" ${addingManual ? 'disabled' : ''}>
              ${addingManual ? icons.spinner() : icons.plus()}
              <span>${esc(tokenMode === 'page' ? t('connectPageDirectBtn') : tokenMode === 'zernio' ? t('addZernioKeyBtn') : t('addManualTokenBtn'))}</span>
            </button>
          </div>
          ${state.manualTokenError ? `<div class="field-error">${esc(state.manualTokenError)}</div>` : ''}
        </form>
      </section>

      <section class="panel">
        <div class="ph">
          <div>
            <h2>${esc(t('connectedAccountsTitle'))} (${state.accounts.length})</h2>
          </div>
        </div>
        ${
          state.accounts.length === 0
            ? `<div class="empty-state">
                ${illustrations.noPages()}
                <h3>${esc(t('noAccountsYet'))}</h3>
                <p class="muted">${esc(t('noAccountsHint'))}</p>
              </div>`
            : `<div class="flat-list no-outer-border">
                ${state.accounts
                  .map((a) => {
                    const isPageDirect = a.token_kind === 'page_direct';
                    const isZernio = a.token_kind === 'zernio';
                    const badgeKey = isZernio ? 'zernioBadge' : isPageDirect ? 'pageDirectBadge' : 'userTokenBadge';
                    return `
                  <div class="flat-row" data-account-id="${a.id}">
                    <div class="flat-row-header">
                      <div class="flat-row-main">
                        ${renderAvatar(a.name, '', 'md', a.status === 'active' ? 'gr' : 'rd')}
                        <div class="min-w-0 flex-1">
                          <strong class="row-title">${esc(a.name)}</strong>
                          <div class="muted small-text ltr tabular">
                            ${esc(t(badgeKey))} · ${esc(t('connectedPagesCount'))}: ${a.page_count}${a.token_expires_at ? ` · ${esc(t('tokenExpires'))}: ${esc(formatRelativeTime(a.token_expires_at, lang))}` : ''}
                          </div>
                          ${a.last_error ? `<div class="field-error small-text">${esc(a.last_error)}</div>` : ''}
                        </div>
                      </div>
                      <div class="flat-row-status">
                        ${renderStatusBadge(a.status, t(`status_${a.status}`))}
                      </div>
                    </div>

                    <div class="flat-row-actions">
                      ${
                        isPageDirect
                          ? `<button type="button" class="btn sm" data-action="prepare-update-token" data-mode="page">${icons.key()}<span>${esc(t('updateTokenBtn'))}</span></button>`
                          : `<button type="button" class="btn sm" data-action="select-pages" data-id="${a.id}">${icons.pages()}<span>${esc(t('selectPagesBtn'))}</span></button>`
                      }
                      <button type="button" class="btn sm" data-action="check-account" data-id="${a.id}">${icons.shield()}<span>${esc(t('checkTokenBtn'))}</span></button>
                      <button type="button" class="btn sm danger" data-action="confirm-delete-account" data-id="${a.id}" data-name="${esc(a.name)}" aria-label="${esc(t('deleteBtn'))}">${icons.trash()}</button>
                    </div>
                  </div>`;
                  })
                  .join('')}
              </div>`
        }
      </section>
    </div>
  `;
}

function renderRepostEngineCard(state, lang, busyMap) {
  const t = (k, v) => translate(lang, k, v);
  const engine = state.repostEngine || {
    configured: false,
    runner_mode: 'github',
    engine_url: '',
    has_secret: false,
    github_repo: '',
    github_branch: 'main',
    has_github_token: false,
    has_ytdlp_cookies: false,
  };
  const ef = state.repostEngineForm || {
    runner_mode: engine.runner_mode || 'github',
    github_repo: engine.github_repo || '',
    github_branch: engine.github_branch || 'main',
    github_token: '',
    clear_github_token: false,
    ytdlp_cookies: '',
    clear_ytdlp_cookies: false,
    engine_url: engine.engine_url || '',
    engine_secret: '',
    clear_secret: false,
    error: '',
    testResult: null,
  };
  const mode = ef.runner_mode === 'http' ? 'http' : 'github';
  const savingEngine = busyMap.has('save-repost-engine');
  const testingEngine = busyMap.has('test-repost-engine');

  return `
    <section class="panel">
      <div class="ph">
        <div>
          <h2>${esc(t('repostEngineTitle'))}</h2>
          <p>${esc(t('repostEngineDesc'))}</p>
        </div>
        <span class="ml">${engine.configured ? renderStatusBadge('active', t('repostEngineOnline')) : renderStatusBadge('warn', t('repostEngineNotSet'))}</span>
      </div>

      <div class="card-pad stack">
        <form id="repostEngineForm" class="stack-sm">
          <div class="seg-group" role="group" aria-label="${esc(t('repostEngineTitle'))}">
            <button type="button" class="seg-btn ${mode === 'github' ? 'active' : ''}" data-action="set-repost-engine-mode" data-val="github">
              ${esc(t('repostModeGithubBtn'))}
            </button>
            <button type="button" class="seg-btn ${mode === 'http' ? 'active' : ''}" data-action="set-repost-engine-mode" data-val="http">
              ${esc(t('repostModeHttpBtn'))}
            </button>
          </div>

          ${
            mode === 'github'
              ? `
                <div class="fg2">
                  <div class="field-wrap">
                    <label for="repostGithubRepoInput">${esc(t('repostGithubRepoLabel'))}</label>
                    <input id="repostGithubRepoInput" type="text" class="input ltr" value="${esc(ef.github_repo ?? engine.github_repo ?? '')}" placeholder="${esc(t('repostGithubRepoPlaceholder'))}" required />
                  </div>
                  <div class="field-wrap">
                    <label for="repostGithubBranchInput">${esc(t('repostGithubBranchLabel'))}</label>
                    <input id="repostGithubBranchInput" type="text" class="input ltr" value="${esc(ef.github_branch ?? engine.github_branch ?? 'main')}" placeholder="main" />
                  </div>
                </div>
                <div class="field-wrap">
                  <label for="repostGithubTokenInput">${esc(t('repostGithubTokenLabel'))}</label>
                  <input id="repostGithubTokenInput" type="password" class="input ltr" value="${esc(ef.github_token || '')}" placeholder="${esc(engine.has_github_token ? t('relaySecretSavedPlaceholder') : t('repostGithubTokenPlaceholder'))}" autocomplete="new-password" />
                </div>
                ${
                  engine.has_github_token
                    ? `<label class="row-start small-text cursor-pointer">
                         <input id="repostClearGithubTokenCb" type="checkbox" ${ef.clear_github_token ? 'checked' : ''} />
                         <span>${esc(t('repostGithubClearTokenBtn'))}</span>
                       </label>`
                    : ''
                }
                <div class="field-wrap">
                  <label for="repostYoutubeCookiesInput">${esc(t('repostYoutubeCookiesLabel'))}</label>
                  <textarea id="repostYoutubeCookiesInput" class="input ltr" rows="3" placeholder="${esc(engine.has_ytdlp_cookies ? t('repostYoutubeCookiesSavedPlaceholder') : t('repostYoutubeCookiesPlaceholder'))}">${esc(ef.ytdlp_cookies || '')}</textarea>
                  <div class="muted small-text mt-2xs">${esc(t('repostYoutubeCookiesHint'))}</div>
                </div>
                ${
                  engine.has_ytdlp_cookies
                    ? `<label class="row-start small-text cursor-pointer">
                         <input id="repostClearYoutubeCookiesCb" type="checkbox" ${ef.clear_ytdlp_cookies ? 'checked' : ''} />
                         <span>${esc(t('repostClearYoutubeCookiesBtn'))}</span>
                       </label>`
                    : ''
                }
              `
              : `
                <div class="fg2">
                  <div class="field-wrap">
                    <label for="repostEngineUrlInput">${esc(t('repostEngineUrlLabel'))}</label>
                    <input id="repostEngineUrlInput" type="url" class="input ltr" value="${esc(ef.engine_url ?? engine.engine_url ?? '')}" placeholder="${esc(t('repostEngineUrlPlaceholder'))}" required />
                  </div>
                  <div class="field-wrap">
                    <label for="repostEngineSecretInput">${esc(t('repostEngineSecretLabel'))}</label>
                    <input id="repostEngineSecretInput" type="password" class="input ltr" value="${esc(ef.engine_secret || '')}" placeholder="${esc(engine.has_secret ? t('relaySecretSavedPlaceholder') : t('repostEngineSecretPlaceholder'))}" autocomplete="new-password" />
                  </div>
                </div>
                ${
                  engine.has_secret
                    ? `<label class="row-start small-text cursor-pointer">
                         <input id="repostClearSecretCb" type="checkbox" ${ef.clear_secret ? 'checked' : ''} />
                         <span>${esc(t('relayClearSecretBtn'))}</span>
                       </label>`
                    : ''
                }
              `
          }

          ${ef.error ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(ef.error)}</span></div>` : ''}
          ${
            ef.testResult
              ? `<div class="inline-alert ${ef.testResult.ok ? 'inline-alert-success' : 'inline-alert-danger'}">
                   ${ef.testResult.ok ? icons.checkCircle() : icons.xCircle()}
                   <span>${esc(ef.testResult.message)}</span>
                 </div>`
              : ''
          }

          <div class="row-start">
            <button type="submit" class="btn pri" ${savingEngine ? 'disabled' : ''}>
              ${savingEngine ? icons.spinner() : icons.check()}
              <span>${esc(t('repostEngineSaveBtn'))}</span>
            </button>
            <button type="button" id="testRepostEngineBtn" class="btn" ${testingEngine ? 'disabled' : ''}>
              ${testingEngine ? icons.spinner() : icons.zap()}
              <span>${esc(t('repostEngineTestBtn'))}</span>
            </button>
          </div>
        </form>

        <details class="adv-panel" ${!engine.configured && mode === 'github' ? 'open' : ''}>
          <summary class="adv-summary">${esc(t('repostFreeSetupTitle'))}</summary>
          <div class="adv-body stack-sm small-text muted">
            <div>${esc(t('repostFreeStep1'))}</div>
            <div>${esc(t('repostFreeStep2'))}</div>
            <div>${esc(t('repostFreeStep3'))}</div>
            <div>${esc(t('repostFreeStep4'))}</div>
          </div>
        </details>
      </div>
    </section>
  `;
}

export function renderServersView(state, lang, busyMap) {
  const t = (k, v) => translate(lang, k, v);
  const servers = state.dashboard?.uploadServers || [];
  const form = state.serverForm || {
    editingId: null,
    name: '',
    relay_url: '',
    relay_secret: '',
    has_secret: false,
    clear_secret: false,
    is_default: false,
    error: '',
    testResult: null,
  };
  const isEditing = Boolean(form.editingId);
  const saving = busyMap.has('save-server');
  const testingDraft = busyMap.has('test-server-draft');

  return `
    <div class="stack view-enter">
      <div class="vh">
        <div>
          <h1>${esc(t('navServers'))}</h1>
          <p>${esc(t('serversDesc'))}</p>
        </div>
      </div>

      ${renderRepostEngineCard(state, lang, busyMap)}

      <section class="panel">
        <div class="ph">
          <div>
            <h2>${esc(isEditing ? t('serverEditCardTitle') : t('serverAddCardTitle'))}</h2>
            <p>${esc(t('serversTitle'))}</p>
          </div>
          ${isEditing ? `<button type="button" class="ml btn sm" id="cancelEditServerBtn">${esc(t('cancelBtn'))}</button>` : ''}
        </div>

        <form id="serverForm" class="card-pad stack">
          <div class="form-grid-3">
            <div class="field-wrap">
              <label for="serverNameInput">${esc(t('serverNameLabel'))}</label>
              <input id="serverNameInput" class="input" maxlength="80" value="${esc(form.name || '')}" placeholder="${esc(t('serverNamePlaceholder'))}" required />
            </div>
            <div class="field-wrap">
              <label for="serverUrlInput">${esc(t('serverUrlLabel'))}</label>
              <input id="serverUrlInput" type="url" class="input ltr" value="${esc(form.relay_url || '')}" placeholder="${esc(t('serverUrlPlaceholder'))}" required />
            </div>
            <div class="field-wrap">
              <label for="serverSecretInput">${esc(t('serverSecretLabel'))}</label>
              <input id="serverSecretInput" type="password" class="input ltr" value="${esc(form.relay_secret || '')}" placeholder="${esc(isEditing && form.has_secret ? t('relaySecretSavedPlaceholder') : t('relaySecretPlaceholder'))}" autocomplete="new-password" />
            </div>
          </div>

          <label class="row-start small-text cursor-pointer">
            <input id="serverIsDefaultCb" type="checkbox" ${form.is_default ? 'checked' : ''} />
            <span>${esc(t('serverDefaultLabel'))}</span>
          </label>

          ${
            isEditing && form.has_secret
              ? `<label class="row-start small-text cursor-pointer">
                   <input id="serverClearSecretCb" type="checkbox" ${form.clear_secret ? 'checked' : ''} />
                   <span>${esc(t('relayClearSecretBtn'))}</span>
                 </label>`
              : ''
          }

          ${form.error ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(form.error)}</span></div>` : ''}
          ${
            form.testResult
              ? `<div class="inline-alert ${form.testResult.ok ? 'inline-alert-success' : 'inline-alert-danger'}">
                   ${form.testResult.ok ? icons.checkCircle() : icons.xCircle()}
                   <span>${esc(form.testResult.message)}</span>
                 </div>`
              : ''
          }

          <div class="row-start">
            <button type="submit" class="btn acc" ${saving ? 'disabled' : ''}>
              ${saving ? icons.spinner() : isEditing ? icons.check() : icons.plus()}
              <span>${esc(isEditing ? t('serverUpdateBtn') : t('serverAddBtn'))}</span>
            </button>
            <button type="button" id="testDraftServerBtn" class="btn" ${testingDraft ? 'disabled' : ''}>
              ${testingDraft ? icons.spinner() : icons.zap()}
              <span>${esc(t('relayTestBtn'))}</span>
            </button>
          </div>
        </form>
      </section>

      <section class="panel">
        <div class="ph">
          <div>
            <h2>${esc(t('serverListTitle'))} (${servers.length})</h2>
          </div>
        </div>
        ${
          servers.length === 0
            ? `<div class="empty-state">
                ${illustrations.noPages()}
                <h3>${esc(t('serversEmptyTitle'))}</h3>
                <p class="muted mw-440">${esc(t('serversEmptyHint'))}</p>
              </div>`
            : `<div class="flat-list no-outer-border">
                ${servers
                  .map((s) => {
                    const testing = busyMap.has(`test-server:${s.id}`);
                    const testRes = state.serverTestResults?.[s.id] || null;
                    return `
                  <div class="flat-row" data-server-id="${s.id}">
                    <div class="flat-row-header">
                      <div class="flat-row-main">
                        <span class="conn-icon-inline">${icons.server()}</span>
                        <div class="min-w-0 flex-1">
                          <div class="row-start">
                            <strong class="row-title">${esc(s.name)}</strong>
                            ${s.is_default ? renderStatusBadge('active', t('serverDefaultBadge')) : ''}
                          </div>
                          <div class="muted small-text ltr text-truncate">${esc(s.relay_url)}</div>
                          <div class="muted small-text mt-2xs">
                            <span>${esc(s.has_secret ? t('serverSecretProtected') : t('serverNoSecret'))}</span>
                            <span> · </span>
                            <span class="tabular">${esc(t('serverPagesUsing', { n: s.page_count || 0 }))}</span>
                          </div>
                          ${
                            testRes
                              ? `<div class="small-text mt-xs fw-bold tone-${testRes.ok ? 'gr' : 'rd'}">${esc(testRes.message)}</div>`
                              : ''
                          }
                        </div>
                      </div>
                    </div>

                    <div class="flat-row-actions">
                      <button type="button" class="btn sm" data-action="test-saved-server" data-id="${s.id}" ${testing ? 'disabled' : ''}>
                        ${testing ? icons.spinner() : icons.zap()}<span>${esc(t('relayTestBtn'))}</span>
                      </button>
                      <button type="button" class="btn sm" data-action="edit-server" data-id="${s.id}">
                        ${icons.edit()}<span>${esc(t('editPage'))}</span>
                      </button>
                      <button type="button" class="btn sm danger" data-action="confirm-delete-server" data-id="${s.id}" data-name="${esc(s.name)}" aria-label="${esc(t('deleteBtn'))}">
                        ${icons.trash()}
                      </button>
                    </div>
                  </div>`;
                  })
                  .join('')}
              </div>`
        }
      </section>
    </div>
  `;
}

function formatCompactViews(v) {
  const n = Number(v || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(n));
}

function formatDurationSec(sec) {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (!s) return '';
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

/* ==========================================================================
   Repost View — Clean Header + Stats + Source Cards ONLY (Zero hero/platform-tile wall, One CTA)
   ========================================================================== */
export function renderRepostView(state, lang, busyMap) {
  const t = (k, v) => translate(lang, k, v);
  const isAdmin = state.role === 'admin';
  const engine = state.repostEngine || { configured: false };
  const sources = state.repostSources || [];

  const totalCount = sources.length;
  const activeCount = sources.filter((s) => s.status !== 'paused').length;
  const pausedCount = totalCount - activeCount;
  const publishedTotal = sources.reduce((sum, s) => sum + Number(s.posted_items_count || 0), 0);
  const failedOrSkippedTotal = sources.reduce((sum, s) => sum + Number(s.failed_count || 0), 0);
  const slotsTotal = sources.reduce((sum, s) => {
    let arr = [];
    if (Array.isArray(s.slots)) arr = s.slots;
    else try { arr = JSON.parse(s.slots || '[]'); } catch { arr = []; }
    return sum + arr.length;
  }, 0);

  const fStatus = state.repostStatusFilter || '';
  const srch = (state.repostSearch || '').trim().toLowerCase();
  const filtered = sources.filter((s) => {
    if (fStatus === 'active' && s.status === 'paused') return false;
    if (fStatus === 'paused' && s.status !== 'paused') return false;
    if (srch) {
      const hay = `${s.name || ''} ${s.source_url || ''} ${s.page_name || ''}`.toLowerCase();
      if (!hay.includes(srch)) return false;
    }
    return true;
  });

  return `
    <div class="stack view-enter repost-view">
      <div class="vh">
        <div>
          <h1>${esc(t('navRepost'))}</h1>
          <p>${esc(t('repostSubtitle'))}</p>
        </div>
        ${
          totalCount > 0
            ? `<div class="vh-r">
                 <button type="button" class="btn acc" data-action="open-repost-wizard">
                   ${icons.plus()}<span>${esc(t('ccNewRepostBtn'))}</span>
                 </button>
               </div>`
            : ''
        }
      </div>

      ${
        !engine.configured
          ? `<div class="inline-alert inline-alert-warn">
               ${icons.alertTriangle()}
               <div class="row flex-1">
                 <span>${esc(t(isAdmin ? 'repostEngineMissingAdmin' : 'repostEngineMissingCustomer'))}</span>
                 ${isAdmin ? `<button type="button" class="btn sm" data-action="go-servers-from-repost">${esc(t('goToServersEngineBtn'))}</button>` : ''}
               </div>
             </div>`
          : ''
      }

      <div class="sum-grid">
        <div class="sum-c tone-ac">
          <div class="sum-copy">
            <span><span class="kpi-full">${esc(t('ccActiveAutomations'))}</span><span class="kpi-short">${esc(t('sumShortChannels'))}</span></span>
            <small>${esc(t('ccRunningSources'))}</small>
          </div>
          <strong class="ltr tabular">${activeCount}</strong>
        </div>
        <div class="sum-c tone-gr">
          <div class="sum-copy">
            <span><span class="kpi-full">${esc(t('repostPostedLabel'))}</span><span class="kpi-short">${esc(t('kpiPostedShort'))}</span></span>
            <small>${esc(t('ccAllSources'))}</small>
          </div>
          <strong class="ltr tabular">${publishedTotal}</strong>
        </div>
        <div class="sum-c tone-bl">
          <div class="sum-copy">
            <span><span class="kpi-full">${esc(t('ccDuplicatesSkipped'))}</span><span class="kpi-short">${esc(t('sumShortSkipped'))}</span></span>
            <small>${esc(t('ccIdMemoryProt'))}</small>
          </div>
          <strong class="ltr tabular">${failedOrSkippedTotal}</strong>
        </div>
        <div class="sum-c tone-am">
          <div class="sum-copy">
            <span><span class="kpi-full">${esc(t('ccDueToday'))}</span><span class="kpi-short">${esc(t('sumShortSlots'))}</span></span>
            <small>${esc(t('ccAllSources'))}</small>
          </div>
          <strong class="ltr tabular">${slotsTotal}</strong>
        </div>
      </div>

      ${
        totalCount > 0
          ? `<div class="tb">
               <div class="srch">
                 ${icons.search()}
                 <input id="rpSrch" type="search" placeholder="${esc(t('ccSearchRepostPlaceholder'))}" value="${esc(state.repostSearch || '')}" />
               </div>
               <div class="tabs" id="rpTabs">
                 <button type="button" class="tab ${!fStatus ? 'on' : ''}" data-action="set-repost-tab" data-val="">${esc(t('ccTabAll'))} <em>${totalCount}</em></button>
                 <button type="button" class="tab ${fStatus === 'active' ? 'on' : ''}" data-action="set-repost-tab" data-val="active">${esc(t('ccTabActive'))} <em>${activeCount}</em></button>
                 <button type="button" class="tab ${fStatus === 'paused' ? 'on' : ''}" data-action="set-repost-tab" data-val="paused">${esc(t('ccTabPaused'))} <em>${pausedCount}</em></button>
               </div>
             </div>`
          : ''
      }

      <section>
        ${
          sources.length === 0
            ? `<div class="panel empty-state">
                 ${illustrations.noPages()}
                 <h3>${esc(t('repostEmptyTitle'))}</h3>
                 <p class="muted mw-440">${esc(t('repostEmptyHint'))}</p>
                 <button type="button" class="btn acc" data-action="open-repost-wizard">${icons.plus()}<span>${esc(t('ccNewRepostBtn'))}</span></button>
               </div>`
            : filtered.length === 0
              ? `<div class="panel empty-state">
                   ${illustrations.noSearch()}
                   <p class="muted">${esc(t('noFilterMatches'))}</p>
                 </div>`
              : `<section class="panel">
                  <div class="flat-list no-outer-border" id="rpList">
                    ${filtered
                      .map((s) => {
                        let srcSlots = [];
                        if (Array.isArray(s.slots)) srcSlots = s.slots;
                        else try { srcSlots = JSON.parse(s.slots || '[]'); } catch { srcSlots = []; }
                        const syncing = busyMap.has(`repost-sync:${s.id}`);
                        const postingNow = busyMap.has(`repost-post:${s.id}`);
                        const toggling = busyMap.has(`repost-pause:${s.id}`);
                        const togglingInstant = busyMap.has(`repost-instant:${s.id}`);
                        const isStopped = s.status !== 'active';
                        const isInstant = Number(s.instant_mode || 0) === 1;
                        const rawMediaMode = s.media_mode || 'auto';
                        const mediaMode = rawMediaMode === 'video' ? 'video_only' : rawMediaMode === 'photo' ? 'photo_only' : rawMediaMode;
                        const dotTone = s.status === 'paused' ? 'am' : s.status === 'needs_attention' ? 'rd' : isInstant ? 'ac' : 'gr';
                        const pm = getPlatformMeta(s.platform);
                        const queuedCount = Number(s.queued_count || 0);
                        const postedCount = Number(s.posted_items_count || 0);

                        return `
                          <div class="flat-row rp-row tone-${dotTone}" data-source-id="${s.id}">
                            <div class="flat-row-header">
                              <div class="flat-row-main">
                                <div class="lr-av av-md tone-${esc(pm.tone)}">${pm.icon}</div>
                                <div class="min-w-0 flex-1">
                                  <strong class="row-title"><bdi dir="ltr">${esc(s.name)}</bdi> ${lang === 'ps' ? '←' : '→'} <bdi dir="auto">${esc(s.page_name)}</bdi></strong>
                                  <div class="muted small-text rp-meta-line tabular" dir="auto">
                                    <span>${esc(platformLabel(s.platform))}</span><span class="desk-only-inline"> · ${esc(t(`sort_${s.sort_order || 'newest'}`))} · ≤${Math.round(Number(s.max_duration_sec || 300) / 60)}m</span> · <span><bdi dir="ltr">${postedCount}</bdi> ${esc(t('repostPostedLabel'))}</span> · <span><bdi dir="ltr">${queuedCount}</bdi> ${esc(t('repostQueuedLabel'))}</span>${srcSlots.length ? ` · <span class="rp-slots-txt">${srcSlots.map((x) => `<bdi dir="ltr">${esc(formatTime12h(x))}</bdi>`).join(', ')}</span>` : ''}
                                  </div>
                                  ${s.last_error ? `<div class="field-error small-text">${esc(s.last_error)}</div>` : ''}
                                </div>
                              </div>

                              <div class="flat-row-status">
                                ${renderStatusBadge(s.status, t(`status_${s.status}`))}
                                <button type="button" class="rp-instant-btn ${isInstant ? 'on' : ''}" data-action="toggle-repost-instant" data-id="${s.id}" data-instant="${isInstant ? '1' : '0'}" ${togglingInstant ? 'disabled' : ''}>
                                  ${togglingInstant ? icons.spinner() : icons.bolt()}
                                  <span class="rp-instant-pill">${esc(isInstant ? 'ON' : 'OFF')}</span>
                                </button>
                                <button type="button" class="sw ${isStopped ? '' : 'on'}" data-action="toggle-repost-pause" data-id="${s.id}" data-paused="${isStopped ? '1' : '0'}" aria-label="Toggle" ${toggling ? 'disabled' : ''}></button>
                              </div>
                            </div>

                            <div class="flat-row-actions">
                              <button type="button" class="btn sm" data-action="confirm-repost-now" data-id="${s.id}" data-name="${esc(s.name)}" ${postingNow ? 'disabled' : ''}>
                                ${postingNow ? icons.spinner() : icons.send()}<span class="desk-only-inline">${esc(t('repostPostNowBtn'))}</span><span class="mob-only-inline">${esc(t('repostPostShortBtn'))}</span>
                              </button>
                              <button type="button" class="btn sm" data-action="sync-repost-source" data-id="${s.id}" ${syncing ? 'disabled' : ''}>
                                ${syncing ? icons.spinner() : icons.refresh()}<span class="desk-only-inline">${esc(t('repostSyncBtn'))}</span><span class="mob-only-inline">${esc(t('repostSyncShortBtn'))}</span>
                              </button>
                              <button type="button" class="btn sm" data-action="open-repost-queue" data-id="${s.id}" data-name="${esc(s.name)}">
                                ${icons.video()}<span class="desk-only-inline">${esc(t('repostViewQueueBtn'))}</span><span class="mob-only-inline">${esc(t('repostQueueShortBtn'))}</span>
                              </button>
                              <button type="button" class="btn sm" data-action="edit-repost-source" data-id="${s.id}">
                                ${icons.edit()}<span class="desk-only-inline">${esc(t('editPage'))}</span><span class="mob-only-inline">${esc(t('repostEditShortBtn'))}</span>
                              </button>
                              <button type="button" class="btn sm danger" data-action="confirm-delete-repost" data-id="${s.id}" data-name="${esc(s.name)}" aria-label="${esc(t('deleteBtn'))}">
                                ${icons.trash()}
                              </button>
                            </div>
                          </div>`;
                      })
                      .join('')}
                  </div>
                  <div class="lst-foot">
                    <span class="row-start">${icons.shield()}<span>${esc(t('ccFlowNote'))}</span></span>
                  </div>
                </section>`
        }
      </section>
    </div>
  `;
}

export function renderRepostWizardModal(wiz, pages, lang, busyMap, isAdmin = false) {
  if (!wiz || !wiz.open) return '';
  const t = (k, v) => translate(lang, k, v);
  const rf = wiz.form;
  const step = Number(wiz.step || 1);
  const saving = busyMap.has('save-repost-source');
  const isEditing = Boolean(rf.editingId);
  const stepNames = [t('ccWizS1Name'), t('ccWizS2Name'), t('ccWizS3Name'), t('ccWizS4Name'), t('ccWizS5Name')];
  const period = rf.newSlotPeriod === 'AM' ? 'AM' : 'PM';
  const selHour = Number(rf.newSlotHour || 9);
  const selMin = Number(rf.newSlotMinute ?? 0);
  const slots = Array.isArray(rf.slots) && rf.slots.length ? rf.slots : ['09:00', '15:00', '21:00'];
  const capMode = rf.caption_mode || 'clean_original';
  const showCustomCap = capMode === 'custom_only' || capMode === 'original_plus_custom';

  const platformTiles = [
    { id: 'youtube', label: 'YouTube', tone: 'yt', icon: icons.youtube(), ph: 'https://www.youtube.com/@ChannelName/shorts' },
    { id: 'tiktok', label: 'TikTok', tone: 'bl', icon: icons.tiktok(), ph: 'https://www.tiktok.com/@username' },
    { id: 'instagram', label: 'Instagram', tone: 'am', icon: icons.instagram(), ph: 'https://www.instagram.com/username/reels' },
    { id: 'facebook', label: 'Facebook', tone: 'fb', icon: icons.facebook(), ph: 'https://www.facebook.com/pagename/videos' },
    { id: 'x', label: 'X', tone: 'mu', icon: icons.xSocial(), ph: 'https://x.com/username' },
    { id: 'vimeo', label: 'Vimeo', tone: 'vm', icon: icons.vimeo(), ph: 'https://vimeo.com/channel' },
    { id: 'other', label: t('ccDirectUrl'), tone: 'ac', icon: icons.link(), ph: 'https://example.com/video-or-feed' },
  ];
  const activeTile = platformTiles.find((x) => x.id === (wiz.platform || 'youtube')) || platformTiles[0];

  return `
    <div class="ov" id="rpModal" data-action="close-repost-wiz-backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="rpWizTitle">
        <div class="mh">
          <div class="row">
            <div>
              <h2 id="rpWizTitle">${esc(isEditing ? t('ccWizTitleEdit') : t('ccWizTitleNew'))}</h2>
              <p>${esc(t('ccWizStepLbl', { n: step, total: 5, name: stepNames[step - 1] || '' }))}</p>
            </div>
            <button type="button" class="ico-btn" data-action="close-repost-wiz" aria-label="${esc(t('closeBtn'))}">${icons.close()}</button>
          </div>
          <div class="wiz-steps">
            ${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= step ? 'on' : ''}"></i>`).join('')}
          </div>
        </div>

        <div class="mb">
          <section class="ws ${step === 1 ? 'on' : ''}">
            <div class="ws-lbl">${esc(t('ccWizS1Name'))}</div>
            <div class="plt-tiles">
              ${platformTiles
                .map(
                  (pt) => `
                <button type="button" class="plt-t tone-${esc(pt.tone)} ${(wiz.platform || 'youtube') === pt.id ? 'on' : ''}" data-action="wiz-pick-platform" data-pl="${pt.id}">
                  ${pt.icon}<span>${esc(pt.label)}</span>
                </button>`
                )
                .join('')}
            </div>
            <div class="grp">
              <label for="repostUrlInput">${esc(t('repostUrlLabel'))}</label>
              <input id="repostUrlInput" type="url" class="field ltr" value="${esc(rf.source_url || '')}" placeholder="${esc(activeTile.ph)}" />
            </div>
            <div class="grp">
              <label for="repostNameInput">${esc(t('repostNameLabel'))}</label>
              <input id="repostNameInput" class="field" maxlength="80" value="${esc(rf.name || '')}" placeholder="${esc(t('repostNamePlaceholder'))}" />
            </div>
          </section>

          <section class="ws ${step === 2 ? 'on' : ''}">
            <div class="ws-lbl">${esc(t('repostSortLabel'))}</div>
            <div class="opts">
              ${[
                { id: 'viral', lbl: t('sort_viral') },
                { id: 'newest', lbl: t('sort_newest') },
                { id: 'oldest', lbl: t('sort_oldest') },
              ]
                .map(
                  (o) => `
                <button type="button" class="opt ${(rf.sort_order || 'viral') === o.id ? 'on' : ''}" data-action="wiz-set-sort" data-val="${o.id}">
                  ${esc(o.lbl)}
                </button>`
                )
                .join('')}
            </div>

            <div class="fg2">
              <div class="grp">
                <label for="repostDurationSelect">${esc(t('repostDurationLabel'))}</label>
                <select id="repostDurationSelect" class="select" data-icon="clock">
                  <option value="60" data-icon="clock" ${Number(rf.max_duration_sec || 300) === 60 ? 'selected' : ''}>${esc(t('dur1m'))}</option>
                  <option value="180" data-icon="clock" ${Number(rf.max_duration_sec || 300) === 180 ? 'selected' : ''}>${esc(t('dur3m'))}</option>
                  <option value="300" data-icon="clock" ${Number(rf.max_duration_sec || 300) === 300 ? 'selected' : ''}>${esc(t('dur5m'))}</option>
                  <option value="600" data-icon="clock" ${Number(rf.max_duration_sec || 300) === 600 ? 'selected' : ''}>${esc(t('dur10m'))}</option>
                </select>
              </div>
              <div class="grp">
                <label for="repostSortSelect">${esc(t('repostSortLabel'))}</label>
                <select id="repostSortSelect" class="select">
                  <option value="viral" data-icon="flame" data-tone="amber" ${(rf.sort_order || 'viral') === 'viral' ? 'selected' : ''}>${esc(t('sort_viral'))}</option>
                  <option value="newest" data-icon="sparkles" data-tone="sky" ${rf.sort_order === 'newest' ? 'selected' : ''}>${esc(t('sort_newest'))}</option>
                  <option value="oldest" data-icon="clock" data-tone="emerald" ${rf.sort_order === 'oldest' ? 'selected' : ''}>${esc(t('sort_oldest'))}</option>
                </select>
              </div>
            </div>

            <div class="grp">
              <label for="repostMediaModeSelect">${esc(t('repostMediaModeLabel'))}</label>
              <select id="repostMediaModeSelect" class="select">
                <option value="auto" data-icon="sparkles" data-tone="sky" ${(rf.media_mode || 'auto') === 'auto' ? 'selected' : ''}>${esc(t('media_auto'))}</option>
                <option value="video_only" data-icon="video" data-tone="emerald" ${rf.media_mode === 'video_only' ? 'selected' : ''}>${esc(t('media_video_only'))}</option>
                <option value="photo_only" data-icon="image" data-tone="amber" ${rf.media_mode === 'photo_only' ? 'selected' : ''}>${esc(t('media_photo_only'))}</option>
              </select>
            </div>

            <button type="button" class="instant-card ${rf.instant_mode ? 'on' : ''}" data-action="wiz-toggle-instant" aria-pressed="${rf.instant_mode ? 'true' : 'false'}">
              <div class="instant-card-ic">${icons.bolt()}</div>
              <div class="instant-card-copy">
                <b>${esc(t('instantModeLabel'))}</b>
                <span>${esc(t('instantModeDesc'))}</span>
              </div>
              <span class="sw ${rf.instant_mode ? 'on' : ''}" aria-hidden="true"></span>
            </button>

            <div class="sn">${icons.shield()}<span>${esc(t('ccFlowNote'))}</span></div>
          </section>

          <section class="ws ${step === 3 ? 'on' : ''}">
            <div class="ws-lbl">${esc(t('repostTargetPageLabel'))}</div>
            ${
              pages.length === 0
                ? `<div class="inline-alert inline-alert-warn">
                     ${icons.alertTriangle()}
                     <div class="row flex-1">
                       <span>${esc(t('repostNoPagesWarn'))}</span>
                       <button type="button" class="btn sm" data-action="go-accounts-from-repost">${esc(t('goToAccountsCta'))}</button>
                     </div>
                   </div>`
                : `<div class="chk-lst">
                     ${pages
                       .map((p) => {
                         const selected = String(rf.page_id || pages[0]?.id) === String(p.id);
                         const srvText = isAdmin && p.upload_server_name ? ` · ${p.upload_server_name}` : '';
                         return `
                       <button type="button" class="chk-r ${selected ? 'on' : ''}" data-action="wiz-pick-page" data-val="${p.id}">
                         <span class="chk-box">${icons.check()}</span>
                         ${renderAvatar(p.name, p.picture_url, 'sm')}
                         <span class="chk-cp">
                           <b>${esc(p.name)}</b>
                           <small>${esc(p.account_name)}${esc(srvText)}</small>
                         </span>
                         ${renderStatusBadge(p.status, t(`status_${p.status}`))}
                       </button>`;
                       })
                       .join('')}
                   </div>`
            }
          </section>

          <section class="ws ${step === 4 ? 'on' : ''}">
            <div class="grp">
              <label>${esc(t('repostSlotsLabel'))}</label>
              <div class="slot-chips">
                ${slots
                  .map(
                    (s, idx) => `
                  <span class="slot-chip">
                    <span class="ltr tabular">${esc(formatTime12h(s))}</span>
                    <button type="button" data-action="remove-repost-slot" data-idx="${idx}" aria-label="Remove">×</button>
                  </span>`
                  )
                  .join('')}
              </div>
              <div class="time12-builder ltr">
                <select id="repostSlotHour" class="select time12-select" aria-label="${esc(t('hourLabel'))}">
                  ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((h) => `<option value="${h}" ${selHour === h ? 'selected' : ''}>${h}</option>`).join('')}
                </select>
                <span class="time12-colon">:</span>
                <select id="repostSlotMinute" class="select time12-select" aria-label="${esc(t('minuteLabel'))}">
                  ${Array.from({ length: 60 }, (_, m) => m).map((m) => `<option value="${m}" ${selMin === m ? 'selected' : ''}>${String(m).padStart(2, '0')}</option>`).join('')}
                </select>
                <div class="seg-group" role="group">
                  <button type="button" class="seg-btn ${period === 'AM' ? 'active' : ''}" data-action="set-repost-period" data-val="AM">AM</button>
                  <button type="button" class="seg-btn ${period === 'PM' ? 'active' : ''}" data-action="set-repost-period" data-val="PM">PM</button>
                </div>
                <button type="button" id="addRepostSlotBtn" class="btn sm">${icons.plus()}<span>${esc(t('addSlotBtn'))}</span></button>
              </div>
              <div class="row-start small-text muted mt-xs">
                <span>${esc(t('scheduleQuickAdd'))}:</span>
                ${['09:00', '15:00', '21:00']
                  .filter((q) => !slots.includes(q))
                  .map((q) => `<button type="button" class="filter-chip ltr tabular" data-action="quick-add-repost-slot" data-slot="${q}">+${esc(formatTime12h(q))}</button>`)
                  .join('')}
              </div>
            </div>

            <div class="fg2">
              <div class="grp">
                <label for="repostJitterInput">${esc(t('repostJitterLabel'))}</label>
                <input id="repostJitterInput" type="number" min="0" max="45" class="field ltr tabular" value="${Number(rf.jitter_minutes ?? 10)}" />
              </div>
              <div class="grp">
                <label for="repostCapInput">${esc(t('repostCapLabel'))}</label>
                <input id="repostCapInput" type="number" min="1" max="50" class="field ltr tabular" value="${Number(rf.daily_cap ?? Math.max(1, slots.length || 3))}" />
              </div>
            </div>

            ${rf.instant_mode ? `<div class="sn mb-sm">${icons.bolt()}<span>${esc(t('repostInstantFallbackNote'))}</span></div>` : ''}

            <div class="grp">
              <label for="repostCaptionModeSelect">${esc(t('repostCaptionModeLabel'))}</label>
              <select id="repostCaptionModeSelect" class="select" data-icon="caption">
                <option value="clean_original" data-icon="caption" ${capMode === 'clean_original' ? 'selected' : ''}>${esc(t('cap_clean_original'))}</option>
                <option value="original" data-icon="caption" ${capMode === 'original' ? 'selected' : ''}>${esc(t('cap_original'))}</option>
                <option value="custom_only" data-icon="caption" ${capMode === 'custom_only' ? 'selected' : ''}>${esc(t('cap_custom_only'))}</option>
                <option value="original_plus_custom" data-icon="caption" ${capMode === 'original_plus_custom' ? 'selected' : ''}>${esc(t('cap_original_plus_custom'))}</option>
              </select>
            </div>

            ${
              showCustomCap
                ? `<div class="grp">
                     <label for="repostCustomCaptionInput">${esc(t('repostCustomCaptionLabel'))}</label>
                     <textarea id="repostCustomCaptionInput" class="input" rows="2" maxlength="2000" placeholder="${esc(t('repostCustomCaptionPlaceholder'))}">${esc(rf.custom_caption || '')}</textarea>
                   </div>`
                : ''
            }
          </section>

          <section class="ws ${step === 5 ? 'on' : ''}">
            <div class="grp">
              <label for="repostStatusSelect">${esc(t('pageStatusLabel'))}</label>
              <select id="repostStatusSelect" class="select">
                <option value="active" data-icon="check" data-tone="emerald" ${(rf.status || 'active') === 'active' ? 'selected' : ''}>${esc(t('status_active'))}</option>
                <option value="paused" data-icon="pause" data-tone="amber" ${rf.status === 'paused' ? 'selected' : ''}>${esc(t('status_paused'))}</option>
              </select>
            </div>
            <div class="server-select-box inf-rows">
              <div class="inf-row"><span>${esc(t('repostUrlLabel'))}</span><b class="ltr text-truncate mw-60">${esc(rf.source_url || '-')}</b></div>
              <div class="inf-row"><span>${esc(t('repostTargetPageLabel'))}</span><b>${esc(pages.find((x) => String(x.id) === String(rf.page_id || pages[0]?.id))?.name || '-')}</b></div>
              <div class="inf-row"><span>${esc(t('repostMediaModeLabel'))}</span><b>${esc(t(`mediaShort_${rf.media_mode || 'auto'}`))}</b></div>
              <div class="inf-row"><span>${esc(t('instantModeLabel'))}</span><b>${esc(rf.instant_mode ? t('instantOnBadge') : t('instantOffLabel'))}</b></div>
              <div class="inf-row"><span>${esc(t('repostSlotsLabel'))}</span><b class="ltr tabular">${slots.map((x) => esc(formatTime12h(x))).join(', ')}</b></div>
              <div class="inf-row"><span>${esc(t('repostSortLabel'))}</span><b>${esc(t(`sort_${rf.sort_order || 'viral'}`))}</b></div>
            </div>
            <div class="sn">${icons.shield()}<span>${esc(t('ccFlowNote'))}</span></div>
          </section>

          ${rf.error ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(rf.error)}</span></div>` : ''}
        </div>

        <div class="mf">
          <button type="button" class="btn" data-action="close-repost-wiz">${esc(t('cancelBtn'))}</button>
          ${step > 1 ? `<button type="button" class="btn" data-action="wiz-prev-step">${esc(t('ccWizBack'))}</button>` : ''}
          <div class="sp"></div>
          ${
            step < 5
              ? `<button type="button" class="btn acc" data-action="wiz-next-step">${esc(t('ccWizNext'))}</button>`
              : `<button type="button" class="btn acc" id="wzSaveBtn" ${saving ? 'disabled' : ''}>
                   ${saving ? icons.spinner() : icons.check()}<span>${esc(isEditing ? t('repostUpdateBtn') : t('ccWizSave'))}</span>
                 </button>`
          }
        </div>
      </div>
    </div>
  `;
}

export function renderRepostQueueModal(modal, lang, busyMap) {
  if (!modal || modal.type !== 'repostQueue') return '';
  const t = (k, v) => translate(lang, k, v);
  const items = modal.items || [];

  return `
    <div class="modal-backdrop" data-action="close-modal-backdrop">
      <div class="modal-card modal-card-wide stack" role="dialog" aria-modal="true" aria-labelledby="repostQueueTitle">
        <div class="row">
          <div class="min-w-0">
            <h3 id="repostQueueTitle">${esc(modal.sourceName || t('repostQueueModalTitle'))}</h3>
            <div class="muted small-text">${esc(t('repostQueueModalTitle'))}</div>
          </div>
          <button type="button" class="ico-btn" data-action="close-modal" aria-label="${esc(t('closeBtn'))}">${icons.close()}</button>
        </div>
        ${
          modal.loading
            ? `<div class="skeleton-line w-100 h-skel-xl"></div>`
            : modal.error
              ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(modal.error)}</span></div>`
              : items.length === 0
                ? `<div class="muted small-text">${esc(t('repostQueueEmpty'))}</div>`
                : `<div class="repost-queue-list">
                     ${items
                       .map((it) => {
                         const vStr = formatCompactViews(it.view_count);
                         const dStr = formatDurationSec(it.duration_sec);
                         const canSkip = it.status === 'queued' || it.status === 'failed';
                         const canRequeue = it.status === 'skipped';
                         const busyItem = busyMap.has(`skip-repost-item:${it.id}`);
                         const isPhotoItem = it.media_kind === 'photo';
                         return `
                       <div class="repost-queue-row">
                         ${it.thumbnail_url ? `<img src="${esc(it.thumbnail_url)}" alt="" class="repost-queue-thumb" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : ''}
                         <div class="min-w-0 flex-1">
                           <div class="repost-mini-title">${esc(it.title || it.video_id)}</div>
                           <div class="muted small-text ltr tabular row-start">
                             <span class="rp-type-chip ${isPhotoItem ? 'photo' : 'video'}">${isPhotoItem ? icons.image() : icons.video()}${esc(t(isPhotoItem ? 'mediaKindPhoto' : 'mediaKindVideo'))}</span>
                             <span>${[dStr, vStr ? `${vStr} ${t('repostViewsShort')}` : '', it.upload_date || ''].filter(Boolean).join(' · ')}</span>
                           </div>
                           ${it.fb_post_id ? `<div class="small-text ltr tone-gr">FB ID: ${esc(it.fb_post_id)}</div>` : ''}
                           ${it.error ? `<div class="field-error">${esc(it.error)}</div>` : ''}
                         </div>
                         <div class="row-start">
                           ${renderStatusBadge(it.status, t(`status_${it.status}`) || t(`slot_${it.status}`) || it.status)}
                           ${
                             canSkip
                               ? `<button type="button" class="btn sm" data-action="skip-repost-item" data-id="${it.id}" data-mode="skip" ${busyItem ? 'disabled' : ''}>${esc(t('repostSkipBtn'))}</button>`
                               : canRequeue
                                 ? `<button type="button" class="btn sm" data-action="skip-repost-item" data-id="${it.id}" data-mode="requeue" ${busyItem ? 'disabled' : ''}>${esc(t('repostRequeueBtn'))}</button>`
                                 : ''
                           }
                         </div>
                       </div>`;
                       })
                       .join('')}
                   </div>`
        }
      </div>
    </div>
  `;
}

export function renderLicensesView(state, lang, busyMap) {
  const t = (k, v) => translate(lang, k, v);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const creating = busyMap.has('create-license');

  return `
    <div class="stack view-enter">
      <div class="vh">
        <div>
          <h1>${esc(t('licensesTitle'))}</h1>
          <p>${esc(t('licensesDesc'))}</p>
        </div>
      </div>

      <section class="panel">
        <div class="ph">
          <div><h2>${esc(t('createLicenseBtn'))}</h2></div>
        </div>
        <div class="card-pad stack">
          <form id="createLicenseForm" class="form-grid-3 align-end">
            <div class="field-wrap">
              <label for="licLabelInput">${esc(t('licLabelInput'))}</label>
              <input id="licLabelInput" class="input" maxlength="120" placeholder="${esc(t('licLabelPlaceholder'))}" />
            </div>
            <div class="field-wrap">
              <label for="licMaxPagesInput">${esc(t('licMaxPagesLabel'))}</label>
              <input id="licMaxPagesInput" type="number" min="1" max="500" class="input ltr tabular" value="20" />
            </div>
            <div class="field-wrap">
              <label for="licExpirySelect">${esc(t('licExpiryLabel'))}</label>
              <select id="licExpirySelect" class="select">
                <option value="0" data-icon="clock" selected>${esc(t('licNeverExpires'))}</option>
                <option value="30" data-icon="clock">${esc(t('licDays30'))}</option>
                <option value="90" data-icon="clock">${esc(t('licDays90'))}</option>
                <option value="365" data-icon="clock">${esc(t('licDays365'))}</option>
              </select>
            </div>
            <div>
              <button type="submit" class="btn acc" ${creating ? 'disabled' : ''}>
                ${creating ? icons.spinner() : icons.key()}
                <span>${esc(t('createLicenseBtn'))}</span>
              </button>
            </div>
          </form>

          ${
            state.createdLicenseKey
              ? `<div class="stack-sm server-select-box border-ac">
                  <div class="row">
                    <strong>${esc(t('licCreatedTitle'))}</strong>
                    <button type="button" class="ico-btn" id="dismissCreatedKeyBtn" aria-label="${esc(t('closeBtn'))}">${icons.close()}</button>
                  </div>
                  <div class="code-box ltr code-key-lg">${esc(state.createdLicenseKey)}</div>
                  <div class="row-start">
                    <button type="button" class="btn sm pri ${state.licenseKeyCopied ? 'is-copied' : ''}" id="copyCreatedKeyBtn">
                      ${state.licenseKeyCopied ? icons.check() : icons.copy()}
                      <span>${esc(state.licenseKeyCopied ? t('copiedMsg') : t('copyKeyBtn'))}</span>
                    </button>
                    ${canShare ? `<button type="button" class="btn sm" id="shareCreatedKeyBtn">${icons.share()}<span>${esc(t('shareKeyBtn'))}</span></button>` : ''}
                  </div>
                </div>`
              : ''
          }
        </div>
      </section>

      <section class="panel">
        ${
          state.licenses.length === 0
            ? `<div class="empty-state">${illustrations.noPages()}<p class="muted">${esc(t('licensesEmpty'))}</p></div>`
            : `<div>
                <div class="lic-grid-head" aria-hidden="true">
                  <span>${esc(t('licColCustomer'))}</span>
                  <span>${esc(t('licColStatus'))}</span>
                  <span>${esc(t('licColUsage'))}</span>
                  <span>${esc(t('licColDrive'))}</span>
                  <span>${esc(t('licColExpires'))}</span>
                  <span>${esc(t('licColActions'))}</span>
                </div>
                ${state.licenses
                  .map((lic) => {
                    const isActive = lic.status === 'active';
                    const revealed = Boolean(state.revealedLicenseIds?.has?.(lic.id));
                    const hasFullKey = Boolean(lic.raw_key);
                    return `
                    <div class="lic-grid-row">
                      <div class="min-w-0">
                        <div class="row-title">${esc(lic.label || `#${lic.id}`)}</div>
                        ${
                          hasFullKey
                            ? `<div class="code-box ltr tabular code-key-compact">${esc(revealed ? lic.raw_key : `${lic.key_prefix}••••••••••••`)}</div>
                               <div class="row-start mt-xs">
                                 <button type="button" class="btn sm" data-action="toggle-reveal-license" data-id="${lic.id}">
                                   ${revealed ? icons.eyeOff() : icons.eye()}
                                   <span>${esc(t(revealed ? 'licHideKeyBtn' : 'licShowKeyBtn'))}</span>
                                 </button>
                                 <button type="button" class="btn sm" data-action="copy-license-key" data-key="${esc(lic.raw_key)}">
                                   ${icons.copy()}
                                   <span>${esc(t('copyKeyBtn'))}</span>
                                 </button>
                                 ${
                                   canShare
                                     ? `<button type="button" class="btn sm" data-action="share-license-key" data-key="${esc(lic.raw_key)}" data-label="${esc(lic.label || '')}">
                                          ${icons.share()}
                                          <span>${esc(t('shareKeyBtn'))}</span>
                                        </button>`
                                     : ''
                                 }
                               </div>`
                            : `<div class="muted small-text ltr tabular">${esc(lic.key_prefix)} · ${esc(t('licLegacyKeyHint'))}</div>`
                        }
                        <div class="muted small-text row-start mt-xs">
                          <span>${esc(t('licCreatedAtLabel'))}: <span class="ltr tabular">${esc(formatExactUtc(lic.created_at) || '-')}</span></span>
                          <span>·</span>
                          <span>${esc(t('licAccountsCountLabel'))}: <strong class="tabular">${Number(lic.account_count || 0)}</strong></span>
                          <span>·</span>
                          <span>${esc(t('licRepostsCountLabel'))}: <strong class="tabular">${Number(lic.repost_count || 0)}</strong></span>
                          <span>·</span>
                          <span>${esc(t('licPostsCountLabel'))}: <strong class="tabular">${Number(lic.posted_count || 0)}</strong></span>
                        </div>
                      </div>
                      <div>${renderStatusBadge(lic.status, t(`status_${lic.status}`))}</div>
                      <div>
                        <span class="mobile-meta-label">${esc(t('licColUsage'))}</span>
                        <span class="ltr tabular"><strong>${Number(lic.page_count || 0)}</strong> / ${Number(lic.max_pages || 20)}</span>
                      </div>
                      <div class="min-w-0">
                        <span class="mobile-meta-label">${esc(t('licColDrive'))}</span>
                        ${lic.google_email ? `<span class="ltr small-text text-truncate block">${esc(lic.google_email)}</span>` : '<span class="muted">-</span>'}
                      </div>
                      <div title="${esc(lic.expires_at ? formatExactUtc(lic.expires_at) : '')}">
                        <span class="mobile-meta-label">${esc(t('licColExpires'))}</span>
                        <span class="small-text">${lic.expires_at ? esc(formatRelativeTime(lic.expires_at, lang)) : `<span class="muted">${esc(t('licNeverExpires'))}</span>`}</span>
                      </div>
                      <div class="row-start">
                        <button type="button" class="btn sm" data-action="toggle-license" data-id="${lic.id}" data-status="${esc(lic.status)}">
                          ${esc(t(isActive ? 'disableBtn' : 'enableBtn'))}
                        </button>
                        <button type="button" class="btn sm" data-action="extend-license" data-id="${lic.id}">
                          ${esc(t('extend30Btn'))}
                        </button>
                        <button type="button" class="btn sm danger" data-action="confirm-delete-license" data-id="${lic.id}" data-name="${esc(lic.label || lic.key_prefix)}" aria-label="${esc(t('deleteBtn'))}">
                          ${icons.trash()}
                        </button>
                      </div>
                    </div>`;
                  })
                  .join('')}
              </div>`
        }
      </section>
    </div>
  `;
}

export function renderLogsView(state, lang) {
  const t = (k, v) => translate(lang, k, v);
  const { pages } = state.dashboard;
  const f = state.eventFilters;

  return `
    <div class="stack view-enter">
      <div class="vh">
        <div>
          <h1>${esc(t('navLogs'))}</h1>
          <p>${esc(t('retentionNote7d'))}</p>
        </div>
      </div>

      <section class="panel card-pad stack-sm">
        <div class="form-grid-3">
          <div class="field-wrap">
            <label for="logFilterPage">${esc(t('filterPage'))}</label>
            <select id="logFilterPage" class="select" data-search="1">
              <option value="" data-icon="pages">${esc(t('allPages'))}</option>
              ${pages.map((p) => `<option value="${p.id}" data-icon="pages" ${f.pageId === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field-wrap">
            <label for="logFilterLevel">${esc(t('filterLevel'))}</label>
            <select id="logFilterLevel" class="select">
              <option value="">${esc(t('allLevels'))}</option>
              <option value="info" data-tone="sky" ${f.level === 'info' ? 'selected' : ''}>${esc(t('level_info'))}</option>
              <option value="warn" data-tone="amber" ${f.level === 'warn' ? 'selected' : ''}>${esc(t('level_warn'))}</option>
              <option value="error" data-tone="rose" ${f.level === 'error' ? 'selected' : ''}>${esc(t('level_error'))}</option>
            </select>
          </div>
          <div class="field-wrap">
            <label for="logFilterDate">${esc(t('filterDate'))}</label>
            <input id="logFilterDate" type="date" class="input ltr" value="${esc(f.date)}" />
          </div>
        </div>
      </section>

      <section class="panel">
        ${
          state.events.length === 0
            ? `<div class="empty-state">${illustrations.noLogs()}<p class="muted">${esc(t('noLogsFound'))}</p></div>`
            : `<div class="flat-list no-outer-border">
                ${state.events
                  .map(
                    (ev) => `
                    <article class="flat-row-col">
                      <div class="row">
                        <div class="row-start">
                          ${renderStatusBadge(ev.level, t(`level_${ev.level}`))}
                          <span class="code-box ltr code-pill">${esc(ev.event_type)}</span>
                          ${ev.page_name ? `<strong class="small-strong">${esc(ev.page_name)}</strong>` : ''}
                        </div>
                        <span class="muted small-text" title="${esc(formatExactUtc(ev.created_at))}">${esc(formatRelativeTime(ev.created_at, lang))}</span>
                      </div>
                      <div class="wrap-anywhere muted">${esc(ev.message)}</div>
                    </article>`
                  )
                  .join('')}
              </div>`
        }
      </section>
    </div>
  `;
}

export function renderSettingsView(state, lang) {
  const t = (k, v) => translate(lang, k, v);
  const isAdmin = state.role === 'admin';
  const pagesCount = state.dashboard?.pages?.length || 0;
  const accountsCount = state.accounts?.length || 0;
  const driveOk = Boolean(state.driveInfo?.configured);
  const engineOk = Boolean(state.repostEngine?.configured);

  return `
    <div class="stack view-enter">
      <div class="vh">
        <div>
          <h1>${esc(t('navSettings'))}</h1>
          <p>${esc(t('settingsAppearanceDesc'))}</p>
        </div>
        <button type="button" class="btn acc" id="settingsLangBtn">${icons.globe()}<span>${esc(t('langToggle'))}</span></button>
      </div>

      <div class="set-grid">
        <div class="set-card panel stack-sm">
          <div>
            <h2>${esc(t('settingsAppearanceTitle'))}</h2>
            <p>${esc(t('settingsAppearanceDesc'))}</p>
          </div>
          <div class="field-wrap">
            <label>${esc(t('settingsThemeLabel'))}</label>
            <div class="seg-group">
              <button type="button" class="seg-btn ${state.theme === 'system' ? 'active' : ''}" data-action="set-theme" data-val="system">${icons.monitor()}<span>${esc(t('themeSystem'))}</span></button>
              <button type="button" class="seg-btn ${state.theme === 'dark' ? 'active' : ''}" data-action="set-theme" data-val="dark">${icons.moon()}<span>${esc(t('themeDark'))}</span></button>
              <button type="button" class="seg-btn ${state.theme === 'light' ? 'active' : ''}" data-action="set-theme" data-val="light">${icons.sun()}<span>${esc(t('themeLight'))}</span></button>
            </div>
          </div>
          <div class="field-wrap">
            <label>${esc(t('settingsDensityLabel'))}</label>
            <div class="seg-group">
              <button type="button" class="seg-btn ${state.density === 'comfortable' ? 'active' : ''}" data-action="set-density" data-val="comfortable">${esc(t('densityComfortable'))}</button>
              <button type="button" class="seg-btn ${state.density === 'compact' ? 'active' : ''}" data-action="set-density" data-val="compact">${esc(t('densityCompact'))}</button>
            </div>
          </div>
          <div class="field-wrap">
            <label>${esc(t('settingsAccentLabel'))}</label>
            <div class="accent-grid">
              ${ACCENT_PRESETS.map(
                (a) => `
                <button type="button" class="accent-card ${state.accent === a.id ? 'active' : ''}" data-action="set-accent" data-val="${a.id}">
                  <span class="accent-swatch swatch-${esc(a.id)}"></span>
                  <span>${esc(t(`accent_${a.id}`))}</span>
                </button>`
              ).join('')}
            </div>
          </div>
        </div>

        <div class="set-card panel">
          <h2>${esc(t('ccSetWorkspace'))}</h2>
          <p>${esc(t('ccSetWorkspaceDesc'))}</p>
          <div class="inf-rows">
            <div class="inf-row"><span>${esc(t('ccSetWorkspace'))}</span><b>${esc(state.workspaceLabel || t(isAdmin ? 'workspaceAdmin' : 'workspaceLicense'))}</b></div>
            <div class="inf-row"><span>${esc(t('ccWorkspaceRole'))}</span><b>${esc(isAdmin ? t('workspaceAdmin') : t('workspaceLicense'))}</b></div>
            <div class="inf-row"><span>${esc(t('ccConnectedAccs'))}</span><b class="ltr tabular">${accountsCount}</b></div>
            <div class="inf-row"><span>${esc(t('ccConnectedPages'))}</span><b class="ltr tabular">${pagesCount}</b></div>
            <div class="inf-row"><span>${esc(t('ccDriveStatus'))}</span><b class="tone-${driveOk ? 'gr' : 'am'}">${esc(driveOk ? t('ccEnabled') : t('googleNotConnected'))}</b></div>
            <div class="inf-row"><span>${esc(t('ccCloudEngine'))}</span><b class="tone-${engineOk ? 'gr' : 'am'}">${esc(engineOk ? t('repostEngineOnline') : t('repostEngineNotSet'))}</b></div>
            <div class="inf-row"><span>${esc(t('appVersionLabel'))}</span><b class="ltr tabular">v${esc(state.appVersion || '2.7.0')}</b></div>
            ${
              state.desktopVersion
                ? `<div class="inf-row"><span>${esc(t('desktopVersionLabel'))}</span><b class="ltr tabular">v${esc(state.desktopVersion)}</b></div>`
                : ''
            }
            ${
              state.androidVersion
                ? `<div class="inf-row"><span>${esc(t('androidVersionLabel'))}</span><b class="ltr tabular">v${esc(state.androidVersion)} (${Number(state.androidVersionCode || 0)})</b></div>`
                : ''
            }
          </div>
          <div class="mt-sm stack-xs">
            ${
              state.isAppShell
                ? state.desktopUpdateDownloading || state.androidUpdateDownloading
                  ? `<div class="update-status-box is-downloading" role="status" aria-live="polite">
                       <div class="update-status-msg">
                         ${icons.spinner()}
                         <span>${esc(
                           t('updateDownloadingMsg', {
                             pct: state.androidUpdateDownloading
                               ? state.androidUpdatePercent || 0
                               : state.desktopUpdatePercent || 0,
                           })
                         )}</span>
                       </div>
                     </div>`
                  : state.updateAvailable
                    ? `<div class="update-status-box is-ready" role="status" aria-live="polite">
                         <div class="update-status-msg">
                           ${icons.sparkles()}
                           <span>${esc(
                             state.updateApplying
                               ? t('updatingAppMsg')
                               : state.androidUpdateReady
                                 ? t('androidUpdateReadyMsg')
                                 : t('updateReadyShort')
                           )}</span>
                         </div>
                         <button type="button" class="btn acc w-full" id="settingsApplyUpdateBtn" ${state.updateApplying ? 'disabled' : ''}>
                           ${state.updateApplying ? icons.spinner() : icons.refresh()}
                           <span>${esc(state.updateApplying ? t('updatingAppMsg') : t('updateNowBtn'))}</span>
                         </button>
                       </div>`
                    : `${
                        state.updateCheckStatus === 'up-to-date'
                          ? `<div class="update-status-box is-ok" role="status" aria-live="polite">
                               <div class="update-status-msg">
                                 ${icons.check()}
                                 <span>${esc(t('upToDateToast'))}</span>
                               </div>
                             </div>`
                          : ''
                      }
                       <button type="button" class="btn w-full" id="checkUpdateBtn" ${state.checkingUpdate ? 'disabled' : ''}>
                         ${state.checkingUpdate ? icons.spinner() : icons.refresh()}
                         <span>${esc(t('checkUpdateBtn'))}</span>
                       </button>`
                : ''
            }
            ${
              !state.pwaInstalled && (state.deferredInstallPrompt || state.isIosSafari)
                ? `<button type="button" class="btn w-full" id="settingsInstallPwaBtn">${icons.download()}<span>${esc(t('pwaInstallBtn'))}</span></button>`
                : state.pwaInstalled
                  ? `<div>${renderStatusBadge('active', t('pwaInstalledBadge'))}</div>`
                  : ''
            }
          </div>
        </div>

        <div class="set-card panel">
          <h2>${esc(t('ccSetStorage'))}</h2>
          <p>${esc(t('ccSetStorageDesc'))}</p>
          <div class="inf-rows">
            <div class="inf-row"><span>${esc(t('ccDeleteAfterPub'))}</span><b class="tone-gr">${esc(t('ccEnabled'))}</b></div>
            <div class="inf-row"><span>${esc(t('ccTempStorage'))}</span><b>${esc(t('ccTempZero'))}</b></div>
            <div class="inf-row"><span>${esc(t('ccMaxFileSize'))}</span><b>${esc(t('ccZeroLocalHeld'))}</b></div>
          </div>
        </div>

        <div class="set-card panel">
          <h2>${esc(t('ccSetDuplicate'))}</h2>
          <p>${esc(t('ccSetDuplicateDesc'))}</p>
          <div class="inf-rows">
            <div class="inf-row"><span>${esc(t('ccDupPrimary'))}</span><b>${esc(t('ccDupPrimaryVal'))}</b></div>
            <div class="inf-row"><span>${esc(t('ccDupSecondary'))}</span><b>${esc(t('ccDupSecondaryVal'))}</b></div>
            <div class="inf-row"><span>${esc(t('settingsLangTitle'))}</span><b>${esc(lang === 'ps' ? 'پښتو (RTL)' : 'English (LTR)')}</b></div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderMoreSheetModal(open, navOverflowItems, state, lang) {
  if (!open) return '';
  const t = (k, v) => translate(lang, k, v);
  const canInstall = !state.pwaInstalled && (Boolean(state.deferredInstallPrompt) || Boolean(state.isIosSafari));
  const globalPaused = Boolean(state.dashboard?.globalPause);

  return `
    <div class="cs-backdrop" data-action="close-more-sheet-backdrop">
      <div class="cs-sheet more-sheet" role="dialog" aria-modal="true" aria-label="${esc(t('moreMenuTitle'))}">
        <div class="cs-sheet-handle" aria-hidden="true"></div>
        <div class="cs-sheet-head">
          <strong class="cs-sheet-title">${esc(t('moreMenuTitle'))}</strong>
          <button type="button" class="ico-btn" data-action="close-more-sheet" aria-label="${esc(t('closeBtn'))}">${icons.close()}</button>
        </div>
        <div class="more-sheet-body stack-sm">
          <button type="button" class="more-live-card ${globalPaused ? 'is-paused' : ''}" id="moreGlobalPauseBtn">
            <span class="more-live-dot"><i></i></span>
            <span class="more-live-copy">
              <strong>${esc(globalPaused ? t('ccPausedBadge') : t('ccLiveBadge'))}</strong>
              <small>${esc(globalPaused ? t('resumeAllBtn') : t('pauseAllBtn'))}</small>
            </span>
            <span class="more-live-pill">${esc(globalPaused ? t('resumeAllBtn') : t('pauseAllBtn'))}</span>
          </button>
          <div class="more-nav-grid">
            ${navOverflowItems
              .map(
                (n) => `
              <button type="button" class="more-tile ${state.tab === n.id ? 'on' : ''}" data-tab="${n.id}">
                <span class="more-tile-ic">${n.icon}</span>
                <span>${esc(n.label)}</span>
              </button>`
              )
              .join('')}
          </div>
          <div class="divider"></div>
          <div class="stack-sm">
            <button type="button" class="more-action-row" id="moreRefreshBtn">
              ${icons.refresh()}<span>${esc(t('refreshBtn'))}</span>
            </button>
            <button type="button" class="more-action-row" id="morePaletteBtn">
              ${icons.search()}<span>${esc(t('cmdButtonLabel'))}</span>
            </button>
            ${
              canInstall
                ? `<button type="button" class="more-action-row" id="moreInstallPwaBtn">
                     ${icons.download()}<span>${esc(t('pwaInstallBtn'))}</span>
                   </button>`
                : ''
            }
            <button type="button" class="more-action-row tone-rd" id="moreLogoutBtn">
              ${icons.logout()}<span>${esc(t('logoutBtn'))}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderCommandPalette(palette, pages, globalPause, lang, isAdmin = false) {
  if (!palette?.open) return '';
  const t = (k, v) => translate(lang, k, v);
  const q = (palette.query || '').trim().toLowerCase();

  const actions = [
    { id: 'cmd-posts', label: t('goToPostsAction'), icon: icons.posts() },
    { id: 'cmd-repost', label: t('manageRepostAction'), icon: icons.repeat() },
    ...(isAdmin ? [{ id: 'cmd-servers', label: t('manageServersAction'), icon: icons.server() }] : []),
    { id: 'cmd-pause', label: globalPause ? t('resumeAllBtn') : t('pauseAllBtn'), icon: globalPause ? icons.play() : icons.pause() },
    ...(isAdmin ? [{ id: 'cmd-licenses', label: t('createLicenseAction'), icon: icons.key() }] : []),
    { id: 'cmd-add-page', label: t('addPageAction'), icon: icons.pages() },
    { id: 'cmd-logs', label: t('goToLogsAction'), icon: icons.logs() },
    { id: 'cmd-settings', label: t('navSettings'), icon: icons.settings() },
  ].filter((a) => !q || a.label.toLowerCase().includes(q));

  const matchedPages = pages
    .filter((p) => !q || p.name.toLowerCase().includes(q) || String(p.fb_page_id).includes(q))
    .slice(0, 8);

  return `
    <div class="palette-backdrop" data-action="close-palette-backdrop">
      <div class="palette-box" role="dialog" aria-modal="true" aria-label="${esc(t('cmdButtonLabel'))}">
        <div class="palette-head">
          ${icons.search()}
          <input id="paletteInput" class="palette-input" type="search" placeholder="${esc(t('cmdPlaceholder'))}" value="${esc(palette.query)}" autofocus />
          <span class="kbd ltr">Esc</span>
        </div>
        <div class="palette-list">
          ${
            actions.length === 0 && matchedPages.length === 0
              ? `<div class="muted small-text empty-center">${esc(t('cmdNoResults'))}</div>`
              : ''
          }
          ${
            actions.length > 0
              ? `<div class="palette-group">${esc(t('cmdSectionActions'))}</div>
                 ${actions
                   .map(
                     (a) => `
                   <button type="button" class="palette-item" data-action="run-palette-action" data-cmd="${a.id}">
                     <span class="row-start">${a.icon}<span>${esc(a.label)}</span></span>
                     ${icons.chevronEnd()}
                   </button>`
                   )
                   .join('')}`
              : ''
          }
          ${
            matchedPages.length > 0
              ? `<div class="palette-group">${esc(t('cmdSectionPages'))}</div>
                 ${matchedPages
                   .map(
                     (p) => `
                   <button type="button" class="palette-item" data-action="open-drawer" data-id="${p.id}" data-drawer-tab="schedule">
                     <span class="row-start">
                       ${renderAvatar(p.name, p.picture_url, 'sm')}
                       <span>${esc(p.name)}</span>
                     </span>
                     ${renderStatusBadge(p.status, t(`status_${p.status}`))}
                   </button>`
                   )
                   .join('')}`
              : ''
          }
        </div>
      </div>
    </div>
  `;
}

export function renderConfirmModal(confirmState, lang) {
  if (!confirmState) return '';
  const t = (k, v) => translate(lang, k, v);
  return `
    <div class="modal-backdrop">
      <div class="modal-card stack" role="dialog" aria-modal="true" aria-labelledby="confirmTitle">
        <div class="row">
          <h3 id="confirmTitle">${esc(confirmState.title)}</h3>
          <button type="button" class="ico-btn" data-action="close-confirm" aria-label="${esc(t('closeBtn'))}">${icons.close()}</button>
        </div>
        <p class="muted">${esc(confirmState.message)}</p>
        <div class="row-start">
          <button type="button" id="confirmOkBtn" class="btn ${confirmState.danger ? 'btn-danger' : 'acc'}">${esc(t('confirmBtn'))}</button>
          <button type="button" class="btn" data-action="close-confirm">${esc(t('cancelBtn'))}</button>
        </div>
      </div>
    </div>
  `;
}

export function renderPickPagesModal(modal, lang) {
  if (!modal || modal.type !== 'pickPages') return '';
  const t = (k, v) => translate(lang, k, v);
  return `
    <div class="modal-backdrop">
      <div class="modal-card stack" role="dialog" aria-modal="true" aria-labelledby="pickPagesTitle">
        <div class="row">
          <h3 id="pickPagesTitle">${esc(t('pickPagesTitle'))}</h3>
          <button type="button" class="ico-btn" data-action="close-modal" aria-label="${esc(t('closeBtn'))}">${icons.close()}</button>
        </div>
        ${
          modal.loading
            ? `<div class="skeleton-line w-100 h-skel-md"></div>`
            : modal.error
              ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(modal.error)}</span></div>`
              : `
            <p class="muted small-text">${esc(t('pickPagesHint'))}</p>
            <div class="stack-sm">
              ${modal.pages
                .map(
                  (p) => `
                  <label class="checkbox-row">
                    <input type="checkbox" class="pick-page-cb" value="${esc(p.fb_page_id)}" ${modal.selected.has(p.fb_page_id) ? 'checked' : ''} />
                    ${renderAvatar(p.name, p.picture_url, 'sm')}
                    <div class="min-w-0 flex-1">
                      <strong class="wrap-anywhere">${esc(p.name)}</strong>
                      <div class="muted small-text ltr">${esc(p.fb_page_id)}</div>
                    </div>
                    ${p.alreadyAdded ? renderStatusBadge('active', t('alreadyAdded')) : ''}
                  </label>`
                )
                .join('')}
            </div>
            <div class="row-start">
              <button type="button" id="savePickedPagesBtn" class="btn acc">${esc(t('addSelectedPagesBtn'))}</button>
              <button type="button" class="btn" data-action="close-modal">${esc(t('cancelBtn'))}</button>
            </div>
          `
        }
      </div>
    </div>
  `;
}
