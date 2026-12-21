import { esc } from './api.js';

const CHEVRON_SVG = `<svg class="cs-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;
const CHECK_SVG = `<svg class="cs-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
const SEARCH_SVG = `<svg class="cs-search-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;

const MINI_ICONS = {
  server: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="7" rx="2"/><rect x="2" y="14" width="20" height="7" rx="2"/><line x1="6" y1="6.5" x2="6.01" y2="6.5"/><line x1="6" y1="17.5" x2="6.01" y2="17.5"/></svg>`,
  globe: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/></svg>`,
  flame: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>`,
  clock: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  sparkles: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>`,
  folder: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  pages: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 10h18"/></svg>`,
  zap: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  check: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="9 12 11.5 14.5 16 9.5"/></svg>`,
  pause: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`,
  accounts: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
  caption: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg>`,
  image: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2.5"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  video: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="14" height="14" rx="2.5"/><polygon points="23 7 16 12 23 17 23 7"/></svg>`,
  bolt: `<svg class="cs-opt-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m13 2-9 12h8l-1 8 9-12h-8Z"/></svg>`,
};

let activeSession = null;
let globalBound = false;

function getPortal() {
  let portal = document.getElementById('csPortal');
  if (!portal) {
    portal = document.createElement('div');
    portal.id = 'csPortal';
    document.body.appendChild(portal);
  }
  return portal;
}

export function closeAllCustomSelects() {
  if (activeSession?.trigger) {
    activeSession.trigger.setAttribute('aria-expanded', 'false');
    activeSession.trigger.closest('.cs-wrap')?.classList.remove('open');
  }
  activeSession = null;
  const portal = document.getElementById('csPortal');
  if (portal) portal.innerHTML = '';
}

function findFieldLabel(selectEl) {
  if (selectEl.id) {
    const lbl = document.querySelector(`label[for="${CSS.escape(selectEl.id)}"]`);
    if (lbl?.textContent) return lbl.textContent.trim();
  }
  const aria = selectEl.getAttribute('aria-label');
  if (aria) return aria.trim();
  return '';
}

function renderTriggerContent(selectEl) {
  const opt = selectEl.selectedOptions?.[0] || selectEl.options?.[0];
  const label = opt ? opt.textContent.trim() : '';
  const sub = opt?.dataset?.sub || '';
  const iconKey = opt?.dataset?.icon || selectEl.dataset?.icon || '';
  const tone = opt?.dataset?.tone || '';
  const iconHtml = iconKey && MINI_ICONS[iconKey] ? `<span class="cs-trigger-icon ${tone ? `tone-${esc(tone)}` : ''}">${MINI_ICONS[iconKey]}</span>` : '';
  const dotHtml = !iconHtml && tone ? `<span class="cs-tone-dot tone-${esc(tone)}" aria-hidden="true"></span>` : '';

  return `
    ${iconHtml || dotHtml}
    <span class="cs-trigger-text">
      <span class="cs-trigger-label">${esc(label)}</span>
      ${sub ? `<span class="cs-trigger-sub">${esc(sub)}</span>` : ''}
    </span>
    ${CHEVRON_SVG}
  `;
}

function openCustomSelect(selectEl, triggerBtn) {
  if (activeSession?.select === selectEl) {
    closeAllCustomSelects();
    return;
  }
  closeAllCustomSelects();

  const options = Array.from(selectEl.options || []).map((o, idx) => ({
    idx,
    value: o.value,
    label: o.textContent.trim(),
    sub: o.dataset?.sub || '',
    icon: o.dataset?.icon || '',
    tone: o.dataset?.tone || '',
    disabled: Boolean(o.disabled),
    selected: o.value === selectEl.value,
  }));

  const isMobile = window.innerWidth <= 900;
  const isCompact = selectEl.classList.contains('time12-select');
  const searchable = !isCompact && (selectEl.dataset.search === '1' || options.length >= 7);
  const title = findFieldLabel(selectEl);
  const isRtl = document.documentElement.dir === 'rtl' && !selectEl.classList.contains('ltr');

  activeSession = {
    select: selectEl,
    trigger: triggerBtn,
    options,
    filtered: options,
    highlightIdx: Math.max(0, options.findIndex((o) => o.selected)),
    query: '',
    searchable,
    isMobile,
    isCompact,
    isRtl,
    title,
    openedAtWidth: window.innerWidth,
  };

  triggerBtn.setAttribute('aria-expanded', 'true');
  triggerBtn.closest('.cs-wrap')?.classList.add('open');

  renderPortal();
}

function buildOptionsMarkup(s, emptyText) {
  const q = s.query.trim().toLowerCase();
  s.filtered = q
    ? s.options.filter(
        (o) => o.label.toLowerCase().includes(q) || o.sub.toLowerCase().includes(q)
      )
    : s.options;

  if (s.highlightIdx >= s.filtered.length) s.highlightIdx = Math.max(0, s.filtered.length - 1);

  return s.filtered.length === 0
    ? `<div class="cs-empty">${esc(emptyText)}</div>`
    : s.filtered
        .map((o, i) => {
          const iconHtml =
            o.icon && MINI_ICONS[o.icon]
              ? `<span class="cs-opt-icon ${o.tone ? `tone-${esc(o.tone)}` : ''}">${MINI_ICONS[o.icon]}</span>`
              : o.tone
                ? `<span class="cs-tone-dot tone-${esc(o.tone)}" aria-hidden="true"></span>`
                : '';
          return `
            <button
              type="button"
              role="option"
              aria-selected="${o.selected ? 'true' : 'false'}"
              class="cs-option ${o.selected ? 'selected' : ''} ${i === s.highlightIdx ? 'highlighted' : ''}"
              data-cs-value="${esc(o.value)}"
              data-cs-idx="${i}"
              ${o.disabled ? 'disabled' : ''}
            >
              ${iconHtml}
              <span class="cs-opt-body">
                <span class="cs-opt-label">${esc(o.label)}</span>
                ${o.sub ? `<span class="cs-opt-sub">${esc(o.sub)}</span>` : ''}
              </span>
              ${o.selected ? CHECK_SVG : '<span class="cs-check-spacer"></span>'}
            </button>`;
        })
        .join('');
}

function bindOptionClicks(portal) {
  portal.querySelectorAll('.cs-option').forEach((btn) => {
    btn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      commitSelection(btn.dataset.csValue);
    });
  });
}

function updatePortalListOnly() {
  if (!activeSession) return;
  const portal = getPortal();
  const listEl = portal.querySelector('.cs-list');
  if (!listEl) {
    renderPortal();
    return;
  }
  const lang = document.documentElement.lang === 'en' ? 'en' : 'ps';
  const emptyText = lang === 'en' ? 'No matches' : 'پایله ونه موندل شوه';
  listEl.innerHTML = buildOptionsMarkup(activeSession, emptyText);
  bindOptionClicks(portal);
}

function positionDesktopPopover(portal, s) {
  const popEl = portal.querySelector('.cs-popover');
  if (!popEl || !s.trigger || !document.body.contains(s.trigger)) return false;

  const rect = s.trigger.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;

  const minW = Math.max(rect.width, s.isCompact ? 96 : 220);
  const maxW = Math.min(window.innerWidth - 24, Math.max(minW, 380));
  const spaceBelow = window.innerHeight - rect.bottom - 14;
  const spaceAbove = rect.top - 14;
  const openUp = spaceBelow < 220 && spaceAbove > spaceBelow;
  const availH = Math.max(150, Math.min(340, openUp ? spaceAbove : spaceBelow));

  const docDirRtl = document.documentElement.dir === 'rtl';
  let leftPos = docDirRtl ? rect.right - maxW : rect.left;
  if (leftPos < 12) leftPos = 12;
  if (leftPos + maxW > window.innerWidth - 12) leftPos = window.innerWidth - maxW - 12;

  popEl.classList.toggle('open-up', openUp);
  popEl.classList.toggle('open-down', !openUp);
  popEl.style.left = `${Math.round(leftPos)}px`;
  if (openUp) {
    popEl.style.top = '';
    popEl.style.bottom = `${Math.round(window.innerHeight - rect.top + 6)}px`;
  } else {
    popEl.style.bottom = '';
    popEl.style.top = `${Math.round(rect.bottom + 6)}px`;
  }
  popEl.style.minWidth = `${Math.round(minW)}px`;
  popEl.style.maxWidth = `${Math.round(maxW)}px`;

  const listBox = portal.querySelector('.cs-list');
  if (listBox) {
    listBox.style.maxHeight = `${Math.round(availH - (s.searchable ? 48 : 12))}px`;
  }
  return true;
}

function scrollSelectedInsideList(listEl, selBtn) {
  if (!listEl || !selBtn) return;
  const top = selBtn.offsetTop;
  const bottom = top + selBtn.offsetHeight;
  const viewTop = listEl.scrollTop;
  const viewBottom = viewTop + listEl.clientHeight;
  if (top < viewTop) {
    listEl.scrollTop = Math.max(0, top - 8);
  } else if (bottom > viewBottom) {
    listEl.scrollTop = Math.max(0, bottom - listEl.clientHeight + 8);
  }
}

function renderPortal() {
  if (!activeSession) return;
  const s = activeSession;
  const portal = getPortal();
  const lang = document.documentElement.lang === 'en' ? 'en' : 'ps';
  const searchPlaceholder = lang === 'en' ? 'Search...' : 'لټون...';
  const emptyText = lang === 'en' ? 'No matches' : 'پایله ونه موندل شوه';
  const listHtml = buildOptionsMarkup(s, emptyText);

  if (s.isMobile) {
    portal.innerHTML = `
      <div class="cs-backdrop" id="csBackdrop">
        <div class="cs-sheet" role="dialog" aria-modal="true" aria-label="${esc(s.title || 'Select')}">
          <div class="cs-sheet-handle" aria-hidden="true"></div>
          <div class="cs-sheet-head">
            <strong class="cs-sheet-title">${esc(s.title || (lang === 'en' ? 'Select option' : 'انتخاب وکړئ'))}</strong>
            <button type="button" class="ico-btn cs-close-btn" id="csCloseSheetBtn" aria-label="Close">×</button>
          </div>
          ${
            s.searchable
              ? `<div class="cs-search-box">${SEARCH_SVG}<input id="csSearchInput" class="cs-search-input" type="search" placeholder="${esc(searchPlaceholder)}" value="${esc(s.query)}" autocomplete="off" /></div>`
              : ''
          }
          <div class="cs-list ${s.isCompact ? 'cs-list-compact' : ''}" role="listbox">${listHtml}</div>
        </div>
      </div>
    `;
  } else {
    portal.innerHTML = `
      <div
        class="cs-popover open-down ${s.isCompact ? 'cs-popover-compact' : ''}"
        role="dialog"
      >
        ${
          s.searchable
            ? `<div class="cs-search-box">${SEARCH_SVG}<input id="csSearchInput" class="cs-search-input" type="search" placeholder="${esc(searchPlaceholder)}" value="${esc(s.query)}" autocomplete="off" /></div>`
            : ''
        }
        <div class="cs-list" role="listbox">${listHtml}</div>
      </div>
    `;
    positionDesktopPopover(portal, s);
  }

  const listEl = portal.querySelector('.cs-list');
  const selBtn = portal.querySelector('.cs-option.selected') || portal.querySelector('.cs-option.highlighted');
  if (selBtn && listEl) {
    scrollSelectedInsideList(listEl, selBtn);
  }

  portal.querySelector('#csBackdrop')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.id === 'csBackdrop') closeAllCustomSelects();
  });
  portal.querySelector('#csCloseSheetBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeAllCustomSelects();
  });
  portal.querySelector('.cs-popover')?.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
  });
  portal.querySelector('.cs-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
  });
  portal.querySelector('.cs-sheet')?.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
  });

  const searchInp = portal.querySelector('#csSearchInput');
  if (searchInp && !s.isMobile) {
    try {
      searchInp.focus({ preventScroll: true });
    } catch {
      searchInp.focus();
    }
  }
  if (searchInp) {
    searchInp.addEventListener('input', (e) => {
      if (!activeSession) return;
      activeSession.query = e.target.value;
      activeSession.highlightIdx = 0;
      updatePortalListOnly();
    });
  }

  bindOptionClicks(portal);
}

function commitSelection(val) {
  if (!activeSession) return;
  const { select, trigger } = activeSession;
  const prev = select.value;
  select.value = val;
  trigger.innerHTML = renderTriggerContent(select);
  closeAllCustomSelects();
  if (prev !== val) {
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function bindGlobalListeners() {
  if (globalBound) return;
  globalBound = true;

  document.addEventListener('pointerdown', (e) => {
    if (!activeSession) return;
    const portal = document.getElementById('csPortal');
    if (portal && portal.contains(e.target)) return;
    if (activeSession.trigger && activeSession.trigger.contains(e.target)) return;
    closeAllCustomSelects();
  });

  document.addEventListener('keydown', (e) => {
    if (!activeSession) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      const trg = activeSession.trigger;
      closeAllCustomSelects();
      trg?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (activeSession.filtered.length > 0) {
        activeSession.highlightIdx = (activeSession.highlightIdx + 1) % activeSession.filtered.length;
        renderPortal();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (activeSession.filtered.length > 0) {
        activeSession.highlightIdx =
          (activeSession.highlightIdx - 1 + activeSession.filtered.length) % activeSession.filtered.length;
        renderPortal();
      }
    } else if (e.key === 'Enter' && document.activeElement?.id !== 'csSearchInput') {
      e.preventDefault();
      const opt = activeSession.filtered[activeSession.highlightIdx];
      if (opt && !opt.disabled) commitSelection(opt.value);
    }
  });

  document.addEventListener(
    'scroll',
    (e) => {
      if (!activeSession || activeSession.isMobile) return;
      const portal = document.getElementById('csPortal');
      if (portal && e.target instanceof Node && portal.contains(e.target)) return;
      if (portal) positionDesktopPopover(portal, activeSession);
    },
    true
  );

  window.addEventListener('resize', () => {
    if (!activeSession) return;
    const nowMobile = window.innerWidth <= 900;
    if (nowMobile !== activeSession.isMobile) {
      closeAllCustomSelects();
      return;
    }
    if (!activeSession.isMobile) {
      const portal = document.getElementById('csPortal');
      if (portal) positionDesktopPopover(portal, activeSession);
    }
  });
}

export function enhanceCustomSelects() {
  bindGlobalListeners();
  closeAllCustomSelects();

  document.querySelectorAll('select.select').forEach((selectEl) => {
    if (selectEl.dataset.csEnhanced === '1') return;
    selectEl.dataset.csEnhanced = '1';

    const isCompact = selectEl.classList.contains('time12-select');
    const isLtr = selectEl.classList.contains('ltr');
    const isPostsFilter = selectEl.classList.contains('posts-page-filter');

    const wrap = document.createElement('div');
    wrap.className = `cs-wrap${isCompact ? ' cs-compact' : ''}${isLtr ? ' ltr' : ''}${isPostsFilter ? ' posts-page-filter' : ''}`;

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = `cs-trigger${isCompact ? ' cs-trigger-compact' : ''}`;
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    if (selectEl.disabled) trigger.disabled = true;
    if (selectEl.getAttribute('aria-label')) {
      trigger.setAttribute('aria-label', selectEl.getAttribute('aria-label'));
    }
    trigger.innerHTML = renderTriggerContent(selectEl);

    selectEl.classList.add('cs-native-hidden');
    selectEl.tabIndex = -1;
    selectEl.setAttribute('aria-hidden', 'true');

    selectEl.parentNode.insertBefore(wrap, selectEl);
    wrap.appendChild(selectEl);
    wrap.appendChild(trigger);

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (selectEl.disabled) return;
      openCustomSelect(selectEl, trigger);
    });

    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        openCustomSelect(selectEl, trigger);
      }
    });

    selectEl.addEventListener('change', () => {
      trigger.innerHTML = renderTriggerContent(selectEl);
    });
  });
}
