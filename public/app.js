const urlParams = new URLSearchParams(window.location.search);
const IS_PANE_MODE = urlParams.get('pane') === '1';

const state = {
  swarm: null,
  currentUrl: '',
  connectionStatus: 'connecting',
  members: [],
  posts: [],
  turns: [],
  tasks: [],
  pendingApprovals: [],
  sharedMemory: { content: '', rev: 1 },
  linkedProjects: [],
  runningProjects: [],
  discoveredProjects: { codex: [], agy: [], all: [] },
  importFilter: 'all',
  rolePresets: [],
  nativePolicies: { agy: [], codex: [] },
  nativeEfforts: { agy: [], codex: [] },
  realisticNames: { zh: ['天狼星', '索拉里斯', '沙丘', '橡皮鸭', '织女星', '巴别塔', '图灵', '星月夜'], en: ['sirius', 'solaris', 'dune', 'rubber-duck', 'vega', 'babel', 'turing', 'hal9000'] },
  contextThresholds: { warnPct: 75, repeatCompactCount: 2, repeatCompactPct: 60 },
  slashCommands: [],
  slashSelectedIdx: 0,
  pendingDangerKey: null,
  pendingDangerTimer: null,
  pendingMergeKey: null,
  pendingMergeTimer: null,
  composerScope: { mode: 'public', targets: [], sticky: false, blind: false },
  scopePopoverOpen: false,
  boardViewerFilter: 'all', // 'all' | 'public' | 'member:<name>'
  activeChannel: { kind: 'hall', target: null }, // 'hall' | 'dm' | 'quest'
  unreadDms: {},
  unreadQuests: {},
  activeRightTab: 'tasks',
  unreadNotifCount: 0,
  questDraftAssignees: [],
  questDraftReviewers: [],
  rejectingTaskId: null,
  suggestedModels: { agy: [], codex: [] },
  git: { isGitRepo: false, hasCommits: false, currentBranch: null },
  activities: {},
  liveStreams: {},
  contextUsages: {},
  pendingAttachments: [],
  uploadPromises: [],
  selectedDiffMember: null,
  steerTarget: null,
  editingShared: false,
  sharedEditBaseRev: null,
  approvalDrafts: {},
  lastEventId: 0,
  lang: 'en',
  themePref: 'system',
  // Multi-pane split workspace (outer window only)
  splitActive: false,
  splitLayout: 'cols', // 'cols' | 'rows' | 'grid'
  splitPanes: [], // [{ id, url }]
  splitZoomId: null,
  splitColRatio: 50,
  splitRowRatio: 50,
  nextPaneId: 1,
  launcherUrl: null,
  lastRosterW: IS_PANE_MODE ? 205 : 256,
  lastInspectorW: IS_PANE_MODE ? 256 : 308,
};

const $ = (id) => document.getElementById(id);

if (IS_PANE_MODE) {
  document.body.classList.add('pane-mode');
}

// ---- i18n & Theme Preferences ----

function detectInitialLang() {
  const q = urlParams.get('lang');
  if (q === 'zh' || q === 'en') return q;
  try {
    const saved = localStorage.getItem('swarm-it.lang');
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {
    // Ignore storage errors
  }
  return /^zh\b/i.test(navigator.language || '') ? 'zh' : 'en';
}

function detectInitialTheme() {
  const q = urlParams.get('theme');
  if (q === 'system' || q === 'light' || q === 'dark') return q;
  try {
    const saved = localStorage.getItem('swarm-it.theme');
    if (saved === 'system' || saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'system';
}

function t(key, vars = null) {
  const dict = (window.SWARM_I18N && window.SWARM_I18N[state.lang]) || window.SWARM_I18N?.en || {};
  let str = dict[key] ?? window.SWARM_I18N?.en?.[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replaceAll(`{${k}}`, String(v ?? ''));
    }
  }
  return str;
}

const lightMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

function resolveTheme(pref) {
  if (pref === 'light' || pref === 'dark') return pref;
  return lightMedia && lightMedia.matches ? 'light' : 'dark';
}

function renderThemeButton() {
  const btn = $('btn-theme');
  if (!btn) return;
  const label = $('theme-label');
  const icon = $('theme-icon');
  const key =
    state.themePref === 'light'
      ? 'themeLight'
      : state.themePref === 'dark'
        ? 'themeDark'
        : 'themeSystem';
  if (label) label.textContent = t(key);
  else btn.textContent = t(key);
  if (icon) {
    if (state.themePref === 'light') {
      icon.innerHTML =
        '<circle cx="12" cy="12" r="4"></circle><line x1="12" y1="2" x2="12" y2="5"></line><line x1="12" y1="19" x2="12" y2="22"></line><line x1="4.93" y1="4.93" x2="7.05" y2="7.05"></line><line x1="16.95" y1="16.95" x2="19.07" y2="19.07"></line><line x1="2" y1="12" x2="5" y2="12"></line><line x1="19" y1="12" x2="22" y2="12"></line><line x1="4.93" y1="19.07" x2="7.05" y2="16.95"></line><line x1="16.95" y1="7.05" x2="19.07" y2="4.93"></line>';
    } else if (state.themePref === 'dark') {
      icon.innerHTML = '<path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5 7 7 0 0 0 20.5 14.5z"></path>';
    } else {
      icon.innerHTML =
        '<circle cx="12" cy="12" r="8"></circle><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none"></path>';
    }
  }
  btn.title = t('themeTitle');
}

function syncPrefsToSplitFrames() {
  if (!state.splitActive) return;
  for (const frame of document.querySelectorAll('.split-pane-frame')) {
    try {
      frame.contentWindow?.postMessage(
        { type: 'swarm-it:prefs', lang: state.lang, themePref: state.themePref },
        '*'
      );
    } catch {
      // Ignore cross-origin messaging errors
    }
  }
}

function applyTheme(pref, { persist = true } = {}) {
  state.themePref = pref === 'light' || pref === 'dark' ? pref : 'system';
  document.documentElement.setAttribute('data-theme', resolveTheme(state.themePref));
  if (persist && !IS_PANE_MODE) {
    try {
      localStorage.setItem('swarm-it.theme', state.themePref);
    } catch {
      // Ignore storage errors
    }
  }
  renderThemeButton();
  syncPrefsToSplitFrames();
}

if (lightMedia) {
  const onMediaChange = () => {
    if (state.themePref === 'system') {
      document.documentElement.setAttribute('data-theme', resolveTheme('system'));
    }
  };
  if (lightMedia.addEventListener) lightMedia.addEventListener('change', onMediaChange);
  else if (lightMedia.addListener) lightMedia.addListener(onMediaChange);
}

function applyStaticI18n() {
  document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
  document.title = t('pageTitle');
  for (const el of document.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  }
  for (const el of document.querySelectorAll('[data-i18n-title]')) {
    const label = t(el.dataset.i18nTitle);
    el.title = label;
    if (el.hasAttribute('aria-label')) el.setAttribute('aria-label', label);
  }
  renderThemeButton();
  renderConnectionPill();
  renderRolePresetButtons();
}

function setLang(nextLang, { persist = true } = {}) {
  state.lang = nextLang === 'zh' ? 'zh' : 'en';
  if (persist && !IS_PANE_MODE) {
    try {
      localStorage.setItem('swarm-it.lang', state.lang);
    } catch {
      // Ignore storage errors
    }
  }
  applyStaticI18n();
  if (state.swarm) {
    renderRoster();
    renderApprovals();
    renderBoard();
    renderTasks();
    renderSharedMemory();
    renderLinks();
    renderTurns();
    if (state.splitActive) renderSplitWorkspace();
    if (!$('project-modal-backdrop').classList.contains('hidden')) {
      renderProjectsModal();
      renderImportList();
    }
  }
  syncPrefsToSplitFrames();
}

// Listen for outer split-host preference broadcasts when running inside ?pane=1
window.addEventListener('message', (ev) => {
  if (!IS_PANE_MODE) return;
  const msg = ev.data;
  if (!msg || msg.type !== 'swarm-it:prefs') return;
  if (msg.themePref) applyTheme(msg.themePref, { persist: false });
  if (msg.lang) setLang(msg.lang, { persist: false });
});

// ---- Helpers ----

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderMarkdown(raw) {
  const escaped = escapeHtml(raw || '');
  const blocks = [];
  const withPlaceholders = escaped.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, _lang, code) => {
    const idx = blocks.length;
    blocks.push(`<pre><code>${code}</code></pre>`);
    return `__CODE_BLOCK_${idx}__`;
  });

  const html = withPlaceholders
    .split(/\n{2,}/)
    .map((para) => {
      const trimmed = para.trim();
      if (!trimmed) return '';
      if (/^__CODE_BLOCK_\d+__$/.test(trimmed)) return trimmed;
      if (/^###\s+/.test(trimmed)) return `<h3>${inlineMd(trimmed.replace(/^###\s+/, ''))}</h3>`;
      if (/^##\s+/.test(trimmed)) return `<h2>${inlineMd(trimmed.replace(/^##\s+/, ''))}</h2>`;
      if (/^#\s+/.test(trimmed)) return `<h1>${inlineMd(trimmed.replace(/^#\s+/, ''))}</h1>`;
      if (trimmed.split('\n').every((l) => /^\s*[-*]\s+/.test(l))) {
        const items = trimmed
          .split('\n')
          .map((l) => `<li>${inlineMd(l.replace(/^\s*[-*]\s+/, ''))}</li>`)
          .join('');
        return `<ul>${items}</ul>`;
      }
      return `<p>${inlineMd(trimmed).replace(/\n/g, '<br>')}</p>`;
    })
    .join('');

  return html.replace(/__CODE_BLOCK_(\d+)__/g, (_m, idx) => blocks[Number(idx)] || '');
}

function inlineMd(text) {
  return text
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w.%+-])(@[\p{L}\p{N}][\p{L}\p{N}_-]{0,31})/gu, '$1<span class="mention-tag">$2</span>');
}

function fmtTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

function fmtTimeShort(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return iso;
  }
}

function fmtTokens(n) {
  if (!n) return '0';
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return String(n);
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3600);
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function engineLabel(engine) {
  if (engine === 'agy') return 'Gemini';
  if (engine === 'codex') return 'Codex';
  if (engine === 'human') return t('engineHuman');
  return engine;
}

function renderConnectionPill() {
  const pill = $('connection-pill');
  const dot = $('connection-dot');
  if (!pill) return;
  if (state.connectionStatus === 'live') {
    pill.textContent = t('live');
    if (dot) dot.className = 'live-dot ok';
  } else if (state.connectionStatus === 'reconnecting') {
    pill.textContent = t('reconnecting');
    if (dot) dot.className = 'live-dot warn';
  } else {
    pill.textContent = t('connecting');
    if (dot) dot.className = 'live-dot';
  }
}

function renderRolePresetButtons() {
  const presets = state.rolePresets || [];
  for (const [containerId, prefix] of [
    ['add-role-presets', 'add'],
    ['edit-role-presets', 'edit'],
  ]) {
    const el = $(containerId);
    if (!el) continue;
    if (!presets.length) {
      el.innerHTML = '';
      continue;
    }
    el.innerHTML = `<span class="muted tiny">${escapeHtml(t('rolePresetsLabel'))}</span>${presets
      .map(
        (p) =>
          `<button type="button" class="chip" data-role-preset="${escapeHtml(p.id)}" data-role-target="${prefix}">${escapeHtml(
            state.lang === 'zh' ? p.roleZh : p.role
          )}</button>`
      )
      .join('')}`;
  }
}

// ---- Multi-Pane Split Workspace (Web tmux-style tiling) ----

function buildPaneIframeUrl(baseUrl) {
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}pane=1&lang=${encodeURIComponent(state.lang)}&theme=${encodeURIComponent(state.themePref)}`;
}

function openSplitWorkspace({ initialUrls = null, layout = null } = {}) {
  if (IS_PANE_MODE) return;
  const currentOrigin = state.currentUrl || window.location.origin;
  const projects = state.runningProjects.length
    ? state.runningProjects
    : [{ name: state.swarm?.swarmName || 'current', url: currentOrigin }];

  if (!state.splitActive || !state.splitPanes.length) {
    const seed = initialUrls || [
      currentOrigin,
      projects.find((p) => p.url !== currentOrigin)?.url || currentOrigin,
    ];
    state.splitPanes = seed.slice(0, 4).map((url) => ({ id: state.nextPaneId++, url }));
  } else if (initialUrls) {
    for (const u of initialUrls) {
      if (state.splitPanes.length < 4 && !state.splitPanes.some((p) => p.url === u)) {
        state.splitPanes.push({ id: state.nextPaneId++, url: u });
      }
    }
  }
  if (layout) state.splitLayout = layout;
  else if (state.splitPanes.length >= 3) state.splitLayout = 'grid';

  state.splitActive = true;
  state.splitZoomId = null;
  $('workspace-stage')?.classList.add('hidden');
  $('split-shell').classList.remove('hidden');
  $('btn-split').classList.add('active');
  $('btn-toggle-roster')?.classList.add('hidden');
  $('btn-toggle-inspector')?.classList.add('hidden');
  $('topbar-divider-inspector')?.classList.add('hidden');
  renderSplitWorkspace();
}

function closeSplitWorkspace() {
  state.splitActive = false;
  state.splitZoomId = null;
  $('split-shell').classList.add('hidden');
  $('workspace-stage')?.classList.remove('hidden');
  $('btn-split').classList.remove('active');
  $('btn-toggle-roster')?.classList.remove('hidden');
  $('btn-toggle-inspector')?.classList.remove('hidden');
  $('topbar-divider-inspector')?.classList.remove('hidden');
  $('split-grid').innerHTML = '';
  clampPanelWidths();
}

function renderSplitWorkspace() {
  if (!state.splitActive) return;
  const grid = $('split-grid');
  const stage = $('split-stage');
  const effectiveLayout =
    state.splitPanes.length <= 1
      ? 'single'
      : state.splitPanes.length === 2 && state.splitLayout === 'grid'
        ? 'cols'
        : state.splitLayout;
  grid.className = `split-grid layout-${effectiveLayout}${state.splitZoomId != null ? ' has-zoom' : ''}`;
  grid.style.setProperty('--split-col', `${state.splitColRatio}%`);
  grid.style.setProperty('--split-row', `${state.splitRowRatio}%`);
  stage.style.setProperty('--split-col', `${state.splitColRatio}%`);
  stage.style.setProperty('--split-row', `${state.splitRowRatio}%`);

  const showV = state.splitZoomId == null && (effectiveLayout === 'cols' || effectiveLayout === 'grid');
  const showH = state.splitZoomId == null && (effectiveLayout === 'rows' || effectiveLayout === 'grid');
  $('split-resizer-v').classList.toggle('hidden', !showV);
  $('split-resizer-h').classList.toggle('hidden', !showH);

  for (const btn of document.querySelectorAll('[data-split-layout]')) {
    btn.classList.toggle('btn-primary', btn.dataset.splitLayout === state.splitLayout);
    btn.classList.toggle('btn-secondary', btn.dataset.splitLayout !== state.splitLayout);
  }

  const projects = state.runningProjects.length
    ? state.runningProjects
    : [{ name: state.swarm?.swarmName || 'current', url: state.currentUrl || window.location.origin }];

  // Reconcile existing pane DOM nodes to avoid reloading live iframes unnecessarily
  const existingMap = new Map();
  for (const el of grid.querySelectorAll('.split-pane')) {
    existingMap.set(Number(el.dataset.paneId), el);
  }

  const wantedIds = new Set(state.splitPanes.map((p) => p.id));
  for (const [id, el] of existingMap.entries()) {
    if (!wantedIds.has(id)) el.remove();
  }

  for (const pane of state.splitPanes) {
    let el = existingMap.get(pane.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'split-pane';
      el.dataset.paneId = String(pane.id);
      el.innerHTML = `
        <div class="split-pane-bar">
          <select class="select-sm split-pane-select" data-pane-select="${pane.id}"></select>
          <div class="split-pane-bar-actions">
            <a class="btn btn-ghost btn-xs split-pane-popout" target="_blank" style="text-decoration:none"></a>
            <button type="button" class="btn btn-ghost btn-xs" data-pane-zoom="${pane.id}"></button>
            <button type="button" class="btn btn-ghost btn-xs" data-pane-close="${pane.id}">✕</button>
          </div>
        </div>
        <iframe class="split-pane-frame" src="${escapeHtml(buildPaneIframeUrl(pane.url))}"></iframe>
      `;
      grid.appendChild(el);
    }

    el.classList.toggle('zoomed-hidden', state.splitZoomId != null && state.splitZoomId !== pane.id);
    const sel = el.querySelector('.split-pane-select');
    sel.innerHTML = projects
      .map((p) => `<option value="${escapeHtml(p.url)}">${escapeHtml(p.name)} · ${escapeHtml(p.url)}</option>`)
      .join('');
    if (!projects.some((p) => p.url === pane.url)) {
      sel.innerHTML += `<option value="${escapeHtml(pane.url)}">${escapeHtml(pane.url)}</option>`;
    }
    sel.value = pane.url;

    const popout = el.querySelector('.split-pane-popout');
    popout.href = pane.url;
    popout.textContent = t('splitPopout');

    const zoomBtn = el.querySelector(`[data-pane-zoom="${pane.id}"]`);
    zoomBtn.textContent = state.splitZoomId === pane.id ? t('splitUnzoom') : t('splitZoom');
  }
}

// ---- Topbar & Main Panels ----

function renderTopbar() {
  if (!state.swarm) return;
  const switcher = $('project-switcher');
  const currentOrigin = state.currentUrl || window.location.origin;
  const projects = state.runningProjects.length
    ? state.runningProjects
    : [{ name: state.swarm.swarmName, projectRoot: state.swarm.projectRoot, url: currentOrigin }];
  switcher.innerHTML = '';
  const curEntry =
    projects.find((p) => p.url === currentOrigin) ||
    projects.find((p) => p.projectRoot === state.swarm.projectRoot);
  for (const p of projects) {
    const opt = document.createElement('option');
    opt.value = p.url;
    opt.textContent = p === curEntry ? `${p.name} ${t('currentTag')}` : `${p.name} · ${p.url}`;
    switcher.appendChild(opt);
  }
  if (curEntry) switcher.value = curEntry.url;
  switcher.title = `${state.swarm.projectRoot} — ${t('switchProjectTitle')}`;

  const used = state.swarm.autoDispatchesUsed;
  const max = state.swarm.maxAutoDispatches;
  const budgetEl = $('budget-pill');
  budgetEl.textContent = IS_PANE_MODE ? `${used}/${max}` : t('autoTurns', { used, max });
  budgetEl.className = `metric-btn ${used >= max ? 'warn' : ''}`.trim();

  const homeBtn = $('btn-home');
  if (homeBtn) {
    if (state.launcherUrl && !IS_PANE_MODE) {
      homeBtn.href = state.launcherUrl;
      homeBtn.classList.remove('hidden');
    } else {
      homeBtn.classList.add('hidden');
    }
  }

  const pauseLabel = $('pause-label');
  const pauseIcon = $('pause-icon');
  if (pauseLabel) pauseLabel.textContent = state.swarm.paused ? t('resume') : t('pause');
  if (pauseIcon) {
    pauseIcon.innerHTML = state.swarm.paused
      ? '<polygon points="6 4 20 12 6 20 6 4"></polygon>'
      : '<rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect>';
  }
  $('btn-pause').classList.toggle('active', Boolean(state.swarm.paused));

  const leaderSel = $('leader-select');
  const alive = state.members.filter((m) => m.status !== 'killed');
  leaderSel.innerHTML = `<option value="">${escapeHtml(t('peerModeOption'))}</option>`;
  for (const m of alive) {
    const opt = document.createElement('option');
    opt.value = m.name;
    opt.textContent = `@${m.name} (${engineLabel(m.engine)})`;
    leaderSel.appendChild(opt);
  }
  leaderSel.value = state.swarm.leaderMemberId || '';

  const routeHint = $('composer-route-hint');
  if (routeHint) renderComposerRouteHint();
  renderScopePill();
  renderChannelHeader();
  renderFloorQueueBar();
  renderBoardTopStrip();

  const banner = $('pause-banner');
  if (state.swarm.paused) {
    banner.classList.remove('hidden');
    $('pause-banner-text').textContent =
      state.swarm.pauseReason === 'budget'
        ? t('pauseBudgetMsg', { used, max })
        : t('pauseManualMsg');
  } else {
    banner.classList.add('hidden');
  }

  $('git-badge').textContent = state.git.isGitRepo
    ? `git: ${state.git.currentBranch || 'HEAD'}`
    : t('noGitRepo');
}

function renderApprovals() {
  const box = $('approval-inbox');
  for (const inp of box.querySelectorAll('[data-approval-q]')) {
    state.approvalDrafts[inp.dataset.approvalQ] = inp.value;
  }

  const pending = state.pendingApprovals.filter((a) => a.status === 'pending');
  if (pending.length === 0) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = '';
  for (const a of pending) {
    const card = document.createElement('div');
    card.className = 'approval-card';
    const isInput = a.kind === 'user_input';
    const questions = Array.isArray(a.detail?.questions) ? a.detail.questions : [];
    const questionsHtml = isInput
      ? (questions.length > 0
          ? questions
          : [{ id: 'q1', question: a.title || 'Agent question', options: [] }]
        )
          .map((q, idx) => {
            const qid = q.id || `q${idx + 1}`;
            const key = `${a.id}:${qid}`;
            const draft = state.approvalDrafts[key] || '';
            const optsHint = Array.isArray(q.options) && q.options.length
              ? ` (${q.options.map((o) => o.label || o).join(' / ')})`
              : '';
            return `
              <div style="margin-top:4px">
                <div class="tiny muted">${escapeHtml(q.question || qid)}${escapeHtml(optsHint)}</div>
                <input data-approval-q="${escapeHtml(key)}" data-aid="${a.id}" data-qid="${escapeHtml(qid)}" value="${escapeHtml(draft)}" placeholder="${escapeHtml(t('replyPlaceholder'))}" style="width:100%;margin-top:2px" />
              </div>
            `;
          })
          .join('')
      : '';

    card.innerHTML = `
      <div class="approval-info">
        <div>
          <span class="pill pill-xs pill-${escapeHtml(a.engine)}">@${escapeHtml(a.memberName)}</span>
          <strong>${escapeHtml(a.title)}</strong>
          <span class="muted tiny">(${escapeHtml(a.kind)})</span>
        </div>
        ${
          a.detail?.command
            ? `<div class="muted tiny" style="font-family:var(--mono)">${escapeHtml(
                Array.isArray(a.detail.command) ? a.detail.command.join(' ') : a.detail.command
              )}</div>`
            : ''
        }
        ${questionsHtml}
      </div>
      <div class="approval-actions">
        ${
          isInput
            ? `<button class="btn btn-primary btn-xs" data-resolve="${a.id}" data-decision="accept">${escapeHtml(t('sendReply'))}</button>`
            : Array.isArray(a.options) && a.options.length > 0 && a.engine === 'agy'
              ? a.options
                  .map((o, idx) => {
                    const isReject = /reject|deny|cancel/i.test(o.kind || o.id || o.label || '');
                    const cls = isReject ? 'btn-danger' : idx === 0 ? 'btn-primary' : 'btn-secondary';
                    const dec = isReject
                      ? 'decline'
                      : /always/i.test(o.kind || o.id || '')
                        ? 'acceptForSession'
                        : 'accept';
                    return `<button class="btn ${cls} btn-xs" data-resolve="${a.id}" data-decision="${dec}" data-option-id="${escapeHtml(o.id)}">${escapeHtml(o.label || o.id)}</button>`;
                  })
                  .join('')
              : `<button class="btn btn-primary btn-xs" data-resolve="${a.id}" data-decision="accept">${escapeHtml(t('approve'))}</button>
                 <button class="btn btn-secondary btn-xs" data-resolve="${a.id}" data-decision="acceptForSession">${escapeHtml(t('approveSession'))}</button>
                 <button class="btn btn-danger btn-xs" data-resolve="${a.id}" data-decision="decline">${escapeHtml(t('decline'))}</button>`
        }
      </div>
    `;
    box.appendChild(card);
  }
}

const ICONS = {
  gear: '<svg class="icon icon-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>',
  x: '<svg class="icon icon-sm" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>',
  pause: '<svg class="icon icon-sm" viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>',
  play: '<svg class="icon icon-sm" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>',
  stop: '<svg class="icon icon-sm" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>',
  diff: '<svg class="icon icon-sm" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="13"></line><line x1="8" y1="9" x2="16" y2="9"></line><line x1="8" y1="18" x2="16" y2="18"></line></svg>',
  dm: '<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>',
  globe: '<svg class="icon icon-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"></circle><line x1="3" y1="12" x2="21" y2="12"></line><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"></path></svg>',
  lock: '<svg class="icon icon-sm" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>',
  eyeOff: '<svg class="icon icon-sm" viewBox="0 0 24 24"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"></path><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>',
};

function canClientViewerSeePost(viewerName, post) {
  if (!post) return false;
  if (!viewerName) return true;
  if (String(post.author || '').toLowerCase() === viewerName) return true;
  const vis = post.visibility || 'public';
  const targets = Array.isArray(post.visibilityTargets) ? post.visibilityTargets : [];
  if (vis === 'only') return targets.includes(viewerName);
  if (vis === 'except') return !targets.includes(viewerName);
  return true;
}

function pruneComposerScope() {
  const alive = new Set(state.members.filter((m) => m.status !== 'killed').map((m) => m.name));
  state.composerScope.targets = (state.composerScope.targets || []).filter((n) => alive.has(n));
  if (
    state.boardViewerFilter.startsWith('member:') &&
    !alive.has(state.boardViewerFilter.slice(7))
  ) {
    state.boardViewerFilter = 'all';
  }
}

function renderScopePill({ rerenderPopover = true } = {}) {
  pruneComposerScope();
  const wrap = document.querySelector('.scope-pill-wrap');
  const btn = $('btn-scope');
  const iconEl = $('scope-pill-icon');
  const labelEl = $('scope-pill-label');
  const resetBtn = $('btn-scope-reset');
  if (!btn || !iconEl || !labelEl || !resetBtn) return;

  if (state.activeChannel.kind !== 'hall') {
    wrap?.classList.add('hidden');
    state.scopePopoverOpen = false;
    $('scope-popover')?.classList.add('hidden');
    return;
  }
  wrap?.classList.remove('hidden');

  const { mode, targets, blind } = state.composerScope;
  btn.className = `scope-pill mode-${mode}${blind ? ' mode-blind' : ''}`;
  const blindSuffix = blind ? t('scopeBlindSuffix') : '';
  if (mode === 'only') {
    iconEl.innerHTML = ICONS.lock;
    labelEl.textContent =
      (targets.length === 1
        ? t('scopeOnlyOne', { name: targets[0] })
        : targets.length > 1
          ? t('scopeOnlyMany', { n: targets.length })
          : t('scopeOnly')) + blindSuffix;
    resetBtn.classList.remove('hidden');
  } else if (mode === 'except') {
    iconEl.innerHTML = ICONS.eyeOff;
    labelEl.textContent =
      (targets.length === 1
        ? t('scopeExceptOne', { name: targets[0] })
        : targets.length > 1
          ? t('scopeExceptMany', { n: targets.length })
          : t('scopeExcept')) + blindSuffix;
    resetBtn.classList.remove('hidden');
  } else {
    iconEl.innerHTML = blind ? ICONS.eyeOff : ICONS.globe;
    labelEl.textContent = t('scopePublic') + blindSuffix;
    resetBtn.classList.toggle('hidden', !blind);
  }
  if (rerenderPopover && state.scopePopoverOpen) renderScopePopover();
}

function renderScopePopover() {
  const pop = $('scope-popover');
  if (!pop) return;
  if (!state.scopePopoverOpen) {
    pop.classList.add('hidden');
    return;
  }
  pruneComposerScope();
  const alive = state.members.filter((m) => m.status !== 'killed');
  const readyCount = alive.filter((m) => m.status !== 'paused').length;
  const { mode, targets, sticky, blind } = state.composerScope;
  const targetSet = new Set(targets);

  const memberRows =
    mode === 'public'
      ? ''
      : alive.length === 0
        ? `<div class="muted tiny" style="padding:4px 2px">${escapeHtml(t('scopeNoMembers'))}</div>`
        : `<div class="scope-members-list">${alive
            .map(
              (m) => `
              <label class="scope-member-row">
                <span class="scope-member-left">
                  <input type="checkbox" data-scope-member="${escapeHtml(m.name)}" ${targetSet.has(m.name) ? 'checked' : ''} />
                  <span class="scope-member-name">@${escapeHtml(m.name)}</span>
                </span>
                <span class="pill pill-xs pill-${escapeHtml(m.engine)}">${escapeHtml(engineLabel(m.engine))}</span>
              </label>`
            )
            .join('')}</div>`;

  const stickyHtml =
    mode !== 'public' && alive.length > 0
      ? `<label class="scope-sticky-label">
           <input type="checkbox" id="chk-scope-sticky" ${sticky ? 'checked' : ''} />
           <span>${escapeHtml(t('scopeStickyLabel'))}</span>
         </label>`
      : '';

  const blindHtml =
    readyCount >= 2
      ? `<label class="scope-sticky-label">
           <input type="checkbox" id="chk-scope-blind" ${blind ? 'checked' : ''} />
           <span>${escapeHtml(t('scopeBlindLabel'))}</span>
         </label>`
      : '';

  const footerRows =
    stickyHtml || blindHtml
      ? `<div class="scope-footer-row" style="flex-direction:column;align-items:flex-start;gap:6px">
           ${blindHtml}
           ${stickyHtml}
         </div>`
      : '';

  pop.classList.remove('hidden');
  pop.innerHTML = `
    <div class="scope-seg">
      <button type="button" class="scope-seg-btn${mode === 'public' ? ' active' : ''}" data-scope-mode="public">${escapeHtml(t('scopePublic'))}</button>
      <button type="button" class="scope-seg-btn${mode === 'only' ? ' active' : ''}" data-scope-mode="only">${escapeHtml(t('scopeOnly'))}</button>
      <button type="button" class="scope-seg-btn${mode === 'except' ? ' active' : ''}" data-scope-mode="except">${escapeHtml(t('scopeExcept'))}</button>
    </div>
    ${memberRows}
    ${footerRows}
  `;
}

function renderBoardTopStrip() {
  const strip = $('board-top-strip');
  const viewerWrap = $('board-viewer-wrap');
  const viewerSel = $('board-viewer-select');
  const viewerNote = $('board-viewer-note');
  const warnPill = $('inherit-warn-pill');
  if (!strip || !viewerWrap || !viewerSel || !warnPill) return;

  pruneComposerScope();
  const alive = state.members.filter((m) => m.status !== 'killed');
  const inHall = state.activeChannel.kind === 'hall';
  const hasScopedPosts =
    inHall &&
    state.posts.some(
      (p) => !isSystemNotificationPost(p) && p.taskId == null && !getPureDmMember(p) && p.visibility && p.visibility !== 'public'
    );
  const showViewerBar = inHall && (hasScopedPosts || state.boardViewerFilter !== 'all');

  if (showViewerBar) {
    viewerWrap.classList.remove('hidden');
    const opts = [
      `<option value="all">${escapeHtml(t('viewFilterAll'))}</option>`,
      `<option value="public">${escapeHtml(t('viewFilterPublic'))}</option>`,
      ...alive.map(
        (m) =>
          `<option value="member:${escapeHtml(m.name)}">${escapeHtml(t('viewFilterMember', { name: m.name }))}</option>`
      ),
    ];
    viewerSel.innerHTML = opts.join('');
    viewerSel.value = state.boardViewerFilter;
    if (viewerNote) {
      if (state.boardViewerFilter.startsWith('member:')) {
        const memberName = state.boardViewerFilter.slice(7);
        const hiddenCount = state.posts.filter((p) => !canClientViewerSeePost(memberName, p)).length;
        viewerNote.textContent = hiddenCount > 0 ? t('viewHiddenCount', { n: hiddenCount, name: memberName }) : '';
      } else {
        viewerNote.textContent = '';
      }
    }
  } else {
    viewerWrap.classList.add('hidden');
  }

  const inheritWriters = alive.filter((m) => m.workspaceMode === 'inherit' && !m.readonly);
  if (inheritWriters.length >= 2) {
    warnPill.classList.remove('hidden');
    warnPill.textContent = t('inheritWarnTip', { n: inheritWriters.length });
  } else {
    warnPill.classList.add('hidden');
  }

  strip.classList.toggle('hidden', !showViewerBar && inheritWriters.length < 2);
}

function shortPolicyLabel(engine, policyId) {
  if (!policyId || policyId === 'native') return '';
  const list = state.nativePolicies?.[engine] || [];
  const found = list.find((p) => p.id === policyId);
  if (!found) return policyId;
  const raw = state.lang === 'zh' ? found.labelZh : found.label;
  return raw.split(/[（(—]/)[0].trim();
}

const MEMBER_COLORS = ['emerald', 'indigo', 'amber', 'rose', 'violet', 'cyan', 'teal', 'orange'];

function getMemberVisual(nameOrMember) {
  const member =
    typeof nameOrMember === 'string'
      ? state.members.find((x) => x.name === nameOrMember)
      : nameOrMember;
  const name = typeof nameOrMember === 'string' ? nameOrMember : member?.name || '';
  const idx = state.members.findIndex((x) => x.name === name);
  let color = member?.avatarColor && MEMBER_COLORS.includes(member.avatarColor) ? member.avatarColor : null;
  if (!color) {
    if (idx >= 0) {
      color = MEMBER_COLORS[idx % MEMBER_COLORS.length];
    } else {
      let h = 0;
      for (const ch of String(name || 'm')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      color = MEMBER_COLORS[h % MEMBER_COLORS.length];
    }
  }
  const label = name || '?';
  const cjk = label.match(/[\u4e00-\u9fff]/g);
  let monogram;
  if (cjk && cjk.length >= 1) {
    monogram = cjk.slice(0, 2).join('');
  } else {
    const parts = label.replace(/^@+/, '').split(/[-_\s]+/).filter(Boolean);
    monogram =
      parts.length >= 2
        ? `${parts[0][0]}${parts[1][0]}`.toUpperCase()
        : label.replace(/^@+/, '').slice(0, 2).toUpperCase();
  }
  return {
    color,
    colorClass: `mc-${color}`,
    label,
    monogram: monogram || 'AI',
    role: member?.role || '',
  };
}

function renderColorSwatches(containerId, selectedColor = '') {
  const box = $(containerId);
  if (!box) return;
  const targetId = box.dataset.colorTarget;
  const input = targetId ? $(targetId) : null;
  const current = selectedColor || input?.value || '';
  if (input) input.value = current;
  box.innerHTML = MEMBER_COLORS.map(
    (c) =>
      `<button type="button" class="color-swatch mc-${c}${current === c ? ' active' : ''}" data-pick-color="${c}" data-color-target="${escapeHtml(targetId || '')}" title="${c}" aria-label="${c}"></button>`
  ).join('');
}

function extractDraftMentions(text) {
  const known = state.members
    .filter((m) => m.status !== 'killed')
    .map((m) => m.name.toLowerCase());
  const candidates = ['all', ...known]
    .filter((n, idx, arr) => n && arr.indexOf(n) === idx)
    .sort((a, b) => b.length - a.length);
  const lower = String(text || '').toLowerCase();
  const out = [];
  const seen = new Set();
  for (let i = 0; i < lower.length; i += 1) {
    if (lower[i] !== '@') continue;
    if (i > 0 && /[\w.%+-]/.test(lower[i - 1])) continue;
    const after = lower.slice(i + 1);
    for (const name of candidates) {
      if (!after.startsWith(name)) continue;
      const nextChar = after[name.length] || '';
      if (/[a-z0-9_-]$/.test(name) && nextChar && /[a-z0-9_-]/i.test(nextChar)) continue;
      if (!seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
      i += name.length;
      break;
    }
  }
  return out;
}

function renderComposerRouteHint() {
  const routeHint = $('composer-route-hint');
  const input = $('composer-input');
  if (!routeHint || !state.swarm) return;

  if (state.activeChannel.kind === 'dm' && state.activeChannel.target) {
    const target = state.activeChannel.target;
    if (input) input.placeholder = t('channelDmPlaceholder', { name: target });
    routeHint.textContent = t('channelDmRouteHint', { name: target });
    return;
  }
  if (state.activeChannel.kind === 'quest' && state.activeChannel.target != null) {
    const id = state.activeChannel.target;
    const tsk = state.tasks.find((x) => x.id === id);
    const participants = getQuestParticipants(tsk);
    const membersText = participants.length
      ? participants.map((m) => `@${m}`).join(' → ')
      : t('channelQuestNoMembers');
    if (input) input.placeholder = t('channelQuestPlaceholder', { id });
    routeHint.textContent = t('channelQuestRouteHint', { id, members: membersText });
    return;
  }
  if (input) input.placeholder = t('composerPlaceholder');

  const { mode, targets, blind } = state.composerScope;
  if (blind) {
    routeHint.textContent = t('routeBlindHint');
    return;
  }
  const draft = $('composer-input')?.value || '';
  const draftMentions = extractDraftMentions(draft);
  const leaderId = state.swarm.leaderMemberId || null;

  if (mode === 'only') {
    const list = targets.length ? targets.map((n) => `@${n}`).join(', ') : t('scopeOnly');
    routeHint.textContent = t('routePrivateWake', { targets: list });
    return;
  }

  if (mode === 'except') {
    const hiddenSet = new Set(targets);
    const visMentions = draftMentions.filter((n) => n === 'all' || !hiddenSet.has(n));
    if (visMentions.includes('all')) {
      routeHint.textContent = t('routeHiddenMentions', {
        n: targets.length,
        targets: state.lang === 'zh' ? '其余在岗成员' : 'other ready members',
      });
    } else if (visMentions.length) {
      routeHint.textContent = t('routeHiddenMentions', {
        n: targets.length,
        targets: visMentions.map((n) => `@${n}`).join(', '),
      });
    } else if (leaderId && !hiddenSet.has(leaderId)) {
      routeHint.textContent = t('routeHiddenLeader', { n: targets.length, leader: leaderId });
    } else {
      routeHint.textContent = t('routeHiddenPeer', { n: targets.length });
    }
    return;
  }

  // Public mode
  if (draftMentions.includes('all')) {
    routeHint.textContent = t('routePublicAll');
  } else if (draftMentions.length) {
    routeHint.textContent = t('routePublicMentions', {
      targets: draftMentions.map((n) => `@${n}`).join(', '),
    });
  } else if (leaderId) {
    routeHint.textContent = t('routePublicLeader', { leader: leaderId });
  } else {
    routeHint.textContent = t('routePublicPeer');
  }
}

function clearPendingDanger() {
  if (state.pendingDangerTimer) clearTimeout(state.pendingDangerTimer);
  state.pendingDangerTimer = null;
  if (state.pendingDangerKey !== null) {
    state.pendingDangerKey = null;
    renderRoster();
  }
}

function formatEffortLabel(effort, engine = null, model = '') {
  let key = String(effort || '').trim().toLowerCase();
  // For AGY models with effort baked into the model ID (e.g. gemini-4-neon-high), extract suffix when native
  if ((!key || key === 'native') && engine === 'agy' && model) {
    const m = /-(none|low|medium|high|xhigh|max)$/i.exec(model);
    if (m) key = m[1].toLowerCase();
  }
  if (!key) return '';
  const list = state.nativeEfforts?.[engine] || [];
  const hit = list.find((e) => e.id === key);
  if (hit) return hit.short || hit.label;
  const fallback = {
    native: 'Default',
    none: 'None',
    low: 'Low',
    medium: 'Medium',
    med: 'Medium',
    high: 'High',
    xhigh: 'XHigh',
    max: 'Max',
    ultra: 'Ultra',
    persistent: 'Persistent',
  };
  return fallback[key] || effort;
}

function renderContextRingHtml({ pct, used, size, compacts, isDanger, isWarn }) {
  const r = 6.2;
  const circ = 2 * Math.PI * r;
  const clamped = pct != null && size > 0 ? Math.max(0, Math.min(100, pct)) : 0;
  const dashOffset = circ * (1 - clamped / 100);
  const stateClass = isDanger ? ' danger' : isWarn ? ' warn' : '';
  return `
    <span
      class="ctx-ring-wrap${stateClass}"
      tabindex="0"
      data-ctx-pct="${pct != null && size > 0 ? clamped : ''}"
      data-ctx-used="${Number(used || 0)}"
      data-ctx-size="${Number(size || 0)}"
      data-ctx-compacts="${Number(compacts || 0)}"
      aria-label="${escapeHtml(t('ctxTipTitle'))}"
    >
      <svg class="ctx-ring-svg" viewBox="0 0 18 18" width="14" height="14" aria-hidden="true">
        <circle class="ctx-ring-track" cx="9" cy="9" r="${r}" />
        <circle
          class="ctx-ring-fill"
          cx="9"
          cy="9"
          r="${r}"
          stroke-dasharray="${circ.toFixed(2)}"
          stroke-dashoffset="${dashOffset.toFixed(2)}"
        />
      </svg>
    </span>
  `;
}

function showContextRingTooltip(anchorEl) {
  const tip = $('ctx-ring-tooltip');
  if (!tip || !anchorEl) return;
  const rawPct = anchorEl.dataset.ctxPct;
  const used = Number(anchorEl.dataset.ctxUsed || 0);
  const size = Number(anchorEl.dataset.ctxSize || 0);
  const compacts = Number(anchorEl.dataset.ctxCompacts || 0);

  const lines = [`<div class="ctx-tip-title">${escapeHtml(t('ctxTipTitle'))}</div>`];
  if (size > 0 && rawPct !== '') {
    const pct = Math.max(0, Math.min(100, Number(rawPct)));
    lines.push(`<div class="ctx-tip-main">${escapeHtml(t('ctxTipUsed', { pct, rem: Math.max(0, 100 - pct) }))}</div>`);
    lines.push(`<div class="ctx-tip-sub">${escapeHtml(t('ctxTipTokens', { used: fmtTokens(used), size: fmtTokens(size) }))}</div>`);
  } else {
    lines.push(`<div class="ctx-tip-main">${escapeHtml(t('ctxTipPending'))}</div>`);
  }
  if (compacts > 0) {
    lines.push(`<div class="ctx-tip-sub">${escapeHtml(t('ctxTipCompacts', { n: compacts }))}</div>`);
  }
  tip.innerHTML = lines.join('');
  tip.classList.remove('hidden');

  const rect = anchorEl.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();
  const margin = 8;
  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  left = Math.max(margin, Math.min(window.innerWidth - tipRect.width - margin, left));
  let top = rect.top - tipRect.height - 8;
  if (top < margin) top = rect.bottom + 8;
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function hideContextRingTooltip() {
  $('ctx-ring-tooltip')?.classList.add('hidden');
}

function getPureDmMember(post) {
  if (!post || isSystemNotificationPost(post)) return null;
  if (post.taskId != null) return null;
  if (post.meta?.blind) return null;
  if ((post.visibility || 'public') !== 'only') return null;
  const targets = Array.isArray(post.visibilityTargets) ? post.visibilityTargets : [];
  if (targets.length !== 1) return null;
  return targets[0] || null;
}

function getQuestParticipants(task) {
  if (!task) return [];
  const alive = new Set(state.members.filter((m) => m.status !== 'killed').map((m) => m.name));
  const raw = [
    ...(Array.isArray(task.assignees) ? task.assignees : task.owner ? [task.owner] : []),
    ...(Array.isArray(task.reviewers) ? task.reviewers : []),
    task.createdBy,
  ];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const n = String(item || '').trim().toLowerCase();
    if (!n || n === 'human' || n === 'system' || !alive.has(n) || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

function validateActiveChannel() {
  if (state.activeChannel.kind === 'dm') {
    const alive = state.members.some(
      (m) => m.status !== 'killed' && m.name === state.activeChannel.target
    );
    if (!alive) state.activeChannel = { kind: 'hall', target: null };
  } else if (state.activeChannel.kind === 'quest') {
    const exists = state.tasks.some((x) => x.id === state.activeChannel.target);
    if (!exists) state.activeChannel = { kind: 'hall', target: null };
  }
}

function setActiveChannel(kind, target = null) {
  if (kind === 'dm' && target) {
    state.activeChannel = { kind: 'dm', target };
    delete state.unreadDms[target];
  } else if (kind === 'quest' && target != null) {
    const id = Number(target);
    state.activeChannel = { kind: 'quest', target: id };
    delete state.unreadQuests[id];
  } else {
    state.activeChannel = { kind: 'hall', target: null };
  }
  state.scopePopoverOpen = false;
  renderScopePopover();
  renderRoster();
  renderTasks();
  renderBoard({ scrollToBottom: true });
  if (kind !== 'hall') $('composer-input')?.focus();
}

function renderChannelHeader() {
  const hdr = $('channel-header');
  if (!hdr) return;
  validateActiveChannel();
  if (state.activeChannel.kind === 'hall') {
    hdr.classList.add('hidden');
    hdr.innerHTML = '';
    return;
  }

  hdr.classList.remove('hidden');
  if (state.activeChannel.kind === 'dm') {
    const name = state.activeChannel.target;
    const m = state.members.find((x) => x.name === name);
    const vis = getMemberVisual(m || name);
    hdr.innerHTML = `
      <div class="channel-header-left ${vis.colorClass}">
        <button type="button" id="btn-channel-back" class="channel-back-btn">${escapeHtml(t('channelBackHall'))}</button>
        <span class="avatar-dot roster-avatar member-colored">${escapeHtml(vis.monogram)}</span>
        <span class="channel-header-title">@${escapeHtml(name)}</span>
        ${m ? `<span class="pill pill-xs pill-${escapeHtml(m.engine)}">${escapeHtml(engineLabel(m.engine))}</span>` : ''}
        <span class="pill pill-xs pill-vis-only">${escapeHtml(t('channelDmBadge'))}</span>
        ${m?.role ? `<span class="channel-header-sub">${escapeHtml(m.role)}</span>` : ''}
      </div>
      <div class="channel-header-right">
        ${m?.status === 'active' ? `<span class="member-status-chip active">${escapeHtml(t('statusActive'))}</span>` : ''}
      </div>
    `;
    return;
  }

  if (state.activeChannel.kind === 'quest') {
    const id = state.activeChannel.target;
    const tsk = state.tasks.find((x) => x.id === id);
    if (!tsk) {
      hdr.classList.add('hidden');
      return;
    }
    const stMeta = questStatusMeta(tsk.status);
    const participants = getQuestParticipants(tsk);
    const membersSummary = participants.length
      ? participants.map((m) => `@${m}`).join(' · ')
      : t('channelQuestNoMembers');
    hdr.innerHTML = `
      <div class="channel-header-left">
        <button type="button" id="btn-channel-back" class="channel-back-btn">${escapeHtml(t('channelBackHall'))}</button>
        <span class="pill pill-xs ${stMeta.cls}">${escapeHtml(stMeta.label)}</span>
        <span class="channel-header-title">#${tsk.id} ${escapeHtml(tsk.title)}</span>
        <span class="channel-header-sub">${escapeHtml(membersSummary)}</span>
      </div>
      <div class="channel-header-right">
        ${
          tsk.status === 'in_review'
            ? `<button type="button" class="btn btn-primary btn-xs" data-channel-approve="${tsk.id}">${escapeHtml(t('questApprove'))}</button>
               <button type="button" class="btn btn-secondary btn-xs" data-channel-reject="${tsk.id}">${escapeHtml(t('questReject'))}</button>`
            : ''
        }
      </div>
    `;
  }
}

function renderFloorQueueBar() {
  const bar = $('floor-queue-bar');
  if (!bar) return;
  const fq = state.swarm?.floorQueue;
  if (!fq || !fq.current) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  const rest = Array.isArray(fq.remaining) ? fq.remaining : [];
  const text = rest.length
    ? t('floorSpeakingQueue', {
        current: fq.current,
        queue: rest.map((m) => `@${m}`).join(' → '),
      })
    : t('floorSpeakingLast', { current: fq.current });
  bar.classList.remove('hidden');
  bar.innerHTML = `<span class="floor-queue-dot"></span><span class="floor-queue-text">${escapeHtml(text)}</span>`;
}

function renderRoster() {
  validateActiveChannel();
  const activeCount = state.members.filter((m) => m.status !== 'killed').length;
  $('roster-count').textContent = `${activeCount}/${state.swarm?.maxMembers ?? 8}`;
  $('preset-bar').classList.toggle('hidden', activeCount > 0);
  const leaderId = state.swarm?.leaderMemberId || null;
  const floorRemaining = new Set(state.swarm?.floorQueue?.remaining || []);

  const list = $('roster-list');
  list.innerHTML = '';

  for (const m of state.members) {
    const liveActivity = state.activities[m.name] || m.currentActivity;
    const liveCtx = state.contextUsages[m.name];
    const ctxUsed = liveCtx?.used ?? m.contextUsed ?? 0;
    const ctxSize = liveCtx?.size ?? m.contextSize ?? 0;
    const ctxPct = liveCtx?.pct ?? (ctxSize > 0 ? Math.min(100, Math.round((ctxUsed / ctxSize) * 100)) : null);
    const compactCount = Math.max(Number(liveCtx?.compactCount || 0), Number(m.compactCount || 0));
    const ctxPolicy = state.swarm?.contextOverflowPolicy || 'warn';
    const warnPct = state.swarm?.contextWarnPct ?? state.contextThresholds?.warnPct ?? 75;
    const repeatCompacts =
      state.swarm?.contextRepeatCompactCount ?? state.contextThresholds?.repeatCompactCount ?? 2;
    const repeatPct =
      state.swarm?.contextRepeatCompactPct ?? state.contextThresholds?.repeatCompactPct ?? 60;
    const isRepeatAlert = compactCount >= repeatCompacts && ctxPct != null && ctxPct >= repeatPct;
    const isHighAlert = ctxPct != null && ctxPct >= warnPct;
    const showCtxAlert = m.status !== 'killed' && ctxPolicy !== 'off' && (isRepeatAlert || isHighAlert);
    const historyList = Array.isArray(m.sessionHistory) ? m.sessionHistory : [];

    const isLeader = leaderId === m.name;
    const vis = getMemberVisual(m);
    const policyTag = shortPolicyLabel(m.engine, m.nativePolicy);
    const killKey = `kill:${m.name}`;
    const abortKey = `abort:${m.name}`;
    const isKillConfirm = state.pendingDangerKey === killKey;
    const isAbortConfirm = state.pendingDangerKey === abortKey;
    const isFloorQueued = m.status === 'waiting' && floorRemaining.has(m.name);
    const dmUnread = Number(state.unreadDms[m.name] || 0);
    const isDmActive = state.activeChannel.kind === 'dm' && state.activeChannel.target === m.name;
    const statusChip =
      m.status === 'active'
        ? `<span class="member-status-chip active">${escapeHtml(t('statusActive'))}</span>`
        : m.status === 'paused'
          ? `<span class="member-status-chip paused">${escapeHtml(t('statusPaused'))}</span>`
          : isFloorQueued
            ? `<span class="member-status-chip queued">${escapeHtml(t('statusFloorQueued'))}</span>`
            : '';
    const statusTitle =
      m.status === 'active'
        ? t('statusActive')
        : m.status === 'paused'
          ? t('statusPaused')
          : t('statusWaiting');
    const effortTag = formatEffortLabel(m.effort, m.engine, m.model);
    const effortKey = String(m.effort || '').trim().toLowerCase();
    const effortClass =
      effortKey === 'persistent' || effortKey === 'ultra' ? 'effort-accent' : '';
    const metaParts = [{ text: m.model, cls: '' }];
    if (effortTag) {
      metaParts.push({ text: effortTag, cls: effortClass });
    }
    if (m.workspaceMode === 'worktree') {
      metaParts.push({ text: 'worktree', cls: '' });
    }
    if (m.readonly) {
      metaParts.push({ text: state.lang === 'zh' ? '只读' : 'ro', cls: '' });
    }
    if (policyTag) {
      metaParts.push({ text: policyTag, cls: '' });
    }
    const ringDanger = isRepeatAlert || (ctxPct != null && ctxPct >= warnPct);
    const ringWarn = !ringDanger && ctxPct != null && ctxPct >= Math.max(50, warnPct - 15);
    const ctxRingHtml = renderContextRingHtml({
      pct: ctxPct,
      used: ctxUsed,
      size: ctxSize,
      compacts: compactCount,
      isDanger: ringDanger,
      isWarn: ringWarn,
    });
    const ctxAlertText = isRepeatAlert
      ? t('ctxAlertRepeat', { n: compactCount, pct: ctxPct })
      : t('ctxAlertHigh', { pct: ctxPct });
    const ctxAlertHtml = showCtxAlert
      ? `<div class="member-ctx-alert${isRepeatAlert || ctxPct >= 85 ? ' danger' : ''}">
           <span>${escapeHtml(ctxAlertText)}${ctxPolicy === 'allow-self-fork' ? escapeHtml(t('ctxAlertSelfForkHint')) : ''}</span>
           <div class="member-ctx-alert-actions">
             <button type="button" class="btn btn-secondary btn-xs" data-act="compact" data-name="${escapeHtml(m.name)}">${escapeHtml(t('btnCompactNow'))}</button>
             <button type="button" class="btn btn-primary btn-xs" data-act="rollover" data-name="${escapeHtml(m.name)}">${escapeHtml(t('btnFreshForkNow'))}</button>
           </div>
         </div>`
      : '';
    const card = document.createElement('div');
    card.className = `member-card status-${m.status} ${vis.colorClass}${isDmActive ? ' channel-active' : ''}`;
    card.innerHTML = `
      <div class="member-top">
        <div class="member-name-wrap" data-act="dm" data-name="${escapeHtml(m.name)}" title="${escapeHtml(t('actDm'))}">
          <span class="avatar-dot roster-avatar member-colored" title="${escapeHtml(statusTitle)}">${escapeHtml(vis.monogram)}</span>
          ${m.status === 'active' ? `<span class="status-dot active" title="${escapeHtml(statusTitle)}"></span>` : ''}
          <span class="member-name-text" title="${escapeHtml(m.name)}">${escapeHtml(m.name)}</span>
          ${isLeader ? `<span class="pill pill-xs pill-leader">${escapeHtml(t('leaderBadge'))}</span>` : ''}
          ${statusChip}
          ${dmUnread > 0 ? `<span class="channel-unread-dot">${dmUnread > 9 ? '9+' : dmUnread}</span>` : ''}
        </div>
        <span class="pill pill-xs pill-${escapeHtml(m.engine)}">${escapeHtml(engineLabel(m.engine))}</span>
      </div>
      <div class="member-meta">
        ${ctxRingHtml}
        ${metaParts
          .map((part) => `<span${part.cls ? ` class="${part.cls}"` : ''}>${escapeHtml(part.text)}</span>`)
          .join('<span>·</span>')}
        ${
          historyList.length > 0
            ? `<span>·</span><button type="button" class="meta-link-btn" data-act="history" data-name="${escapeHtml(m.name)}">${escapeHtml(t('ctxHistoryPill', { n: historyList.length }))}</button>`
            : ''
        }
      </div>
      ${ctxAlertHtml}
      <div class="member-role-line">${escapeHtml(m.role)}${m.forkedFrom ? ` · ${escapeHtml(t('forkedFrom', { src: m.forkedFrom }))}` : ''}</div>
      ${m.status === 'active' && liveActivity ? `<div class="member-activity">${escapeHtml(liveActivity)}</div>` : ''}
      ${m.pendingWake && m.status !== 'active' ? `<div class="muted tiny">${escapeHtml(t('queuedPrefix', { reason: m.wakeReason || 'pending' }))}</div>` : ''}
      ${
        m.lastError
          ? `<div class="member-error"><span>${escapeHtml(m.lastError)}</span><button type="button" class="member-error-close" data-act="clear-error" data-name="${escapeHtml(m.name)}" title="${escapeHtml(t('dismissErrorTitle'))}">×</button></div>`
          : ''
      }
      <div class="member-actions">
        ${m.status === 'active' ? `<button class="btn btn-primary btn-xs" data-act="steer" data-name="${escapeHtml(m.name)}">${escapeHtml(t('actSteer'))}</button>` : ''}
        ${
          m.status === 'active'
            ? `<button class="card-icon-btn danger-hover${isAbortConfirm ? ' confirming' : ''}" data-act="abort" data-name="${escapeHtml(m.name)}" title="${escapeHtml(t('actAbortTip'))}" aria-label="${escapeHtml(t('actAbortTip'))}">${isAbortConfirm ? escapeHtml(t('actConfirmAbort')) : ICONS.stop}</button>`
            : ''
        }
        ${
          m.workspaceMode === 'worktree'
            ? `<button class="card-icon-btn" data-act="diff" data-name="${escapeHtml(m.name)}" title="${escapeHtml(t('actDiff'))}" aria-label="${escapeHtml(t('actDiff'))}">${ICONS.diff}</button>`
            : ''
        }
        ${
          m.status !== 'killed'
            ? `<button class="card-icon-btn" data-act="dm" data-name="${escapeHtml(m.name)}" title="${escapeHtml(t('actDm'))}" aria-label="${escapeHtml(t('actDm'))}">${ICONS.dm}</button>`
            : ''
        }
        ${
          m.status !== 'killed'
            ? `<button class="card-icon-btn" data-act="edit" data-name="${escapeHtml(m.name)}" title="${escapeHtml(t('actEdit'))}" aria-label="${escapeHtml(t('actEdit'))}">${ICONS.gear}</button>`
            : ''
        }
        ${
          m.status === 'waiting'
            ? `<button class="card-icon-btn" data-act="pause" data-name="${escapeHtml(m.name)}" title="${escapeHtml(t('actPauseTip'))}" aria-label="${escapeHtml(t('actPauseTip'))}">${ICONS.pause}</button>`
            : ''
        }
        ${
          m.status === 'paused'
            ? `<button class="card-icon-btn" data-act="resume" data-name="${escapeHtml(m.name)}" title="${escapeHtml(t('actResumeTip'))}" aria-label="${escapeHtml(t('actResumeTip'))}">${ICONS.play}</button>`
            : ''
        }
        ${
          m.status !== 'killed'
            ? `<button class="card-icon-btn danger-hover${isKillConfirm ? ' confirming' : ''}" data-act="kill" data-name="${escapeHtml(m.name)}" title="${escapeHtml(t('actKill'))}" aria-label="${escapeHtml(t('actKill'))}">${isKillConfirm ? escapeHtml(t('actConfirmKill')) : ICONS.x}</button>`
            : ''
        }
      </div>
    `;
    list.appendChild(card);
  }

  renderTopbar();
  renderMemberSelects();
  renderQuestPickers();
  renderLiveActivityBar();
}

function renderMemberSelects() {
  const diffSel = $('diff-member-select');
  const prevDiff = state.selectedDiffMember || diffSel.value;
  diffSel.innerHTML = '';

  for (const m of state.members) {
    const opt2 = document.createElement('option');
    opt2.value = m.name;
    opt2.textContent = `@${m.name} (${m.workspaceMode})`;
    diffSel.appendChild(opt2);
  }

  if (state.members.length > 0) {
    const wtDefault = state.members.find((m) => m.workspaceMode === 'worktree')?.name || state.members[0].name;
    state.selectedDiffMember = state.members.some((m) => m.name === prevDiff) ? prevDiff : wtDefault;
    diffSel.value = state.selectedDiffMember;
  }
}

function renderLiveActivityBar() {
  const active = state.members.filter((m) => m.status === 'active');
  const bar = $('live-activity-bar');
  if (active.length === 0) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  bar.textContent = active
    .map((m) => `@${m.name}: ${state.activities[m.name] || m.currentActivity || 'working...'}`)
    .join('   |   ');
}

function fmtBytes(n) {
  const num = Number(n || 0);
  if (num < 1024) return `${num}B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)}KB`;
  return `${(num / (1024 * 1024)).toFixed(1)}MB`;
}

function renderAttachmentsHtml(attachments) {
  if (!Array.isArray(attachments) || attachments.length === 0) return '';
  const items = attachments
    .map((a) => {
      const url = escapeHtml(a.url || `/api/attachments/${encodeURIComponent(a.id || '')}`);
      const name = escapeHtml(a.name || 'file');
      if (a.kind === 'image') {
        return `<a class="post-att-img-link" href="${url}" target="_blank" title="${name}"><img class="post-att-img" src="${url}" alt="${name}" loading="lazy" /></a>`;
      }
      return `<a class="post-att-file" href="${url}" target="_blank" title="${name}"><span>${name}</span><span class="muted tiny">${escapeHtml(fmtBytes(a.size))}</span></a>`;
    })
    .join('');
  return `<div class="post-attachments">${items}</div>`;
}

function renderLiveStreams() {
  const container = $('board-streams');
  const feed = $('board-feed');
  if (!container || !feed) return;
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 110;
  const active = Object.values(state.liveStreams || {}).filter((s) => {
    if (!s || s.done || (!s.text && !s.thought && !s.tool)) return false;
    if (state.activeChannel.kind === 'dm') {
      return s.memberName === state.activeChannel.target;
    }
    if (state.activeChannel.kind === 'quest') {
      const tsk = state.tasks.find((x) => x.id === state.activeChannel.target);
      const participants = getQuestParticipants(tsk);
      return participants.length === 0 || participants.includes(s.memberName);
    }
    return true;
  });
  if (active.length === 0) {
    container.innerHTML = '';
    return;
  }
  container.innerHTML = '';
  const leaderId = state.swarm?.leaderMemberId || null;
  for (const s of active) {
    const vis = getMemberVisual(s.memberName);
    const row = document.createElement('div');
    row.className = `msg-row msg-ai ${vis.colorClass}`;
    const roleTag = leaderId === s.memberName ? t('leaderBadge') : engineLabel(s.engine);
    const toolHtml = s.tool ? `<div class="stream-tool-chip">${escapeHtml(s.tool)}</div>` : '';
    const thoughtHtml =
      !s.text && s.thought
        ? `<div class="stream-thought">${escapeHtml(s.thought.slice(-260))}</div>`
        : '';
    const bodyHtml = s.text
      ? `<div class="markdown-body">${renderMarkdown(s.text)}<span class="stream-cursor"></span></div>`
      : !s.thought
        ? `<div class="muted small">${escapeHtml(t('streamThinking'))}<span class="stream-cursor"></span></div>`
        : '';
    row.innerHTML = `
      <span class="msg-avatar">${escapeHtml(vis.monogram)}</span>
      <article class="post-card streaming engine-${escapeHtml(s.engine || 'agy')}">
        <div class="bubble-head">
          <span class="bubble-sender">${escapeHtml(vis.label)}</span>
          <span class="bubble-head-right">
            <span class="bubble-role-pill">${escapeHtml(roleTag)}</span>
            <span class="status-dot active"></span>
          </span>
        </div>
        ${toolHtml}
        ${thoughtHtml}
        ${bodyHtml}
      </article>
    `;
    container.appendChild(row);
  }
  if (nearBottom) {
    feed.scrollTop = feed.scrollHeight;
  }
}

function renderPendingAttachments() {
  const box = $('composer-attachments');
  if (!box) return;
  if (!state.pendingAttachments.length) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = state.pendingAttachments
    .map(
      (a, idx) => `
      <div class="att-chip">
        ${a.kind === 'image' ? `<img class="att-thumb" src="${escapeHtml(a.url)}" alt="" />` : ''}
        <span class="att-name" title="${escapeHtml(a.name)}">${escapeHtml(a.name)}</span>
        <span class="muted tiny">${escapeHtml(fmtBytes(a.size))}</span>
        <button type="button" class="att-remove" data-rm-att="${idx}" aria-label="Remove">✕</button>
      </div>`
    )
    .join('');
}

async function uploadFiles(fileList) {
  const files = [...(fileList || [])].filter(Boolean);
  if (!files.length) return;
  showToast(t('toastUploading'));
  const task = (async () => {
    for (const file of files) {
      try {
        const res = await fetch(`/api/attachments?name=${encodeURIComponent(file.name || 'attachment')}`, {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (data.attachment) {
          state.pendingAttachments.push(data.attachment);
          renderPendingAttachments();
        }
      } catch (err) {
        showToast(err.message);
      }
    }
  })();
  state.uploadPromises.push(task);
  try {
    await task;
  } finally {
    const idx = state.uploadPromises.indexOf(task);
    if (idx !== -1) state.uploadPromises.splice(idx, 1);
  }
}

function pickCrossEngineReviewerCandidate(authorName, authorEngine) {
  const alive = state.members.filter((m) => m.status !== 'killed' && m.status !== 'paused' && m.name !== authorName);
  const other = alive.filter((m) => m.engine !== authorEngine);
  return other.find((m) => m.readonly) || other[0] || alive.find((m) => m.readonly) || alive[0] || null;
}

function renderDeliveryCardHtml(post) {
  const d = post?.meta?.delivery;
  if (!d) return '';
  const files = Array.isArray(d.files) ? d.files : [];
  const reviewerCandidate = pickCrossEngineReviewerCandidate(d.memberName, d.engine);
  const mergeKey = `merge:${post.id}`;
  const isConfirmMerge = state.pendingMergeKey === mergeKey;

  let statusPill = '';
  if (d.merged) {
    statusPill = `<span class="pill pill-xs pill-ok">✓ ${escapeHtml(t('deliveryMerged'))}</span>`;
  } else if (d.verify) {
    const sec = (Number(d.verify.durationMs || 0) / 1000).toFixed(1);
    statusPill = d.verify.ok
      ? `<span class="pill pill-xs pill-ok">✓ ${escapeHtml(t('deliveryVerifiedPass', { sec }))}</span>`
      : `<span class="pill pill-xs pill-danger">✕ ${escapeHtml(t('deliveryVerifiedFail', { code: d.verify.exitCode }))}</span>`;
  }

  const filesHtml = files.length
    ? `<div class="delivery-files">${files
        .slice(0, 5)
        .map(
          (f) =>
            `<div class="delivery-file-row">
               <span class="delivery-file-path" title="${escapeHtml(f.path)}">${escapeHtml(f.path)}</span>
               <span><span class="diff-add">+${Number(f.additions || 0)}</span> <span class="diff-del">-${Number(f.deletions || 0)}</span></span>
             </div>`
        )
        .join('')}</div>`
    : '';

  const failOutputHtml =
    d.verify && !d.verify.ok && d.verify.outputTail
      ? `<details><summary class="tiny muted" style="cursor:pointer">${escapeHtml(t('deliveryFailOutput'))}</summary><pre class="delivery-output">${escapeHtml(d.verify.outputTail)}</pre></details>`
      : '';

  const reviewBtnLabel = d.reviewer
    ? t('deliveryReviewedBy', { name: d.reviewer })
    : reviewerCandidate
      ? t('deliveryCrossReview', { name: `${reviewerCandidate.name}(${engineLabel(reviewerCandidate.engine)})` })
      : t('deliveryCrossReviewGeneric');

  const linkedTaskHtml =
    d.taskId != null
      ? `<span class="pill pill-xs ${d.taskCompleted ? 'pill-ok' : 'pill-muted'}" title="${escapeHtml(d.taskTitle || '')}">${escapeHtml(
          t('deliveryLinkedTask', { id: d.taskId })
        )}${d.taskCompleted ? ' ✓' : ''}</span>`
      : '';

  return `
    <div class="delivery-card">
      <div class="delivery-head">
        <div class="delivery-head-left">
          <span class="delivery-branch" title="${escapeHtml(d.branch || 'worktree')}">${escapeHtml(d.branch || 'worktree')}</span>
          ${linkedTaskHtml}
          <span class="muted tiny">${escapeHtml(t('deliveryFilesCount', { n: d.fileCount || files.length }))}</span>
          <span class="diff-add">+${Number(d.additions || 0)}</span>
          <span class="diff-del">-${Number(d.deletions || 0)}</span>
        </div>
        ${statusPill}
      </div>
      ${filesHtml}
      ${failOutputHtml}
      <div class="delivery-actions">
        <button type="button" class="btn btn-secondary btn-xs" data-delivery-diff="${escapeHtml(d.memberName)}">${escapeHtml(t('deliveryViewDiff'))}</button>
        <button type="button" class="btn btn-secondary btn-xs" data-delivery-verify="${escapeHtml(d.memberName)}" data-post-id="${post.id}">${escapeHtml(t('deliveryRunVerify'))}</button>
        ${
          reviewerCandidate
            ? `<button type="button" class="btn btn-secondary btn-xs" data-delivery-review="${escapeHtml(d.memberName)}" data-post-id="${post.id}">${escapeHtml(reviewBtnLabel)}</button>`
            : ''
        }
        ${
          !d.merged
            ? `<button type="button" class="btn btn-primary btn-xs${isConfirmMerge ? ' confirming' : ''}" data-delivery-merge="${escapeHtml(d.memberName)}" data-post-id="${post.id}">${escapeHtml(
                isConfirmMerge ? t('deliveryConfirmMerge') : t('deliveryMergeBtn')
              )}</button>`
            : ''
        }
      </div>
    </div>
  `;
}

function renderBlindPromptBarHtml(post) {
  const b = post?.meta?.blind;
  if (!b || b.role !== 'prompt') return '';
  const total = Array.isArray(b.participants) ? b.participants.length : 0;
  const done = Array.isArray(b.submitted) ? b.submitted.length : 0;
  if (b.status === 'open') {
    return `
      <div class="blind-status-bar">
        <span class="blind-status-label">
          <span class="pill pill-xs pill-blind-open">${escapeHtml(t('blindOpenStatus', { done, total }))}</span>
        </span>
        <button type="button" class="btn btn-secondary btn-xs" data-blind-reveal="${b.roundId}">${escapeHtml(t('btnBlindReveal'))}</button>
      </div>
    `;
  }
  return `
    <div class="blind-status-bar">
      <span class="blind-status-label">
        <span class="pill pill-xs pill-blind-revealed">✓ ${escapeHtml(t('blindRevealedStatus', { done, total }))}</span>
      </span>
      <button type="button" class="btn btn-secondary btn-xs" data-blind-critique="${b.roundId}">${escapeHtml(t('btnBlindCritique'))}</button>
    </div>
  `;
}

function isSystemNotificationPost(p) {
  return Boolean(p && (p.authorEngine === 'system' || p.kind === 'system' || p.kind === 'brief'));
}

function renderNotifications() {
  const list = $('notifications-list');
  const badge = $('notif-badge');
  const countMeta = $('notif-count-meta');
  const sysPosts = state.posts.filter(isSystemNotificationPost);

  if (countMeta) countMeta.textContent = String(sysPosts.length);
  if (badge) {
    const unread = state.activeRightTab === 'notifications' ? 0 : state.unreadNotifCount;
    badge.textContent = unread > 99 ? '99+' : String(unread);
    badge.classList.toggle('hidden', unread <= 0);
  }
  if (!list) return;
  if (!sysPosts.length) {
    list.innerHTML = `<p class="muted small">${escapeHtml(t('notifEmpty'))}</p>`;
    return;
  }
  const topicLabel = (topic) => {
    if (!topic) return 'sys';
    const mapZh = { quest: '任务', roster: '成员', rollover: '换血', git: 'Git', leadership: '主导', error: '错误', steer: '纠偏', pass: '跳过' };
    return state.lang === 'zh' ? mapZh[topic] || topic : topic;
  };
  list.innerHTML = [...sysPosts]
    .reverse()
    .slice(0, 120)
    .map((p) => {
      const isErr = p.topic === 'error';
      return `
        <div class="notif-item${isErr ? ' notif-error' : ''}">
          <div class="notif-head">
            <span class="pill pill-xs ${isErr ? 'pill-danger' : 'pill-muted'}">${escapeHtml(topicLabel(p.topic))}</span>
            <span class="muted tiny">${escapeHtml(fmtTimeShort(p.createdAt))}</span>
          </div>
          <div class="notif-body">${inlineMd(escapeHtml(p.body))}</div>
        </div>
      `;
    })
    .join('');
}

function renderBoard({ scrollToBottom = false } = {}) {
  validateActiveChannel();
  renderChannelHeader();
  renderFloorQueueBar();
  renderBoardTopStrip();
  renderNotifications();
  const nonSystemPosts = state.posts.filter((p) => !isSystemNotificationPost(p));
  const hallPosts = nonSystemPosts.filter((p) => p.taskId == null && !getPureDmMember(p));

  let visiblePosts;
  if (state.activeChannel.kind === 'dm') {
    const dmTarget = state.activeChannel.target;
    visiblePosts = nonSystemPosts.filter((p) => getPureDmMember(p) === dmTarget);
  } else if (state.activeChannel.kind === 'quest') {
    const qId = state.activeChannel.target;
    visiblePosts = nonSystemPosts.filter((p) => p.taskId === qId);
  } else {
    visiblePosts = hallPosts.filter((p) => {
      if (state.boardViewerFilter === 'public' && (p.visibility || 'public') !== 'public') return false;
      if (state.boardViewerFilter.startsWith('member:')) {
        if (!canClientViewerSeePost(state.boardViewerFilter.slice(7), p)) return false;
      }
      return true;
    });
  }

  $('post-count').textContent = t('postsCount', { n: hallPosts.length });
  const feed = $('board-feed');
  const postsEl = $('board-posts') || feed;
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;

  if (visiblePosts.length === 0) {
    if (state.activeChannel.kind === 'dm') {
      const dmName = state.activeChannel.target;
      postsEl.innerHTML = `
        <div class="empty-board">
          <h3>${escapeHtml(t('channelDmEmptyTitle', { name: dmName }))}</h3>
          <p>${escapeHtml(t('channelDmEmptyDesc', { name: dmName }))}</p>
        </div>
      `;
    } else if (state.activeChannel.kind === 'quest') {
      const qId = state.activeChannel.target;
      const tsk = state.tasks.find((x) => x.id === qId);
      const participants = getQuestParticipants(tsk);
      const membersText = participants.length
        ? participants.map((m) => `@${m}`).join(' · ')
        : t('channelQuestNoMembers');
      postsEl.innerHTML = `
        <div class="empty-board">
          <h3>${escapeHtml(t('channelQuestEmptyTitle', { id: qId }))}</h3>
          <p>${escapeHtml(t('channelQuestEmptyDesc', { members: membersText }))}</p>
        </div>
      `;
    } else {
      const leaderHint = state.swarm?.leaderMemberId
        ? t('emptyLeaderHint', { leader: escapeHtml(state.swarm.leaderMemberId) })
        : t('emptyPeerHint');
      postsEl.innerHTML = `
        <div class="empty-board">
          <h3>${escapeHtml(t('emptyTitle'))}</h3>
          <p>${leaderHint}</p>
        </div>
      `;
    }
    renderLiveStreams();
    return;
  }

  postsEl.innerHTML = '';
  const leaderId = state.swarm?.leaderMemberId || null;
  for (const p of visiblePosts) {
    const vis = p.visibility || 'public';
    const visTargets = Array.isArray(p.visibilityTargets) ? p.visibilityTargets : [];
    const visClass = vis === 'only' ? ' vis-only' : vis === 'except' ? ' vis-except' : '';
    const blindSub = p.meta?.blind?.role === 'submission' ? p.meta.blind : null;
    const isAiHumanOnly =
      !blindSub &&
      p.authorEngine !== 'human' &&
      vis === 'only' &&
      visTargets.length === 1 &&
      visTargets[0] === String(p.author || '').toLowerCase();
    const visBadge =
      state.activeChannel.kind !== 'hall'
        ? ''
        : blindSub
          ? blindSub.status === 'open'
            ? `<span class="pill pill-xs pill-blind-open">${escapeHtml(t('blindSubOpen'))}</span>`
            : `<span class="pill pill-xs pill-blind-revealed">${escapeHtml(t('blindSubRevealed'))}</span>`
          : isAiHumanOnly
            ? `<span class="pill pill-xs pill-vis-only">${escapeHtml(t('scopeBadgeHumanOnly'))}</span>`
            : vis === 'only' && visTargets.length
              ? `<span class="pill pill-xs pill-vis-only">${escapeHtml(
                  t('scopeBadgeOnly', { targets: visTargets.map((x) => `@${x}`).join(', ') })
                )}</span>`
              : vis === 'except' && visTargets.length
                ? `<span class="pill pill-xs pill-vis-except">${escapeHtml(
                    t('scopeBadgeExcept', { targets: visTargets.map((x) => `@${x}`).join(', ') })
                  )}</span>`
                : '';
    const timeShort = fmtTimeShort(p.createdAt);
    const isHumanPost = p.authorEngine === 'human';
    const isSystemPost = p.authorEngine === 'system' || p.kind === 'system' || p.kind === 'brief';

    if (isSystemPost) {
      const row = document.createElement('div');
      row.className = 'msg-row msg-system';
      row.innerHTML = `
        <div class="system-pill">
          <span class="system-pill-text">${inlineMd(escapeHtml(p.body))}</span>
          <span class="bubble-time">${escapeHtml(timeShort)}</span>
        </div>
      `;
      postsEl.appendChild(row);
      continue;
    }

    if (isHumanPost) {
      const row = document.createElement('div');
      row.className = 'msg-row msg-human';
      const blindBar = renderBlindPromptBarHtml(p);
      row.innerHTML = `
        <article class="post-card engine-human kind-${escapeHtml(p.kind)}${visClass}">
          ${visBadge ? `<div class="bubble-scope-row">${visBadge}</div>` : ''}
          <div class="bubble-body-wrap">
            <div class="markdown-body">${renderMarkdown(p.body)}</div>
            ${renderAttachmentsHtml(p.attachments)}
            ${blindBar}
            <div class="bubble-foot">
              <div class="bubble-hover-actions">
                <button type="button" class="bubble-act-btn" data-promote-task="${p.id}">${escapeHtml(t('actPromoteTask'))}</button>
                <button type="button" class="bubble-act-btn" data-promote-memory="${p.id}">${escapeHtml(t('actPromoteMemory'))}</button>
              </div>
              <span class="bubble-time">${escapeHtml(timeShort)}</span>
            </div>
          </div>
        </article>
      `;
      postsEl.appendChild(row);
      continue;
    }

    const memberVis = getMemberVisual(p.author);
    const roleTag =
      leaderId === p.author
        ? `${t('leaderBadge')} · ${engineLabel(p.authorEngine)}`
        : engineLabel(p.authorEngine);
    const deliveryHtml = renderDeliveryCardHtml(p);
    const row = document.createElement('div');
    row.className = `msg-row msg-ai ${memberVis.colorClass}`;
    row.innerHTML = `
      <span class="msg-avatar" title="${escapeHtml(memberVis.label)}">${escapeHtml(memberVis.monogram)}</span>
      <article class="post-card engine-${escapeHtml(p.authorEngine)} kind-${escapeHtml(p.kind)}${visClass}">
        <div class="bubble-head">
          <span class="bubble-sender">${escapeHtml(memberVis.label)}</span>
          <span class="bubble-head-right">
            ${visBadge}
            <span class="bubble-role-pill">${escapeHtml(roleTag)}</span>
          </span>
        </div>
        <div class="bubble-body-wrap">
          <div class="markdown-body">${renderMarkdown(p.body)}</div>
          ${renderAttachmentsHtml(p.attachments)}
          ${deliveryHtml}
          <div class="bubble-foot">
            <div class="bubble-hover-actions">
              <button type="button" class="bubble-act-btn" data-promote-task="${p.id}">${escapeHtml(t('actPromoteTask'))}</button>
              <button type="button" class="bubble-act-btn" data-promote-memory="${p.id}">${escapeHtml(t('actPromoteMemory'))}</button>
            </div>
            <span class="bubble-time">${escapeHtml(timeShort)}</span>
          </div>
        </div>
      </article>
    `;
    postsEl.appendChild(row);
  }

  renderLiveStreams();
  if (scrollToBottom || nearBottom) {
    feed.scrollTop = feed.scrollHeight;
  }
}

function renderQuestPickers() {
  const assigneesBox = $('quest-assignees-chips');
  const reviewersBox = $('quest-reviewers-chips');
  if (!assigneesBox || !reviewersBox) return;
  const alive = state.members.filter((m) => m.status !== 'killed');
  const aliveSet = new Set(alive.map((m) => m.name));
  state.questDraftAssignees = state.questDraftAssignees.filter((n) => aliveSet.has(n));
  state.questDraftReviewers = state.questDraftReviewers.filter((n) => n === 'human' || aliveSet.has(n));

  assigneesBox.innerHTML = alive.length
    ? alive
        .map((m) => {
          const on = state.questDraftAssignees.includes(m.name);
          return `<button type="button" class="quest-chip${on ? ' selected' : ''}" data-q-assignee="${escapeHtml(m.name)}">@${escapeHtml(m.name)}</button>`;
        })
        .join('')
    : `<span class="tiny muted">${escapeHtml(t('unassigned'))}</span>`;

  const revChoices = [
    ...alive.map((m) => ({ id: m.name, label: `@${m.name}` })),
    { id: 'human', label: t('questHuman') },
  ];
  reviewersBox.innerHTML = revChoices
    .map((c) => {
      const on = state.questDraftReviewers.includes(c.id);
      return `<button type="button" class="quest-chip${on ? ' selected' : ''}" data-q-reviewer="${escapeHtml(c.id)}">${escapeHtml(c.label)}</button>`;
    })
    .join('');
}

function questStatusMeta(status) {
  switch (status) {
    case 'done':
      return { cls: 'pill-ok', label: t('questStatusDone') };
    case 'in_review':
      return { cls: 'pill-warn', label: t('questStatusReview') };
    case 'in_progress':
      return { cls: 'pill-agy', label: t('questStatusProgress') };
    case 'blocked':
      return { cls: 'pill-danger', label: t('questStatusBlocked') };
    default:
      return { cls: 'pill-muted', label: t('questStatusPending') };
  }
}

function renderTasks() {
  renderQuestPickers();
  const list = $('tasks-list');
  if (!list) return;
  list.innerHTML = '';
  if (!state.tasks.length) {
    list.innerHTML = `<p class="muted small">${escapeHtml(t('noTasks'))}</p>`;
    return;
  }
  for (const tsk of state.tasks) {
    const stMeta = questStatusMeta(tsk.status);
    const issuerLabel = tsk.createdBy === 'human' ? t('questHuman') : `@${tsk.createdBy}`;
    const assignees = Array.isArray(tsk.assignees) && tsk.assignees.length
      ? tsk.assignees
      : tsk.owner
        ? [tsk.owner]
        : [];
    const reviewers = Array.isArray(tsk.reviewers) ? tsk.reviewers : [];
    const approvals = tsk.approvals && typeof tsk.approvals === 'object' ? tsk.approvals : {};
    const revBadges = reviewers
      .map((r) => {
        const dec = approvals[r]?.decision;
        const mark = dec === 'approve' ? ' ✓' : dec === 'reject' ? ' ↩' : ' ⏳';
        const cls = dec === 'approve' ? 'quest-sign-ok' : dec === 'reject' ? 'quest-sign-rej' : '';
        const who = r === 'human' ? t('questHuman') : `@${r}`;
        return `<span class="quest-actor-chip ${cls}">${escapeHtml(who + mark)}</span>`;
      })
      .join('');
    const isRejecting = state.rejectingTaskId === tsk.id;
    const isQuestActive = state.activeChannel.kind === 'quest' && state.activeChannel.target === tsk.id;
    const questMsgCount = state.posts.filter((p) => !isSystemNotificationPost(p) && p.taskId === tsk.id).length;
    const questUnread = Number(state.unreadQuests[tsk.id] || 0);
    const discussLabel = questMsgCount > 0 ? t('questDiscussCount', { n: questMsgCount }) : t('questDiscussBtn');

    const card = document.createElement('div');
    card.className = `task-card quest-card status-${tsk.status}${isQuestActive ? ' channel-active' : ''}`;
    card.innerHTML = `
      <div class="task-head">
        <strong>#${tsk.id} ${escapeHtml(tsk.title)}</strong>
        <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
          ${tsk.revisionCount > 0 ? `<span class="pill pill-xs pill-muted">${escapeHtml(t('questRevisionTag', { n: tsk.revisionCount }))}</span>` : ''}
          <span class="pill pill-xs ${stMeta.cls}">${escapeHtml(stMeta.label)}</span>
        </div>
      </div>
      <div class="quest-roles">
        <div class="quest-role-row">
          <span class="quest-role-k">${escapeHtml(t('questIssuer'))}</span>
          <span class="quest-actor-chip">${escapeHtml(issuerLabel)}</span>
        </div>
        <div class="quest-role-row">
          <span class="quest-role-k">${escapeHtml(t('questAssignees'))}</span>
          <span class="quest-role-v">${
            assignees.length
              ? assignees.map((a) => `<span class="quest-actor-chip">@${escapeHtml(a)}</span>`).join('')
              : `<span class="muted tiny">${escapeHtml(t('unassigned'))}</span>`
          }</span>
        </div>
        ${
          reviewers.length
            ? `<div class="quest-role-row">
                 <span class="quest-role-k">${escapeHtml(t('questReviewers'))}</span>
                 <span class="quest-role-v">${revBadges}</span>
               </div>`
            : ''
        }
      </div>
      ${tsk.acceptanceCriteria ? `<div class="quest-criteria">${escapeHtml(tsk.acceptanceCriteria)}</div>` : ''}
      ${tsk.submission?.summary ? `<div class="muted tiny">${escapeHtml(tsk.submission.summary)}</div>` : tsk.result ? `<div class="muted tiny">${escapeHtml(t('taskResult', { result: tsk.result }))}</div>` : ''}
      ${
        isRejecting
          ? `<form class="quest-reject-form" data-reject-form="${tsk.id}">
               <input class="quest-reject-input" data-reject-input="${tsk.id}" placeholder="${escapeHtml(t('questRejectPlaceholder'))}" required />
               <button type="submit" class="btn btn-danger btn-xs">${escapeHtml(t('questConfirmReject'))}</button>
               <button type="button" class="btn btn-ghost btn-xs" data-reject-cancel="1">${escapeHtml(t('cancel'))}</button>
             </form>`
          : ''
      }
      <div class="member-actions">
        <button class="btn btn-secondary btn-xs" data-task-discuss="${tsk.id}">
          ${escapeHtml(discussLabel)}${questUnread > 0 ? ` <span class="channel-unread-dot">${questUnread > 9 ? '9+' : questUnread}</span>` : ''}
        </button>
        ${
          tsk.status === 'in_review'
            ? `<button class="btn btn-primary btn-xs" data-task-approve="${tsk.id}">${escapeHtml(t('questApprove'))}</button>
               <button class="btn btn-secondary btn-xs" data-task-reject="${tsk.id}">${escapeHtml(t('questReject'))}</button>`
            : tsk.status !== 'done'
              ? `${
                  reviewers.length
                    ? `<button class="btn btn-primary btn-xs" data-task-submit="${tsk.id}">${escapeHtml(t('questSubmitReview'))}</button>`
                    : ''
                }
                 <button class="btn btn-secondary btn-xs" data-task-done="${tsk.id}">${escapeHtml(t('markDone'))}</button>`
              : `<button class="btn btn-ghost btn-xs" data-task-reopen="${tsk.id}">${escapeHtml(t('reopen'))}</button>`
        }
      </div>
    `;
    list.appendChild(card);
  }
}

function renderSharedMemory() {
  $('shared-rev').textContent = t('sharedRevMeta', {
    rev: state.sharedMemory.rev,
    by: state.sharedMemory.updatedBy || 'system',
  });
  $('shared-view').innerHTML = renderMarkdown(state.sharedMemory.content);
  if (!state.editingShared) {
    $('shared-editor').value = state.sharedMemory.content;
  }
}

function renderLinks() {
  const list = $('links-list');
  if (!list) return;
  const datalist = $('running-project-paths');
  if (datalist) {
    const others = state.runningProjects.filter((p) => p.url !== (state.currentUrl || window.location.origin));
    datalist.innerHTML = others
      .map((p) => `<option value="${escapeHtml(p.projectRoot)}">${escapeHtml(p.name)} (${escapeHtml(p.url)})</option>`)
      .join('');
  }
  list.innerHTML = '';
}

function renderProjectsModal() {
  const list = $('modal-projects-list');
  const currentOrigin = state.currentUrl || window.location.origin;
  const projects = state.runningProjects.length
    ? state.runningProjects
    : state.swarm
      ? [{ name: state.swarm.swarmName, projectRoot: state.swarm.projectRoot, url: currentOrigin }]
      : [];

  list.innerHTML = '';
  for (const p of projects) {
    const isCur = p.url === currentOrigin || p.projectRoot === state.swarm?.projectRoot;
    const row = document.createElement('div');
    row.className = 'project-row';
    row.innerHTML = `
      <div class="project-row-info">
        <div>
          <strong>${escapeHtml(p.name)}</strong>
          ${isCur ? `<span class="pill pill-xs pill-ok">${escapeHtml(t('currentTag'))}</span>` : ''}
          <span class="muted tiny" style="margin-left:4px">${escapeHtml(p.url)}</span>
        </div>
        <div class="muted tiny" style="font-family:var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(p.projectRoot)}</div>
      </div>
      <div class="project-row-actions">
        ${
          isCur
            ? ''
            : `<button class="btn btn-primary btn-xs" data-proj-switch="${escapeHtml(p.url)}">${escapeHtml(t('btnSwitch'))}</button>
               <button class="btn btn-secondary btn-xs" data-proj-split="${escapeHtml(p.url)}">${escapeHtml(t('btnOpenSplit'))}</button>
               <a class="btn btn-secondary btn-xs" href="${escapeHtml(p.url)}" target="_blank" style="text-decoration:none">${escapeHtml(t('btnNewTab'))}</a>
               <button class="btn btn-danger btn-xs" data-proj-stop-url="${escapeHtml(p.url)}" data-proj-stop-root="${escapeHtml(p.projectRoot || '')}" data-proj-stop-pid="${escapeHtml(p.pid ?? '')}" data-proj-stop-name="${escapeHtml(p.name)}">${escapeHtml(t('btnStop'))}</button>`
        }
      </div>
    `;
    list.appendChild(row);
  }
  if (projects.length <= 1) {
    const hint = document.createElement('div');
    hint.className = 'muted tiny';
    hint.textContent = t('noOtherProjects');
    list.appendChild(hint);
  }
}

function renderImportList() {
  const list = $('import-projects-list');
  if (!list) return;
  for (const btn of document.querySelectorAll('[data-import-filter]')) {
    btn.classList.toggle('btn-primary', btn.dataset.importFilter === state.importFilter);
    btn.classList.toggle('btn-secondary', btn.dataset.importFilter !== state.importFilter);
  }
  const items =
    state.importFilter === 'codex'
      ? state.discoveredProjects.codex || []
      : state.importFilter === 'agy'
        ? state.discoveredProjects.agy || []
        : state.discoveredProjects.all || [];

  list.innerHTML = '';
  if (!items.length) {
    list.innerHTML = `<div class="muted small">${escapeHtml(t('importEmpty'))}</div>`;
    return;
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const row = document.createElement('div');
    row.className = 'project-row';
    row.innerHTML = `
      <div class="project-row-info">
        <div>
          <span class="pill pill-xs pill-${escapeHtml(item.source)}">${escapeHtml(item.source === 'codex' ? 'Codex' : 'AGY')}</span>
          <strong>${escapeHtml(item.name)}</strong>
          ${item.sessionId ? `<span class="muted tiny" style="font-family:var(--mono)">#${escapeHtml(item.sessionId.slice(0, 8))}</span>` : ''}
        </div>
        <div class="muted tiny" style="font-family:var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(item.projectRoot)}</div>
        ${item.title ? `<div class="muted tiny">${escapeHtml(item.title)}</div>` : ''}
      </div>
      <div class="project-row-actions">
        <button class="btn btn-primary btn-xs" data-import-idx="${i}">${escapeHtml(t('btnImportLaunch'))}</button>
      </div>
    `;
    list.appendChild(row);
  }
}

async function refreshDiscoverProjects() {
  try {
    state.discoveredProjects = await api('GET', '/api/projects/discover');
    renderImportList();
  } catch (err) {
    showToast(err.message);
  }
}

async function loadDiff(memberName) {
  if (!memberName) return;
  try {
    const data = await api('GET', `/api/members/${encodeURIComponent(memberName)}/diff`);
    $('diff-meta').textContent = t('diffMeta', {
      mode: data.workspaceMode,
      branch: data.branch || '(main)',
      dirty: data.dirty ? t('yes') : t('no'),
    });
    const parts = [];
    if (data.status) parts.push(`--- git status ---\n${data.status}`);
    if (data.diffStat) parts.push(`--- diff stat ---\n${data.diffStat}`);
    if (data.diff) parts.push(`--- diff ---\n${data.diff}`);
    $('diff-output').textContent = parts.length ? parts.join('\n\n') : t('diffClean');
    $('btn-diff-merge').disabled = data.workspaceMode !== 'worktree';
  } catch (err) {
    $('diff-output').textContent = err.message;
  }
}

function renderTurns() {
  const list = $('turns-list');
  if (!list) return;
  list.innerHTML = '';
}

function openDiffModal(memberName = null) {
  const sel = $('diff-member-select');
  if (memberName) {
    state.selectedDiffMember = memberName;
    if (sel) sel.value = memberName;
  } else if (!state.selectedDiffMember && sel?.value) {
    state.selectedDiffMember = sel.value;
  }
  $('diff-modal-backdrop')?.classList.remove('hidden');
  if (state.selectedDiffMember) loadDiff(state.selectedDiffMember);
}

function closeDiffModal() {
  $('diff-modal-backdrop')?.classList.add('hidden');
}

function switchTab(tabName) {
  state.activeRightTab = tabName;
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === `tab-${tabName}`);
  });
  if (tabName === 'notifications') {
    state.unreadNotifCount = 0;
    renderNotifications();
  }
}

function switchProjectModalTab(tab) {
  for (const btn of document.querySelectorAll('[data-proj-tab]')) {
    btn.classList.toggle('active', btn.dataset.projTab === tab);
  }
  $('proj-pane-running').classList.toggle('hidden', tab !== 'running');
  $('create-project-form').classList.toggle('hidden', tab !== 'create');
  $('proj-pane-import').classList.toggle('hidden', tab !== 'import');
  if (tab === 'create') $('p-path').focus();
  if (tab === 'import') refreshDiscoverProjects();
}

async function refreshProjectsAndLinks() {
  try {
    const [pData, lData] = await Promise.all([api('GET', '/api/projects'), api('GET', '/api/links')]);
    state.runningProjects = pData.projects || [];
    state.linkedProjects = lData.links || [];
    renderTopbar();
    renderLinks();
    if (state.splitActive) renderSplitWorkspace();
    if (!$('project-modal-backdrop').classList.contains('hidden')) {
      renderProjectsModal();
    }
  } catch {
    // Ignore transient errors
  }
}

async function refreshTurns() {
  try {
    const data = await api('GET', '/api/turns?limit=60');
    state.turns = data.turns;
    renderTurns();
  } catch (err) {
    showToast(err.message);
  }
}

async function refreshSharedMemory() {
  try {
    state.sharedMemory = await api('GET', '/api/memory/shared');
    renderSharedMemory();
  } catch {
    // Ignore
  }
}

async function bootstrap() {
  const data = await api('GET', '/api/state');
  state.lastEventId = Number(data.latestEventId || 0);
  state.currentUrl = data.url || '';
  state.swarm = data.swarm;
  state.members = data.members;
  state.posts = data.posts;
  state.turns = data.turns;
  state.tasks = data.tasks || [];
  state.pendingApprovals = data.pendingApprovals || [];
  state.sharedMemory = data.sharedMemory;
  state.linkedProjects = data.linkedProjects || [];
  state.runningProjects = data.runningProjects || [];
  state.liveStreams = data.liveStreams || {};
  state.contextUsages = data.contextUsages || {};
  state.nativePolicies = data.nativePolicies || { agy: [], codex: [] };
  if (data.nativeEfforts) state.nativeEfforts = data.nativeEfforts;
  if (data.realisticNames) state.realisticNames = data.realisticNames;
  if (data.contextThresholds) state.contextThresholds = data.contextThresholds;
  state.slashCommands = data.slashCommands || [];
  state.rolePresets = data.rolePresets || [];
  state.suggestedModels = data.suggestedModels || { agy: [], codex: [] };
  state.git = data.git || state.git;
  state.launcherUrl = data.launcherUrl || null;

  renderRolePresetButtons();
  renderRoster();
  renderApprovals();
  renderBoard({ scrollToBottom: true });
  renderTasks();
  renderSharedMemory();
  renderLinks();
  renderTurns();
  updateModelSuggestions();
}

function upsertMember(member) {
  const idx = state.members.findIndex((m) => m.name === member.name);
  if (idx === -1) state.members.push(member);
  else state.members[idx] = member;
  if (member.status !== 'active') delete state.activities[member.name];
  if (!member.contextSize && !member.contextUsed) {
    delete state.contextUsages[member.name];
  } else if (state.contextUsages[member.name]) {
    state.contextUsages[member.name] = {
      ...state.contextUsages[member.name],
      used: member.contextUsed,
      size: member.contextSize,
      pct: member.contextPct,
      compactCount: member.compactCount,
    };
  }
  renderRoster();
}

function upsertTask(task) {
  const idx = state.tasks.findIndex((x) => x.id === task.id);
  if (idx === -1) state.tasks.push(task);
  else state.tasks[idx] = task;
  renderTasks();
  if (state.activeChannel.kind === 'quest' && state.activeChannel.target === task.id) {
    renderChannelHeader();
    renderComposerRouteHint();
  }
}

function upsertApproval(approval) {
  const idx = state.pendingApprovals.findIndex((a) => a.id === approval.id);
  if (approval.status !== 'pending') {
    if (idx !== -1) state.pendingApprovals.splice(idx, 1);
  } else if (idx === -1) {
    state.pendingApprovals.push(approval);
  } else {
    state.pendingApprovals[idx] = approval;
  }
  renderApprovals();
}

function connectSse() {
  const es = new EventSource(`/api/events?since=${state.lastEventId || 0}`);
  const trackId = (e) => {
    const id = Number(e.lastEventId || 0);
    if (id > state.lastEventId) state.lastEventId = id;
  };

  es.onopen = () => {
    state.connectionStatus = 'live';
    renderConnectionPill();
  };
  es.onerror = () => {
    state.connectionStatus = 'reconnecting';
    renderConnectionPill();
  };

  es.addEventListener('resync', () => bootstrap().catch(() => {}));
  es.addEventListener('member.renamed', () => bootstrap().catch(() => {}));
  es.addEventListener('swarm.updated', (e) => {
    trackId(e);
    state.swarm = JSON.parse(e.data);
    renderRoster();
  });
  es.addEventListener('swarm.idle_with_open_tasks', (e) => {
    const d = JSON.parse(e.data);
    showToast(t('toastIdleTasks', { n: d.openTaskCount }));
  });
  es.addEventListener('member.added', (e) => {
    trackId(e);
    upsertMember(JSON.parse(e.data));
  });
  es.addEventListener('member.updated', (e) => {
    trackId(e);
    upsertMember(JSON.parse(e.data));
  });
  es.addEventListener('member.activity', (e) => {
    const payload = JSON.parse(e.data);
    state.activities[payload.memberName] = payload.activity;
    renderRoster();
  });
  es.addEventListener('member.stream', (e) => {
    const payload = JSON.parse(e.data);
    if (payload.done) delete state.liveStreams[payload.memberName];
    else state.liveStreams[payload.memberName] = payload;
    renderLiveStreams();
  });
  es.addEventListener('member.context', (e) => {
    const payload = JSON.parse(e.data);
    if (payload?.memberName) {
      state.contextUsages[payload.memberName] = payload;
      renderRoster();
    }
  });
  es.addEventListener('post.created', (e) => {
    trackId(e);
    const post = JSON.parse(e.data);
    if (post?.author && state.liveStreams[post.author]) {
      delete state.liveStreams[post.author];
    }
    if (!state.posts.some((p) => p.id === post.id)) {
      state.posts.push(post);
      if (isSystemNotificationPost(post)) {
        if (state.activeRightTab !== 'notifications') state.unreadNotifCount += 1;
      } else {
        const dmMember = getPureDmMember(post);
        if (dmMember && (state.activeChannel.kind !== 'dm' || state.activeChannel.target !== dmMember)) {
          state.unreadDms[dmMember] = Number(state.unreadDms[dmMember] || 0) + 1;
          renderRoster();
        }
        if (post.taskId != null) {
          if (state.activeChannel.kind !== 'quest' || state.activeChannel.target !== post.taskId) {
            state.unreadQuests[post.taskId] = Number(state.unreadQuests[post.taskId] || 0) + 1;
          }
          renderTasks();
        }
      }
      renderBoard();
    }
  });
  es.addEventListener('post.updated', (e) => {
    trackId(e);
    const post = JSON.parse(e.data);
    const idx = state.posts.findIndex((p) => p.id === post.id);
    if (idx !== -1) {
      state.posts[idx] = post;
      renderBoard({ scrollToBottom: false });
    }
  });
  es.addEventListener('task.updated', (e) => {
    trackId(e);
    upsertTask(JSON.parse(e.data));
  });
  es.addEventListener('approval.created', (e) => {
    trackId(e);
    upsertApproval(JSON.parse(e.data));
  });
  es.addEventListener('approval.resolved', (e) => {
    trackId(e);
    upsertApproval(JSON.parse(e.data));
  });
  es.addEventListener('memory.shared.updated', (e) => {
    trackId(e);
    refreshSharedMemory();
  });
  es.addEventListener('links.updated', (e) => {
    trackId(e);
    state.linkedProjects = JSON.parse(e.data);
    renderLinks();
  });
  es.addEventListener('turn.completed', (e) => {
    trackId(e);
    refreshTurns();
  });
}

function populateNativePolicySelect(selectId, engine, selected = 'native') {
  const sel = $(selectId);
  if (!sel) return;
  const options = state.nativePolicies?.[engine] || [
    { id: 'native', label: 'Agent Default', labelZh: '跟随默认设置' },
  ];
  sel.innerHTML = options
    .map(
      (p) =>
        `<option value="${escapeHtml(p.id)}">${escapeHtml(state.lang === 'zh' ? p.labelZh : p.label)}</option>`
    )
    .join('');
  sel.value = options.some((p) => p.id === selected) ? selected : 'native';
}

function populateNativeEffortSelect(selectId, engine, selected = 'high') {
  const sel = $(selectId);
  if (!sel) return;
  const fallback =
    engine === 'codex'
      ? [
          { id: 'native', label: 'Default (~/.codex/config.toml)' },
          { id: 'low', label: 'Low' },
          { id: 'medium', label: 'Medium' },
          { id: 'high', label: 'High' },
          { id: 'xhigh', label: 'XHigh' },
          { id: 'max', label: 'Max' },
          { id: 'ultra', label: 'Ultra' },
          { id: 'persistent', label: 'Persistent' },
        ]
      : [
          { id: 'native', label: 'Default (Follow Model)' },
          { id: 'none', label: 'None' },
          { id: 'low', label: 'Low' },
          { id: 'medium', label: 'Medium' },
          { id: 'high', label: 'High' },
          { id: 'xhigh', label: 'XHigh' },
          { id: 'max', label: 'Max' },
        ];
  const options = state.nativeEfforts?.[engine]?.length ? state.nativeEfforts[engine] : fallback;
  sel.innerHTML = options
    .map((e) => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.label)}</option>`)
    .join('');
  sel.value = options.some((e) => e.id === selected) ? selected : 'high';
}

function updateModelSuggestions() {
  const engine = $('m-engine').value;
  const list = $('model-suggestions');
  const models = state.suggestedModels[engine] || [];
  list.innerHTML = models.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
  $('m-model').placeholder = models[0] ? `Default: ${models[0]}` : 'Model ID';
  populateNativePolicySelect('m-policy', engine, 'native');
  populateNativeEffortSelect('m-effort', engine, $('m-effort')?.value || 'high');
  const canWt = state.git.isGitRepo && state.git.hasCommits;
  for (const selId of ['m-workspace', 'f-workspace']) {
    const wtOpt = $(selId)?.querySelector('option[value="worktree"]');
    if (wtOpt) wtOpt.disabled = !canWt;
  }
}

function updateEditModelSuggestions(resetToDefault = false, selectedPolicy = null, selectedEffort = null) {
  const engine = $('e-engine').value;
  const models = state.suggestedModels[engine] || [];
  $('edit-model-suggestions').innerHTML = models.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
  if (resetToDefault && models[0]) {
    $('e-model').value = models[0];
  }
  populateNativePolicySelect('e-policy', engine, resetToDefault ? 'native' : selectedPolicy || $('e-policy')?.value || 'native');
  populateNativeEffortSelect('e-effort', engine, resetToDefault ? 'high' : selectedEffort || $('e-effort')?.value || 'high');
}

// ---- Theme, Language & Split Controls ----

$('btn-theme').addEventListener('click', () => {
  const order = ['system', 'light', 'dark'];
  const next = order[(order.indexOf(state.themePref) + 1) % order.length];
  applyTheme(next);
});

$('btn-lang').addEventListener('click', () => {
  setLang(state.lang === 'zh' ? 'en' : 'zh');
});

$('btn-split').addEventListener('click', async () => {
  if (state.splitActive) {
    closeSplitWorkspace();
  } else {
    await refreshProjectsAndLinks();
    openSplitWorkspace();
  }
});

$('btn-split-exit').addEventListener('click', closeSplitWorkspace);

$('btn-split-add').addEventListener('click', async () => {
  if (state.splitPanes.length >= 4) {
    showToast('Max 4 panes');
    return;
  }
  await refreshProjectsAndLinks();
  const openSet = new Set(state.splitPanes.map((p) => p.url));
  const nextProj =
    state.runningProjects.find((p) => !openSet.has(p.url)) ||
    state.runningProjects[0] || { url: state.currentUrl || window.location.origin };
  state.splitPanes.push({ id: state.nextPaneId++, url: nextProj.url });
  if (state.splitPanes.length >= 3) state.splitLayout = 'grid';
  renderSplitWorkspace();
});

document.querySelectorAll('[data-split-layout]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.splitLayout = btn.dataset.splitLayout;
    state.splitZoomId = null;
    renderSplitWorkspace();
  });
});

$('split-grid').addEventListener('change', (e) => {
  const sel = e.target.closest('[data-pane-select]');
  if (!sel) return;
  const id = Number(sel.dataset.paneSelect);
  const pane = state.splitPanes.find((p) => p.id === id);
  if (!pane || pane.url === sel.value) return;
  pane.url = sel.value;
  const paneEl = sel.closest('.split-pane');
  const frame = paneEl?.querySelector('.split-pane-frame');
  if (frame) frame.src = buildPaneIframeUrl(pane.url);
  const popout = paneEl?.querySelector('.split-pane-popout');
  if (popout) popout.href = pane.url;
});

$('split-grid').addEventListener('click', (e) => {
  const zoomBtn = e.target.closest('[data-pane-zoom]');
  if (zoomBtn) {
    const id = Number(zoomBtn.dataset.paneZoom);
    state.splitZoomId = state.splitZoomId === id ? null : id;
    renderSplitWorkspace();
    return;
  }
  const closeBtn = e.target.closest('[data-pane-close]');
  if (closeBtn) {
    const id = Number(closeBtn.dataset.paneClose);
    state.splitPanes = state.splitPanes.filter((p) => p.id !== id);
    if (state.splitZoomId === id) state.splitZoomId = null;
    if (state.splitPanes.length === 0) closeSplitWorkspace();
    else {
      if (state.splitPanes.length <= 2 && state.splitLayout === 'grid') state.splitLayout = 'cols';
      renderSplitWorkspace();
    }
  }
});

// ---- Swarm Settings Modal ----

function openSettingsModal() {
  if (!state.swarm) return;
  $('settings-error').classList.add('hidden');
  $('cfg-name').value = state.swarm.swarmName || '';
  $('cfg-max-turns').value = String(state.swarm.maxAutoDispatches ?? 12);
  $('cfg-max-members').value = String(state.swarm.maxMembers ?? 8);
  $('cfg-timeout').value = String(state.swarm.turnTimeoutSec ?? 600);
  if ($('cfg-cross-project')) {
    $('cfg-cross-project').value = state.swarm.crossProjectAccess || 'off';
  }
  if ($('cfg-context-policy')) {
    $('cfg-context-policy').value = state.swarm.contextOverflowPolicy || 'warn';
  }
  if ($('cfg-ctx-warn-pct')) {
    $('cfg-ctx-warn-pct').value = String(
      state.swarm.contextWarnPct ?? state.contextThresholds?.warnPct ?? 75
    );
  }
  if ($('cfg-ctx-repeat-count')) {
    $('cfg-ctx-repeat-count').value = String(
      state.swarm.contextRepeatCompactCount ?? state.contextThresholds?.repeatCompactCount ?? 2
    );
  }
  if ($('cfg-ctx-repeat-pct')) {
    $('cfg-ctx-repeat-pct').value = String(
      state.swarm.contextRepeatCompactPct ?? state.contextThresholds?.repeatCompactPct ?? 60
    );
  }
  if ($('cfg-verify-cmd')) {
    $('cfg-verify-cmd').value = state.swarm.verifyCommand || '';
  }
  $('cfg-goal').value = state.swarm.swarmGoal || '';
  $('cfg-isolate-mem').checked = Boolean(state.swarm.isolateCodexMemories);
  $('cfg-reset-budget').checked = false;
  $('settings-modal-backdrop').classList.remove('hidden');
}

function closeSettingsModal() {
  $('settings-modal-backdrop').classList.add('hidden');
}

$('btn-settings').addEventListener('click', openSettingsModal);
$('budget-pill').addEventListener('click', openSettingsModal);
$('btn-settings-close').addEventListener('click', closeSettingsModal);
$('btn-settings-cancel').addEventListener('click', closeSettingsModal);

$('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('settings-error');
  errEl.classList.add('hidden');
  try {
    const res = await api('PATCH', '/api/swarm', {
      swarmName: $('cfg-name').value.trim(),
      maxAutoDispatches: Number($('cfg-max-turns').value),
      maxMembers: Number($('cfg-max-members').value),
      turnTimeoutSec: Number($('cfg-timeout').value),
      crossProjectAccess: $('cfg-cross-project')?.value || 'off',
      contextOverflowPolicy: $('cfg-context-policy')?.value || 'warn',
      contextWarnPct: Number($('cfg-ctx-warn-pct')?.value || 75),
      contextRepeatCompactCount: Number($('cfg-ctx-repeat-count')?.value || 2),
      contextRepeatCompactPct: Number($('cfg-ctx-repeat-pct')?.value || 60),
      verifyCommand: $('cfg-verify-cmd')?.value.trim() || '',
      swarmGoal: $('cfg-goal').value.trim(),
      isolateCodexMemories: $('cfg-isolate-mem').checked,
      resetBudget: $('cfg-reset-budget').checked,
    });
    state.swarm = res.swarm;
    if (state.swarm) {
      state.contextThresholds = {
        warnPct: state.swarm.contextWarnPct ?? 75,
        repeatCompactCount: state.swarm.contextRepeatCompactCount ?? 2,
        repeatCompactPct: state.swarm.contextRepeatCompactPct ?? 60,
      };
    }
    if (Array.isArray(res.runningProjects)) state.runningProjects = res.runningProjects;
    renderRoster();
    closeSettingsModal();
    showToast(t('toastSettingsSaved'));
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

// ---- Projects Manager Modal ----

async function openProjectsModal(initialTab = 'running') {
  $('project-modal-error').classList.add('hidden');
  $('project-modal-backdrop').classList.remove('hidden');
  switchProjectModalTab(initialTab);
  renderProjectsModal();
  await refreshProjectsAndLinks();
}

function closeProjectsModal() {
  $('project-modal-backdrop').classList.add('hidden');
}

document.querySelectorAll('[data-proj-tab]').forEach((btn) => {
  btn.addEventListener('click', () => switchProjectModalTab(btn.dataset.projTab));
});

document.querySelectorAll('[data-import-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.importFilter = btn.dataset.importFilter;
    renderImportList();
  });
});

$('btn-import-refresh').addEventListener('click', refreshDiscoverProjects);

$('import-projects-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-import-idx]');
  if (!btn) return;
  const items =
    state.importFilter === 'codex'
      ? state.discoveredProjects.codex || []
      : state.importFilter === 'agy'
        ? state.discoveredProjects.agy || []
        : state.discoveredProjects.all || [];
  const item = items[Number(btn.dataset.importIdx)];
  if (!item) return;

  btn.disabled = true;
  const orig = btn.textContent;
  btn.textContent = t('launching');
  try {
    const res = await api('POST', '/api/projects/import', {
      projectPath: item.projectRoot,
      importFrom: item.source,
      importSession: item.sessionId,
      importTitle: item.title,
    });
    state.runningProjects = res.projects || state.runningProjects;
    renderTopbar();
    showToast(t('toastImported', { name: res.project.name, source: item.source.toUpperCase() }));
    if (res.project?.url) window.location.href = res.project.url;
  } catch (err) {
    showToast(err.message);
    btn.disabled = false;
    btn.textContent = orig;
  }
});

async function handleLaunchProject({ openInNewTab = false } = {}) {
  const errEl = $('project-modal-error');
  errEl.classList.add('hidden');
  const projectPath = $('p-path').value.trim();
  if (!projectPath) {
    $('p-path').focus();
    return;
  }
  const btnPrimary = $('btn-project-launch');
  const btnTab = $('btn-project-launch-tab');
  btnPrimary.disabled = true;
  btnTab.disabled = true;
  const prevPrimary = btnPrimary.textContent;
  btnPrimary.textContent = t('launching');
  const preOpenedTab = openInNewTab ? window.open('about:blank', '_blank') : null;
  try {
    const res = await api('POST', '/api/projects/spawn', {
      projectPath,
      createDir: $('p-create-dir').checked,
      initGit: $('p-init-git').checked,
      preset: $('p-preset').value,
      linkMode: $('p-link-mode').value,
    });
    state.runningProjects = res.projects || state.runningProjects;
    if (res.links) state.linkedProjects = res.links;
    renderTopbar();
    renderLinks();
    renderProjectsModal();
    $('create-project-form').reset();
    $('p-create-dir').checked = true;
    const baseMsg = res.alreadyRunning
      ? t('toastProjectAlready', { name: res.project.name, url: res.project.url })
      : t('toastProjectLaunched', { name: res.project.name, url: res.project.url });
    showToast(res.linkError ? `${baseMsg} (${res.linkError})` : baseMsg);
    if (res.project?.url) {
      if (openInNewTab) {
        if (preOpenedTab && !preOpenedTab.closed) preOpenedTab.location.href = res.project.url;
        else window.open(res.project.url, '_blank');
      } else {
        window.location.href = res.project.url;
      }
    } else if (preOpenedTab && !preOpenedTab.closed) {
      preOpenedTab.close();
    }
  } catch (err) {
    if (preOpenedTab && !preOpenedTab.closed) preOpenedTab.close();
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    btnPrimary.disabled = false;
    btnTab.disabled = false;
    btnPrimary.textContent = prevPrimary;
  }
}

$('btn-projects').addEventListener('click', () => openProjectsModal('running'));
$('btn-project-modal-close').addEventListener('click', closeProjectsModal);
$('btn-project-modal-cancel').addEventListener('click', closeProjectsModal);
$('create-project-form').addEventListener('submit', (e) => {
  e.preventDefault();
  handleLaunchProject({ openInNewTab: false });
});
$('btn-project-launch-tab').addEventListener('click', () => {
  handleLaunchProject({ openInNewTab: true });
});

let pendingProjStopKey = null;
let pendingProjStopTimer = null;

$('modal-projects-list').addEventListener('click', async (e) => {
  const swBtn = e.target.closest('[data-proj-switch]');
  if (swBtn) {
    window.location.href = swBtn.dataset.projSwitch;
    return;
  }
  const splitBtn = e.target.closest('[data-proj-split]');
  if (splitBtn) {
    closeProjectsModal();
    openSplitWorkspace({ initialUrls: [state.currentUrl || window.location.origin, splitBtn.dataset.projSplit] });
    return;
  }
  const stopBtn = e.target.closest('[data-proj-stop-url]');
  if (stopBtn) {
    const url = stopBtn.dataset.projStopUrl;
    const projectRoot = stopBtn.dataset.projStopRoot || undefined;
    const pid = stopBtn.dataset.projStopPid ? Number(stopBtn.dataset.projStopPid) : undefined;
    const name = stopBtn.dataset.projStopName;
    if (pendingProjStopKey !== url) {
      pendingProjStopKey = url;
      stopBtn.classList.add('confirming');
      stopBtn.textContent = t('actConfirmStop');
      clearTimeout(pendingProjStopTimer);
      pendingProjStopTimer = setTimeout(() => {
        pendingProjStopKey = null;
        renderProjectsModal();
      }, 3500);
      return;
    }
    clearTimeout(pendingProjStopTimer);
    pendingProjStopKey = null;
    try {
      const res = await api('POST', '/api/projects/stop', { url, projectRoot, pid });
      state.runningProjects = res.projects || [];
      renderTopbar();
      renderLinks();
      renderProjectsModal();
      showToast(t('toastProjectStopped', { name }));
    } catch (err) {
      showToast(err.message);
    }
  }
});

// ---- Native OS Folder Picker & Project Rename ----

async function pickFolderIntoInput(inputEl, promptText, triggerBtn = null) {
  const title = promptText || (state.lang === 'zh' ? '选择项目文件夹' : 'Select Project Folder');
  try {
    let res;
    if (window.SwarmFolderBrowser) {
      res = await window.SwarmFolderBrowser.open({
        title,
        lang: state.lang,
        defaultPath: inputEl?.value?.trim() || null,
      });
    } else {
      res = await api('POST', '/api/pick-folder', { prompt: title });
    }
    if (res && !res.cancelled && res.path && inputEl) {
      inputEl.value = res.path;
      inputEl.focus();
    }
  } catch (err) {
    if (/Unknown API route/i.test(err.message || '')) {
      showToast(
        state.lang === 'zh'
          ? '当前项目后台进程为旧版本，运行 swarmit restart 重启后即可使用'
          : 'This project Hub is outdated; run `swarmit restart` to update it.'
      );
      return;
    }
    showToast(err.message);
  }
}

$('btn-p-browse')?.addEventListener('click', (e) => {
  pickFolderIntoInput($('p-path'), null, e.currentTarget);
});

$('btn-link-browse')?.addEventListener('click', (e) => {
  pickFolderIntoInput($('link-path-input'), null, e.currentTarget);
});

// ---- Topbar Controls ----

$('project-switcher').addEventListener('change', (e) => {
  const url = e.target.value;
  if (url && url !== window.location.origin && url !== state.currentUrl) {
    window.location.href = url;
  }
});

$('leader-select').addEventListener('change', async (e) => {
  try {
    const val = e.target.value || null;
    await api('PATCH', '/api/swarm', { leaderMemberId: val });
    showToast(val ? t('toastLeaderSet', { name: val }) : t('toastPeerMode'));
  } catch (err) {
    showToast(err.message);
    renderTopbar();
  }
});

$('approval-inbox').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-resolve]');
  if (!btn) return;
  const id = Number(btn.dataset.resolve);
  const decision = btn.dataset.decision;
  const optionId = btn.dataset.optionId || undefined;
  const qInputs = [...$('approval-inbox').querySelectorAll(`[data-aid="${id}"]`)];
  const answers = qInputs.length
    ? Object.fromEntries(qInputs.map((inp) => [inp.dataset.qid, inp.value]))
    : undefined;
  try {
    await api('POST', `/api/approvals/${id}/resolve`, {
      decision,
      optionId,
      answers,
      text: qInputs[0]?.value,
    });
    for (const inp of qInputs) delete state.approvalDrafts[inp.dataset.approvalQ];
    showToast(t('toastApprovalResolved', { id, decision }));
  } catch (err) {
    showToast(err.message);
  }
});

// ---- Composer, Attachments, Steer & Roster Actions ----

$('btn-attach')?.addEventListener('click', () => {
  $('composer-file-input')?.click();
});

$('composer-file-input')?.addEventListener('change', async (e) => {
  const input = e.currentTarget;
  if (input.files?.length) {
    await uploadFiles(input.files);
    input.value = '';
  }
});

$('composer-attachments')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-rm-att]');
  if (!btn) return;
  const idx = Number(btn.dataset.rmAtt);
  if (Number.isInteger(idx) && idx >= 0) {
    state.pendingAttachments.splice(idx, 1);
    renderPendingAttachments();
  }
});

$('composer-input')?.addEventListener('paste', async (e) => {
  const items = [...(e.clipboardData?.items || [])];
  const files = items
    .filter((it) => it.kind === 'file')
    .map((it) => it.getAsFile())
    .filter(Boolean);
  if (files.length > 0) {
    e.preventDefault();
    await uploadFiles(files);
  }
});

const composerEl = $('composer');
if (composerEl) {
  let dragDepth = 0;
  composerEl.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    composerEl.classList.add('drag-over');
  });
  composerEl.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
  });
  composerEl.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) composerEl.classList.remove('drag-over');
  });
  composerEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    composerEl.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) {
      await uploadFiles(e.dataTransfer.files);
    }
  });
}

// ---- Unified Composer Autocomplete Palette (`/` Native Commands + `@` Member Mentions) ----

function getComposerAutocomplete(inputEl) {
  if (!inputEl) return null;
  const val = inputEl.value || '';
  const caret = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : val.length;
  const before = val.slice(0, caret);

  // 1. Leading `/` slash commands
  const slashMatch = /^\/([a-z0-9_-]*)$/i.exec(before);
  if (slashMatch) {
    const q = slashMatch[1].toLowerCase();
    const items = (state.slashCommands || [])
      .filter((c) => !q || c.name.toLowerCase().startsWith(q))
      .slice(0, 10)
      .map((c) => ({
        kind: 'slash',
        key: c.name,
        label: `/${c.name}`,
        desc: state.lang === 'zh' ? c.descriptionZh || c.description : c.description,
        badge: c.source === 'agy' ? 'AGY' : c.source === 'codex' ? 'Codex' : 'Native',
        badgeClass: c.source === 'agy' ? 'pill-agy' : c.source === 'codex' ? 'pill-codex' : 'pill-muted',
        replaceStart: 0,
        replaceEnd: caret,
        insertText: `/${c.name} `,
      }));
    return items.length ? { kind: 'slash', items } : null;
  }

  // 2. Cursor-aware `@` mentions anywhere in the composer (supports CJK names and prefixes without triggering on emails)
  const mentionMatch = /(?:^|[^\w.%+-])@([\p{L}\p{N}_-]*)$/u.exec(before);
  if (mentionMatch) {
    const q = mentionMatch[1].toLowerCase();
    const atPos = before.lastIndexOf('@');
    const leaderId = state.swarm?.leaderMemberId || null;
    const alive = state.members.filter((m) => m.status !== 'killed');
    const candidates = [
      {
        name: 'all',
        desc: state.lang === 'zh' ? '唤醒全部在线成员' : 'Wake all active members',
        badge: 'All',
        badgeClass: 'pill-muted',
      },
      ...alive.map((m) => ({
        name: m.name,
        desc: `${m.role || m.model}${leaderId === m.name ? (state.lang === 'zh' ? ' · 主导' : ' · Leader') : ''}`,
        badge: engineLabel(m.engine),
        badgeClass: m.engine === 'agy' ? 'pill-agy' : m.engine === 'codex' ? 'pill-codex' : 'pill-muted',
      })),
    ];
    const filtered = candidates
      .filter((c) => !q || c.name.toLowerCase().includes(q))
      .sort((a, b) => {
        const aPre = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bPre = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        return aPre - bPre;
      })
      .slice(0, 10)
      .map((c) => ({
        kind: 'mention',
        key: c.name,
        label: `@${c.name}`,
        desc: c.desc,
        badge: c.badge,
        badgeClass: c.badgeClass,
        replaceStart: atPos,
        replaceEnd: caret,
        insertText: `@${c.name} `,
      }));
    return filtered.length ? { kind: 'mention', items: filtered } : null;
  }

  return null;
}

function hideSlashMenu() {
  $('slash-menu')?.classList.add('hidden');
  state.slashSelectedIdx = 0;
}

function renderSlashMenu() {
  const menu = $('slash-menu');
  const input = $('composer-input');
  if (!menu || !input) return;
  const ac = getComposerAutocomplete(input);
  if (!ac || !ac.items.length) {
    hideSlashMenu();
    return;
  }
  if (state.slashSelectedIdx >= ac.items.length) state.slashSelectedIdx = 0;
  menu.classList.remove('hidden');
  menu.innerHTML = ac.items
    .map(
      (item, idx) => `
        <button type="button" class="slash-item${idx === state.slashSelectedIdx ? ' active' : ''}" data-ac-idx="${idx}">
          <span class="slash-item-left">
            <span class="slash-cmd-name">${escapeHtml(item.label)}</span>
            <span class="slash-cmd-desc">${escapeHtml(item.desc)}</span>
          </span>
          <span class="pill pill-xs ${item.badgeClass}">${escapeHtml(item.badge)}</span>
        </button>`
    )
    .join('');
}

function applyAutocompleteItem(item) {
  const input = $('composer-input');
  if (!input || !item) return;
  const val = input.value || '';
  const nextVal = `${val.slice(0, item.replaceStart)}${item.insertText}${val.slice(item.replaceEnd)}`;
  const nextCaret = item.replaceStart + item.insertText.length;
  input.value = nextVal;
  input.focus();
  if (typeof input.setSelectionRange === 'function') {
    input.setSelectionRange(nextCaret, nextCaret);
  }
  hideSlashMenu();
  renderComposerRouteHint();
}

$('slash-menu')?.addEventListener('mousedown', (e) => {
  e.preventDefault();
});

$('slash-menu')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-ac-idx]');
  if (!btn) return;
  const ac = getComposerAutocomplete($('composer-input'));
  const item = ac?.items?.[Number(btn.dataset.acIdx)];
  if (item) applyAutocompleteItem(item);
});

$('composer-input')?.addEventListener('input', () => {
  renderSlashMenu();
  renderComposerRouteHint();
});

$('composer-input')?.addEventListener('click', () => {
  renderSlashMenu();
});

$('composer-input')?.addEventListener('blur', () => {
  hideSlashMenu();
});

$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  hideSlashMenu();
  state.scopePopoverOpen = false;
  renderScopePopover();
  if (state.uploadPromises.length > 0) {
    await Promise.allSettled([...state.uploadPromises]);
  }
  const input = $('composer-input');
  const body = input.value.trim();
  const attIds = state.pendingAttachments.map((a) => a.id);
  if (!body && attIds.length === 0) return;

  const payload = { body, attachments: attIds };
  const inChannel = state.activeChannel.kind !== 'hall';
  if (state.activeChannel.kind === 'dm' && state.activeChannel.target) {
    payload.visibility = 'only';
    payload.visibleTo = [state.activeChannel.target];
  } else if (state.activeChannel.kind === 'quest' && state.activeChannel.target != null) {
    payload.taskId = state.activeChannel.target;
  } else {
    const { mode, targets, blind } = state.composerScope;
    if ((mode === 'only' || mode === 'except') && targets.length === 0) {
      state.scopePopoverOpen = true;
      renderScopePopover();
      showToast(t('scopePickTarget'));
      return;
    }
    if (mode === 'only') {
      payload.visibility = 'only';
      payload.visibleTo = [...targets];
    } else if (mode === 'except') {
      payload.visibility = 'except';
      payload.hiddenFrom = [...targets];
    }
    if (blind) {
      payload.blind = true;
    }
  }

  try {
    const res = await api('POST', '/api/board', payload);
    input.value = '';
    const submitted = new Set(attIds);
    state.pendingAttachments = state.pendingAttachments.filter((a) => !submitted.has(a.id));
    renderPendingAttachments();
    const { mode, sticky, blind } = state.composerScope;
    if (!inChannel && mode !== 'public' && !sticky) {
      state.composerScope = { mode: 'public', targets: [], sticky: false, blind: false };
      renderTopbar();
    } else if (!inChannel && blind) {
      state.composerScope.blind = false;
      renderTopbar();
    } else {
      renderComposerRouteHint();
    }
    if (res?.rolledOver && res.member) {
      showToast(
        t('toastRolledOver', {
          name: res.member.name,
          n: (res.member.sessionHistory || []).length,
        })
      );
    } else if (res?.compacted) {
      const summary = (res.results || [])
        .map((r) => (r.ok ? `@${r.member} ✓` : `@${r.member} (${r.error})`))
        .join(' · ');
      showToast(t('toastCompacted', { summary: summary || 'OK' }));
    } else if (res?.forked && res.member) {
      showToast(
        t('toastForked', {
          src: res.member.forkedFrom || 'source',
          dst: res.member.name,
          mode: res.nativeForked ? t('nativeForkLabel') : t('freshForkLabel'),
        })
      );
    } else if (res?.command) {
      showToast(`/${res.command} -> @${res.member?.name || res.target || ''}`);
    }
  } catch (err) {
    showToast(err.message);
  }
});

$('btn-scope')?.addEventListener('click', (e) => {
  e.stopPropagation();
  state.scopePopoverOpen = !state.scopePopoverOpen;
  renderScopePopover();
});

$('btn-scope-reset')?.addEventListener('click', (e) => {
  e.stopPropagation();
  state.composerScope = { mode: 'public', targets: [], sticky: false, blind: false };
  state.scopePopoverOpen = false;
  renderScopePopover();
  renderTopbar();
});

$('scope-popover')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const modeBtn = e.target.closest('[data-scope-mode]');
  if (modeBtn) {
    const nextMode = modeBtn.dataset.scopeMode;
    if (nextMode === 'public') {
      state.composerScope = { mode: 'public', targets: [], sticky: false, blind: state.composerScope.blind };
    } else {
      state.composerScope = {
        mode: nextMode,
        targets: [...state.composerScope.targets],
        // DM/private group defaults sticky; hide-from defaults one-shot to prevent accidental long-term hiding
        sticky: nextMode === 'only',
        blind: state.composerScope.blind,
      };
    }
    renderScopePopover();
    renderTopbar();
  }
});

$('scope-popover')?.addEventListener('change', (e) => {
  const memberCb = e.target.closest('[data-scope-member]');
  if (memberCb) {
    const name = memberCb.dataset.scopeMember;
    const set = new Set(state.composerScope.targets);
    if (memberCb.checked) set.add(name);
    else set.delete(name);
    state.composerScope.targets = [...set];
    renderScopePill({ rerenderPopover: false });
    renderComposerRouteHint();
    return;
  }
  if (e.target?.id === 'chk-scope-sticky') {
    state.composerScope.sticky = Boolean(e.target.checked);
    return;
  }
  if (e.target?.id === 'chk-scope-blind') {
    state.composerScope.blind = Boolean(e.target.checked);
    renderScopePill({ rerenderPopover: false });
    renderComposerRouteHint();
  }
});

// Delivery Card & Blind Round inline actions inside the chat board
$('board-posts')?.addEventListener('click', async (e) => {
  const diffBtn = e.target.closest('[data-delivery-diff]');
  if (diffBtn) {
    openDiffModal(diffBtn.dataset.deliveryDiff);
    return;
  }

  const verifyBtn = e.target.closest('[data-delivery-verify]');
  if (verifyBtn) {
    const name = verifyBtn.dataset.deliveryVerify;
    const postId = Number(verifyBtn.dataset.postId || 0) || null;
    if (!state.swarm?.verifyCommand) {
      showToast(t('deliveryNeedVerifyCmd'));
      openSettingsModal();
      $('cfg-verify-cmd')?.focus();
      return;
    }
    const orig = verifyBtn.textContent;
    verifyBtn.disabled = true;
    verifyBtn.textContent = t('deliveryVerifying');
    try {
      const res = await api('POST', `/api/members/${encodeURIComponent(name)}/verify`, { postId });
      const v = res.verify;
      const sec = (Number(v?.durationMs || 0) / 1000).toFixed(1);
      showToast(v?.ok ? t('toastVerifyPass', { sec }) : t('toastVerifyFail', { code: v?.exitCode ?? 1 }));
    } catch (err) {
      showToast(err.message);
    } finally {
      verifyBtn.disabled = false;
      verifyBtn.textContent = orig;
    }
    return;
  }

  const reviewBtn = e.target.closest('[data-delivery-review]');
  if (reviewBtn) {
    const name = reviewBtn.dataset.deliveryReview;
    const postId = Number(reviewBtn.dataset.postId || 0) || null;
    reviewBtn.disabled = true;
    try {
      const res = await api('POST', `/api/members/${encodeURIComponent(name)}/cross-review`, { postId });
      showToast(t('toastCrossReviewSent', { name: res.reviewer }));
    } catch (err) {
      showToast(err.message);
      reviewBtn.disabled = false;
    }
    return;
  }

  const mergeBtn = e.target.closest('[data-delivery-merge]');
  if (mergeBtn) {
    const name = mergeBtn.dataset.deliveryMerge;
    const postId = Number(mergeBtn.dataset.postId || 0) || null;
    const key = `merge:${postId}`;
    if (state.pendingMergeKey !== key) {
      state.pendingMergeKey = key;
      clearTimeout(state.pendingMergeTimer);
      state.pendingMergeTimer = setTimeout(() => {
        state.pendingMergeKey = null;
        renderBoard({ scrollToBottom: false });
      }, 3500);
      renderBoard({ scrollToBottom: false });
      return;
    }
    clearTimeout(state.pendingMergeTimer);
    state.pendingMergeKey = null;
    try {
      const res = await api('POST', `/api/members/${encodeURIComponent(name)}/merge`, { postId });
      showToast(t('toastMerged', { branch: res.branchName }));
    } catch (err) {
      showToast(err.message);
      renderBoard({ scrollToBottom: false });
    }
    return;
  }

  const revealBtn = e.target.closest('[data-blind-reveal]');
  if (revealBtn) {
    const roundId = Number(revealBtn.dataset.blindReveal);
    revealBtn.disabled = true;
    try {
      await api('POST', `/api/blind/${roundId}/reveal`, {});
      showToast(t('toastBlindRevealed'));
    } catch (err) {
      showToast(err.message);
      revealBtn.disabled = false;
    }
    return;
  }

  const critiqueBtn = e.target.closest('[data-blind-critique]');
  if (critiqueBtn) {
    const roundId = Number(critiqueBtn.dataset.blindCritique);
    critiqueBtn.disabled = true;
    try {
      const res = await api('POST', `/api/blind/${roundId}/critique`, {});
      showToast(t('toastBlindCritique', { n: (res.wokeMembers || []).length }));
    } catch (err) {
      showToast(err.message);
      critiqueBtn.disabled = false;
    }
    return;
  }

  const promoteTaskBtn = e.target.closest('[data-promote-task]');
  if (promoteTaskBtn) {
    const postId = Number(promoteTaskBtn.dataset.promoteTask);
    const post = state.posts.find((x) => x.id === postId);
    if (!post) return;
    const rawLine =
      String(post.body || '')
        .split('\n')
        .map((l) => l.replace(/^[#>*\-\d.\s]+/, '').trim())
        .find(Boolean) || `Follow-up from post #${post.id}`;
    const title = rawLine.slice(0, 96);
    const owner = post.authorEngine !== 'human' && post.authorEngine !== 'system' ? post.author : null;
    try {
      const res = await api('POST', '/api/tasks', {
        title,
        description: `From @${post.author}:\n${post.body}`,
        owner,
      });
      if (res?.task) {
        showToast(t('toastPromotedTask', { id: res.task.id }));
        document.querySelector('.tab[data-tab="tasks"]')?.click();
      }
    } catch (err) {
      showToast(err.message);
    }
    return;
  }

  const promoteMemBtn = e.target.closest('[data-promote-memory]');
  if (promoteMemBtn) {
    const postId = Number(promoteMemBtn.dataset.promoteMemory);
    const post = state.posts.find((x) => x.id === postId);
    if (!post) return;
    const snippet = String(post.body || '').trim().slice(0, 1200);
    const entry = `### Decision from @${post.author} (${fmtTimeShort(post.createdAt)})\n${snippet}`;
    try {
      await api('PUT', '/api/memory/shared', { mode: 'append', content: entry });
      showToast(t('toastPromotedMemory'));
    } catch (err) {
      showToast(err.message);
    }
  }
});

$('btn-history-close')?.addEventListener('click', () => {
  $('history-modal-backdrop')?.classList.add('hidden');
});

$('history-modal-backdrop')?.addEventListener('click', (e) => {
  if (e.target === $('history-modal-backdrop')) {
    $('history-modal-backdrop').classList.add('hidden');
  }
});

$('board-viewer-select')?.addEventListener('change', (e) => {
  state.boardViewerFilter = e.target.value || 'all';
  renderBoard({ scrollToBottom: false });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.scopePopoverOpen) {
    state.scopePopoverOpen = false;
    renderScopePopover();
  }
});

document.addEventListener('click', (e) => {
  if (
    state.scopePopoverOpen &&
    !e.target.closest('#scope-popover') &&
    !e.target.closest('#btn-scope')
  ) {
    state.scopePopoverOpen = false;
    renderScopePopover();
  }
});

$('composer-input').addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const menu = $('slash-menu');
  const menuOpen = menu && !menu.classList.contains('hidden');
  if (menuOpen) {
    const ac = getComposerAutocomplete($('composer-input'));
    const matches = ac?.items || [];
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      state.slashSelectedIdx = (state.slashSelectedIdx + 1) % Math.max(1, matches.length);
      renderSlashMenu();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      state.slashSelectedIdx = (state.slashSelectedIdx - 1 + matches.length) % Math.max(1, matches.length);
      renderSlashMenu();
      return;
    }
    if ((e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey)) && matches[state.slashSelectedIdx]) {
      e.preventDefault();
      applyAutocompleteItem(matches[state.slashSelectedIdx]);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      hideSlashMenu();
      return;
    }
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});

$('btn-steer-close').addEventListener('click', () => {
  state.steerTarget = null;
  $('steer-bar').classList.add('hidden');
});

$('btn-steer-send').addEventListener('click', async () => {
  const text = $('steer-input').value.trim();
  if (!state.steerTarget || !text) return;
  try {
    await api('POST', `/api/members/${encodeURIComponent(state.steerTarget)}/steer`, { text });
    $('steer-input').value = '';
    $('steer-bar').classList.add('hidden');
    showToast(t('toastSteered', { name: state.steerTarget }));
  } catch (err) {
    showToast(err.message);
  }
});

$('btn-pause').addEventListener('click', async () => {
  try {
    await api('PATCH', '/api/swarm', { paused: !state.swarm.paused, resetBudget: true });
  } catch (err) {
    showToast(err.message);
  }
});

$('btn-banner-resume').addEventListener('click', async () => {
  try {
    await api('PATCH', '/api/swarm', { paused: false, resetBudget: true });
  } catch (err) {
    showToast(err.message);
  }
});

$('preset-bar').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-preset]');
  if (!btn) return;
  try {
    await api('POST', '/api/preset', { preset: btn.dataset.preset, lang: state.lang });
    await bootstrap();
    showToast(t('toastPresetApplied', { preset: btn.dataset.preset }));
  } catch (err) {
    showToast(err.message);
  }
});

$('roster-list').addEventListener('mouseover', (e) => {
  const ring = e.target.closest('.ctx-ring-wrap');
  if (ring) showContextRingTooltip(ring);
});
$('roster-list').addEventListener('mouseout', (e) => {
  const ring = e.target.closest('.ctx-ring-wrap');
  if (ring && !ring.contains(e.relatedTarget)) hideContextRingTooltip();
});
$('roster-list').addEventListener('focusin', (e) => {
  const ring = e.target.closest('.ctx-ring-wrap');
  if (ring) showContextRingTooltip(ring);
});
$('roster-list').addEventListener('focusout', (e) => {
  if (e.target.closest('.ctx-ring-wrap')) hideContextRingTooltip();
});
$('roster-list').addEventListener('scroll', hideContextRingTooltip, { passive: true });

$('roster-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const { act, name } = btn.dataset;
  try {
    if (act === 'clear-error') {
      await api('PATCH', `/api/members/${encodeURIComponent(name)}`, { lastError: null });
      return;
    }
    if (act === 'dm') {
      setActiveChannel('dm', name);
      return;
    }
    if (act === 'diff') {
      openDiffModal(name);
      return;
    }
    if (act === 'steer') {
      state.steerTarget = name;
      $('steer-target-label').textContent = `${t('actSteer')} @${name}`;
      $('steer-bar').classList.remove('hidden');
      $('steer-input').focus();
      return;
    }
    if (act === 'edit') {
      const m = state.members.find((x) => x.name === name);
      if (!m) return;
      $('e-orig-name').value = m.name;
      $('e-name').value = m.name;
      renderColorSwatches('e-color-swatches', getMemberVisual(m).color);
      $('e-engine').value = m.engine;
      $('e-model').value = m.model;
      $('e-effort').value = m.effort || 'high';
      $('e-role').value = m.role || '';
      $('e-brief').value = m.brief || '';
      $('e-readonly').checked = Boolean(m.readonly);
      $('edit-modal-title').textContent = t('modalEditTitleFor', { name: m.name });
      $('edit-error').classList.add('hidden');
      updateEditModelSuggestions(false, m.nativePolicy || 'native', m.effort || 'high');
      $('edit-modal-backdrop').classList.remove('hidden');
      $('e-name').focus();
      return;
    }
    if (act === 'fork') {
      $('f-source').value = name;
      $('fork-modal-title').textContent = t('modalForkTitleFor', { name });
      $('f-name').value = `${name}-fork`;
      $('fork-error').classList.add('hidden');
      updateModelSuggestions();
      $('fork-modal-backdrop').classList.remove('hidden');
      $('f-name').focus();
      return;
    }
    if (act === 'rollover') {
      const res = await api('POST', `/api/members/${encodeURIComponent(name)}/rollover`, {
        wake: false,
      });
      if (res?.member) {
        showToast(
          t('toastRolledOver', {
            name: res.member.name,
            n: (res.member.sessionHistory || []).length,
          })
        );
      }
      return;
    }
    if (act === 'history') {
      const member = state.members.find((m) => m.name === name);
      const hist = Array.isArray(member?.sessionHistory) ? member.sessionHistory : [];
      $('history-modal-title').textContent = t('historyModalTitle', { name, n: hist.length });
      const bodyEl = $('history-modal-body');
      if (!hist.length) {
        bodyEl.innerHTML = `<p class="muted small">${escapeHtml(t('historyEmpty'))}</p>`;
      } else {
        bodyEl.innerHTML = [...hist]
          .reverse()
          .map(
            (h, idx) => `
            <div class="history-item">
              <div class="history-item-head">
                <strong>#${hist.length - idx} · ${escapeHtml(h.model || member.model)}</strong>
                <span class="muted tiny">${escapeHtml(fmtTime(h.archivedAt))}</span>
              </div>
              <div class="muted tiny">
                ${escapeHtml(
                  t('historyPeakCtx', {
                    pct: h.contextPct ?? 0,
                    n: h.compactCount ?? 0,
                    turns: h.totalTurns ?? 0,
                  })
                )}
                ${h.sessionId ? ` · <code>${escapeHtml(String(h.sessionId).slice(0, 14))}</code>` : ''}
              </div>
              ${h.summary ? `<div class="history-summary">${escapeHtml(h.summary)}</div>` : ''}
            </div>
          `
          )
          .join('');
      }
      $('history-modal-backdrop').classList.remove('hidden');
      return;
    }
    if (act === 'compact') {
      const res = await api('POST', `/api/members/${encodeURIComponent(name)}/compact`, {});
      const r = res?.result;
      showToast(
        t('toastCompacted', {
          summary: r?.ok ? `@${name} ✓` : `@${name} (${r?.error || 'done'})`,
        })
      );
      return;
    }
    // Two-step inline confirmation for dangerous member actions (kill / abort)
    if (act === 'kill' || act === 'abort') {
      const key = `${act}:${name}`;
      if (state.pendingDangerKey !== key) {
        state.pendingDangerKey = key;
        if (state.pendingDangerTimer) clearTimeout(state.pendingDangerTimer);
        state.pendingDangerTimer = setTimeout(() => {
          state.pendingDangerKey = null;
          renderRoster();
        }, 3500);
        renderRoster();
        return;
      }
      clearPendingDanger();
    }
    await api('POST', `/api/members/${encodeURIComponent(name)}/${act}`, {});
    showToast(`${act} -> @${name}`);
  } catch (err) {
    showToast(err.message);
  }
});

// Quick Role Preset click handler (both Add Member and Edit Member modals)
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-role-preset]');
  if (!btn) return;
  const preset = (state.rolePresets || []).find((p) => p.id === btn.dataset.rolePreset);
  if (!preset) return;
  const roleText = state.lang === 'zh' ? preset.roleZh : preset.role;
  if (btn.dataset.roleTarget === 'edit') {
    $('e-role').value = roleText;
    $('e-brief').value = preset.brief;
    $('e-readonly').checked = Boolean(preset.readonly);
  } else {
    $('m-role').value = roleText;
    $('m-brief').value = preset.brief;
    $('m-readonly').checked = Boolean(preset.readonly);
  }
});

// ---- Tasks, Shared Memory, Links, Diff, Turns ----

$('btn-quest-options')?.addEventListener('click', () => {
  const extra = $('quest-extra-fields');
  if (!extra) return;
  const open = extra.classList.toggle('hidden') === false;
  if (open) renderQuestPickers();
});

$('quest-extra-fields')?.addEventListener('click', (e) => {
  const aBtn = e.target.closest('[data-q-assignee]');
  if (aBtn) {
    const n = aBtn.dataset.qAssignee;
    const idx = state.questDraftAssignees.indexOf(n);
    if (idx === -1) state.questDraftAssignees.push(n);
    else state.questDraftAssignees.splice(idx, 1);
    renderQuestPickers();
    return;
  }
  const rBtn = e.target.closest('[data-q-reviewer]');
  if (rBtn) {
    const n = rBtn.dataset.qReviewer;
    const idx = state.questDraftReviewers.indexOf(n);
    if (idx === -1) state.questDraftReviewers.push(n);
    else state.questDraftReviewers.splice(idx, 1);
    renderQuestPickers();
  }
});

$('task-create-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('task-title-input').value.trim();
  if (!title) return;
  const criteria = $('task-criteria-input')?.value.trim() || '';
  try {
    await api('POST', '/api/tasks', {
      title,
      acceptanceCriteria: criteria,
      assignees: state.questDraftAssignees.length ? [...state.questDraftAssignees] : undefined,
      reviewers: state.questDraftReviewers.length ? [...state.questDraftReviewers] : undefined,
    });
    $('task-title-input').value = '';
    if ($('task-criteria-input')) $('task-criteria-input').value = '';
    state.questDraftAssignees = [];
    state.questDraftReviewers = [];
    $('quest-extra-fields')?.classList.add('hidden');
    renderQuestPickers();
  } catch (err) {
    showToast(err.message);
  }
});

$('channel-header')?.addEventListener('click', async (e) => {
  if (e.target.closest('#btn-channel-back')) {
    setActiveChannel('hall');
    return;
  }
  const appBtn = e.target.closest('[data-channel-approve]');
  if (appBtn) {
    const id = Number(appBtn.dataset.channelApprove);
    try {
      await api('POST', `/api/tasks/${id}/review`, { decision: 'approve' });
      showToast(t('toastQuestApproved', { id }));
    } catch (err) {
      showToast(err.message);
    }
    return;
  }
  const rejBtn = e.target.closest('[data-channel-reject]');
  if (rejBtn) {
    const id = Number(rejBtn.dataset.channelReject);
    switchTab('tasks');
    state.rejectingTaskId = id;
    renderTasks();
    document.querySelector(`[data-reject-input="${id}"]`)?.focus();
  }
});

$('tasks-list')?.addEventListener('click', async (e) => {
  const discussBtn = e.target.closest('[data-task-discuss]');
  if (discussBtn) {
    setActiveChannel('quest', Number(discussBtn.dataset.taskDiscuss));
    return;
  }
  const submitBtn = e.target.closest('[data-task-submit]');
  if (submitBtn) {
    const id = Number(submitBtn.dataset.taskSubmit);
    const tsk = state.tasks.find((x) => x.id === id);
    submitBtn.disabled = true;
    try {
      const res = await fetch(`/api/tasks/${id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          by: tsk?.owner || 'human',
          summary: tsk?.result || tsk?.title || '',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 422 && data?.verify) {
        showToast(t('toastQuestVerifyBlocked', { id, code: data.verify.exitCode ?? 1 }));
      } else if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      } else {
        showToast(t('toastQuestSubmitted', { id }));
      }
    } catch (err) {
      showToast(err.message);
    } finally {
      submitBtn.disabled = false;
    }
    return;
  }
  const approveBtn = e.target.closest('[data-task-approve]');
  if (approveBtn) {
    const id = Number(approveBtn.dataset.taskApprove);
    try {
      await api('POST', `/api/tasks/${id}/review`, { decision: 'approve' });
      showToast(t('toastQuestApproved', { id }));
    } catch (err) {
      showToast(err.message);
    }
    return;
  }
  const rejectBtn = e.target.closest('[data-task-reject]');
  if (rejectBtn) {
    state.rejectingTaskId = Number(rejectBtn.dataset.taskReject);
    renderTasks();
    document.querySelector(`[data-reject-input="${state.rejectingTaskId}"]`)?.focus();
    return;
  }
  if (e.target.closest('[data-reject-cancel]')) {
    state.rejectingTaskId = null;
    renderTasks();
    return;
  }
  const doneBtn = e.target.closest('[data-task-done]');
  if (doneBtn) {
    try {
      await api('PATCH', `/api/tasks/${doneBtn.dataset.taskDone}`, { status: 'done' });
    } catch (err) {
      showToast(err.message);
    }
    return;
  }
  const reopenBtn = e.target.closest('[data-task-reopen]');
  if (reopenBtn) {
    try {
      await api('PATCH', `/api/tasks/${reopenBtn.dataset.taskReopen}`, { status: 'pending' });
    } catch (err) {
      showToast(err.message);
    }
  }
});

$('tasks-list')?.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-reject-form]');
  if (!form) return;
  e.preventDefault();
  const id = Number(form.dataset.rejectForm);
  const note = form.querySelector('[data-reject-input]')?.value.trim() || '';
  try {
    await api('POST', `/api/tasks/${id}/review`, { decision: 'reject', note });
    state.rejectingTaskId = null;
    showToast(t('toastQuestRejected', { id }));
  } catch (err) {
    showToast(err.message);
  }
});

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

$('btn-shared-edit').addEventListener('click', () => {
  state.editingShared = true;
  state.sharedEditBaseRev = state.sharedMemory.rev;
  $('shared-editor').value = state.sharedMemory.content;
  $('shared-view').classList.add('hidden');
  $('shared-editor').classList.remove('hidden');
  $('btn-shared-edit').classList.add('hidden');
  $('btn-shared-save').classList.remove('hidden');
  $('btn-shared-cancel').classList.remove('hidden');
});

function closeSharedEditor() {
  state.editingShared = false;
  state.sharedEditBaseRev = null;
  $('shared-view').classList.remove('hidden');
  $('shared-editor').classList.add('hidden');
  $('btn-shared-edit').classList.remove('hidden');
  $('btn-shared-save').classList.add('hidden');
  $('btn-shared-cancel').classList.add('hidden');
}

$('btn-shared-cancel').addEventListener('click', closeSharedEditor);
$('btn-shared-save').addEventListener('click', async () => {
  try {
    const updated = await api('PUT', '/api/memory/shared', {
      mode: 'replace',
      content: $('shared-editor').value,
      expectedRev: state.sharedEditBaseRev,
    });
    state.sharedMemory = updated;
    closeSharedEditor();
    renderSharedMemory();
    showToast(t('toastSharedSaved', { rev: updated.rev }));
  } catch (err) {
    showToast(err.message);
  }
});

$('link-create-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const projectPath = $('link-path-input')?.value.trim();
  const alias = $('link-alias-input')?.value.trim() || null;
  const mode = $('link-mode-select')?.value || 'ro';
  if (!projectPath) return;
  try {
    const res = await api('POST', '/api/links', { path: projectPath, alias, mode });
    if ($('link-path-input')) $('link-path-input').value = '';
    if ($('link-alias-input')) $('link-alias-input').value = '';
    state.linkedProjects = res.links || [];
    renderLinks();
    showToast(t('toastLinked', { alias: res.link.alias, mode: res.link.mode.toUpperCase() }));
  } catch (err) {
    showToast(err.message);
  }
});

$('links-list')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-unlink]');
  if (!btn) return;
  try {
    const res = await api('DELETE', `/api/links/${encodeURIComponent(btn.dataset.unlink)}`);
    state.linkedProjects = res.links || [];
    renderLinks();
    showToast(t('toastUnlinked', { alias: btn.dataset.unlink }));
  } catch (err) {
    showToast(err.message);
  }
});

$('btn-diff-modal-close')?.addEventListener('click', closeDiffModal);
$('diff-modal-backdrop')?.addEventListener('click', (e) => {
  if (e.target === $('diff-modal-backdrop')) closeDiffModal();
});
$('diff-member-select')?.addEventListener('change', (e) => {
  state.selectedDiffMember = e.target.value;
  loadDiff(state.selectedDiffMember);
});
$('btn-diff-refresh')?.addEventListener('click', () => loadDiff(state.selectedDiffMember));
$('btn-diff-merge')?.addEventListener('click', async () => {
  if (!state.selectedDiffMember) return;
  try {
    const res = await api('POST', `/api/members/${encodeURIComponent(state.selectedDiffMember)}/merge`, {});
    showToast(t('toastMerged', { branch: res.branchName }));
    loadDiff(state.selectedDiffMember);
  } catch (err) {
    showToast(err.message);
  }
});
$('btn-diff-prune').addEventListener('click', async () => {
  try {
    const res = await api('POST', '/api/worktrees/prune', {});
    showToast(t('toastPruned', { n: res.removed.length }));
  } catch (err) {
    showToast(err.message);
  }
});
$('btn-turns-refresh')?.addEventListener('click', refreshTurns);

// ---- Add / Edit / Fork Modals ----

function openModal() {
  $('modal-error').classList.add('hidden');
  const used = new Set(state.members.filter((m) => m.status !== 'killed').map((m) => getMemberVisual(m).color));
  const nextColor = MEMBER_COLORS.find((c) => !used.has(c)) || MEMBER_COLORS[0];
  renderColorSwatches('m-color-swatches', nextColor);
  updateModelSuggestions();
  // Smart default: when a Git repo already has >=1 writable member, pre-select `worktree` to avoid file collisions
  const canWt = state.git.isGitRepo && state.git.hasCommits;
  const hasWritable = state.members.some((m) => m.status !== 'killed' && !m.readonly);
  if ($('m-workspace')) {
    $('m-workspace').value = canWt && hasWritable && !$('m-readonly')?.checked ? 'worktree' : 'inherit';
  }
  $('modal-backdrop').classList.remove('hidden');
  $('m-name').focus();
}
function closeModal() {
  $('modal-backdrop').classList.add('hidden');
}

$('m-readonly')?.addEventListener('change', (e) => {
  if (e.target.checked && $('m-workspace')) {
    $('m-workspace').value = 'inherit';
  }
});

document.addEventListener('click', (e) => {
  const sw = e.target.closest('[data-pick-color]');
  if (!sw) return;
  const color = sw.dataset.pickColor;
  const targetId = sw.dataset.colorTarget;
  const container = sw.closest('.color-swatches');
  if (targetId && $(targetId)) $(targetId).value = color;
  if (container?.id) renderColorSwatches(container.id, color);
});

$('btn-add-member').addEventListener('click', openModal);
$('btn-modal-close').addEventListener('click', closeModal);
$('btn-modal-cancel').addEventListener('click', closeModal);
$('m-engine').addEventListener('change', updateModelSuggestions);

$('btn-random-name')?.addEventListener('click', () => {
  const taken = new Set(state.members.map((m) => m.name.toLowerCase()));
  const cur = ($('m-name')?.value || '').trim().toLowerCase();
  if (cur) taken.add(cur);
  const pool = state.realisticNames?.[state.lang] || state.realisticNames?.zh || ['天狼星', '沙丘', '索拉里斯'];
  const avail = pool.filter((n) => !taken.has(n.toLowerCase()));
  const pick = avail.length ? avail[Math.floor(Math.random() * avail.length)] : pool[0];
  if ($('m-name')) {
    $('m-name').value = pick;
    $('m-name').focus();
  }
});

$('add-member-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('modal-error');
  errEl.classList.add('hidden');
  try {
    await api('POST', '/api/members', {
      name: $('m-name').value.trim() || undefined,
      lang: state.lang,
      avatarColor: $('m-avatar-color')?.value || null,
      engine: $('m-engine').value,
      model: $('m-model').value.trim() || undefined,
      effort: $('m-effort').value,
      workspaceMode: $('m-workspace').value,
      role: $('m-role').value.trim(),
      brief: $('m-brief').value.trim(),
      readonly: $('m-readonly').checked,
      nativePolicy: $('m-policy')?.value || 'native',
      wakeImmediately: $('m-wake').checked,
    });
    $('add-member-form').reset();
    closeModal();
    showToast(t('toastMemberSpawned'));
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

$('btn-edit-close').addEventListener('click', () => $('edit-modal-backdrop').classList.add('hidden'));
$('btn-edit-cancel').addEventListener('click', () => $('edit-modal-backdrop').classList.add('hidden'));
$('e-engine').addEventListener('change', () => updateEditModelSuggestions(true));

$('edit-member-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('edit-error');
  errEl.classList.add('hidden');
  const origName = $('e-orig-name').value;
  const newName = $('e-name').value.trim();
  try {
    const res = await api('PATCH', `/api/members/${encodeURIComponent(origName)}`, {
      newName: newName !== origName ? newName : undefined,
      avatarColor: $('e-avatar-color')?.value || null,
      engine: $('e-engine').value,
      model: $('e-model').value.trim(),
      effort: $('e-effort').value,
      role: $('e-role').value.trim(),
      brief: $('e-brief').value.trim(),
      readonly: $('e-readonly').checked,
      nativePolicy: $('e-policy')?.value || 'native',
    });
    $('edit-modal-backdrop').classList.add('hidden');
    await bootstrap();
    showToast(t('toastMemberUpdated', { name: res.member.name }));
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

$('btn-fork-close').addEventListener('click', () => $('fork-modal-backdrop').classList.add('hidden'));
$('btn-fork-cancel').addEventListener('click', () => $('fork-modal-backdrop').classList.add('hidden'));
$('fork-member-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('fork-error');
  errEl.classList.add('hidden');
  const source = $('f-source').value;
  try {
    const res = await api('POST', `/api/members/${encodeURIComponent(source)}/fork`, {
      name: $('f-name').value.trim(),
      workspaceMode: $('f-workspace').value,
      brief: $('f-brief').value.trim() || undefined,
      wakeImmediately: $('f-wake').checked,
    });
    $('fork-modal-backdrop').classList.add('hidden');
    showToast(
      t('toastForked', {
        src: source,
        dst: res.member.name,
        mode: res.nativeForked ? t('nativeForkLabel') : t('freshForkLabel'),
      })
    );
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeModal();
    closeProjectsModal();
    closeSettingsModal();
    hideSlashMenu();
    clearPendingDanger();
    $('edit-modal-backdrop').classList.add('hidden');
    $('fork-modal-backdrop').classList.add('hidden');
  }
});

// ---- Drag-to-Resize & Drag-to-Collapse Sidebars + Split Panes (AGY × Codex × VS Code) ----

const LEFT_MIN = 176;
const LEFT_COLLAPSE = 120;
const LEFT_MAX = 480;
const RIGHT_MIN = 250;
const RIGHT_COLLAPSE = 145;
const RIGHT_MAX = 580;

function syncSidebarControls() {
  const ws = $('single-workspace');
  if (!ws) return;
  const isNarrowPane = IS_PANE_MODE && window.innerWidth <= 780;
  const hideR = ws.classList.contains('hide-roster');
  const hideI = ws.classList.contains('hide-inspector');
  const showLeftBtnActive = isNarrowPane ? document.body.classList.contains('pane-show-roster') : !hideR;
  const showRightBtnActive = isNarrowPane ? document.body.classList.contains('pane-show-inspector') : !hideI;

  $('btn-toggle-roster')?.classList.toggle('active', showLeftBtnActive);
  $('btn-toggle-inspector')?.classList.toggle('active', showRightBtnActive);
  $('edge-grab-left')?.classList.toggle('hidden', isNarrowPane || !hideR);
  $('edge-grab-right')?.classList.toggle('hidden', isNarrowPane || !hideI);
}

function clampPanelWidths() {
  const ws = $('single-workspace');
  if (!ws) return;
  if (IS_PANE_MODE && window.innerWidth <= 780) {
    syncSidebarControls();
    return;
  }
  const stage = $('workspace-stage');
  const total = (stage?.getBoundingClientRect().width || ws.getBoundingClientRect().width || window.innerWidth);
  if (total < 400) {
    syncSidebarControls();
    return;
  }
  const minBoard = 260;
  let rW = parseFloat(ws.style.getPropertyValue('--roster-w')) || state.lastRosterW || 256;
  let iW = parseFloat(ws.style.getPropertyValue('--inspector-w')) || state.lastInspectorW || 308;
  const hideR = ws.classList.contains('hide-roster');
  const hideI = ws.classList.contains('hide-inspector');
  const maxAvail = Math.max(0, total - minBoard - 8);
  if (!hideR && !hideI && maxAvail < LEFT_MIN + RIGHT_MIN) {
    // Narrow standalone viewport: give center board room by shrinking/fitting gracefully
    const avail = Math.max(200, total - 180 - 8);
    const scale = avail / Math.max(1, rW + iW);
    rW = Math.max(140, Math.floor(rW * scale));
    iW = Math.max(160, Math.floor(avail - rW));
  } else if (!hideR && !hideI && rW + iW > maxAvail) {
    const scale = maxAvail / (rW + iW);
    rW = Math.max(LEFT_MIN, Math.floor(rW * scale));
    iW = Math.max(RIGHT_MIN, Math.floor(maxAvail - rW));
  } else {
    const avail = Math.max(200, maxAvail);
    if (!hideR) rW = Math.max(LEFT_MIN, Math.min(LEFT_MAX, Math.min(rW, avail)));
    if (!hideI) iW = Math.max(RIGHT_MIN, Math.min(RIGHT_MAX, Math.min(iW, avail)));
  }
  ws.style.setProperty('--roster-w', `${Math.round(rW)}px`);
  ws.style.setProperty('--inspector-w', `${Math.round(iW)}px`);
  syncSidebarControls();
}

function setSidebarCollapsed(side, collapsed, { persist = true } = {}) {
  const ws = $('single-workspace');
  if (!ws) return;
  if (side === 'left') {
    ws.classList.toggle('hide-roster', collapsed);
    if (!collapsed) {
      ws.style.setProperty('--roster-w', `${Math.round(state.lastRosterW || 256)}px`);
    }
    if (persist) savePanelWidths({ rosterHidden: collapsed });
  } else {
    ws.classList.toggle('hide-inspector', collapsed);
    if (!collapsed) {
      ws.style.setProperty('--inspector-w', `${Math.round(state.lastInspectorW || 308)}px`);
    }
    if (persist) savePanelWidths({ inspectorHidden: collapsed });
  }
  clampPanelWidths();
}

function loadSavedLayout() {
  if (IS_PANE_MODE) {
    syncSidebarControls();
    return;
  }
  try {
    const raw = JSON.parse(localStorage.getItem('swarm-it.panel-widths') || '{}');
    const ws = $('single-workspace');
    if (ws && Number(raw.rosterW) >= LEFT_MIN && Number(raw.rosterW) <= LEFT_MAX) {
      state.lastRosterW = Math.round(raw.rosterW);
      ws.style.setProperty('--roster-w', `${state.lastRosterW}px`);
    }
    if (ws && Number(raw.inspectorW) >= RIGHT_MIN && Number(raw.inspectorW) <= RIGHT_MAX) {
      state.lastInspectorW = Math.round(raw.inspectorW);
      ws.style.setProperty('--inspector-w', `${state.lastInspectorW}px`);
    }
    if (ws && raw.rosterHidden === true) ws.classList.add('hide-roster');
    if (ws && raw.inspectorHidden === true) ws.classList.add('hide-inspector');
    const sr = JSON.parse(localStorage.getItem('swarm-it.split-ratios') || '{}');
    if (Number(sr.col) >= 15 && Number(sr.col) <= 85) state.splitColRatio = Number(sr.col);
    if (Number(sr.row) >= 15 && Number(sr.row) <= 85) state.splitRowRatio = Number(sr.row);
  } catch {
    // Ignore storage errors
  }
  clampPanelWidths();
}

function savePanelWidths(patch) {
  if (IS_PANE_MODE) return;
  try {
    const cur = JSON.parse(localStorage.getItem('swarm-it.panel-widths') || '{}');
    localStorage.setItem('swarm-it.panel-widths', JSON.stringify({ ...cur, ...patch }));
  } catch {
    // Ignore
  }
}

function saveSplitRatios() {
  if (IS_PANE_MODE) return;
  try {
    localStorage.setItem(
      'swarm-it.split-ratios',
      JSON.stringify({ col: state.splitColRatio, row: state.splitRowRatio })
    );
  } catch {
    // Ignore
  }
}

function bindSidebarResizers() {
  const ws = $('single-workspace');
  const leftHandle = $('resize-left');
  const rightHandle = $('resize-right');
  const leftEdge = $('edge-grab-left');
  const rightEdge = $('edge-grab-right');
  const rosterPanel = ws?.querySelector('.panel-roster');
  const inspectorPanel = ws?.querySelector('.panel-inspector');

  const startDrag = (side, handleEl, startClientX, activePointerId, { fromCollapsedEdge = false } = {}) => {
    if (!ws) return;
    handleEl?.classList.add('dragging');
    document.body.classList.add('is-resizing');
    const rect = ($('workspace-stage') || ws).getBoundingClientRect();
    let moved = false;
    let hasReachedFullOpen = !fromCollapsedEdge;
    const preDragW = side === 'left' ? state.lastRosterW : state.lastInspectorW;
    const preDragHidden = side === 'left' ? ws.classList.contains('hide-roster') : ws.classList.contains('hide-inspector');

    const onMove = (ev) => {
      if (ev.pointerId !== activePointerId) return;
      if (Math.abs(ev.clientX - startClientX) > 4) moved = true;

      if (side === 'left') {
        const raw = ev.clientX - rect.left;
        const curInspector = ws.classList.contains('hide-inspector')
          ? 0
          : parseFloat(ws.style.getPropertyValue('--inspector-w')) || state.lastInspectorW || 308;
        const maxLeft = Math.max(LEFT_MIN, Math.min(LEFT_MAX, rect.width - curInspector - 268));

        if (!hasReachedFullOpen) {
          if (raw < 40) {
            if (!ws.classList.contains('hide-roster')) setSidebarCollapsed('left', true, { persist: false });
            return;
          }
          if (ws.classList.contains('hide-roster')) ws.classList.remove('hide-roster');
          const next = Math.max(LEFT_MIN, Math.min(maxLeft, raw));
          ws.style.setProperty('--roster-w', `${Math.round(next)}px`);
          state.lastRosterW = Math.round(next);
          if (raw >= LEFT_MIN) hasReachedFullOpen = true;
          syncSidebarControls();
          return;
        }

        if (raw < LEFT_COLLAPSE) {
          rosterPanel?.classList.remove('collapsing');
          if (!ws.classList.contains('hide-roster')) {
            setSidebarCollapsed('left', true, { persist: false });
          }
          return;
        }
        if (ws.classList.contains('hide-roster') && raw >= LEFT_COLLAPSE + 24) {
          ws.classList.remove('hide-roster');
        }
        if (!ws.classList.contains('hide-roster')) {
          rosterPanel?.classList.toggle('collapsing', raw < LEFT_MIN - 8);
          const next = Math.max(LEFT_MIN, Math.min(maxLeft, raw));
          ws.style.setProperty('--roster-w', `${Math.round(next)}px`);
          state.lastRosterW = Math.round(next);
          syncSidebarControls();
        }
      } else {
        const raw = rect.right - ev.clientX;
        const curRoster = ws.classList.contains('hide-roster')
          ? 0
          : parseFloat(ws.style.getPropertyValue('--roster-w')) || state.lastRosterW || 256;
        const maxRight = Math.max(RIGHT_MIN, Math.min(RIGHT_MAX, rect.width - curRoster - 268));

        if (!hasReachedFullOpen) {
          if (raw < 40) {
            if (!ws.classList.contains('hide-inspector')) setSidebarCollapsed('right', true, { persist: false });
            return;
          }
          if (ws.classList.contains('hide-inspector')) ws.classList.remove('hide-inspector');
          const next = Math.max(RIGHT_MIN, Math.min(maxRight, raw));
          ws.style.setProperty('--inspector-w', `${Math.round(next)}px`);
          state.lastInspectorW = Math.round(next);
          if (raw >= RIGHT_MIN) hasReachedFullOpen = true;
          syncSidebarControls();
          return;
        }

        if (raw < RIGHT_COLLAPSE) {
          inspectorPanel?.classList.remove('collapsing');
          if (!ws.classList.contains('hide-inspector')) {
            setSidebarCollapsed('right', true, { persist: false });
          }
          return;
        }
        if (ws.classList.contains('hide-inspector') && raw >= RIGHT_COLLAPSE + 24) {
          ws.classList.remove('hide-inspector');
        }
        if (!ws.classList.contains('hide-inspector')) {
          inspectorPanel?.classList.toggle('collapsing', raw < RIGHT_MIN - 10);
          const next = Math.max(RIGHT_MIN, Math.min(maxRight, raw));
          ws.style.setProperty('--inspector-w', `${Math.round(next)}px`);
          state.lastInspectorW = Math.round(next);
          syncSidebarControls();
        }
      }
    };

    const cleanup = () => {
      handleEl?.classList.remove('dragging');
      rosterPanel?.classList.remove('collapsing');
      inspectorPanel?.classList.remove('collapsing');
      document.body.classList.remove('is-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };

    const onCancel = (ev) => {
      if (ev.pointerId !== activePointerId) return;
      cleanup();
      if (side === 'left') state.lastRosterW = preDragW;
      else state.lastInspectorW = preDragW;
      setSidebarCollapsed(side, preDragHidden, { persist: false });
    };

    const onUp = (ev) => {
      if (ev.pointerId !== activePointerId) return;
      cleanup();

      if (fromCollapsedEdge && !moved) {
        if (side === 'left') state.lastRosterW = preDragW;
        else state.lastInspectorW = preDragW;
        setSidebarCollapsed(side, false);
        return;
      }
      if (side === 'left') {
        const hidden = ws.classList.contains('hide-roster');
        if (hidden) state.lastRosterW = preDragW;
        savePanelWidths({ rosterW: state.lastRosterW, rosterHidden: hidden });
      } else {
        const hidden = ws.classList.contains('hide-inspector');
        if (hidden) state.lastInspectorW = preDragW;
        savePanelWidths({ inspectorW: state.lastInspectorW, inspectorHidden: hidden });
      }
      syncSidebarControls();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  leftHandle?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    startDrag('left', leftHandle, e.clientX, e.pointerId);
  });
  rightHandle?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    startDrag('right', rightHandle, e.clientX, e.pointerId);
  });
  leftEdge?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    startDrag('left', leftEdge, e.clientX, e.pointerId, { fromCollapsedEdge: true });
  });
  rightEdge?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    startDrag('right', rightEdge, e.clientX, e.pointerId, { fromCollapsedEdge: true });
  });

  leftHandle?.addEventListener('dblclick', () => {
    state.lastRosterW = 256;
    setSidebarCollapsed('left', false);
    savePanelWidths({ rosterW: 256, rosterHidden: false });
  });
  rightHandle?.addEventListener('dblclick', () => {
    state.lastInspectorW = 308;
    setSidebarCollapsed('right', false);
    savePanelWidths({ inspectorW: 308, inspectorHidden: false });
  });

  $('btn-toggle-roster')?.addEventListener('click', () => {
    if (state.splitActive) return;
    if (IS_PANE_MODE && window.innerWidth <= 780) {
      document.body.classList.toggle('pane-show-roster');
      document.body.classList.remove('pane-show-inspector');
      syncSidebarControls();
    } else {
      setSidebarCollapsed('left', !ws.classList.contains('hide-roster'));
    }
  });
  $('btn-toggle-inspector')?.addEventListener('click', () => {
    if (state.splitActive) return;
    if (IS_PANE_MODE && window.innerWidth <= 780) {
      document.body.classList.toggle('pane-show-inspector');
      document.body.classList.remove('pane-show-roster');
      syncSidebarControls();
    } else {
      setSidebarCollapsed('right', !ws.classList.contains('hide-inspector'));
    }
  });
  window.addEventListener('resize', clampPanelWidths);
}

function bindSplitResizers() {
  const stage = $('split-stage');
  const grid = $('split-grid');
  const vHandle = $('split-resizer-v');
  const hHandle = $('split-resizer-h');

  const attachSplitDrag = (handle, axis) => {
    if (!handle || !stage || !grid) return;
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const activePointerId = e.pointerId;
      const preColRatio = state.splitColRatio;
      const preRowRatio = state.splitRowRatio;
      handle.classList.add('dragging');
      document.body.classList.add('is-resizing');
      if (axis === 'row') document.body.classList.add('is-resizing-row');
      const rect = stage.getBoundingClientRect();
      let collapseIdx = null;

      const effectiveLayout =
        state.splitPanes.length <= 1
          ? 'single'
          : state.splitPanes.length === 2 && state.splitLayout === 'grid'
            ? 'cols'
            : state.splitLayout;
      const canEdgeClose =
        state.splitPanes.length === 2 &&
        ((axis === 'col' && effectiveLayout === 'cols') || (axis === 'row' && effectiveLayout === 'rows'));

      const clearWillClose = () => {
        for (const el of grid.querySelectorAll('.split-pane.will-close')) {
          el.classList.remove('will-close');
        }
      };

      const onMove = (ev) => {
        if (ev.pointerId !== activePointerId) return;
        const rawPct =
          axis === 'col'
            ? ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100
            : ((ev.clientY - rect.top) / Math.max(1, rect.height)) * 100;

        clearWillClose();
        collapseIdx = null;

        let displayPct;
        if (canEdgeClose && rawPct < 10) {
          collapseIdx = 0;
          displayPct = 4;
          grid.querySelectorAll('.split-pane')[0]?.classList.add('will-close');
        } else if (canEdgeClose && rawPct > 90) {
          collapseIdx = 1;
          displayPct = 96;
          grid.querySelectorAll('.split-pane')[1]?.classList.add('will-close');
        } else {
          displayPct = Math.round(Math.max(15, Math.min(85, rawPct)) * 10) / 10;
        }

        if (axis === 'col') {
          state.splitColRatio = displayPct;
          grid.style.setProperty('--split-col', `${displayPct}%`);
          stage.style.setProperty('--split-col', `${displayPct}%`);
        } else {
          state.splitRowRatio = displayPct;
          grid.style.setProperty('--split-row', `${displayPct}%`);
          stage.style.setProperty('--split-row', `${displayPct}%`);
        }
      };

      const cleanup = () => {
        handle.classList.remove('dragging');
        clearWillClose();
        document.body.classList.remove('is-resizing', 'is-resizing-row');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
      };

      const onCancel = (ev) => {
        if (ev.pointerId !== activePointerId) return;
        cleanup();
        state.splitColRatio = preColRatio;
        state.splitRowRatio = preRowRatio;
        grid.style.setProperty('--split-col', `${preColRatio}%`);
        stage.style.setProperty('--split-col', `${preColRatio}%`);
        grid.style.setProperty('--split-row', `${preRowRatio}%`);
        stage.style.setProperty('--split-row', `${preRowRatio}%`);
      };

      const onUp = (ev) => {
        if (ev.pointerId !== activePointerId) return;
        cleanup();

        if (collapseIdx !== null && state.splitPanes[collapseIdx]) {
          const closingId = state.splitPanes[collapseIdx].id;
          state.splitPanes = state.splitPanes.filter((p) => p.id !== closingId);
          state.splitColRatio = 50;
          state.splitRowRatio = 50;
          saveSplitRatios();
          if (state.splitPanes.length === 0) {
            closeSplitWorkspace();
          } else {
            renderSplitWorkspace();
          }
          return;
        }
        saveSplitRatios();
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    });

    handle.addEventListener('dblclick', () => {
      if (axis === 'col') state.splitColRatio = 50;
      else state.splitRowRatio = 50;
      saveSplitRatios();
      renderSplitWorkspace();
    });
  };

  attachSplitDrag(vHandle, 'col');
  attachSplitDrag(hHandle, 'row');
}

// ---- Init ----
state.lang = detectInitialLang();
state.themePref = detectInitialTheme();
applyTheme(state.themePref, { persist: false });
applyStaticI18n();
loadSavedLayout();
bindSidebarResizers();
bindSplitResizers();

bootstrap()
  .then(() => {
    connectSse();
    if (!IS_PANE_MODE && urlParams.get('split') === '1') {
      const qUrls = urlParams.get('urls');
      const initialUrls = qUrls ? qUrls.split(',').filter(Boolean) : null;
      openSplitWorkspace({ initialUrls });
    }
  })
  .catch((err) => {
    showToast(`Failed to connect: ${err.message}`);
  });
