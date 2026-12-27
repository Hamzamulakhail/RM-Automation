import {
  apiFetch,
  buildScheduleSummary,
  esc,
  formatTime12h,
  runCountUps,
  safeStorageGet,
  safeStorageSet,
  to24hHHMM,
} from './js/api.js';
import {
  buildFlowModel,
  getCombinedPageTodayMetrics,
  renderAccountsView,
  renderAutomationFlowPanel,
  renderAvatar,
  renderCommandPalette,
  renderConfirmModal,
  renderDashboardStats,
  renderLicensesView,
  renderLogsView,
  renderMoreSheetModal,
  renderPageDrawer,
  renderPagesDirectory,
  renderPickPagesModal,
  renderPostsView,
  renderRepostQueueModal,
  renderRepostView,
  renderRepostWizardModal,
  renderServersView,
  renderSettingsView,
  renderSkeletonGrid,
} from './js/components.js';
import { closeAllCustomSelects, enhanceCustomSelects } from './js/dropdown.js';
import { translate } from './js/i18n.js';
import { icons, illustrations } from './js/icons.js';

function resolveInitialTheme() {
  const saved = safeStorageGet('pp_theme');
  if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  return 'dark';
}

function resolveInitialAccent() {
  const saved = safeStorageGet('pp_accent');
  return ['aurora', 'violet', 'emerald', 'amber', 'rose'].includes(saved) ? saved : 'aurora';
}

function createEmptyRepostForm(firstPageId = '') {
  return {
    editingId: null,
    name: '',
    source_url: '',
    page_id: firstPageId ? String(firstPageId) : '',
    sort_order: 'viral',
    max_duration_sec: 300,
    media_mode: 'auto',
    instant_mode: false,
    caption_mode: 'clean_original',
    custom_caption: '',
    slots: ['09:00', '15:00', '21:00'],
    newSlotHour: 9,
    newSlotMinute: 0,
    newSlotPeriod: 'AM',
    jitter_minutes: 10,
    daily_cap: 3,
    status: 'active',
    error: '',
  };
}

const state = {
  lang: safeStorageGet('pp_lang') === 'en' ? 'en' : 'ps',
  theme: resolveInitialTheme(),
  accent: resolveInitialAccent(),
  density: safeStorageGet('pp_density') === 'compact' ? 'compact' : 'comfortable',
  sidebarCollapsed: safeStorageGet('pp_sidebar') === '1',
  moreSheetOpen: false,
  offline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
  pwaInstalled: Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches || window.navigator?.standalone === true
  ),
  isAppShell: Boolean(
    window.RMDesktop?.isDesktop ||
    window.Capacitor?.isNativePlatform?.() ||
    window.Capacitor?.platform === 'android' ||
    window.Capacitor?.platform === 'ios' ||
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.navigator?.standalone === true
  ),
  deferredInstallPrompt: null,
  appVersion: '',
  appBuild: '',
  desktopVersion: '',
  desktopUpdateReady: false,
  desktopUpdateDownloading: false,
  desktopUpdatePercent: 0,
  desktopUpdateVersion: '',
  androidVersion: '',
  androidVersionCode: 0,
  androidUpdateReady: false,
  androidUpdateVersion: '',
  androidUpdateApkUrl: '',
  androidUpdateDownloading: false,
  androidUpdatePercent: 0,
  updateAvailable: false,
  updateApplying: false,
  checkingUpdate: false,
  updateCheckStatus: '',
  isIosSafari:
    typeof navigator !== 'undefined' &&
    /iphone|ipad|ipod/i.test(navigator.userAgent || '') &&
    !window.MSStream &&
    !window.matchMedia?.('(display-mode: standalone)').matches,
  authenticated: false,
  role: null,
  workspaceLabel: '',
  maxPages: null,
  checkingAuth: true,
  initialLoading: false,
  tab: 'dashboard', // dashboard | posts | accounts | pages | servers | repost | licenses | logs | settings
  dashboard: { globalPause: false, ownerGlobalPause: false, pages: [], accounts: [], uploadServers: [], sparklines: null, needsAttentionCount: 0 },
  posts: [],
  postFilters: { status: '', pageId: '' },
  accounts: [],
  licenses: [],
  revealedLicenseIds: new Set(),
  createdLicenseKey: '',
  licenseKeyCopied: false,
  tokenMode: 'user',
  events: [],
  eventFilters: { pageId: '', level: '', date: '' },
  pagesPageNum: 1,
  postsPageNum: 1,
  pagesSearch: '',
  pagesStatusFilter: '',
  activeSlotPopover: null,
  driveInfo: null,
  driveFolders: null,
  drawer: null,
  modal: null,
  confirm: null,
  palette: { open: false, query: '' },
  busy: new Set(),
  toast: '',
  loginError: '',
  loginShowKey: false,
  manualTokenError: '',
  fbOAuthBanner: '',
  googleBanner: '',
  googleError: '',
  serverForm: {
    editingId: null,
    name: '',
    relay_url: '',
    relay_secret: '',
    has_secret: false,
    clear_secret: false,
    is_default: false,
    error: '',
    testResult: null,
  },
  serverTestResults: {},
  repostEngine: {
    configured: false,
    runner_mode: 'github',
    engine_url: '',
    has_secret: false,
    github_repo: '',
    github_branch: 'main',
    has_github_token: false,
    has_ytdlp_cookies: false,
    updated_at: null,
  },
  repostEngineForm: {
    runner_mode: 'github',
    github_repo: '',
    github_branch: 'main',
    github_token: '',
    clear_github_token: false,
    ytdlp_cookies: '',
    clear_ytdlp_cookies: false,
    engine_url: '',
    engine_secret: '',
    clear_secret: false,
    error: '',
    testResult: null,
  },
  repostSources: [],
  repostStatusFilter: '',
  repostSearch: '',
  repostForm: createEmptyRepostForm(),
  repostWizard: {
    open: false,
    step: 1,
    platform: 'youtube',
    form: createEmptyRepostForm(),
  },
};

let toastTimer = null;
let copiedTimer = null;
let repostCloudRefreshTimer = null;
let flowInterval = null;
let flowTimers = [];
let flowRaf = 0;
let flowJobIdx = 0;

function t(key, vars = null) {
  return translate(state.lang, key, vars);
}

function isEffectiveDark() {
  if (state.theme === 'dark') return true;
  if (state.theme === 'light') return false;
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

function applyPreferences() {
  const root = document.documentElement;
  const dark = isEffectiveDark();
  root.lang = state.lang;
  root.dir = state.lang === 'ps' ? 'rtl' : 'ltr';
  root.dataset.theme = state.theme;
  root.dataset.resolvedTheme = dark ? 'dark' : 'light';
  root.dataset.accent = state.accent;
  root.dataset.density = state.density;
  document.getElementById('themeColorMeta')?.setAttribute('content', dark ? '#090a0d' : '#f6f7f9');
  const splashSubEl = document.getElementById('bootSplashSub');
  if (splashSubEl) {
    splashSubEl.textContent = t('splashSubtitle');
    splashSubEl.dir = state.lang === 'ps' ? 'rtl' : 'ltr';
  }
  // Keep native Android / iOS status bar separated from WebView and matched to active theme
  const capStatus = window.Capacitor?.Plugins?.StatusBar;
  if (capStatus) {
    try {
      capStatus.setOverlaysWebView?.({ overlay: false })?.catch?.(() => {});
      capStatus.setBackgroundColor?.({ color: dark ? '#090a0d' : '#f6f7f9' })?.catch?.(() => {});
      capStatus.setStyle?.({ style: dark ? 'DARK' : 'LIGHT' })?.catch?.(() => {});
    } catch {
      // ignore if plugin unavailable
    }
  }

  const titleMap = {
    dashboard: 'navDashboard',
    posts: 'navPosts',
    accounts: 'navAccounts',
    pages: 'navPages',
    servers: 'navServers',
    repost: 'navRepost',
    licenses: 'navLicenses',
    logs: 'navLogs',
    settings: 'navSettings',
  };
  document.title = state.authenticated
    ? `${t('appName')} — ${t(titleMap[state.tab] || 'navDashboard')}`
    : t('appName');
}

function applyDynamicVisualProps() {
  document.querySelectorAll('.pbar i[data-bar-w]').forEach((el) => {
    const w = Math.max(0, Math.min(100, Number(el.dataset.barW || 0)));
    el.style.width = `${w}%`;
  });
  document.querySelectorAll('[data-left]').forEach((el) => {
    const left = Math.max(0, Math.min(100, Number(el.dataset.left || 0)));
    el.style.left = `${left}%`;
    if (el.dataset.width != null) {
      const width = Math.max(0, Math.min(100, Number(el.dataset.width || 0)));
      el.style.width = `${width}%`;
    }
  });
  document.querySelectorAll('circle[data-ring-pct]').forEach((el) => {
    const pct = Math.max(0, Math.min(100, Number(el.dataset.ringPct || 0)));
    const circ = Number(el.dataset.ringCirc || 289.03);
    el.setAttribute('stroke-dasharray', String(circ));
    el.setAttribute('stroke-dashoffset', String(+(circ * (1 - pct / 100)).toFixed(2)));
  });
}

function withViewTransition(fn) {
  fn();
}

function showToast(msg) {
  state.toast = msg;
  render();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = '';
    render();
  }, 3400);
}

function detectPlatformFromUrl(url) {
  const u = String(url || '').toLowerCase();
  if (u.includes('youtube.com') || u.includes('youtu.be')) return 'youtube';
  if (u.includes('tiktok.com')) return 'tiktok';
  if (u.includes('instagram.com') || u.includes('instagr.am')) return 'instagram';
  if (u.includes('facebook.com') || u.includes('fb.watch') || u.includes('fb.com')) return 'facebook';
  if (u.includes('x.com') || u.includes('twitter.com')) return 'x';
  if (u.includes('vimeo.com')) return 'vimeo';
  return '';
}

function stopFlowAnimation() {
  if (flowInterval) {
    clearInterval(flowInterval);
    flowInterval = null;
  }
  while (flowTimers.length > 0) {
    clearTimeout(flowTimers.pop());
  }
  if (flowRaf) {
    cancelAnimationFrame(flowRaf);
    flowRaf = 0;
  }
}

function startFlowAnimation() {
  stopFlowAnimation();
  if (!state.authenticated || state.checkingAuth || state.initialLoading || state.tab !== 'dashboard') return;

  const bdg = document.getElementById('fBdg');
  const msg = document.getElementById('fMsg');
  const bar = document.getElementById('fBar');
  const pct = document.getElementById('fPct');
  const eng = document.getElementById('eng');
  const engSt = document.getElementById('engStatus');
  if (!bdg || !msg || !bar || !pct || !eng) return;

  if (state.dashboard.globalPause) {
    bdg.className = 'bdg a';
    bdg.textContent = t('ccPausedBadge');
    msg.textContent = t('globalPauseActiveBanner');
    bar.style.width = '0%';
    pct.textContent = '0%';
    if (engSt) engSt.textContent = t('ccPausedBadge');
    return;
  }

  const pages = state.dashboard?.pages || [];
  const { leftNodes, visiblePages } = buildFlowModel(pages, state.repostSources, state.lang);
  if (leftNodes.length === 0 || visiblePages.length === 0) return;

  const leftMap = new Map(leftNodes.map((n) => [n.key, n]));
  const pageIdToKey = new Map(visiblePages.map((vp) => [String(vp.pageId), vp]));
  const jobs = [];

  for (const vp of visiblePages) {
    const pObj = pages.find((x) => x.id === vp.pageId);
    const activeSlot = (pObj?.today_slots || []).find((s) => s.status === 'posting' || s.status === 'pending' || s.status === 'posted');
    if (activeSlot) {
      jobs.push({
        s: 'drive',
        p: vp.key,
        f: activeSlot.file_name || pObj?.media_folder_name || vp.name,
        pageName: vp.name,
        dup: false,
      });
    }
  }

  for (const src of state.repostSources || []) {
    if (src.status === 'paused') continue;
    const platKey =
      src.platform === 'youtube' ? 'yt'
        : src.platform === 'tiktok' ? 'tt'
          : src.platform === 'instagram' ? 'ig'
            : src.platform === 'facebook' ? 'fb'
              : src.platform === 'x' ? 'x'
                : src.platform === 'vimeo' ? 'vm'
                  : 'link';
    if (!leftMap.has(platKey)) continue;
    const vp = pageIdToKey.get(String(src.page_id)) || visiblePages[0];
    const nextItem = Array.isArray(src.preview_items) && src.preview_items[0];
    jobs.push({
      s: platKey,
      p: vp.key,
      f: nextItem?.title || src.name || leftMap.get(platKey).label,
      pageName: vp.name,
      dup: Number(src.queued_count || 0) === 0 && Number(src.posted_items_count || 0) > 0,
    });
  }

  if (jobs.length === 0) {
    leftNodes.forEach((ln, idx) => {
      const vp = visiblePages[idx % visiblePages.length];
      jobs.push({
        s: ln.key,
        p: vp.key,
        f: ln.key === 'drive' ? (pages[0]?.media_folder_name || 'Drive Queue') : ln.label,
        pageName: vp.name,
        dup: false,
      });
    });
  }

  const reduced = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  const fire = (id, dur) => {
    if (reduced) return;
    const el = document.getElementById(id);
    if (!el || typeof el.animate !== 'function') return;
    el.animate([{ strokeDashoffset: 18 }, { strokeDashoffset: -118 }], {
      duration: dur,
      easing: 'cubic-bezier(.4,0,.2,1)',
    });
  };

  const prog = (from, to, dur) => {
    if (flowRaf) cancelAnimationFrame(flowRaf);
    if (reduced) {
      bar.style.width = `${to}%`;
      pct.textContent = `${to}%`;
      return;
    }
    const t0 = performance.now();
    const tick = (now) => {
      if (!document.getElementById('fBar')) return;
      const k = Math.min(1, (now - t0) / dur);
      const val = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3)));
      bar.style.width = `${val}%`;
      pct.textContent = `${val}%`;
      if (k < 1) flowRaf = requestAnimationFrame(tick);
    };
    flowRaf = requestAnimationFrame(tick);
  };

  const runJob = () => {
    if (!document.getElementById('fMsg')) {
      stopFlowAnimation();
      return;
    }
    const job = jobs[flowJobIdx % jobs.length];
    flowJobIdx++;
    const srcInfo = leftMap.get(job.s) || { label: 'Source' };

    const vWireIn = document.getElementById('vWireIn');
    const vWireOut = document.getElementById('vWireOut');

    document.querySelectorAll('#flowStage .fn.hot').forEach((n) => n.classList.remove('hot'));
    document.querySelectorAll('#flowStage .fp.live').forEach((n) => n.classList.remove('live'));
    vWireIn?.classList.remove('is-pulsing');
    vWireOut?.classList.remove('is-pulsing');

    const arrow = state.lang === 'ps' ? '←' : '→';
    const itemDisplay = job.f && job.f !== srcInfo.label ? job.f : t('ccEngineName');

    document.querySelector(`#flowStage [data-src="${job.s}"]`)?.classList.add('hot');
    fire(`gl-${job.s}`, 880);
    vWireIn?.classList.add('is-pulsing');
    bdg.className = 'bdg p';
    bdg.textContent = t('ccFlowDownloading');
    msg.innerHTML = `<b>${esc(srcInfo.label)}</b> ${arrow} ${esc(itemDisplay)}`;
    if (engSt) engSt.textContent = t('ccFlowDownloading');
    prog(0, 38, 760);

    flowTimers.push(
      setTimeout(() => {
        if (!document.getElementById('fMsg')) return;
        vWireIn?.classList.remove('is-pulsing');
        eng.classList.add('beat');
        bdg.className = 'bdg b';
        bdg.textContent = t('ccFlowProcessing');
        if (engSt) engSt.textContent = t('ccFlowCheckingId');
        prog(38, 66, 540);
      }, 740)
    );

    flowTimers.push(
      setTimeout(() => {
        if (!document.getElementById('fMsg')) return;
        eng.classList.remove('beat');
        if (job.dup) {
          bdg.className = 'bdg a';
          bdg.textContent = t('ccFlowSkipped');
          msg.innerHTML = `<b>${esc(job.f)}</b> · ${esc(t('ccIdMemoryProt'))}`;
          if (engSt) engSt.textContent = t('ccEngineScanning');
          prog(66, 100, 360);
          return;
        }
        fire(`go-${job.p}`, 860);
        vWireOut?.classList.add('is-pulsing');
        document.querySelector(`#flowStage [data-fp="${job.p}"]`)?.classList.add('live');
        bdg.className = 'bdg b';
        bdg.textContent = t('ccFlowUploading');
        msg.innerHTML = `<b>${esc(itemDisplay)}</b> ${arrow} ${esc(job.pageName)}`;
        if (engSt) engSt.textContent = t('ccFlowUploading');
        prog(66, 100, 920);
      }, 1260)
    );

    if (!job.dup) {
      flowTimers.push(
        setTimeout(() => {
          if (!document.getElementById('fMsg')) return;
          vWireOut?.classList.remove('is-pulsing');
          bdg.className = 'bdg g';
          bdg.textContent = t('ccFlowPublished');
          if (engSt) engSt.textContent = t('ccEngineScanning');
        }, 2180)
      );
    }
  };

  runJob();
  flowInterval = setInterval(runJob, 3400);
}

const api = (path, options = {}) =>
  apiFetch(path, options, () => {
    stopFlowAnimation();
    state.authenticated = false;
    state.role = null;
    state.moreSheetOpen = false;
    state.drawer = null;
    state.modal = null;
    state.confirm = null;
    state.repostWizard.open = false;
    state.palette.open = false;
    render();
  });

async function loadPosts() {
  const res = await api('/api/posts?limit=150');
  state.posts = res.posts || [];
}

function applyRepostEngineToState(engineData) {
  state.repostEngine = engineData || {
    configured: false,
    runner_mode: 'github',
    engine_url: '',
    has_secret: false,
    github_repo: '',
    github_branch: 'main',
    has_github_token: false,
    updated_at: null,
  };
  if (state.repostEngine.runner_mode) {
    state.repostEngineForm.runner_mode = state.repostEngine.runner_mode;
  }
  if (!state.repostEngineForm.github_repo && state.repostEngine.github_repo) {
    state.repostEngineForm.github_repo = state.repostEngine.github_repo;
  }
  if (
    (!state.repostEngineForm.github_branch || state.repostEngineForm.github_branch === 'main') &&
    state.repostEngine.github_branch
  ) {
    state.repostEngineForm.github_branch = state.repostEngine.github_branch;
  }
  if (!state.repostEngineForm.engine_url && state.repostEngine.engine_url) {
    state.repostEngineForm.engine_url = state.repostEngine.engine_url;
  }
}

async function loadRepostSources() {
  const res = await api('/api/repost/sources');
  applyRepostEngineToState(res.engine);
  state.repostSources = res.sources || [];
}

async function loadEvents() {
  const params = new URLSearchParams();
  if (state.eventFilters.pageId) params.set('pageId', state.eventFilters.pageId);
  if (state.eventFilters.level) params.set('level', state.eventFilters.level);
  if (state.eventFilters.date) params.set('date', state.eventFilters.date);
  const res = await api(`/api/events?${params.toString()}`);
  state.events = res.events || [];
}

function scheduleRepostCloudRefresh() {
  if (repostCloudRefreshTimer) clearTimeout(repostCloudRefreshTimer);
  repostCloudRefreshTimer = setTimeout(() => {
    if (state.authenticated && (state.tab === 'repost' || state.tab === 'dashboard' || state.tab === 'pages')) {
      loadRepostSources().then(() => render()).catch(() => {});
    }
    repostCloudRefreshTimer = setTimeout(() => {
      repostCloudRefreshTimer = null;
      if (state.authenticated && (state.tab === 'repost' || state.tab === 'dashboard' || state.tab === 'pages')) {
        loadAllData().then(() => render()).catch(() => {});
      }
    }, 30000);
  }, 25000);
}

const OFFLINE_SNAP_KEY = 'pp_offline_snap_v1';

function saveOfflineSnapshot() {
  if (!state.authenticated) return;
  try {
    const snap = {
      savedAt: Date.now(),
      role: state.role,
      workspaceLabel: state.workspaceLabel,
      maxPages: state.maxPages,
      dashboard: state.dashboard,
      accounts: state.accounts,
      driveInfo: state.driveInfo,
      repostSources: state.repostSources,
      repostEngine: {
        configured: Boolean(state.repostEngine?.configured),
        runner_mode: state.repostEngine?.runner_mode || 'github',
      },
      posts: Array.isArray(state.posts) ? state.posts.slice(0, 100) : [],
    };
    safeStorageSet(OFFLINE_SNAP_KEY, JSON.stringify(snap));
  } catch {
    // ignore storage quota errors
  }
}

function loadOfflineSnapshot() {
  try {
    const raw = safeStorageGet(OFFLINE_SNAP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function applyOfflineSnapshot(snap) {
  if (!snap) return false;
  state.authenticated = true;
  state.role = snap.role || 'user';
  state.workspaceLabel = snap.workspaceLabel || '';
  state.maxPages = snap.maxPages ?? null;
  if (snap.dashboard) state.dashboard = snap.dashboard;
  if (Array.isArray(snap.accounts)) state.accounts = snap.accounts;
  if (snap.driveInfo) state.driveInfo = snap.driveInfo;
  if (Array.isArray(snap.repostSources)) state.repostSources = snap.repostSources;
  if (snap.repostEngine) state.repostEngine = { ...state.repostEngine, ...snap.repostEngine };
  if (Array.isArray(snap.posts)) state.posts = snap.posts;
  return true;
}

const bootStartMs = Date.now();
let bootSplashHidden = false;
const isNativeCapacitor = Boolean(
  window.Capacitor?.isNativePlatform?.() ||
  window.Capacitor?.platform === 'android' ||
  window.Capacitor?.platform === 'ios'
);
// On native Android, keep only the single HD native SplashScreen — zero double logo, zero black gap!
if (isNativeCapacitor) {
  document.getElementById('bootSplash')?.remove();
}

function hideBootSplash({ immediate = false } = {}) {
  if (bootSplashHidden) return;
  bootSplashHidden = true;
  const el = document.getElementById('bootSplash');
  const finishNative = () => {
    try {
      window.Capacitor?.Plugins?.SplashScreen?.hide?.({ fadeOutDuration: 280 })?.catch?.(() => {});
    } catch {
      // ignore if plugin unavailable
    }
  };
  if (isNativeCapacitor || !el) {
    requestAnimationFrame(() => requestAnimationFrame(finishNative));
    return;
  }
  const elapsed = Date.now() - bootStartMs;
  const delay = immediate ? 0 : Math.max(0, 380 - elapsed);
  setTimeout(() => {
    finishNative();
    el.classList.add('is-done');
    setTimeout(() => el.remove(), 380);
  }, delay);
}
setTimeout(() => hideBootSplash({ immediate: true }), 4200);

async function loadAllData() {
  const requests = [
    api('/api/dashboard'),
    api('/api/accounts'),
    api('/api/drive/info'),
    api('/api/repost/sources').catch(() => null),
  ];
  if (state.role === 'admin') {
    requests.push(api('/api/licenses'));
    requests.push(api('/api/repost/engine').catch(() => null));
  }
  const [dash, accs, driveInfo, repostRes, lics, engineRes] = await Promise.all(requests);
  state.dashboard = dash;
  state.accounts = accs.accounts || [];
  state.driveInfo = driveInfo;
  if (repostRes) {
    applyRepostEngineToState(repostRes.engine);
    state.repostSources = repostRes.sources || [];
  }
  if (state.role === 'admin') {
    state.licenses = lics?.licenses || [];
    if (engineRes) {
      applyRepostEngineToState(engineRes);
    }
  } else {
    state.licenses = [];
    if (state.tab === 'licenses' || state.tab === 'servers') state.tab = 'dashboard';
  }
  if (state.tab === 'posts') {
    await loadPosts();
  } else if (state.tab === 'logs') {
    await loadEvents();
  }
  saveOfflineSnapshot();
}

async function openPickPagesModal(accountId) {
  state.modal = { type: 'pickPages', accountId, loading: true, pages: [], error: '' };
  render();
  try {
    const res = await api(`/api/accounts/${accountId}/fb-pages`);
    state.modal = {
      type: 'pickPages',
      accountId,
      loading: false,
      pages: res.pages || [],
      selected: new Set((res.pages || []).filter((p) => !p.alreadyAdded).map((p) => p.fb_page_id)),
      error: '',
    };
  } catch (err) {
    state.modal = { type: 'pickPages', accountId, loading: false, pages: [], error: err.message };
  }
  render();
}

async function openDrawer(pageId, tab = 'schedule') {
  state.palette.open = false;
  state.moreSheetOpen = false;
  state.drawer = {
    pageId,
    tab,
    sourceMode: null,
    loading: true,
    page: null,
    slots: [],
    newSlotHour: 8,
    newSlotMinute: 0,
    newSlotPeriod: 'PM',
    customCap: false,
    advOpen: false,
    relayMode: '',
    relaySecretInput: '',
    clearRelaySecret: false,
    relayTestResult: null,
    blockedFiles: [],
    recentPlans: [],
    recentEvents: [],
    preview: null,
    previewLoading: false,
    previewError: '',
    driveFoldersLoading: false,
    driveError: '',
    formError: '',
    slotError: '',
  };
  render();
  try {
    const [pageRes, driveInfo] = await Promise.all([
      api(`/api/pages/${pageId}`),
      state.driveInfo ? Promise.resolve(state.driveInfo) : api('/api/drive/info'),
    ]);
    state.driveInfo = driveInfo;
    if (!state.drawer || state.drawer.pageId !== pageId) return;
    const loadedSlots = [...(pageRes.page.slots || [])];
    const hasCustomCap =
      loadedSlots.length > 0 && Number(pageRes.page.daily_cap) > 0 && Number(pageRes.page.daily_cap) < loadedSlots.length;
    state.drawer.loading = false;
    state.drawer.page = pageRes.page;
    state.drawer.slots = loadedSlots;
    state.drawer.customCap = hasCustomCap;
    state.drawer.relayMode = pageRes.page.upload_server_id
      ? `server:${pageRes.page.upload_server_id}`
      : pageRes.page.upload_relay_url
        ? 'custom'
        : '';
    state.drawer.blockedFiles = pageRes.blockedFiles || [];
    state.drawer.recentPlans = pageRes.recentPlans || [];
    state.drawer.recentEvents = pageRes.recentEvents || [];
    render();

    if ((tab === 'source' || tab === 'drive') && driveInfo.configured && !state.driveFolders) {
      loadDriveFoldersIntoDrawer();
    } else if (tab === 'preview') {
      loadDrawerPreview();
    }
  } catch (err) {
    state.drawer = null;
    showToast(err.message);
    render();
  }
}

async function loadDriveFoldersIntoDrawer() {
  if (!state.drawer) return;
  syncDrawerFormInputs();
  state.drawer.driveFoldersLoading = true;
  state.drawer.driveError = '';
  render();
  try {
    const res = await api('/api/drive/folders');
    state.driveFolders = res.folders || [];
  } catch (err) {
    if (state.drawer) state.drawer.driveError = err.message;
  } finally {
    if (state.drawer) {
      state.drawer.driveFoldersLoading = false;
      render();
    }
  }
}

async function loadDrawerPreview() {
  if (!state.drawer) return;
  const pageId = state.drawer.pageId;
  state.drawer.previewLoading = true;
  state.drawer.previewError = '';
  render();
  try {
    const pv = await api(`/api/pages/${pageId}/preview`, { method: 'POST', body: '{}' });
    if (state.drawer && state.drawer.pageId === pageId) {
      state.drawer.preview = pv;
      state.drawer.blockedFiles = pv.blockedFiles || state.drawer.blockedFiles;
    }
  } catch (err) {
    if (state.drawer && state.drawer.pageId === pageId) {
      state.drawer.previewError = err.message;
    }
  } finally {
    if (state.drawer && state.drawer.pageId === pageId) {
      state.drawer.previewLoading = false;
      render();
    }
  }
}

function syncDrawerFormInputs() {
  if (!state.drawer || !state.drawer.page) return;
  const p = state.drawer.page;
  const nameEl = document.getElementById('editPageName');
  if (nameEl) {
    p.name = nameEl.value;
    p.status = document.getElementById('editPageStatus')?.value || p.status;
    const tzSel = document.getElementById('editTzSelect');
    p.timezone =
      tzSel?.value === '__custom__'
        ? document.getElementById('editTzCustom')?.value ?? p.timezone
        : tzSel?.value ?? p.timezone;
    p.jitter_minutes = Number(document.getElementById('editJitter')?.value ?? p.jitter_minutes);
    p.daily_cap = Number(document.getElementById('editDailyCap')?.value ?? p.daily_cap);
    p.min_gap_minutes = Number(document.getElementById('editMinGap')?.value ?? p.min_gap_minutes);
    p.ramp_up_enabled = Boolean(document.getElementById('editRampEnabled')?.checked);
    p.ramp_start = Number(document.getElementById('editRampStart')?.value ?? p.ramp_start);
    p.ramp_step_days = Number(document.getElementById('editRampStep')?.value ?? p.ramp_step_days);
    const relaySel = document.getElementById('editUploadServerSelect');
    if (relaySel) state.drawer.relayMode = relaySel.value;
    const relayUrlEl = document.getElementById('editRelayUrl');
    if (relayUrlEl) p.upload_relay_url = relayUrlEl.value.trim();
    const relaySecEl = document.getElementById('editRelaySecret');
    if (relaySecEl) state.drawer.relaySecretInput = relaySecEl.value;
    const clearRelayCb = document.getElementById('clearRelaySecretCb');
    if (clearRelayCb) state.drawer.clearRelaySecret = Boolean(clearRelayCb.checked);
  }
  const hrEl = document.getElementById('newSlotHour');
  const minEl = document.getElementById('newSlotMinute');
  if (hrEl) state.drawer.newSlotHour = Number(hrEl.value);
  if (minEl) state.drawer.newSlotMinute = Number(minEl.value);

  const capSel = document.getElementById('editCaptionsFolder');
  const medSel = document.getElementById('editMediaFolder');
  if (capSel) {
    p.captions_folder_id = capSel.value;
    p.captions_folder_name = capSel.selectedOptions?.[0]?.dataset?.name || p.captions_folder_name;
  }
  if (medSel) {
    p.media_folder_id = medSel.value;
    p.media_folder_name = medSel.selectedOptions?.[0]?.dataset?.name || p.media_folder_name;
  }
}

function syncServerFormInputs() {
  const nameEl = document.getElementById('serverNameInput');
  if (!nameEl) return;
  state.serverForm.name = nameEl.value;
  state.serverForm.relay_url = document.getElementById('serverUrlInput')?.value ?? state.serverForm.relay_url;
  state.serverForm.relay_secret = document.getElementById('serverSecretInput')?.value ?? state.serverForm.relay_secret;
  const defCb = document.getElementById('serverIsDefaultCb');
  if (defCb) state.serverForm.is_default = Boolean(defCb.checked);
  const clearCb = document.getElementById('serverClearSecretCb');
  if (clearCb) state.serverForm.clear_secret = Boolean(clearCb.checked);
}

function resetServerForm() {
  state.serverForm = {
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
}

function syncRepostEngineFormInputs() {
  const ghRepoEl = document.getElementById('repostGithubRepoInput');
  if (ghRepoEl) {
    state.repostEngineForm.github_repo = ghRepoEl.value;
    state.repostEngineForm.github_branch = document.getElementById('repostGithubBranchInput')?.value ?? 'main';
    state.repostEngineForm.github_token = document.getElementById('repostGithubTokenInput')?.value ?? '';
    const clearGhCb = document.getElementById('repostClearGithubTokenCb');
    if (clearGhCb) state.repostEngineForm.clear_github_token = Boolean(clearGhCb.checked);
    const ytCookiesEl = document.getElementById('repostYoutubeCookiesInput');
    if (ytCookiesEl) state.repostEngineForm.ytdlp_cookies = ytCookiesEl.value;
    const clearCookiesCb = document.getElementById('repostClearYoutubeCookiesCb');
    if (clearCookiesCb) state.repostEngineForm.clear_ytdlp_cookies = Boolean(clearCookiesCb.checked);
  }
  const urlEl = document.getElementById('repostEngineUrlInput');
  if (urlEl) {
    state.repostEngineForm.engine_url = urlEl.value;
    state.repostEngineForm.engine_secret = document.getElementById('repostEngineSecretInput')?.value ?? '';
    const clearCb = document.getElementById('repostClearSecretCb');
    if (clearCb) state.repostEngineForm.clear_secret = Boolean(clearCb.checked);
  }
}

function syncRepostWizardInputs() {
  const rf = state.repostWizard.form;
  const urlEl = document.getElementById('repostUrlInput');
  if (urlEl) rf.source_url = urlEl.value;
  const nameEl = document.getElementById('repostNameInput');
  if (nameEl) rf.name = nameEl.value;
  const sortEl = document.getElementById('repostSortSelect');
  if (sortEl) rf.sort_order = sortEl.value || rf.sort_order;
  const durEl = document.getElementById('repostDurationSelect');
  if (durEl) rf.max_duration_sec = Number(durEl.value || rf.max_duration_sec || 300);
  const mediaModeEl = document.getElementById('repostMediaModeSelect');
  if (mediaModeEl) rf.media_mode = mediaModeEl.value || rf.media_mode || 'auto';
  const capModeEl = document.getElementById('repostCaptionModeSelect');
  if (capModeEl) rf.caption_mode = capModeEl.value || rf.caption_mode;
  const customCapEl = document.getElementById('repostCustomCaptionInput');
  if (customCapEl) rf.custom_caption = customCapEl.value;
  const jitterEl = document.getElementById('repostJitterInput');
  if (jitterEl) rf.jitter_minutes = Number(jitterEl.value ?? rf.jitter_minutes ?? 10);
  const capEl = document.getElementById('repostCapInput');
  if (capEl) rf.daily_cap = Number(capEl.value ?? rf.daily_cap ?? 3);
  const hrEl = document.getElementById('repostSlotHour');
  if (hrEl) rf.newSlotHour = Number(hrEl.value);
  const minEl = document.getElementById('repostSlotMinute');
  if (minEl) rf.newSlotMinute = Number(minEl.value);
  const statusEl = document.getElementById('repostStatusSelect');
  if (statusEl) rf.status = statusEl.value === 'paused' ? 'paused' : 'active';
}

function resetRepostWizard(editingSource = null) {
  const firstPageId = state.dashboard?.pages?.[0]?.id ? String(state.dashboard.pages[0].id) : '';
  if (!editingSource) {
    state.repostWizard = {
      open: false,
      step: 1,
      platform: 'youtube',
      form: createEmptyRepostForm(firstPageId),
    };
    return;
  }
  let parsedSlots = ['09:00', '15:00', '21:00'];
  if (Array.isArray(editingSource.slots)) {
    parsedSlots = editingSource.slots;
  } else {
    try {
      parsedSlots = JSON.parse(editingSource.slots || '[]');
    } catch {
      parsedSlots = ['09:00', '15:00', '21:00'];
    }
  }
  const detected = editingSource.platform || detectPlatformFromUrl(editingSource.source_url) || 'youtube';
  state.repostWizard = {
    open: true,
    step: 1,
    platform: ['youtube', 'tiktok', 'instagram', 'facebook', 'x', 'vimeo'].includes(detected) ? detected : 'other',
    form: {
      editingId: editingSource.id,
      name: editingSource.name || '',
      source_url: editingSource.source_url || '',
      page_id: String(editingSource.page_id || firstPageId || ''),
      sort_order: editingSource.sort_order || 'viral',
      max_duration_sec: Number(editingSource.max_duration_sec || 300),
      media_mode: editingSource.media_mode || 'auto',
      instant_mode: Number(editingSource.instant_mode || 0) === 1,
      caption_mode: editingSource.caption_mode || 'clean_original',
      custom_caption: editingSource.custom_caption || '',
      slots: Array.isArray(parsedSlots) && parsedSlots.length > 0 ? parsedSlots : ['09:00', '15:00', '21:00'],
      newSlotHour: 9,
      newSlotMinute: 0,
      newSlotPeriod: 'AM',
      jitter_minutes: Number(editingSource.jitter_minutes ?? 10),
      daily_cap: Number(editingSource.daily_cap ?? 3),
      status: editingSource.status === 'paused' ? 'paused' : 'active',
      error: '',
    },
  };
}

async function openRepostQueueModal(sourceId, sourceName) {
  state.modal = { type: 'repostQueue', sourceId, sourceName, loading: true, items: [], error: '' };
  render();
  try {
    const res = await api(`/api/repost/sources/${sourceId}/queue`);
    state.modal = {
      type: 'repostQueue',
      sourceId,
      sourceName: res.source?.name || sourceName,
      loading: false,
      items: res.items || [],
      error: '',
    };
  } catch (err) {
    state.modal = { type: 'repostQueue', sourceId, sourceName, loading: false, items: [], error: err.message };
  }
  render();
}

function updateLiveScheduleSummaryInDom() {
  if (!state.drawer?.page) return;
  syncDrawerFormInputs();
  const p = state.drawer.page;
  const summaryEl = document.getElementById('scheduleLiveSummary')?.querySelector('span');
  if (summaryEl) {
    const cap = state.drawer.customCap ? p.daily_cap : Math.max(1, state.drawer.slots.length || 1);
    summaryEl.textContent = buildScheduleSummary(
      {
        slots: state.drawer.slots,
        jitter: p.jitter_minutes,
        dailyCap: cap,
        minGap: p.min_gap_minutes,
        rampEnabled: p.ramp_up_enabled,
        rampStart: p.ramp_start,
      },
      state.lang
    );
  }
}

function isValidIanaTimezone(tz) {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function renderLogin() {
  return `
    <main class="login-wrap">
      <div class="login-top-controls">
        <button type="button" class="ico-btn" id="themeToggleBtn" aria-label="${esc(isEffectiveDark() ? t('themeLight') : t('themeDark'))}">
          ${isEffectiveDark() ? icons.sun() : icons.moon()}
        </button>
        <button type="button" class="btn sm" id="langToggleBtn">
          ${icons.globe()}<span>${esc(t('langToggle'))}</span>
        </button>
      </div>

      <div class="login-card stack">
        <div class="login-brand-row">
          <div class="logo"><img src="/assets/logo.png" alt="RM Automation" /></div>
          <div class="brand-copy">
            <b>${esc(t('appName'))}</b>
            <small>${esc(t('appSubtitle'))}</small>
          </div>
        </div>

        <div class="divider"></div>

        <div>
          <h1 class="login-heading">${esc(t('loginTitle'))}</h1>
          <p class="muted small-text mt-2xs">${esc(t('loginHint'))}</p>
        </div>

        ${state.loginError ? `<div class="inline-alert inline-alert-danger">${icons.xCircle()}<span>${esc(state.loginError)}</span></div>` : ''}

        <form id="loginForm" class="stack" novalidate>
          <div class="field-wrap">
            <label for="loginPassword">${esc(t('passwordLabel'))}</label>
            <div class="key-input-wrap">
              <span class="key-input-icon">${icons.key()}</span>
              <input
                id="loginPassword"
                type="${state.loginShowKey ? 'text' : 'password'}"
                class="input ltr key-input-field"
                placeholder="${esc(t('passwordPlaceholder'))}"
                required
                autocomplete="current-password"
              />
              <button
                type="button"
                id="toggleLoginKeyVis"
                class="key-vis-btn"
                aria-label="Toggle visibility"
              >
                ${state.loginShowKey ? icons.eyeOff() : icons.eye()}
              </button>
            </div>
          </div>
          <button type="submit" class="btn acc w-full login-submit" ${state.busy.has('login') ? 'disabled' : ''}>
            ${state.busy.has('login') ? icons.spinner() : icons.zap()}
            <span>${esc(t('loginBtn'))}</span>
          </button>
        </form>
      </div>
    </main>
  `;
}

function getNavItems(isAdmin) {
  return [
    { id: 'dashboard', section: 'workspace', mobileMain: true, label: t('navDashboard'), shortLabel: t('navDashboardShort'), icon: icons.dashboard(), cls: '' },
    { id: 'pages', section: 'workspace', mobileMain: true, label: t('navPages'), shortLabel: t('navPagesShort'), icon: icons.pages(), cls: 'nb-pages' },
    { id: 'posts', section: 'workspace', mobileMain: true, label: t('navPosts'), shortLabel: t('navPostsShort'), icon: icons.posts(), cls: '' },
    { id: 'accounts', section: 'workspace', mobileMain: false, label: t('navAccounts'), shortLabel: t('navAccountsShort'), icon: icons.drive(), cls: 'nb-drive' },
    { id: 'repost', section: 'workspace', mobileMain: true, label: t('navRepost'), shortLabel: t('navRepostShort'), icon: icons.repeat(), cls: 'nb-repost' },
    ...(isAdmin ? [{ id: 'servers', section: 'system', mobileMain: false, label: t('navServers'), icon: icons.server(), cls: 'nb-servers' }] : []),
    ...(isAdmin ? [{ id: 'licenses', section: 'system', mobileMain: false, label: t('navLicenses'), icon: icons.key(), cls: '' }] : []),
    { id: 'logs', section: 'system', mobileMain: false, label: t('navLogs'), icon: icons.logs(), cls: '' },
    { id: 'settings', section: 'system', mobileMain: false, label: t('navSettings'), icon: icons.settings(), cls: '' },
  ];
}

function renderMobileHome(pages, globalPause) {
  let postedToday = 0;
  let plannedToday = 0;
  let pendingToday = 0;
  let failedToday = 0;
  let activeCount = 0;
  let pausedCount = 0;
  let earliestNext = null;

  for (const p of pages || []) {
    if (p.status === 'active') activeCount++;
    else if (p.status === 'paused') pausedCount++;
    const m = getCombinedPageTodayMetrics(p, state.repostSources);
    postedToday += m.posted;
    pendingToday += m.pending;
    failedToday += m.failed;
    plannedToday += m.total;
    if (m.nextMs && (!earliestNext || m.nextMs < earliestNext.ms)) {
      earliestNext = { ms: m.nextMs, local: m.nextLocal };
    }
  }

  const totalPages = (pages || []).length;
  const pct = plannedToday > 0 ? Math.min(100, Math.round((postedToday / plannedToday) * 100)) : 0;
  const activePct = totalPages > 0 ? Math.min(100, Math.round((activeCount / totalPages) * 100)) : 0;
  const nextTimeStr = earliestNext ? formatTime12h(earliestNext.local) : '';
  const nextSubHtml = earliestNext
    ? esc(t('ccNextPostAt', { time: '__TIME__' })).replace(
        '__TIME__',
        `<bdi dir="ltr" class="ltr tabular">${esc(nextTimeStr)}</bdi>`
      )
    : esc(t('noNextPlanned'));

  const previewPages = [...(pages || [])]
    .sort((a, b) => {
      const ma = getCombinedPageTodayMetrics(a, state.repostSources);
      const mb = getCombinedPageTodayMetrics(b, state.repostSources);
      const ra = ma.attention ? 0 : a.status === 'active' ? 1 : 2;
      const rb = mb.attention ? 0 : b.status === 'active' ? 1 : 2;
      if (ra !== rb) return ra - rb;
      return (ma.nextMs ?? Number.MAX_SAFE_INTEGER) - (mb.nextMs ?? Number.MAX_SAFE_INTEGER);
    })
    .slice(0, 5);

  return `
    <div class="mob-only mob-home">
      <section class="mob-hero ${globalPause ? 'is-paused' : ''}" aria-label="${esc(t('mobTodayTitle'))}">
        <div class="mob-hero-top">
          <div class="mob-hero-label">
            <span>${esc(t('mobTodayTitle'))}</span>
          </div>
          <button type="button" class="mob-glass-toggle ${globalPause ? 'is-paused' : 'is-live'}" id="mobHeroPauseBtn" aria-pressed="${globalPause ? 'true' : 'false'}">
            <span class="mob-glass-knob">${globalPause ? icons.play() : icons.pause()}</span>
            <span class="mob-glass-lbl">${esc(globalPause ? t('ccPausedBadge') : t('ccLiveBadge'))}</span>
          </button>
        </div>

        <div class="mob-hero-grid">
          <div class="mob-ring-card">
            <div class="mob-ring-wrap">
              <svg class="mob-ring-svg" viewBox="0 0 116 116" aria-hidden="true">
                <defs>
                  <linearGradient id="mobRingOuterGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stop-color="var(--ac)" />
                    <stop offset="100%" stop-color="var(--ac2)" />
                  </linearGradient>
                  <linearGradient id="mobRingInnerGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stop-color="var(--gr)" />
                    <stop offset="100%" stop-color="var(--bl)" />
                  </linearGradient>
                </defs>
                <circle class="mob-ring-track" cx="58" cy="58" r="46" />
                <circle class="mob-ring-val is-outer" cx="58" cy="58" r="46" data-ring-pct="${pct}" data-ring-circ="289.03" />
                <circle class="mob-ring-track is-inner" cx="58" cy="58" r="34" />
                <circle class="mob-ring-val is-inner" cx="58" cy="58" r="34" data-ring-pct="${activePct}" data-ring-circ="213.63" />
              </svg>
              <div class="mob-ring-center">
                <strong class="ltr tabular">${pct}%</strong>
                <span class="ltr tabular">${postedToday}/${plannedToday}</span>
              </div>
            </div>
            <div class="mob-ring-foot">
              <span>${esc(t('ccActivePausedCount', { active: activeCount, paused: pausedCount }))}</span>
            </div>
          </div>

          <div class="mob-hero-stats">
            <button type="button" class="mob-stat-row tone-gr" data-tab="posts">
              <span class="mob-stat-ic">${icons.checkCircle()}</span>
              <span class="mob-stat-copy">
                <small>${esc(t('kpiPostedShort'))}</small>
                <strong class="ltr tabular">${postedToday}</strong>
              </span>
            </button>
            <button type="button" class="mob-stat-row tone-ac" data-tab="posts">
              <span class="mob-stat-ic">${icons.clock()}</span>
              <span class="mob-stat-copy">
                <small>${esc(t('kpiPendingShort'))}</small>
                <strong class="ltr tabular">${pendingToday}</strong>
              </span>
            </button>
            <button type="button" class="mob-stat-row tone-rd ${failedToday > 0 ? 'has-err' : ''}" data-tab="logs">
              <span class="mob-stat-ic">${icons.alertTriangle()}</span>
              <span class="mob-stat-copy">
                <small>${esc(t('kpiFailedShort'))}</small>
                <strong class="ltr tabular">${failedToday}</strong>
              </span>
            </button>
          </div>
        </div>

        <div class="mob-hero-meta">
          <span class="ltr tabular"><bdi dir="ltr">${totalPages}</bdi></span>
          <span>${esc(t('kpiPagesShort'))}</span>
          <span class="mob-hero-sep" aria-hidden="true">·</span>
          <span>${nextSubHtml}</span>
        </div>
      </section>

      <section aria-label="${esc(t('mobQuickAccess'))}">
        <div class="mob-sec-head">
          <h3>${esc(t('mobQuickAccess'))}</h3>
        </div>
        <div class="mob-quick">
          <button type="button" class="mob-qtile qt-pages" data-tab="pages">
            <span class="mob-qtile-ic">${icons.pages()}</span>
            <span>${esc(t('navPagesShort'))}</span>
          </button>
          <button type="button" class="mob-qtile qt-posts" data-tab="posts">
            <span class="mob-qtile-ic">${icons.posts()}</span>
            <span>${esc(t('navPostsShort'))}</span>
          </button>
          <button type="button" class="mob-qtile qt-drive" data-tab="accounts">
            <span class="mob-qtile-ic">${icons.drive()}</span>
            <span>${esc(t('navAccountsShort'))}</span>
          </button>
          <button type="button" class="mob-qtile qt-repost" data-tab="repost">
            <span class="mob-qtile-ic">${icons.repeat()}</span>
            <span>${esc(t('navRepostShort'))}</span>
          </button>
        </div>
      </section>

      ${
        previewPages.length > 0
          ? `<section aria-label="${esc(t('mobPagesPreviewTitle'))}">
              <div class="mob-sec-head">
                <h3>${esc(t('mobPagesPreviewTitle'))}</h3>
                <button type="button" class="mob-sec-link" data-tab="pages">${esc(t('mobViewAllPages'))}</button>
              </div>
              <div class="mob-page-list">
                ${previewPages
                  .map((p) => {
                    const m = getCombinedPageTodayMetrics(p, state.repostSources);
                    const tone = m.attention ? 'rd' : p.status === 'paused' ? 'am' : 'gr';
                    const isPaused = p.status === 'paused';
                    const pauseBusy = state.busy.has(`pause:${p.id}`);
                    const nextTxt = m.nextLocal ? formatTime12h(m.nextLocal) : t('noNextPlanned');
                    return `
                      <div class="mob-page-card ${m.attention ? 'is-err' : ''}">
                        <button type="button" class="mob-page-hit" data-action="open-drawer" data-id="${p.id}" data-drawer-tab="${m.attention ? 'history' : 'schedule'}">
                          ${renderAvatar(p.name, p.picture_url, 'md', tone)}
                          <div class="mob-page-copy">
                            <strong dir="auto">${esc(p.name)}</strong>
                            <span class="mob-page-sub tabular"><bdi dir="ltr">${m.posted}/${m.total}</bdi> ${esc(t('kpiPostedShort'))} · <bdi dir="ltr">${esc(nextTxt)}</bdi></span>
                          </div>
                        </button>
                        <button
                          type="button"
                          class="sw ${isPaused ? '' : 'on'}"
                          data-action="toggle-pause"
                          data-id="${p.id}"
                          data-paused="${isPaused ? '1' : '0'}"
                          aria-label="${esc(isPaused ? t('resumePage') : t('pausePage'))}"
                          ${pauseBusy ? 'disabled' : ''}
                        ></button>
                      </div>`;
                  })
                  .join('')}
              </div>
            </section>`
          : ''
      }
    </div>
  `;
}

function renderDashboard() {
  const { globalPause, ownerGlobalPause, pages } = state.dashboard;
  const attentionPages = pages.filter((p) => getCombinedPageTodayMetrics(p, state.repostSources).attention);

  return `
    <div class="stack view-enter">
      ${ownerGlobalPause ? `<div class="inline-alert inline-alert-warn">${icons.alertTriangle()}<strong>${esc(t('ownerPauseNoticeBanner'))}</strong></div>` : ''}
      ${globalPause ? `<div class="inline-alert inline-alert-danger">${icons.pause()}<strong>${esc(t('globalPauseActiveBanner'))}</strong></div>` : ''}

      ${
        attentionPages.length > 0
          ? `<section class="panel attention-panel" aria-label="${esc(t('needsAttentionTitle'))}">
              <div class="ph">
                <div class="row-start tone-rd">
                  ${icons.alertTriangle()}
                  <h2>${esc(t('needsAttentionTitle'))} (${attentionPages.length})</h2>
                </div>
                <span class="ml small-text muted attention-desc">${esc(t('needsAttentionDesc'))}</span>
              </div>
              <div class="flat-list no-outer-border">
                ${attentionPages
                  .slice(0, 5)
                  .map(
                    (p) => `
                  <div class="flat-row attention-row">
                    <div class="min-w-0 flex-1">
                      <strong class="row-title">${esc(p.name)}</strong>
                      <div class="small-text muted">${esc(p.last_error || p.account_status)}</div>
                    </div>
                    <button type="button" class="btn sm" data-action="open-drawer" data-id="${p.id}" data-drawer-tab="${p.last_error ? 'history' : 'source'}">${esc(t('detailsBtn'))}</button>
                  </div>`
                  )
                  .join('')}
              </div>
            </section>`
          : ''
      }

      ${renderMobileHome(pages, globalPause)}

      <div class="dash-desk-only stack">
        ${renderDashboardStats(pages, state.repostSources, state.lang)}
        ${renderAutomationFlowPanel(pages, state.repostSources, globalPause, state.lang)}
      </div>

      ${
        pages.length === 0
          ? `<div class="panel empty-state">
              ${illustrations.noPages()}
              <h3>${esc(t('noPagesYet'))}</h3>
              <p class="muted mw-440">${esc(t('noPagesHint'))}</p>
              <button type="button" class="btn acc" id="emptyGoAccountsBtn">${icons.plus()}<span>${esc(t('addFirstPageCta'))}</span></button>
            </div>`
          : ''
      }
    </div>
  `;
}

function renderPagesTab() {
  const { pages, accounts } = state.dashboard;
  const q = (state.pagesSearch || '').trim().toLowerCase();
  const f = state.pagesStatusFilter || '';

  const filtered = pages.filter((p) => {
    const metrics = getCombinedPageTodayMetrics(p, state.repostSources);
    if (f === 'active' && p.status !== 'active') return false;
    if (f === 'paused' && p.status !== 'paused') return false;
    if (f === 'attention' && !metrics.attention) return false;
    if (q) {
      const repostText = (state.repostSources || [])
        .filter((r) => Number(r.page_id) === Number(p.id))
        .map((r) => `${r.name || ''} ${r.source_url || ''}`)
        .join(' ');
      const hay = `${p.name || ''} ${p.fb_page_id || ''} ${p.account_name || ''} ${p.media_folder_name || ''} ${p.captions_folder_name || ''} ${repostText}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const pageSize = 20;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const curPage = Math.max(1, Math.min(state.pagesPageNum || 1, totalPages));
  const slice = filtered.slice((curPage - 1) * pageSize, curPage * pageSize);

  return renderPagesDirectory(
    pages,
    filtered,
    slice,
    curPage,
    pageSize,
    f,
    state.pagesSearch,
    accounts,
    state.repostSources,
    state.lang,
    state.busy,
    state.role === 'admin'
  );
}

let lastRenderedContextKey = '';
let lastAnimatedTab = '';
let lastInitialLoading = true;
let lastDrawerOpen = false;
let lastModalOpen = false;
let lastToastText = '';

function render() {
  stopFlowAnimation();
  applyPreferences();
  closeAllCustomSelects();
  const root = document.getElementById('app');

  const contextKey = [
    state.authenticated ? '1' : '0',
    state.tab,
    state.drawer?.page?.id || '',
    state.drawer?.tab || '',
    state.repostWizard?.open ? `wiz:${state.repostWizard.step}` : '',
    state.modal?.type || '',
  ].join('|');
  const preserveScroll = contextKey === lastRenderedContextKey;
  const savedWinScroll = preserveScroll ? window.scrollY : 0;
  const savedMbScroll = preserveScroll ? (document.querySelector('.mb')?.scrollTop || 0) : 0;
  const savedDrawerScroll = preserveScroll ? (document.querySelector('.drawer-body')?.scrollTop || 0) : 0;
  const savedNavScroll = document.querySelector('.nav')?.scrollTop || 0;
  lastRenderedContextKey = contextKey;

  if (state.checkingAuth) {
    document.body.classList.remove('is-modal-open');
    root.innerHTML = `<main class="content">${renderSkeletonGrid(4)}</main>`;
    return;
  }

  if (!state.authenticated) {
    document.body.classList.remove('is-modal-open');
    root.innerHTML = renderLogin();
    bindEvents();
    return;
  }

  const isAdmin = state.role === 'admin';
  if (!isAdmin && (state.tab === 'servers' || state.tab === 'licenses')) {
    state.tab = 'dashboard';
  }

  const isDrawerOpen = Boolean(state.drawer);
  const isAnyModalOpen = Boolean(
    state.repostWizard.open || state.moreSheetOpen || state.modal || state.confirm || state.palette.open
  );
  const isTabEnter =
    state.authenticated &&
    !state.initialLoading &&
    (state.tab !== lastAnimatedTab || lastInitialLoading);
  const drawerJustOpened = isDrawerOpen && !lastDrawerOpen;
  const modalJustOpened = isAnyModalOpen && !lastModalOpen;
  const toastJustOpened = Boolean(state.toast) && state.toast !== lastToastText;

  document.body.classList.toggle('is-modal-open', Boolean(isDrawerOpen || isAnyModalOpen));
  document.body.classList.toggle('is-tab-entering', isTabEnter);
  document.body.classList.toggle('anim-drawer', drawerJustOpened);
  document.body.classList.toggle('anim-modal', modalJustOpened);
  document.body.classList.toggle('anim-toast', toastJustOpened);

  lastAnimatedTab = state.authenticated && !state.initialLoading ? state.tab : '';
  lastInitialLoading = Boolean(state.initialLoading);
  lastDrawerOpen = isDrawerOpen;
  lastModalOpen = isAnyModalOpen;
  lastToastText = state.toast || '';

  const navItems = getNavItems(isAdmin);
  const workspaceNav = navItems.filter((n) => n.section === 'workspace');
  const systemNav = navItems.filter((n) => n.section === 'system');
  const mobileMainNav = navItems.filter((n) => n.mobileMain);
  const mobileOverflowNav = navItems.filter((n) => !n.mobileMain);
  const overflowIds = new Set(mobileOverflowNav.map((n) => n.id));

  let mainContent = '';
  if (state.initialLoading) {
    mainContent = renderSkeletonGrid(4);
  } else if (state.tab === 'dashboard') {
    mainContent = renderDashboard();
  } else if (state.tab === 'posts') {
    mainContent = renderPostsView(state, state.lang, state.busy);
  } else if (state.tab === 'accounts') {
    mainContent = renderAccountsView(state, state.lang, state.busy);
  } else if (state.tab === 'pages') {
    mainContent = renderPagesTab();
  } else if (state.tab === 'servers' && isAdmin) {
    mainContent = renderServersView(state, state.lang, state.busy);
  } else if (state.tab === 'repost') {
    mainContent = renderRepostView(state, state.lang, state.busy);
  } else if (state.tab === 'licenses' && isAdmin) {
    mainContent = renderLicensesView(state, state.lang, state.busy);
  } else if (state.tab === 'logs') {
    mainContent = renderLogsView(state, state.lang);
  } else if (state.tab === 'settings') {
    mainContent = renderSettingsView(state, state.lang);
  }

  const globalPaused = state.dashboard.globalPause;
  const pendingSlotsCount = (state.dashboard?.pages || []).reduce(
    (sum, p) => sum + (p.today_slots || []).filter((s) => s.status === 'pending' || s.status === 'posting').length,
    0
  );
  const activeHeading = navItems.find((n) => n.id === state.tab)?.label || t('appName');
  const workspaceSubText = isAdmin
    ? t('workspaceAdmin')
    : `${state.workspaceLabel || t('workspaceLicense')}${state.maxPages ? ` · ${t('workspaceMaxPages', { max: state.maxPages })}` : ''}`;

  const renderNavBtn = (n) => {
    let trailing = '';
    if (n.id === 'posts' && pendingSlotsCount > 0) {
      trailing = `<em>${pendingSlotsCount}</em>`;
    } else if (n.id === 'pages') {
      trailing = `<i class="ldot ${globalPaused ? 'paused' : ''}"></i>`;
    } else if (n.id === 'repost') {
      trailing = `<em id="rpNavCount">${state.repostSources.length}</em>`;
    }
    return `
      <button type="button" class="nb ${n.cls} ${state.tab === n.id ? 'on' : ''}" data-tab="${n.id}" aria-current="${state.tab === n.id ? 'page' : 'false'}" title="${esc(n.label)}">
        ${n.icon}<span>${esc(n.label)}</span>${trailing}
      </button>`;
  };

  root.innerHTML = `
    <div class="app ${state.sidebarCollapsed ? 'is-collapsed' : ''}">
      <aside class="sb" aria-label="Main navigation">
        <div class="brand">
          <div class="logo"><img src="/assets/logo.png" alt="RM Automation" /></div>
          <div class="brand-copy">
            <b>${esc(t('appName'))}</b>
            <small>${esc(t('brandSubControl'))}</small>
          </div>
          <button type="button" class="ico-btn sb-collapse-btn" id="sidebarCollapseBtn" aria-expanded="${state.sidebarCollapsed ? 'false' : 'true'}" aria-label="${esc(state.sidebarCollapsed ? t('expandSidebar') : t('collapseSidebar'))}" title="${esc(state.sidebarCollapsed ? t('expandSidebar') : t('collapseSidebar'))}">
            ${icons.panelToggle()}
          </button>
        </div>

        <nav class="nav">
          <div class="nav-sec">${esc(t('navSecWorkspace'))}</div>
          ${workspaceNav.map(renderNavBtn).join('')}
          <div class="nav-sec">${esc(t('navSecSystem'))}</div>
          ${systemNav.map(renderNavBtn).join('')}
        </nav>

        <div class="nb-user">
          <div class="av">${isAdmin ? 'AD' : 'RM'}</div>
          <div class="nb-user-copy min-w-0 flex-1">
            <b>${esc(state.workspaceLabel || t(isAdmin ? 'workspaceAdmin' : 'workspaceLicense'))}</b>
            <span>${esc(workspaceSubText)}</span>
          </div>
          <button type="button" class="ico-btn ico-btn-sm" id="sidebarLogoutBtn" aria-label="${esc(t('logoutBtn'))}" title="${esc(t('logoutBtn'))}">
            ${icons.logout()}
          </button>
        </div>
      </aside>

      <div class="main">
        <header class="top">
          <div class="top-mob-brand">
            <div class="top-mob-logo"><img src="/pwa-512x512.png" alt="RM Automation" /></div>
            <div class="top-mob-copy">
              <b>${esc(t('appName'))}</b>
              <span class="top-mob-status ${globalPaused ? 'is-paused' : ''}">
                <i></i>${esc(globalPaused ? t('ccPausedBadge') : t('ccLiveBadge'))}
              </span>
            </div>
          </div>
          <div class="top-head-text top-desk min-w-0">
            <div class="top-title" id="topTitle">${esc(activeHeading)}</div>
            <div class="top-sub" id="topSub">${esc(workspaceSubText)}</div>
          </div>
          <div class="sp"></div>
          <button type="button" id="cmdPaletteBtn" class="cmd-trigger top-desk" aria-label="${esc(t('cmdButtonLabel'))}">
            ${icons.search()}
            <span>${esc(t('cmdButtonLabel'))}</span>
            <span class="kbd ltr">⌘K</span>
          </button>
          <button
            type="button"
            id="globalPauseBtn"
            class="top-live top-desk ${globalPaused ? 'is-paused' : ''}"
            aria-pressed="${globalPaused ? 'true' : 'false'}"
            title="${esc(globalPaused ? t('resumeAllBtn') : t('pauseAllBtn'))}"
          >
            <i></i>
            <span>${esc(globalPaused ? t('ccPausedBadge') : t('ccLiveBadge'))}</span>
          </button>
          <button type="button" id="refreshBtn" class="ico-btn top-desk" aria-label="${esc(t('refreshBtn'))}" title="${esc(t('refreshBtn'))}">
            ${state.busy.has('refresh') ? icons.spinner() : icons.refresh()}
          </button>
          <button type="button" id="langToggleBtn" class="btn sm top-lang-btn">
            ${icons.globe()}<span class="desk-only-inline">${esc(t('langToggle'))}</span><span class="mob-only-inline">${esc(t('langToggleShort'))}</span>
          </button>
          <button type="button" id="themeToggleBtn" class="ico-btn" aria-label="${esc(isEffectiveDark() ? t('themeLight') : t('themeDark'))}" title="${esc(isEffectiveDark() ? t('themeLight') : t('themeDark'))}">
            ${isEffectiveDark() ? icons.sun() : icons.moon()}
          </button>
          <button
            type="button"
            id="mobTopMenuBtn"
            class="ico-btn mob-menu-btn ${state.moreSheetOpen || overflowIds.has(state.tab) ? 'on' : ''}"
            aria-label="${esc(t('navMore'))}"
            aria-expanded="${state.moreSheetOpen ? 'true' : 'false'}"
          >
            ${icons.menu()}
          </button>
        </header>

        ${
          state.isAppShell && (state.updateAvailable || state.desktopUpdateDownloading || state.androidUpdateDownloading)
            ? `<div class="update-banner" role="status" aria-live="polite">
                 <div class="update-banner-main">
                   ${state.desktopUpdateDownloading || state.androidUpdateDownloading ? icons.spinner() : icons.sparkles()}
                   <span>${esc(
                     state.desktopUpdateDownloading || state.androidUpdateDownloading
                       ? t('updateDownloadingMsg', {
                           pct: state.androidUpdateDownloading
                             ? state.androidUpdatePercent || 0
                             : state.desktopUpdatePercent || 0,
                         })
                       : state.updateApplying
                         ? t('updatingAppMsg')
                         : state.androidUpdateReady
                           ? t('androidUpdateReadyMsg')
                           : t('updateAvailableMsg')
                   )}</span>
                 </div>
                 ${
                   state.updateAvailable && !state.desktopUpdateDownloading && !state.androidUpdateDownloading
                     ? `<button type="button" id="applyUpdateBtn" class="btn sm acc" ${state.updateApplying ? 'disabled' : ''}>
                          ${state.updateApplying ? icons.spinner() : icons.refresh()}
                          <span>${esc(state.updateApplying ? t('updatingAppMsg') : t('updateNowBtn'))}</span>
                        </button>`
                     : ''
                 }
               </div>`
            : ''
        }
        ${state.offline ? `<div class="offline-banner" role="status">${icons.wifiOff()}<span>${esc(t('offlineBanner'))}</span></div>` : ''}

        <main class="content">${mainContent}</main>
      </div>

      <nav class="mob-nav" aria-label="Mobile navigation">
        ${mobileMainNav
          .map(
            (n) => `
          <button type="button" class="${state.tab === n.id && !state.moreSheetOpen ? 'on' : ''}" data-tab="${n.id}" aria-current="${state.tab === n.id ? 'page' : 'false'}">
            <span class="mob-nav-ic">${n.icon}</span>
            <span class="mob-nav-lbl">${esc(n.shortLabel || n.label)}</span>
          </button>`
          )
          .join('')}
      </nav>
    </div>

    ${renderMoreSheetModal(state.moreSheetOpen, mobileOverflowNav, state, state.lang)}
    ${renderPageDrawer(state.drawer, state.driveInfo, state.driveFolders, state.dashboard.uploadServers || [], state.repostSources, state.lang, state.busy, isAdmin)}
    ${renderPickPagesModal(state.modal, state.lang)}
    ${renderRepostQueueModal(state.modal, state.lang, state.busy)}
    ${renderRepostWizardModal(state.repostWizard, state.dashboard.pages || [], state.lang, state.busy, isAdmin)}
    ${renderConfirmModal(state.confirm, state.lang)}
    ${renderCommandPalette(state.palette, state.dashboard.pages || [], globalPaused, state.lang, isAdmin)}
    ${state.toast ? `<div class="toast" role="status" aria-live="polite">${icons.checkCircle()}<span>${esc(state.toast)}</span></div>` : ''}
  `;

  applyDynamicVisualProps();
  if (isTabEnter) runCountUps();
  bindEvents();
  enhanceCustomSelects();
  startFlowAnimation();

  if (savedNavScroll) {
    const navEl = document.querySelector('.nav');
    if (navEl) navEl.scrollTop = savedNavScroll;
  }
  if (preserveScroll) {
    if (savedMbScroll) {
      const mbEl = document.querySelector('.mb');
      if (mbEl) mbEl.scrollTop = savedMbScroll;
    }
    if (savedDrawerScroll) {
      const drEl = document.querySelector('.drawer-body');
      if (drEl) drEl.scrollTop = savedDrawerScroll;
    }
    if (savedWinScroll > 0 && Math.abs(window.scrollY - savedWinScroll) > 2) {
      window.scrollTo({ top: savedWinScroll, behavior: 'instant' });
    }
  }
}

const VALID_TABS = new Set(['dashboard', 'posts', 'accounts', 'pages', 'servers', 'repost', 'licenses', 'logs', 'settings']);
const LAST_TAB_STORAGE_KEY = 'rm_last_tab';

function parseTabName(raw) {
  const clean = String(raw || '').replace(/^#\/?/, '').trim().toLowerCase();
  return VALID_TABS.has(clean) ? clean : '';
}

function saveLastTab(tab) {
  try {
    if (VALID_TABS.has(tab)) localStorage.setItem(LAST_TAB_STORAGE_KEY, tab);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function readSavedTab() {
  try {
    return parseTabName(localStorage.getItem(LAST_TAB_STORAGE_KEY));
  } catch {
    return '';
  }
}

function syncTabUrl(tab, { replace = false } = {}) {
  const targetHash = tab === 'dashboard' ? '' : `#${tab}`;
  const targetUrl = `${window.location.pathname}${targetHash}`;
  if (`${window.location.pathname}${window.location.hash}` === targetUrl && !window.location.search) {
    return;
  }
  try {
    if (replace) {
      window.history.replaceState({ tab }, '', targetUrl);
    } else {
      window.history.pushState({ tab }, '', targetUrl);
    }
  } catch {
    // Ignore restricted history API contexts
  }
}

function refreshTabDataInBackground(targetTab) {
  if (targetTab === 'posts') {
    loadPosts()
      .then(() => { if (state.tab === targetTab) render(); })
      .catch((e) => showToast(e.message));
  } else if (targetTab === 'logs') {
    loadEvents()
      .then(() => { if (state.tab === targetTab) render(); })
      .catch((e) => showToast(e.message));
  } else if (targetTab === 'repost') {
    loadRepostSources()
      .then(() => { if (state.tab === targetTab) render(); })
      .catch((e) => showToast(e.message));
  } else if (targetTab === 'servers' && state.role === 'admin') {
    api('/api/repost/engine')
      .then((eng) => {
        if (eng) {
          applyRepostEngineToState(eng);
          if (state.tab === targetTab) render();
        }
      })
      .catch(() => {});
  }
}

function switchTab(nextTab, { fromHistory = false } = {}) {
  if (!VALID_TABS.has(nextTab)) {
    nextTab = 'dashboard';
  }
  if ((nextTab === 'servers' || nextTab === 'licenses') && state.role !== 'admin') {
    nextTab = 'dashboard';
  }
  const alreadySame = state.tab === nextTab && !state.moreSheetOpen && !state.palette.open;
  state.tab = nextTab;
  state.moreSheetOpen = false;
  state.palette.open = false;

  saveLastTab(nextTab);
  if (!fromHistory) {
    syncTabUrl(nextTab, { replace: alreadySame });
  }

  // Render immediately (0ms sidebar response) — never block tab switch on API round-trips
  if (!alreadySame) {
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // Refresh latest data silently in the background
  refreshTabDataInBackground(nextTab);
}

async function triggerInstallPwa() {
  if (state.deferredInstallPrompt) {
    try {
      await state.deferredInstallPrompt.prompt();
      const choice = await state.deferredInstallPrompt.userChoice;
      if (choice?.outcome === 'accepted') {
        state.pwaInstalled = true;
      }
      state.deferredInstallPrompt = null;
      state.moreSheetOpen = false;
      render();
    } catch {
      // Ignore canceled install prompt
    }
  } else if (state.isIosSafari) {
    state.moreSheetOpen = false;
    showToast(t('pwaInstallIosHint'));
  }
}

function triggerGlobalPauseConfirm() {
  const nextPaused = !state.dashboard.globalPause;
  state.confirm = {
    title: nextPaused ? t('confirmPauseAllTitle') : t('confirmResumeAllTitle'),
    message: nextPaused ? t('confirmPauseAllBody') : t('confirmResumeAllBody'),
    danger: nextPaused,
    onConfirm: async () => {
      await api('/api/settings/global-pause', {
        method: 'POST',
        body: JSON.stringify({ paused: nextPaused }),
      });
      await loadAllData();
    },
  };
  render();
}

function bindEvents() {
  const toggleLanguage = () => {
    state.lang = state.lang === 'ps' ? 'en' : 'ps';
    safeStorageSet('pp_lang', state.lang);
    render();
  };

  document.getElementById('langToggleBtn')?.addEventListener('click', toggleLanguage);
  document.getElementById('settingsLangBtn')?.addEventListener('click', toggleLanguage);

  document.getElementById('themeToggleBtn')?.addEventListener('click', () => {
    state.theme = isEffectiveDark() ? 'light' : 'dark';
    safeStorageSet('pp_theme', state.theme);
    render();
  });

  document.getElementById('toggleLoginKeyVis')?.addEventListener('click', () => {
    const inp = document.getElementById('loginPassword');
    const curVal = inp?.value || '';
    state.loginShowKey = !state.loginShowKey;
    render();
    const nextInp = document.getElementById('loginPassword');
    if (nextInp) {
      nextInp.value = curVal;
      nextInp.focus();
    }
  });

  document.getElementById('sidebarCollapseBtn')?.addEventListener('click', () => {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    safeStorageSet('pp_sidebar', state.sidebarCollapsed ? '1' : '0');
    render();
  });

  document.getElementById('mobTopMenuBtn')?.addEventListener('click', () => {
    state.moreSheetOpen = !state.moreSheetOpen;
    render();
  });

  document.getElementById('settingsInstallPwaBtn')?.addEventListener('click', triggerInstallPwa);
  document.getElementById('applyUpdateBtn')?.addEventListener('click', applyAppUpdate);
  document.getElementById('settingsApplyUpdateBtn')?.addEventListener('click', applyAppUpdate);
  document.getElementById('checkUpdateBtn')?.addEventListener('click', () => {
    if (state.updateAvailable) {
      applyAppUpdate();
    } else {
      checkForAppUpdate({ manual: true });
    }
  });

  document.getElementById('cmdPaletteBtn')?.addEventListener('click', () => {
    state.palette = { open: true, query: '' };
    render();
    document.getElementById('paletteInput')?.focus();
  });

  document.getElementById('paletteInput')?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    state.palette.query = e.target.value;
    render();
    const el = document.getElementById('paletteInput');
    if (el) {
      el.focus();
      el.setSelectionRange(pos, pos);
    }
  });

  document.getElementById('loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = document.getElementById('loginPassword').value;
    if (!password) {
      state.loginError = t('passwordRequired');
      render();
      return;
    }
    state.loginError = '';
    state.busy.add('login');
    render();
    try {
      const res = await api('/api/login', { method: 'POST', body: JSON.stringify({ password }) });
      state.authenticated = true;
      state.role = res.role || 'admin';
      state.workspaceLabel = res.label || '';
      state.maxPages = res.maxPages ?? null;
      state.initialLoading = true;
      render();
      await loadAllData();
    } catch (err) {
      state.loginError = err.message;
    } finally {
      state.busy.delete('login');
      state.initialLoading = false;
      render();
    }
  });

  async function performLogout() {
    stopFlowAnimation();
    try {
      window.localStorage.removeItem(OFFLINE_SNAP_KEY);
    } catch {
      // ignore storage errors
    }
    await api('/api/logout', { method: 'POST', body: '{}' }).catch(() => {});
    state.authenticated = false;
    state.role = null;
    state.workspaceLabel = '';
    state.maxPages = null;
    state.moreSheetOpen = false;
    state.licenses = [];
    state.revealedLicenseIds = new Set();
    state.createdLicenseKey = '';
    state.accounts = [];
    state.posts = [];
    state.driveInfo = null;
    state.driveFolders = null;
    state.dashboard = { globalPause: false, ownerGlobalPause: false, pages: [], accounts: [], uploadServers: [], sparklines: null, needsAttentionCount: 0 };
    resetServerForm();
    state.serverTestResults = {};
    if (repostCloudRefreshTimer) {
      clearTimeout(repostCloudRefreshTimer);
      repostCloudRefreshTimer = null;
    }
    state.repostEngine = {
      configured: false,
      runner_mode: 'github',
      engine_url: '',
      has_secret: false,
      github_repo: '',
      github_branch: 'main',
      has_github_token: false,
      has_ytdlp_cookies: false,
      updated_at: null,
    };
    state.repostEngineForm = {
      runner_mode: 'github',
      github_repo: '',
      github_branch: 'main',
      github_token: '',
      clear_github_token: false,
      ytdlp_cookies: '',
      clear_ytdlp_cookies: false,
      engine_url: '',
      engine_secret: '',
      clear_secret: false,
      error: '',
      testResult: null,
    };
    state.repostSources = [];
    resetRepostWizard();
    state.tab = 'dashboard';
    state.drawer = null;
    state.modal = null;
    state.confirm = null;
    state.palette.open = false;
    render();
  }

  async function performRefresh() {
    state.busy.add('refresh');
    render();
    try {
      await loadAllData();
      showToast('OK');
    } catch (err) {
      showToast(err.message);
    } finally {
      state.busy.delete('refresh');
      render();
    }
  }

  document.getElementById('sidebarLogoutBtn')?.addEventListener('click', performLogout);
  document.getElementById('refreshBtn')?.addEventListener('click', performRefresh);

  document.getElementById('moreRefreshBtn')?.addEventListener('click', () => {
    state.moreSheetOpen = false;
    performRefresh();
  });
  document.getElementById('morePaletteBtn')?.addEventListener('click', () => {
    state.moreSheetOpen = false;
    state.palette = { open: true, query: '' };
    render();
    document.getElementById('paletteInput')?.focus();
  });
  document.getElementById('moreInstallPwaBtn')?.addEventListener('click', triggerInstallPwa);
  document.getElementById('moreLogoutBtn')?.addEventListener('click', performLogout);

  async function runSyncAllDrive() {
    state.busy.add('sync-all-posts');
    render();
    try {
      const res = await api('/api/posts/sync', { method: 'POST', body: '{}' });
      await loadAllData();
      showToast(t('syncDoneToast', { n: res.filledSlots || 0 }));
    } catch (err) {
      showToast(err.message);
    } finally {
      state.busy.delete('sync-all-posts');
      render();
    }
  }

  document.getElementById('syncAllPostsBtn')?.addEventListener('click', runSyncAllDrive);

  document.getElementById('postFilterPage')?.addEventListener('change', (e) => {
    state.postFilters.pageId = e.target.value;
    state.postsPageNum = 1;
    render();
  });

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    if (btn.dataset.action === 'switch-drawer-tab') return;
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('emptyGoAccountsBtn')?.addEventListener('click', () => switchTab('accounts'));
  document.getElementById('pagesGoServersBtn')?.addEventListener('click', () => switchTab('servers'));
  document.getElementById('pagesGoAccountsBtn')?.addEventListener('click', () => switchTab('accounts'));
  document.getElementById('globalPauseBtn')?.addEventListener('click', triggerGlobalPauseConfirm);
  document.getElementById('mobHeroPauseBtn')?.addEventListener('click', triggerGlobalPauseConfirm);
  document.getElementById('moreGlobalPauseBtn')?.addEventListener('click', () => {
    state.moreSheetOpen = false;
    triggerGlobalPauseConfirm();
  });

  // Pages & Repost Search + Filters
  document.getElementById('pagesSearchInput')?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    state.pagesSearch = e.target.value;
    state.pagesPageNum = 1;
    render();
    const el = document.getElementById('pagesSearchInput');
    if (el) {
      el.focus();
      el.setSelectionRange(pos, pos);
    }
  });
  document.getElementById('rpSrch')?.addEventListener('input', (e) => {
    const pos = e.target.selectionStart;
    state.repostSearch = e.target.value;
    render();
    const el = document.getElementById('rpSrch');
    if (el) {
      el.focus();
      el.setSelectionRange(pos, pos);
    }
  });

  // 3-Mode Account / Page / Zernio API Form
  document.getElementById('manualTokenForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const inputEl = document.getElementById('manualTokenInput');
    const labelEl = document.getElementById('manualAccountLabelInput');
    const token = inputEl.value.trim();
    const label = labelEl ? labelEl.value.trim() : '';
    if (!token) {
      state.manualTokenError = t(state.tokenMode === 'zernio' ? 'zernioKeyRequired' : 'manualTokenRequired');
      render();
      return;
    }
    state.manualTokenError = '';
    state.busy.add('manual-account');
    render();
    try {
      const res = await api('/api/accounts/manual', {
        method: 'POST',
        body: JSON.stringify({ token, mode: state.tokenMode, ...(label ? { label } : {}) }),
      });
      await loadAllData();
      if (res.mode === 'page') {
        showToast(t('pageConnectedSuccess', { name: res.page?.name || '' }));
        if (res.page?.id) {
          await openDrawer(res.page.id, 'source');
        }
      } else if (res.mode === 'zernio') {
        showToast(t('zernioConnectedSuccess', { n: res.pageCount || 0 }));
        if (res.account?.id && Number(res.pageCount || 0) > 0) {
          await openPickPagesModal(res.account.id);
        }
      } else if (res.account?.id) {
        await openPickPagesModal(res.account.id);
      }
    } catch (err) {
      state.manualTokenError = err.message;
    } finally {
      state.busy.delete('manual-account');
      render();
    }
  });

  // Super Admin Create License Form
  document.getElementById('createLicenseForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const label = document.getElementById('licLabelInput')?.value.trim() || '';
    const maxPages = Number(document.getElementById('licMaxPagesInput')?.value || 20);
    const expiresDays = Number(document.getElementById('licExpirySelect')?.value || 0);
    state.busy.add('create-license');
    render();
    try {
      const res = await api('/api/licenses', {
        method: 'POST',
        body: JSON.stringify({ label, maxPages, expiresDays }),
      });
      state.createdLicenseKey = res.rawKey || '';
      state.licenseKeyCopied = false;
      await loadAllData();
    } catch (err) {
      showToast(err.message);
    } finally {
      state.busy.delete('create-license');
      render();
    }
  });

  document.getElementById('copyCreatedKeyBtn')?.addEventListener('click', async () => {
    if (!state.createdLicenseKey) return;
    await navigator.clipboard?.writeText(state.createdLicenseKey).catch(() => {});
    state.licenseKeyCopied = true;
    showToast(t('copiedMsg'));
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      state.licenseKeyCopied = false;
      render();
    }, 2200);
  });

  document.getElementById('shareCreatedKeyBtn')?.addEventListener('click', async () => {
    if (state.createdLicenseKey && navigator.share) {
      await navigator.share({ title: t('appName'), text: state.createdLicenseKey }).catch(() => {});
    }
  });

  document.getElementById('dismissCreatedKeyBtn')?.addEventListener('click', () => {
    state.createdLicenseKey = '';
    state.licenseKeyCopied = false;
    render();
  });

  // Generic [data-action] delegation
  document.querySelectorAll('[data-action]').forEach((el) => {
    el.addEventListener('click', async (evt) => {
      const action = el.dataset.action;
      const id = Number(el.dataset.id);

      if (action === 'close-more-sheet') {
        state.moreSheetOpen = false;
        render();
      } else if (action === 'close-more-sheet-backdrop' && evt.target === el) {
        state.moreSheetOpen = false;
        render();
      } else if (action === 'close-drawer') {
        state.drawer = null;
        render();
      } else if (action === 'close-drawer-backdrop' && evt.target === el) {
        state.drawer = null;
        render();
      } else if (action === 'close-modal') {
        state.modal = null;
        render();
      } else if (action === 'close-modal-backdrop' && evt.target === el) {
        state.modal = null;
        render();
      } else if (action === 'close-confirm') {
        state.confirm = null;
        render();
      } else if (action === 'close-palette-backdrop' && evt.target === el) {
        state.palette.open = false;
        render();
      } else if (action === 'set-post-status') {
        state.postFilters.status = el.dataset.val || '';
        state.postsPageNum = 1;
        render();
      } else if (action === 'set-pages-tab') {
        state.pagesStatusFilter = el.dataset.val || '';
        state.pagesPageNum = 1;
        render();
      } else if (action === 'set-repost-tab') {
        state.repostStatusFilter = el.dataset.val || '';
        render();
      } else if (action === 'sync-all-drive') {
        await runSyncAllDrive();
      } else if (action === 'paginate') {
        const nextP = Math.max(1, Number(el.dataset.page || 1));
        const scope = el.dataset.scope;
        if (scope === 'pages') state.pagesPageNum = nextP;
        else if (scope === 'posts') state.postsPageNum = nextP;
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (action === 'set-token-mode') {
        state.tokenMode = el.dataset.val === 'page' ? 'page' : el.dataset.val === 'zernio' ? 'zernio' : 'user';
        state.manualTokenError = '';
        render();
      } else if (action === 'prepare-update-token') {
        state.tokenMode = el.dataset.mode === 'page' ? 'page' : el.dataset.mode === 'zernio' ? 'zernio' : 'user';
        state.manualTokenError = '';
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        document.getElementById('manualTokenInput')?.focus();
      } else if (action === 'confirm-disconnect-google') {
        state.confirm = {
          title: t('confirmDisconnectGoogleTitle'),
          message: t('confirmDisconnectGoogleBody'),
          danger: true,
          onConfirm: async () => {
            state.busy.add('disconnect-google');
            render();
            try {
              state.driveInfo = await api('/api/drive/disconnect', { method: 'POST', body: '{}' });
              state.driveFolders = null;
              state.googleBanner = '';
            } finally {
              state.busy.delete('disconnect-google');
              render();
            }
          },
        };
        render();
      } else if (action === 'set-theme') {
        state.theme = el.dataset.val;
        safeStorageSet('pp_theme', state.theme);
        render();
      } else if (action === 'set-density') {
        state.density = el.dataset.val;
        safeStorageSet('pp_density', state.density);
        render();
      } else if (action === 'set-accent') {
        state.accent = el.dataset.val;
        safeStorageSet('pp_accent', state.accent);
        render();
      } else if (action === 'run-palette-action') {
        const cmd = el.dataset.cmd;
        state.palette.open = false;
        if (cmd === 'cmd-posts') switchTab('posts');
        else if (cmd === 'cmd-repost') switchTab('repost');
        else if (cmd === 'cmd-servers') switchTab('servers');
        else if (cmd === 'cmd-pause') triggerGlobalPauseConfirm();
        else if (cmd === 'cmd-licenses') switchTab('licenses');
        else if (cmd === 'cmd-add-page') switchTab('accounts');
        else if (cmd === 'cmd-logs') switchTab('logs');
        else if (cmd === 'cmd-settings') switchTab('settings');
      } else if (action === 'go-servers-from-drawer') {
        state.drawer = null;
        if (state.role === 'admin') switchTab('servers');
      } else if (action === 'go-servers-from-repost') {
        if (state.role === 'admin') switchTab('servers');
      } else if (action === 'go-accounts-from-repost') {
        state.repostWizard.open = false;
        switchTab('accounts');
      } else if (action === 'set-repost-engine-mode') {
        syncRepostEngineFormInputs();
        state.repostEngineForm.runner_mode = el.dataset.val === 'http' ? 'http' : 'github';
        state.repostEngineForm.error = '';
        state.repostEngineForm.testResult = null;
        render();
      } else if (action === 'open-repost-wizard') {
        resetRepostWizard(null);
        state.repostWizard.open = true;
        render();
        document.getElementById('repostUrlInput')?.focus();
      } else if (action === 'open-repost-wizard-for-page') {
        state.drawer = null;
        resetRepostWizard(null);
        state.repostWizard.open = true;
        state.repostWizard.form.page_id = String(id || '');
        state.repostWizard.step = 1;
        render();
        document.getElementById('repostUrlInput')?.focus();
      } else if (action === 'close-repost-wiz') {
        state.repostWizard.open = false;
        render();
      } else if (action === 'close-repost-wiz-backdrop' && evt.target === el) {
        state.repostWizard.open = false;
        render();
      } else if (action === 'wiz-pick-platform') {
        syncRepostWizardInputs();
        state.repostWizard.platform = el.dataset.pl || 'youtube';
        state.repostWizard.form.error = '';
        render();
      } else if (action === 'wiz-set-sort') {
        syncRepostWizardInputs();
        state.repostWizard.form.sort_order = el.dataset.val || 'viral';
        render();
      } else if (action === 'wiz-toggle-instant') {
        syncRepostWizardInputs();
        state.repostWizard.form.instant_mode = !state.repostWizard.form.instant_mode;
        if (state.repostWizard.form.instant_mode && !state.repostWizard.form.editingId && Number(state.repostWizard.form.daily_cap) === 3) {
          state.repostWizard.form.daily_cap = 25;
        }
        render();
      } else if (action === 'wiz-pick-page') {
        syncRepostWizardInputs();
        state.repostWizard.form.page_id = String(el.dataset.val || '');
        state.repostWizard.form.error = '';
        render();
      } else if (action === 'wiz-next-step') {
        syncRepostWizardInputs();
        const rf = state.repostWizard.form;
        const step = state.repostWizard.step;
        rf.error = '';
        if (step === 1) {
          const urlVal = (rf.source_url || '').trim();
          if (!urlVal || !/^https?:\/\//i.test(urlVal)) {
            rf.error = t('ccWizUrlRequired');
            render();
            document.getElementById('repostUrlInput')?.focus();
            return;
          }
          const detected = detectPlatformFromUrl(urlVal);
          if (detected) state.repostWizard.platform = detected;
        }
        if (step === 3 && (state.dashboard?.pages || []).length > 0 && !rf.page_id) {
          rf.error = t('ccWizPageRequired');
          render();
          return;
        }
        state.repostWizard.step = Math.min(5, step + 1);
        render();
        const mb = document.querySelector('#rpModal .mb');
        if (mb) mb.scrollTop = 0;
      } else if (action === 'wiz-prev-step') {
        syncRepostWizardInputs();
        state.repostWizard.form.error = '';
        state.repostWizard.step = Math.max(1, state.repostWizard.step - 1);
        render();
      } else if (action === 'set-repost-period') {
        syncRepostWizardInputs();
        state.repostWizard.form.newSlotPeriod = el.dataset.val === 'AM' ? 'AM' : 'PM';
        render();
      } else if (action === 'quick-add-repost-slot') {
        syncRepostWizardInputs();
        const slotVal = el.dataset.slot;
        if (slotVal && !state.repostWizard.form.slots.includes(slotVal)) {
          state.repostWizard.form.slots.push(slotVal);
          state.repostWizard.form.slots.sort();
          render();
        }
      } else if (action === 'remove-repost-slot') {
        syncRepostWizardInputs();
        if (state.repostWizard.form.slots.length > 1) {
          state.repostWizard.form.slots.splice(Number(el.dataset.idx), 1);
          render();
        }
      } else if (action === 'edit-repost-source') {
        const src = state.repostSources.find((x) => x.id === id);
        if (src) {
          resetRepostWizard(src);
          render();
          document.getElementById('repostUrlInput')?.focus();
        }
      } else if (action === 'sync-repost-source') {
        state.busy.add(`repost-sync:${id}`);
        render();
        try {
          const res = await api(`/api/repost/sources/${id}/sync`, { method: 'POST', body: '{}' });
          await loadRepostSources();
          if (res?.dispatched) {
            showToast(t('repostCloudSyncToast'));
            scheduleRepostCloudRefresh();
          } else {
            showToast(t('repostSyncDoneToast', { n: res?.foundCount ?? res?.inserted ?? 0 }));
          }
        } catch (err) {
          showToast(err.message);
        } finally {
          state.busy.delete(`repost-sync:${id}`);
          render();
        }
      } else if (action === 'open-repost-queue') {
        await openRepostQueueModal(id, el.dataset.name || '');
      } else if (action === 'skip-repost-item') {
        const mode = el.dataset.mode === 'requeue' ? 'requeue' : 'skip';
        state.busy.add(`skip-repost-item:${id}`);
        render();
        try {
          await api(`/api/repost/queue/${id}/skip`, {
            method: 'POST',
            body: JSON.stringify({ action: mode }),
          });
          if (state.modal?.type === 'repostQueue') {
            await openRepostQueueModal(state.modal.sourceId, state.modal.sourceName);
          }
          await loadRepostSources().catch(() => {});
        } catch (err) {
          showToast(err.message);
        } finally {
          state.busy.delete(`skip-repost-item:${id}`);
          render();
        }
      } else if (action === 'toggle-repost-pause') {
        const currentlyPaused = el.dataset.paused === '1';
        state.busy.add(`repost-pause:${id}`);
        render();
        try {
          await api(`/api/repost/sources/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: currentlyPaused ? 'active' : 'paused' }),
          });
          await loadRepostSources();
        } catch (err) {
          showToast(err.message);
        } finally {
          state.busy.delete(`repost-pause:${id}`);
          render();
        }
      } else if (action === 'toggle-repost-instant') {
        const currentlyOn = el.dataset.instant === '1';
        const nextInstant = currentlyOn ? 0 : 1;
        state.busy.add(`repost-instant:${id}`);
        render();
        try {
          const srcObj = state.repostSources.find((x) => x.id === id);
          const bodyObj = { instant_mode: nextInstant };
          if (nextInstant === 1 && srcObj && Number(srcObj.daily_cap || 3) <= 3) {
            bodyObj.daily_cap = 25;
          }
          const res = await api(`/api/repost/sources/${id}`, {
            method: 'PATCH',
            body: JSON.stringify(bodyObj),
          });
          await loadRepostSources();
          if (res?.sync?.dispatched) scheduleRepostCloudRefresh();
          showToast(t(nextInstant === 1 ? 'instantSavedToastOn' : 'instantSavedToastOff'));
        } catch (err) {
          showToast(err.message);
        } finally {
          state.busy.delete(`repost-instant:${id}`);
          render();
        }
      } else if (action === 'retry-repost-failed') {
        state.busy.add(`repost-retry:${id}`);
        render();
        try {
          await api(`/api/repost/sources/${id}/retry-failed`, { method: 'POST', body: '{}' });
          await loadRepostSources();
        } catch (err) {
          showToast(err.message);
        } finally {
          state.busy.delete(`repost-retry:${id}`);
          render();
        }
      } else if (action === 'confirm-repost-now') {
        state.confirm = {
          title: t('confirmRepostNowTitle'),
          message: `${el.dataset.name || ''} — ${t('confirmRepostNowBody')}`,
          danger: false,
          onConfirm: async () => {
            state.busy.add(`repost-post:${id}`);
            render();
            try {
              const res = await api(`/api/repost/sources/${id}/post-now`, { method: 'POST', body: '{}' });
              await loadAllData();
              if (res?.status === 'dispatched') {
                showToast(t('repostCloudPostToast'));
                scheduleRepostCloudRefresh();
              } else {
                showToast(res.status === 'posted' ? `${t('slot_posted')} (${res.title || ''})` : res.error || res.status);
              }
            } catch (err) {
              showToast(err.message);
            } finally {
              state.busy.delete(`repost-post:${id}`);
              render();
            }
          },
        };
        render();
      } else if (action === 'confirm-delete-repost') {
        state.confirm = {
          title: t('confirmDeleteRepostTitle'),
          message: `${el.dataset.name || ''} — ${t('confirmDeleteRepostBody')}`,
          danger: true,
          onConfirm: async () => {
            await api(`/api/repost/sources/${id}`, { method: 'DELETE' });
            if (state.repostWizard.form.editingId === id) resetRepostWizard();
            await loadRepostSources();
          },
        };
        render();
      } else if (action === 'edit-server') {
        const srv = (state.dashboard.uploadServers || []).find((s) => s.id === id);
        if (srv) {
          state.serverForm = {
            editingId: srv.id,
            name: srv.name,
            relay_url: srv.relay_url,
            relay_secret: '',
            has_secret: Boolean(srv.has_secret),
            clear_secret: false,
            is_default: Boolean(srv.is_default),
            error: '',
            testResult: null,
          };
          render();
          window.scrollTo({ top: 0, behavior: 'smooth' });
          document.getElementById('serverNameInput')?.focus();
        }
      } else if (action === 'test-saved-server') {
        state.busy.add(`test-server:${id}`);
        delete state.serverTestResults[id];
        render();
        try {
          const res = await api(`/api/servers/${id}/test`, { method: 'POST', body: '{}' });
          state.serverTestResults[id] = { ok: Boolean(res?.ok), message: t('relayTestOk') };
        } catch (err) {
          state.serverTestResults[id] = { ok: false, message: err.message };
        } finally {
          state.busy.delete(`test-server:${id}`);
          render();
        }
      } else if (action === 'confirm-delete-server') {
        state.confirm = {
          title: t('confirmDeleteServerTitle'),
          message: `${el.dataset.name || ''} — ${t('confirmDeleteServerBody')}`,
          danger: true,
          onConfirm: async () => {
            await api(`/api/servers/${id}`, { method: 'DELETE' });
            if (state.serverForm.editingId === id) resetServerForm();
            delete state.serverTestResults[id];
            await loadAllData();
          },
        };
        render();
      } else if (action === 'open-drawer') {
        await openDrawer(id, el.dataset.drawerTab || 'schedule');
      } else if (action === 'sync-page-drive') {
        state.busy.add(`sync:${id}`);
        render();
        try {
          const res = await api(`/api/pages/${id}/sync`, { method: 'POST', body: '{}' });
          await loadAllData();
          if (state.drawer?.pageId === id && state.drawer.tab === 'preview') {
            await loadDrawerPreview();
          }
          showToast(t('syncDoneToast', { n: res.filledCount || 0 }));
        } catch (err) {
          showToast(err.message);
        } finally {
          state.busy.delete(`sync:${id}`);
          render();
        }
      } else if (action === 'switch-drawer-tab' && state.drawer) {
        syncDrawerFormInputs();
        state.drawer.tab = el.dataset.tab;
        render();
        if ((state.drawer.tab === 'source' || state.drawer.tab === 'drive') && state.driveInfo?.configured && !state.driveFolders) {
          loadDriveFoldersIntoDrawer();
        } else if (state.drawer.tab === 'preview' && !state.drawer.preview && !state.drawer.previewLoading) {
          loadDrawerPreview();
        }
      } else if (action === 'set-drawer-source-mode' && state.drawer) {
        syncDrawerFormInputs();
        const nextMode = el.dataset.val === 'repost' ? 'repost' : el.dataset.val === 'both' ? 'both' : 'drive';
        state.drawer.sourceMode = nextMode;
        render();
        if ((nextMode === 'drive' || nextMode === 'both') && state.driveInfo?.configured && !state.driveFolders) {
          loadDriveFoldersIntoDrawer();
        }
      } else if (action === 'set-slot-period' && state.drawer) {
        syncDrawerFormInputs();
        state.drawer.newSlotPeriod = el.dataset.val === 'AM' ? 'AM' : 'PM';
        render();
      } else if (action === 'set-jitter' && state.drawer) {
        syncDrawerFormInputs();
        state.drawer.page.jitter_minutes = Number(el.dataset.val || 0);
        render();
      } else if (action === 'step' && state.drawer) {
        const inp = document.getElementById(el.dataset.target);
        if (inp) {
          const min = Number(el.dataset.min);
          const max = Number(el.dataset.max);
          const next = Math.max(min, Math.min(max, Number(inp.value || 0) + Number(el.dataset.delta || 0)));
          inp.value = String(next);
          if (el.dataset.target === 'editDailyCap') {
            state.drawer.customCap = true;
          }
          syncDrawerFormInputs();
          render();
        }
      } else if (action === 'quick-add-slot' && state.drawer) {
        syncDrawerFormInputs();
        const slotVal = el.dataset.slot;
        if (slotVal && !state.drawer.slots.includes(slotVal)) {
          state.drawer.slots.push(slotVal);
          state.drawer.slots.sort();
          state.drawer.slotError = '';
          render();
        }
      } else if (action === 'remove-slot' && state.drawer) {
        syncDrawerFormInputs();
        state.drawer.slots.splice(Number(el.dataset.idx), 1);
        render();
      } else if (action === 'toggle-pause') {
        const currentlyPaused = el.dataset.paused === '1';
        state.busy.add(`pause:${id}`);
        render();
        try {
          await api(`/api/pages/${id}/pause`, { method: 'POST', body: JSON.stringify({ paused: !currentlyPaused }) });
          await loadAllData();
        } catch (err) {
          showToast(err.message);
        } finally {
          state.busy.delete(`pause:${id}`);
          render();
        }
      } else if (action === 'confirm-post-now') {
        state.confirm = {
          title: t('confirmPostNowTitle'),
          message: `${el.dataset.name || ''} — ${t('confirmPostNow')}`,
          danger: false,
          onConfirm: async () => {
            state.busy.add(`post:${id}`);
            render();
            try {
              const res = await api(`/api/pages/${id}/post-now`, { method: 'POST', body: '{}' });
              await loadAllData();
              showToast(res.status === 'posted' ? `${t('slot_posted')} (${res.fileName})` : res.error || res.status);
            } catch (err) {
              showToast(err.message);
            } finally {
              state.busy.delete(`post:${id}`);
              render();
            }
          },
        };
        render();
      } else if (action === 'confirm-delete-page') {
        state.confirm = {
          title: t('confirmDeletePageTitle'),
          message: `${el.dataset.name || ''} — ${t('confirmDeletePage')}`,
          danger: true,
          onConfirm: async () => {
            await api(`/api/pages/${id}`, { method: 'DELETE' });
            if (state.drawer?.pageId === id) state.drawer = null;
            await loadAllData();
          },
        };
        render();
      } else if (action === 'confirm-delete-account') {
        state.confirm = {
          title: t('confirmDeleteAccountTitle'),
          message: `${el.dataset.name || ''} — ${t('confirmDeleteAccount')}`,
          danger: true,
          onConfirm: async () => {
            await api(`/api/accounts/${id}`, { method: 'DELETE' });
            await loadAllData();
          },
        };
        render();
      } else if (action === 'toggle-reveal-license') {
        if (state.revealedLicenseIds.has(id)) state.revealedLicenseIds.delete(id);
        else state.revealedLicenseIds.add(id);
        render();
      } else if (action === 'copy-license-key') {
        const rawKey = el.dataset.key || '';
        if (rawKey) {
          await navigator.clipboard?.writeText(rawKey).catch(() => {});
          showToast(t('copiedMsg'));
        }
      } else if (action === 'share-license-key') {
        const rawKey = el.dataset.key || '';
        const lbl = el.dataset.label || '';
        if (rawKey && navigator.share) {
          const text = lbl ? `${lbl}: ${rawKey}` : rawKey;
          await navigator.share({ title: t('appName'), text }).catch(() => {});
        }
      } else if (action === 'toggle-license') {
        const nextStatus = el.dataset.status === 'active' ? 'disabled' : 'active';
        await api(`/api/licenses/${id}`, { method: 'PATCH', body: JSON.stringify({ status: nextStatus }) })
          .then(() => loadAllData())
          .catch((e) => showToast(e.message));
        render();
      } else if (action === 'extend-license') {
        await api(`/api/licenses/${id}`, { method: 'PATCH', body: JSON.stringify({ extendDays: 30 }) })
          .then(async () => {
            await loadAllData();
            showToast('+30d');
          })
          .catch((e) => showToast(e.message));
        render();
      } else if (action === 'confirm-delete-license') {
        state.confirm = {
          title: t('confirmDeleteLicenseTitle'),
          message: `${el.dataset.name || ''} — ${t('confirmDeleteLicenseBody')}`,
          danger: true,
          onConfirm: async () => {
            await api(`/api/licenses/${id}`, { method: 'DELETE' });
            await loadAllData();
          },
        };
        render();
      } else if (action === 'select-pages') {
        await openPickPagesModal(id);
      } else if (action === 'check-account') {
        const res = await api(`/api/accounts/${id}/check`, { method: 'POST', body: '{}' }).catch((e) => ({
          ok: false,
          error: e.message,
        }));
        await loadAllData();
        render();
        showToast(res.ok ? 'Token OK' : res.error || 'Token invalid');
      } else if (action === 'retry-failed') {
        await api(`/api/pages/${id}/retry-failed`, { method: 'POST', body: '{}' })
          .then(async () => {
            await loadAllData();
            if (state.drawer?.pageId === id) await openDrawer(id, 'history');
            else render();
          })
          .catch((e) => showToast(e.message));
      } else if (action === 'unblock-one' && state.drawer) {
        const fileId = el.dataset.fileId;
        await api(`/api/pages/${state.drawer.pageId}/unblock`, { method: 'POST', body: JSON.stringify({ fileId }) });
        await loadAllData();
        await openDrawer(state.drawer.pageId, 'preview');
      }
    });
  });

  // Keyboard activation for clickable flow Page cards
  document.querySelectorAll('#flowStage .fp[role="button"]').forEach((el) => {
    el.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const id = Number(el.dataset.id);
        if (id) await openDrawer(id, el.dataset.drawerTab || 'schedule');
      }
    });
  });

  // Confirm modal OK
  document.getElementById('confirmOkBtn')?.addEventListener('click', async () => {
    const fn = state.confirm?.onConfirm;
    state.confirm = null;
    render();
    if (fn) {
      await fn().catch((e) => showToast(e.message));
      render();
    }
  });

  // Pick Pages modal — adding a page prompts unified Content Source setup
  document.querySelectorAll('.pick-page-cb').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (state.modal?.type !== 'pickPages') return;
      if (cb.checked) state.modal.selected.add(cb.value);
      else state.modal.selected.delete(cb.value);
    });
  });

  document.getElementById('savePickedPagesBtn')?.addEventListener('click', async () => {
    if (state.modal?.type !== 'pickPages') return;
    const fbPageIds = Array.from(state.modal.selected);
    const beforeIds = new Set((state.dashboard?.pages || []).map((p) => Number(p.id)));
    try {
      await api(`/api/accounts/${state.modal.accountId}/pages`, { method: 'POST', body: JSON.stringify({ fbPageIds }) });
      state.modal = null;
      await loadAllData();
      const newPages = (state.dashboard?.pages || []).filter((p) => !beforeIds.has(Number(p.id)));
      state.tab = 'pages';
      if (newPages.length === 1) {
        await openDrawer(newPages[0].id, 'source');
      } else if (newPages.length > 1) {
        render();
        showToast(t('addPagesToastPickSource'));
      } else {
        render();
      }
    } catch (err) {
      showToast(err.message);
    }
  });

  // Drawer interactions
  document.getElementById('copySaEmailBtn')?.addEventListener('click', async () => {
    if (state.driveInfo?.serviceAccountEmail) {
      await navigator.clipboard?.writeText(state.driveInfo.serviceAccountEmail).catch(() => {});
      showToast(t('copiedMsg'));
    }
  });

  document.getElementById('loadFoldersBtn')?.addEventListener('click', loadDriveFoldersIntoDrawer);
  document.getElementById('refreshPreviewBtn')?.addEventListener('click', loadDrawerPreview);

  ['editCaptionsFolder', 'editMediaFolder'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => {
      syncDrawerFormInputs();
      render();
    });
  });

  document.getElementById('editDailyCap')?.addEventListener('input', () => {
    if (state.drawer) state.drawer.customCap = true;
    updateLiveScheduleSummaryInDom();
  });

  document.getElementById('advSchedulePanel')?.addEventListener('toggle', (e) => {
    if (state.drawer) state.drawer.advOpen = Boolean(e.target.open);
  });

  document.getElementById('editUploadServerSelect')?.addEventListener('change', (e) => {
    if (!state.drawer) return;
    syncDrawerFormInputs();
    state.drawer.relayMode = e.target.value;
    state.drawer.relayTestResult = null;
    render();
  });

  document.getElementById('testRelayBtn')?.addEventListener('click', async () => {
    if (!state.drawer?.page) return;
    syncDrawerFormInputs();
    const p = state.drawer.page;
    const mode = state.drawer.relayMode || '';
    const payload = mode.startsWith('server:')
      ? { upload_server_id: Number(mode.slice(7)) }
      : {
          upload_relay_url: (p.upload_relay_url || '').trim(),
          upload_relay_secret: state.drawer.clearRelaySecret ? '' : (state.drawer.relaySecretInput || '').trim(),
        };
    state.busy.add(`test-relay:${p.id}`);
    state.drawer.relayTestResult = null;
    render();
    try {
      const res = await api(`/api/pages/${p.id}/test-relay`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (state.drawer?.page?.id === p.id) {
        state.drawer.relayTestResult = {
          ok: Boolean(res?.ok),
          message: t('relayTestOk'),
        };
      }
    } catch (err) {
      if (state.drawer?.page?.id === p.id) {
        state.drawer.relayTestResult = { ok: false, message: err.message };
      }
    } finally {
      state.busy.delete(`test-relay:${p.id}`);
      render();
    }
  });

  document.getElementById('cancelEditServerBtn')?.addEventListener('click', () => {
    resetServerForm();
    render();
  });

  document.getElementById('testDraftServerBtn')?.addEventListener('click', async () => {
    syncServerFormInputs();
    state.busy.add('test-server-draft');
    state.serverForm.error = '';
    state.serverForm.testResult = null;
    render();
    try {
      const editingId = state.serverForm.editingId;
      const endpoint = editingId ? `/api/servers/${editingId}/test` : '/api/servers/test';
      const res = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          relay_url: (state.serverForm.relay_url || '').trim(),
          relay_secret: (state.serverForm.relay_secret || '').trim(),
          clear_secret: Boolean(state.serverForm.clear_secret),
        }),
      });
      state.serverForm.testResult = { ok: Boolean(res?.ok), message: t('relayTestOk') };
    } catch (err) {
      state.serverForm.testResult = { ok: false, message: err.message };
    } finally {
      state.busy.delete('test-server-draft');
      render();
    }
  });

  document.getElementById('serverForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    syncServerFormInputs();
    const editingId = state.serverForm.editingId;
    state.serverForm.error = '';
    state.serverForm.testResult = null;
    state.busy.add('save-server');
    render();
    try {
      const payload = {
        name: (state.serverForm.name || '').trim(),
        relay_url: (state.serverForm.relay_url || '').trim(),
        relay_secret: (state.serverForm.relay_secret || '').trim(),
        clear_secret: Boolean(state.serverForm.clear_secret),
        is_default: Boolean(state.serverForm.is_default),
      };
      if (editingId) {
        await api(`/api/servers/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await api('/api/servers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      resetServerForm();
      await loadAllData();
      showToast(t(editingId ? 'serverUpdatedToast' : 'serverAddedToast'));
    } catch (err) {
      state.serverForm.error = err.message;
    } finally {
      state.busy.delete('save-server');
      render();
    }
  });

  // Repost Engine Handlers (Admin Servers & Engine view)
  document.getElementById('testRepostEngineBtn')?.addEventListener('click', async () => {
    syncRepostEngineFormInputs();
    const ef = state.repostEngineForm;
    const mode = ef.runner_mode === 'http' ? 'http' : 'github';
    state.busy.add('test-repost-engine');
    ef.error = '';
    ef.testResult = null;
    render();
    try {
      const payload =
        mode === 'github'
          ? {
              runner_mode: 'github',
              github_repo: (ef.github_repo || '').trim(),
              github_branch: (ef.github_branch || 'main').trim() || 'main',
              github_token: (ef.github_token || '').trim(),
              clear_github_token: Boolean(ef.clear_github_token),
            }
          : {
              runner_mode: 'http',
              engine_url: (ef.engine_url || '').trim(),
              engine_secret: (ef.engine_secret || '').trim(),
              clear_secret: Boolean(ef.clear_secret),
            };
      const res = await api('/api/repost/engine/test', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      state.repostEngineForm.testResult = {
        ok: Boolean(res?.ok),
        message:
          res?.runnerMode === 'github' || res?.mode === 'github'
            ? t('repostGithubTestOk', { repo: res.repo || ef.github_repo || '' })
            : t('repostEngineTestOk', { version: res?.ytdlpVersion || 'yt-dlp' }),
      };
    } catch (err) {
      state.repostEngineForm.testResult = { ok: false, message: err.message };
    } finally {
      state.busy.delete('test-repost-engine');
      render();
    }
  });

  document.getElementById('repostEngineForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    syncRepostEngineFormInputs();
    const ef = state.repostEngineForm;
    const mode = ef.runner_mode === 'http' ? 'http' : 'github';
    state.busy.add('save-repost-engine');
    ef.error = '';
    ef.testResult = null;
    render();
    try {
      const payload =
        mode === 'github'
          ? {
              runner_mode: 'github',
              github_repo: (ef.github_repo || '').trim(),
              github_branch: (ef.github_branch || 'main').trim() || 'main',
              github_token: (ef.github_token || '').trim(),
              clear_github_token: Boolean(ef.clear_github_token),
              ytdlp_cookies: (ef.ytdlp_cookies || '').trim(),
              clear_ytdlp_cookies: Boolean(ef.clear_ytdlp_cookies),
            }
          : {
              runner_mode: 'http',
              engine_url: (ef.engine_url || '').trim(),
              engine_secret: (ef.engine_secret || '').trim(),
              clear_secret: Boolean(ef.clear_secret),
            };
      const res = await api('/api/repost/engine', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      state.repostEngine = res;
      state.repostEngineForm.runner_mode = res.runner_mode || mode;
      state.repostEngineForm.github_repo = res.github_repo || '';
      state.repostEngineForm.github_branch = res.github_branch || 'main';
      state.repostEngineForm.engine_url = res.engine_url || '';
      state.repostEngineForm.github_token = '';
      state.repostEngineForm.clear_github_token = false;
      state.repostEngineForm.ytdlp_cookies = '';
      state.repostEngineForm.clear_ytdlp_cookies = false;
      state.repostEngineForm.engine_secret = '';
      state.repostEngineForm.clear_secret = false;
      showToast(t('repostEngineSavedToast'));
    } catch (err) {
      state.repostEngineForm.error = err.message;
    } finally {
      state.busy.delete('save-repost-engine');
      render();
    }
  });

  // Repost Wizard Handlers (#rpModal)
  document.getElementById('repostUrlInput')?.addEventListener('input', (e) => {
    const val = e.target.value;
    state.repostWizard.form.source_url = val;
    const detected = detectPlatformFromUrl(val);
    if (detected && detected !== state.repostWizard.platform) {
      state.repostWizard.platform = detected;
      document.querySelectorAll('#rpModal .plt-t').forEach((btn) => {
        btn.classList.toggle('on', btn.dataset.pl === detected);
      });
    }
  });

  document.getElementById('repostSortSelect')?.addEventListener('change', () => {
    syncRepostWizardInputs();
    render();
  });

  document.getElementById('repostMediaModeSelect')?.addEventListener('change', () => {
    syncRepostWizardInputs();
    render();
  });

  document.getElementById('repostCaptionModeSelect')?.addEventListener('change', () => {
    syncRepostWizardInputs();
    render();
  });

  document.getElementById('addRepostSlotBtn')?.addEventListener('click', () => {
    syncRepostWizardInputs();
    const rf = state.repostWizard.form;
    const hour12 = Number(document.getElementById('repostSlotHour')?.value || rf.newSlotHour || 9);
    const minute = Number(document.getElementById('repostSlotMinute')?.value ?? rf.newSlotMinute ?? 0);
    const val = to24hHHMM(hour12, minute, rf.newSlotPeriod || 'AM');
    if (val && !rf.slots.includes(val)) {
      rf.slots.push(val);
      rf.slots.sort();
      render();
    }
  });

  document.getElementById('wzSaveBtn')?.addEventListener('click', async () => {
    syncRepostWizardInputs();
    const rf = state.repostWizard.form;
    const editingId = rf.editingId;
    rf.error = '';
    state.busy.add('save-repost-source');
    render();
    try {
      const payload = {
        name: (rf.name || '').trim(),
        source_url: (rf.source_url || '').trim(),
        page_id: Number(rf.page_id || state.dashboard?.pages?.[0]?.id),
        sort_order: rf.sort_order || 'viral',
        max_duration_sec: Number(rf.max_duration_sec || 300),
        media_mode: rf.media_mode || 'auto',
        instant_mode: rf.instant_mode ? 1 : 0,
        caption_mode: rf.caption_mode || 'clean_original',
        custom_caption: (rf.custom_caption || '').trim(),
        slots: Array.isArray(rf.slots) && rf.slots.length > 0 ? rf.slots : ['09:00', '15:00', '21:00'],
        jitter_minutes: Number(rf.jitter_minutes ?? 10),
        daily_cap: Number(rf.daily_cap ?? (rf.instant_mode ? 25 : 3)),
        status: rf.status || 'active',
      };
      let saveRes = null;
      if (editingId) {
        saveRes = await api(`/api/repost/sources/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        saveRes = await api('/api/repost/sources', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      resetRepostWizard(null);
      await loadRepostSources();
      if (saveRes?.sync?.dispatched) {
        showToast(t('repostCloudSyncToast'));
        scheduleRepostCloudRefresh();
      } else {
        showToast(t(editingId ? 'repostUpdatedToast' : 'repostAddedToast'));
      }
    } catch (err) {
      state.repostWizard.form.error = err.message;
    } finally {
      state.busy.delete('save-repost-source');
      render();
    }
  });

  ['editJitter', 'editMinGap', 'editRampEnabled', 'editRampStart', 'editRampStep'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', updateLiveScheduleSummaryInDom);
    document.getElementById(id)?.addEventListener('change', updateLiveScheduleSummaryInDom);
  });

  document.getElementById('editTzSelect')?.addEventListener('change', (e) => {
    const customWrap = document.getElementById('customTzWrap');
    const customInput = document.getElementById('editTzCustom');
    if (e.target.value === '__custom__') {
      customWrap?.classList.remove('is-hidden');
    } else {
      customWrap?.classList.add('is-hidden');
      if (customInput) customInput.value = e.target.value;
    }
  });

  document.getElementById('addSlotBtn')?.addEventListener('click', () => {
    if (!state.drawer) return;
    syncDrawerFormInputs();
    const hour12 = Number(document.getElementById('newSlotHour')?.value || state.drawer.newSlotHour || 8);
    const minute = Number(document.getElementById('newSlotMinute')?.value ?? state.drawer.newSlotMinute ?? 0);
    const val = to24hHHMM(hour12, minute, state.drawer.newSlotPeriod || 'PM');
    if (!val || state.drawer.slots.includes(val)) {
      state.drawer.slotError = t('slotInvalid');
      render();
      return;
    }
    state.drawer.slotError = '';
    state.drawer.slots.push(val);
    state.drawer.slots.sort();
    render();
  });

  document.getElementById('drawerScheduleForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.drawer) return;
    syncDrawerFormInputs();
    const p = state.drawer.page;
    if (!isValidIanaTimezone(p.timezone)) {
      state.drawer.formError = t('invalidTimezoneMsg');
      render();
      return;
    }
    state.drawer.formError = '';
    state.busy.add(`save:${p.id}`);
    render();
    const mode = state.drawer.relayMode || '';
    const uploadPayload = mode.startsWith('server:')
      ? {
          upload_server_id: Number(mode.slice(7)),
          upload_relay_url: '',
          clear_relay_secret: true,
        }
      : mode === 'custom'
        ? {
            upload_server_id: null,
            upload_relay_url: (p.upload_relay_url || '').trim(),
            upload_relay_secret: (state.drawer.relaySecretInput || '').trim(),
            clear_relay_secret: Boolean(state.drawer.clearRelaySecret),
          }
        : {
            upload_server_id: null,
            upload_relay_url: '',
            clear_relay_secret: true,
          };
    try {
      const baseBody = {
        name: p.name.trim(),
        status: p.status,
        timezone: p.timezone.trim(),
        slots: state.drawer.slots,
        jitter_minutes: p.jitter_minutes,
        auto_cap: !state.drawer.customCap,
        daily_cap: p.daily_cap,
        min_gap_minutes: p.min_gap_minutes,
        ramp_up_enabled: p.ramp_up_enabled,
        ramp_start: p.ramp_start,
        ramp_step_days: p.ramp_step_days,
        ...(state.role === 'admin' ? uploadPayload : {}),
      };
      await api(`/api/pages/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify(baseBody),
      });
      if (state.drawer?.page?.id === p.id) {
        if (mode.startsWith('server:')) {
          p.upload_server_id = Number(mode.slice(7));
          p.upload_relay_url = '';
          p.has_upload_relay_secret = false;
          state.drawer.relaySecretInput = '';
          state.drawer.clearRelaySecret = false;
        } else if (mode === 'custom') {
          p.upload_server_id = null;
          if ((state.drawer.relaySecretInput || '').trim()) {
            p.has_upload_relay_secret = true;
            state.drawer.relaySecretInput = '';
          }
          if (state.drawer.clearRelaySecret || !(p.upload_relay_url || '').trim()) {
            p.has_upload_relay_secret = false;
            state.drawer.clearRelaySecret = false;
          }
        } else {
          p.upload_server_id = null;
          p.upload_relay_url = '';
          p.has_upload_relay_secret = false;
          state.drawer.relaySecretInput = '';
          state.drawer.clearRelaySecret = false;
        }
      }
      await loadAllData();
      showToast(t('savedSuccess'));
    } catch (err) {
      if (state.drawer) state.drawer.formError = err.message;
    } finally {
      state.busy.delete(`save:${p.id}`);
      render();
    }
  });

  document.getElementById('saveDriveFoldersBtn')?.addEventListener('click', async () => {
    if (!state.drawer) return;
    syncDrawerFormInputs();
    const p = state.drawer.page;
    state.busy.add(`save:${p.id}`);
    render();
    try {
      await api(`/api/pages/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          captions_folder_id: p.captions_folder_id,
          captions_folder_name: p.captions_folder_name,
          media_folder_id: p.media_folder_id,
          media_folder_name: p.media_folder_name,
        }),
      });
      await loadAllData();
      showToast(t('savedSuccess'));
    } catch (err) {
      showToast(err.message);
    } finally {
      state.busy.delete(`save:${p.id}`);
      render();
    }
  });

  document.getElementById('drawerUnblockAllBtn')?.addEventListener('click', async () => {
    if (!state.drawer) return;
    await api(`/api/pages/${state.drawer.pageId}/unblock`, { method: 'POST', body: '{}' });
    await loadAllData();
    await openDrawer(state.drawer.pageId, 'preview');
  });

  // Logs filters
  const bindLogFilter = (elId, key) => {
    document.getElementById(elId)?.addEventListener('change', async (e) => {
      state.eventFilters[key] = e.target.value;
      await loadEvents().catch((err) => showToast(err.message));
      render();
    });
  };
  bindLogFilter('logFilterPage', 'pageId');
  bindLogFilter('logFilterLevel', 'level');
  bindLogFilter('logFilterDate', 'date');
}

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && state.authenticated) {
    e.preventDefault();
    state.palette = { open: !state.palette.open, query: '' };
    render();
    if (state.palette.open) document.getElementById('paletteInput')?.focus();
    return;
  }
  if (e.key !== 'Escape') return;
  if (document.getElementById('csPortal')?.children.length) {
    closeAllCustomSelects();
    return;
  }
  if (state.moreSheetOpen) {
    state.moreSheetOpen = false;
    render();
  } else if (state.palette.open) {
    state.palette.open = false;
    render();
  } else if (state.confirm) {
    state.confirm = null;
    render();
  } else if (state.repostWizard.open) {
    state.repostWizard.open = false;
    render();
  } else if (state.modal) {
    state.modal = null;
    render();
  } else if (state.drawer) {
    state.drawer = null;
    render();
  }
});

let swRegistration = null;
let waitingSw = null;
let initialAppVersion = '';
let initialAppBuild = '';
let reloadingForUpdate = false;
let updateCheckTimer = null;

function markUpdateAvailable(worker = null) {
  if (worker) waitingSw = worker;
  if (!state.updateAvailable) {
    state.updateAvailable = true;
    render();
  }
}

async function clearAppCaches() {
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k.startsWith('rm-automation-')).map((k) => caches.delete(k))
      );
    }
  } catch {
    // ignore cache cleanup failures
  }
  try {
    swRegistration?.active?.postMessage({ type: 'CLEAR_CACHE' });
  } catch {
    // ignore postMessage errors
  }
}

async function checkForAppUpdate({ manual = false } = {}) {
  if (state.checkingUpdate || state.offline) return;
  if (manual) {
    state.checkingUpdate = true;
    render();
  }
  let found = Boolean(
    state.updateAvailable || state.desktopUpdateReady || state.androidUpdateReady || waitingSw
  );
  try {
    if (window.RMDesktop?.isDesktop && typeof window.RMDesktop.checkForUpdates === 'function') {
      const desktopRes = await window.RMDesktop.checkForUpdates().catch(() => null);
      if (desktopRes?.downloaded) {
        state.desktopUpdateReady = true;
        if (desktopRes.version) state.desktopUpdateVersion = desktopRes.version;
        found = true;
      }
    }
    const androidUpdater = window.Capacitor?.Plugins?.AppUpdater;
    if (androidUpdater) {
      if (!state.androidVersionCode && typeof androidUpdater.getInstalledVersion === 'function') {
        const info = await androidUpdater.getInstalledVersion().catch(() => null);
        if (info) {
          state.androidVersion = String(info.versionName || '');
          state.androidVersionCode = Number(info.versionCode || 0);
        }
      }
      const mr = await fetch(`/api/app/mobile-release?t=${Date.now()}`, { cache: 'no-store' }).catch(() => null);
      if (mr?.ok) {
        const rel = await mr.json().catch(() => null);
        if (
          rel?.available &&
          rel.apkUrl &&
          Number(rel.versionCode || 0) > Number(state.androidVersionCode || 0)
        ) {
          state.androidUpdateReady = true;
          state.androidUpdateVersion = String(rel.version || '');
          state.androidUpdateApkUrl = String(rel.apkUrl || '');
          found = true;
        }
      }
    }
    if (swRegistration) {
      await swRegistration.update().catch(() => {});
      if (swRegistration.waiting && navigator.serviceWorker?.controller) {
        waitingSw = swRegistration.waiting;
        found = true;
      }
    }
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      const ver = typeof data?.version === 'string' ? data.version.trim() : '';
      const bld = typeof data?.build === 'string' ? data.build.trim() : '';
      if (!initialAppVersion && !initialAppBuild) {
        initialAppVersion = ver;
        initialAppBuild = bld;
        state.appVersion = ver;
        state.appBuild = bld;
      } else if (
        (ver && initialAppVersion && ver !== initialAppVersion) ||
        (bld && initialAppBuild && bld !== initialAppBuild)
      ) {
        found = true;
      }
    }
  } catch {
    // ignore transient offline/network check errors
  } finally {
    if (manual) state.checkingUpdate = false;
  }

  if (found) {
    state.updateAvailable = true;
    state.desktopUpdateDownloading = false;
    state.updateCheckStatus = 'available';
    if (manual) showToast(t('updateFoundToast'));
    render();
  } else if (state.desktopUpdateDownloading || state.androidUpdateDownloading) {
    state.updateCheckStatus = 'downloading';
    render();
  } else if (manual) {
    state.updateCheckStatus = 'up-to-date';
    showToast(t('upToDateToast'));
    render();
  }
}

async function applyAppUpdate() {
  if (state.updateApplying || state.androidUpdateDownloading) return;

  const androidUpdater = window.Capacitor?.Plugins?.AppUpdater;
  if (androidUpdater && state.androidUpdateReady && state.androidUpdateApkUrl) {
    state.androidUpdateDownloading = true;
    state.androidUpdatePercent = 0;
    state.updateCheckStatus = 'downloading';
    render();
    try {
      const res = await androidUpdater.downloadAndInstall({
        url: state.androidUpdateApkUrl,
        version: state.androidUpdateVersion,
      });
      state.androidUpdateDownloading = false;
      if (res?.needsPermission) {
        showToast(t('androidUpdatePermHint'));
      }
      render();
      return;
    } catch {
      state.androidUpdateDownloading = false;
      showToast(t('androidUpdateErrorMsg'));
      render();
      return;
    }
  }

  state.updateApplying = true;
  render();
  saveLastTab(state.tab);

  if (window.RMDesktop?.isDesktop) {
    if (state.desktopUpdateReady && typeof window.RMDesktop.installUpdate === 'function') {
      const started = await window.RMDesktop.installUpdate().catch(() => false);
      if (started) return;
    }
    if (typeof window.RMDesktop.clearCacheAndReload === 'function') {
      await window.RMDesktop.clearCacheAndReload().catch(() => {});
      return;
    }
  }

  await clearAppCaches();

  if (waitingSw) {
    reloadingForUpdate = true;
    try {
      waitingSw.postMessage({ type: 'SKIP_WAITING' });
    } catch {
      // fallback reload below
    }
    setTimeout(() => {
      window.location.reload();
    }, 1200);
    return;
  }
  window.location.reload();
}

function startAppUpdateLoop() {
  if (!state.isAppShell) return;
  checkForAppUpdate({ manual: false });
  if (!updateCheckTimer) {
    updateCheckTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && !state.offline) {
        checkForAppUpdate({ manual: false });
      }
    }, 5 * 60 * 1000);
  }
}

function registerPwaHooks() {
  const androidUpdater = window.Capacitor?.Plugins?.AppUpdater;
  if (androidUpdater) {
    if (typeof androidUpdater.getInstalledVersion === 'function') {
      androidUpdater
        .getInstalledVersion()
        .then((info) => {
          if (info) {
            state.androidVersion = String(info.versionName || '');
            state.androidVersionCode = Number(info.versionCode || 0);
          }
        })
        .catch(() => {});
    }
    if (typeof androidUpdater.addListener === 'function') {
      androidUpdater.addListener('downloadProgress', (evt) => {
        state.androidUpdateDownloading = true;
        state.androidUpdatePercent = Math.max(0, Math.min(100, Number(evt?.percent || 0)));
        state.updateCheckStatus = 'downloading';
        render();
      });
    }
  }

  if (window.RMDesktop?.isDesktop) {
    if (typeof window.RMDesktop.getVersion === 'function') {
      window.RMDesktop.getVersion()
        .then((v) => {
          if (v) state.desktopVersion = String(v);
        })
        .catch(() => {});
    }
    if (typeof window.RMDesktop.onUpdateEvent === 'function') {
      window.RMDesktop.onUpdateEvent((evt) => {
        if (evt?.status === 'available') {
          state.desktopUpdateDownloading = true;
          state.desktopUpdatePercent = 0;
          state.updateCheckStatus = 'downloading';
          if (evt.version) state.desktopUpdateVersion = evt.version;
          render();
        } else if (evt?.status === 'progress') {
          state.desktopUpdateDownloading = true;
          state.desktopUpdatePercent = Math.max(0, Math.min(100, Number(evt.percent) || 0));
          state.updateCheckStatus = 'downloading';
          render();
        } else if (evt?.status === 'downloaded') {
          state.desktopUpdateDownloading = false;
          state.desktopUpdatePercent = 100;
          state.desktopUpdateReady = true;
          state.desktopUpdateVersion = evt.version || '';
          state.updateAvailable = true;
          state.updateCheckStatus = 'available';
          render();
        } else if (evt?.status === 'not-available') {
          state.desktopUpdateDownloading = false;
          if (!state.updateAvailable) state.updateCheckStatus = 'up-to-date';
          render();
        } else if (evt?.status === 'error') {
          state.desktopUpdateDownloading = false;
          render();
        }
      });
    }
  }

  // Enable Service Worker on web, mobile & Electron desktop so offline opens cleanly
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        swRegistration = registration;
        if (!state.isAppShell) return;
        if (registration.waiting && navigator.serviceWorker.controller) {
          markUpdateAvailable(registration.waiting);
        }
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              markUpdateAvailable(installing);
            }
          });
        });
      })
      .catch(() => {});

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloadingForUpdate) {
        reloadingForUpdate = false;
        window.location.reload();
      }
    });
  }

  // Only poll for app updates inside installed mobile/desktop apps — plain web tabs auto-update on push.
  startAppUpdateLoop();
  document.addEventListener('visibilitychange', () => {
    if (state.isAppShell && document.visibilityState === 'visible' && !state.offline) {
      checkForAppUpdate({ manual: false });
    }
  });
  window.addEventListener('focus', () => {
    if (state.isAppShell && !state.offline) {
      checkForAppUpdate({ manual: false });
    }
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    render();
  });
  window.addEventListener('appinstalled', () => {
    state.pwaInstalled = true;
    state.isAppShell = true;
    state.deferredInstallPrompt = null;
    startAppUpdateLoop();
    render();
  });
  window.addEventListener('online', async () => {
    const wasOffline = state.offline;
    state.offline = false;
    render();
    if (wasOffline) {
      try {
        const sess = await api('/api/session');
        state.authenticated = Boolean(sess.authenticated);
        state.role = sess.role || null;
        state.workspaceLabel = sess.label || '';
        state.maxPages = sess.maxPages ?? null;
        if (state.authenticated) {
          await loadAllData();
          showToast(t('backOnlineToast'));
        }
      } catch {
        // remain gracefully if server still unreachable
      }
      if (state.isAppShell) checkForAppUpdate({ manual: false });
      render();
    }
  });
  window.addEventListener('offline', () => {
    state.offline = true;
    render();
  });
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.theme === 'system') applyPreferences();
  });
}

async function init() {
  applyPreferences();
  registerPwaHooks();
  const url = new URL(window.location.href);
  const tabParam = parseTabName(url.searchParams.get('tab'));
  const hashTab = parseTabName(window.location.hash);
  const savedTab = readSavedTab();
  const fbError = url.searchParams.get('fb_error');
  const googleConnected = url.searchParams.get('google_connected');
  const googleError = url.searchParams.get('google_error');

  state.tab = tabParam || hashTab || savedTab || 'dashboard';
  if (fbError) state.fbOAuthBanner = fbError;
  if (googleConnected === '1') state.googleBanner = t('googleConnectedSuccess');
  if (googleError) state.googleError = googleError;

  window.addEventListener('popstate', (e) => {
    if (!state.authenticated) return;
    const target = parseTabName(e.state?.tab) || parseTabName(window.location.hash) || 'dashboard';
    if (target !== state.tab) {
      switchTab(target, { fromHistory: true });
    }
  });

  window.addEventListener('hashchange', () => {
    if (!state.authenticated) return;
    const target = parseTabName(window.location.hash) || 'dashboard';
    if (target !== state.tab) {
      switchTab(target, { fromHistory: true });
    }
  });

  let usedOfflineSnap = false;
  if (!navigator.onLine) {
    state.offline = true;
    const snap = loadOfflineSnapshot();
    if (snap && applyOfflineSnapshot(snap)) {
      usedOfflineSnap = true;
    }
  } else {
    try {
      const sess = await api('/api/session');
      state.authenticated = Boolean(sess.authenticated);
      state.role = sess.role || null;
      state.workspaceLabel = sess.label || '';
      state.maxPages = sess.maxPages ?? null;
    } catch (err) {
      const snap = !err?.status ? loadOfflineSnapshot() : null;
      if (snap && applyOfflineSnapshot(snap)) {
        state.offline = true;
        usedOfflineSnap = true;
      } else {
        state.authenticated = false;
        state.role = null;
      }
    }
  }
  state.checkingAuth = false;

  if (state.authenticated) {
    if ((state.tab === 'licenses' || state.tab === 'servers') && state.role !== 'admin') {
      state.tab = 'dashboard';
    }
    saveLastTab(state.tab);
    syncTabUrl(state.tab, { replace: true });
    if (usedOfflineSnap) {
      state.initialLoading = false;
      render();
      showToast(t('offlineSnapshotNotice'));
      hideBootSplash();
      return;
    }
    state.initialLoading = true;
    render();
    const loads = [loadAllData()];
    if (state.tab === 'posts') loads.push(loadPosts().catch(() => {}));
    else if (state.tab === 'logs') loads.push(loadEvents().catch(() => {}));
    await Promise.all(loads).catch((e) => showToast(e.message));
    state.initialLoading = false;
  } else if (fbError || googleConnected || googleError || tabParam) {
    window.history.replaceState({}, '', '/');
  }

  render();
  hideBootSplash();
}

let desktopOAuthPending = false;
let desktopOAuthPollTimer = null;
let desktopOAuthStartedConnectedAt = '';

async function refreshDriveStateAfterDesktopOAuth() {
  if (!desktopOAuthPending || !state.authenticated) return;
  try {
    await loadAllData();
    const newConnectedAt = state.driveInfo?.connectedAt || '';
    if (state.driveInfo?.mode === 'oauth' && newConnectedAt && newConnectedAt !== desktopOAuthStartedConnectedAt) {
      desktopOAuthPending = false;
      if (desktopOAuthPollTimer) {
        clearInterval(desktopOAuthPollTimer);
        desktopOAuthPollTimer = null;
      }
      state.googleBanner = t('googleConnectedSuccess');
      showToast(t('googleConnectedSuccess'));
    }
    render();
  } catch {
    // Ignore transient focus refresh failures
  }
}

document.addEventListener('click', async (e) => {
  const link = e.target.closest?.('a[data-google-oauth="1"]');
  if (!link || !window.RMDesktop?.isDesktop) return;
  e.preventDefault();
  try {
    const res = await api('/api/drive/oauth-link', { method: 'POST' });
    if (res?.url) {
      desktopOAuthStartedConnectedAt = state.driveInfo?.connectedAt || '';
      await window.RMDesktop.openExternal(res.url);
      desktopOAuthPending = true;
      showToast(t('googleExternalBrowserNote'));
      if (desktopOAuthPollTimer) clearInterval(desktopOAuthPollTimer);
      let ticks = 0;
      desktopOAuthPollTimer = setInterval(() => {
        ticks++;
        if (ticks > 40 || !desktopOAuthPending) {
          clearInterval(desktopOAuthPollTimer);
          desktopOAuthPollTimer = null;
          return;
        }
        refreshDriveStateAfterDesktopOAuth();
      }, 3000);
    }
  } catch (err) {
    showToast(err.message);
  }
});

window.addEventListener('focus', () => {
  if (desktopOAuthPending) {
    refreshDriveStateAfterDesktopOAuth();
  }
});

init();
