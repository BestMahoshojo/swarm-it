const WELCOME_I18N = {
  en: {
    pageTitle: 'Swarm it',
    spotlightEyebrow: 'Workspace',
    spotlightTitleIdle: 'Open or import a project',
    spotlightTitleLive: '{n} project(s) running',
    spotlightOpen: 'Open Project...',
    spotlightEnterOne: 'Open {name}',
    spotlightSplitAll: 'Split Workspace ({n})',
    secStart: 'Start',
    startOpen: 'Open Folder...',
    startNew: 'New Project Folder...',
    startManual: 'Open by Path / Options...',
    startImport: 'Import from Codex / AGY...',
    startSplit: 'Open Split Workspace...',
    btnBrowse: 'Choose...',
    btnRename: 'Rename',
    modalRenameTitle: 'Rename Project',
    lblRenameName: 'Project Name',
    btnSave: 'Save',
    confirmStopBtn: 'Confirm stop?',
    renamedToast: 'Renamed to "{name}"',
    secRecent: 'Recent',
    noRecent: 'No recent projects yet.',
    secRunning: 'Running Swarms',
    secImport: 'Import from Codex / AGY',
    fltAll: 'All',
    noImport: 'No local Codex or AGY projects discovered.',
    moreItems: 'Show {n} more...',
    lessItems: 'Show less',
    modalOpenTitle: 'Open Project Folder',
    modalNewTitle: 'New Project Folder',
    lblPath: 'Project Directory Path',
    pathPh: 'e.g. ~/code/my-app or /abs/path/to/repo',
    fillCwd: 'Use current dir',
    lblCreateDir: 'Create folder if missing',
    lblInitGit: 'Initialize git repo',
    lblPreset: 'Initial Team Setup',
    optEmpty: 'Blank (Choose roles inside)',
    optPeers: 'Peer Swarm (Gemini + Codex)',
    optCodex: 'Codex Lead',
    optAgy: 'AGY Lead',
    lblApprovals: 'Approvals',
    optSafe: 'Auto-Safe',
    optAsk: 'Ask Human',
    optAll: 'Auto-All',
    cancel: 'Cancel',
    btnOpen: 'Open Project',
    btnNewTab: 'Open in New Tab',
    launching: 'Starting...',
    refresh: 'Refresh',
    btnEnter: 'Open',
    btnStop: 'Stop',
    btnRemove: 'Remove from recent',
    btnImport: 'Import',
    liveBadge: 'Live',
    statusLeft: 'Swarm it · {n} running',
    statusRight: 'v1.0',
    themeSystem: 'Auto',
    themeLight: 'Light',
    themeDark: 'Dark',
    langToggle: '中文',
    confirmStop: 'Stop Swarm Hub for "{name}"?',
    stoppedToast: 'Stopped {name}',
    importedToast: 'Imported {name} from {source}',
  },
  zh: {
    pageTitle: 'Swarm it',
    spotlightEyebrow: '工作台',
    spotlightTitleIdle: '打开或导入项目',
    spotlightTitleLive: '{n} 个项目正在运行',
    spotlightOpen: '打开或新建项目...',
    spotlightEnterOne: '进入 {name}',
    spotlightSplitAll: '多项目分屏（{n}）',
    secStart: '开始',
    startOpen: '打开已有项目...',
    startNew: '新建项目文件夹...',
    startManual: '按路径打开 / 高级选项...',
    startImport: '从 Codex / AGY 导入...',
    startSplit: '多项目分屏工作区...',
    btnBrowse: '选择文件夹...',
    btnRename: '重命名',
    modalRenameTitle: '重命名项目',
    lblRenameName: '项目名称',
    btnSave: '保存',
    confirmStopBtn: '确认停止?',
    renamedToast: '已重命名为“{name}”',
    secRecent: '最近',
    noRecent: '暂无最近打开的项目。',
    secRunning: '运行中的项目',
    secImport: '从 Codex / AGY 导入',
    fltAll: '全部',
    noImport: '未发现本机 Codex 或 AGY 项目。',
    moreItems: '展开其余 {n} 项...',
    lessItems: '收起',
    modalOpenTitle: '打开已有项目',
    modalNewTitle: '新建项目文件夹',
    lblPath: '项目目录路径',
    pathPh: '例如 ~/code/my-app 或本地绝对路径',
    fillCwd: '填入当前目录',
    lblCreateDir: '目录不存在时自动创建',
    lblInitGit: '自动初始化 Git 仓库',
    lblPreset: '初始团队方式',
    optEmpty: '空白进入（进项目后再自选角色）',
    optPeers: '无主平权双人组（Gemini + Codex）',
    optCodex: 'Codex 主导',
    optAgy: 'AGY 主导',
    lblApprovals: '审批策略',
    optSafe: '安全自动',
    optAsk: '人工审批',
    optAll: '全部放行',
    cancel: '取消',
    btnOpen: '启动并进入',
    btnNewTab: '新标签打开',
    launching: '启动中...',
    refresh: '刷新',
    btnEnter: '进入',
    btnStop: '停止',
    btnRemove: '从最近记录移除',
    btnImport: '导入',
    liveBadge: '运行中',
    statusLeft: 'Swarm it · {n} 运行中',
    statusRight: 'v1.0',
    themeSystem: '系统',
    themeLight: '白天',
    themeDark: '黑夜',
    langToggle: 'EN',
    confirmStop: '确认停止项目 "{name}" 的 Swarm Hub？',
    stoppedToast: '已停止 {name}',
    importedToast: '已从 {source} 导入 {name}',
  },
};

const $ = (id) => document.getElementById(id);

const state = {
  lang: 'zh',
  themePref: 'system',
  cwd: '',
  homeDir: '',
  runningProjects: [],
  recentProjects: [],
  discoveredProjects: { codex: [], agy: [], all: [] },
  importFilter: 'all',
  importExpanded: false,
  modalMode: 'open', // 'open' | 'new'
};

function detectLang() {
  try {
    const saved = localStorage.getItem('swarm-it.lang');
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {}
  return /^zh\b/i.test(navigator.language || '') ? 'zh' : 'en';
}

function detectTheme() {
  try {
    const saved = localStorage.getItem('swarm-it.theme');
    if (saved === 'system' || saved === 'light' || saved === 'dark') return saved;
  } catch {}
  return 'system';
}

function t(key, vars = null) {
  let str = WELCOME_I18N[state.lang]?.[key] ?? WELCOME_I18N.en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) str = str.replaceAll(`{${k}}`, String(v ?? ''));
  }
  return str;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTildePath(fullPath, { parentOnly = false } = {}) {
  let p = String(fullPath || '');
  if (parentOnly) {
    const idx = p.lastIndexOf('/');
    if (idx > 0) p = p.slice(0, idx);
    else if (idx === 0) p = '/';
  }
  if (state.homeDir && p === state.homeDir) return '~';
  if (state.homeDir && p.startsWith(`${state.homeDir}/`)) {
    return `~${p.slice(state.homeDir.length)}`;
  }
  return p;
}

const lightMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
function applyTheme(pref, persist = true) {
  state.themePref = pref === 'light' || pref === 'dark' ? pref : 'system';
  const resolved =
    state.themePref === 'system'
      ? lightMedia && lightMedia.matches
        ? 'light'
        : 'dark'
      : state.themePref;
  document.documentElement.setAttribute('data-theme', resolved);
  if (persist) {
    try {
      localStorage.setItem('swarm-it.theme', state.themePref);
    } catch {}
  }
  const key =
    state.themePref === 'light'
      ? 'themeLight'
      : state.themePref === 'dark'
        ? 'themeDark'
        : 'themeSystem';
  const label = $('theme-label');
  if (label) label.textContent = t(key);
  const icon = $('theme-icon');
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
}

if (lightMedia) {
  const onChange = () => {
    if (state.themePref === 'system') applyTheme('system', false);
  };
  if (lightMedia.addEventListener) lightMedia.addEventListener('change', onChange);
  else if (lightMedia.addListener) lightMedia.addListener(onChange);
}

let toastTimer;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
}

async function api(method, pathname, body) {
  const res = await fetch(pathname, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let modalOpenerEl = null;
function openProjectModal(mode = 'open') {
  modalOpenerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  state.modalMode = mode;
  $('w-error').classList.add('hidden');
  $('modal-open-title').textContent = mode === 'new' ? t('modalNewTitle') : t('modalOpenTitle');
  $('w-create-dir').checked = mode === 'new';
  $('w-init-git').checked = mode === 'new';
  const canFillCwd = state.cwd && state.cwd !== state.homeDir && state.cwd !== '/';
  $('btn-fill-cwd').classList.toggle('hidden', !canFillCwd);
  document.querySelector('.welcome-shell')?.setAttribute('inert', '');
  $('welcome-open-modal').classList.remove('hidden');
  $('w-path').focus();
}

function closeProjectModal() {
  $('welcome-open-modal').classList.add('hidden');
  document.querySelector('.welcome-shell')?.removeAttribute('inert');
  modalOpenerEl?.focus?.();
  modalOpenerEl = null;
}

function renderStaticText() {
  document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
  document.title = t('pageTitle');
  $('lbl-refresh').textContent = t('refresh');
  $('spotlight-eyebrow').textContent = t('spotlightEyebrow');
  $('sec-start').textContent = t('secStart');
  $('lbl-start-open').textContent = t('startOpen');
  $('lbl-start-new').textContent = t('startNew');
  $('lbl-start-manual').textContent = t('startManual');
  $('lbl-start-import').textContent = t('startImport');
  $('lbl-start-split').textContent = t('startSplit');
  $('btn-w-browse').textContent = t('btnBrowse');
  $('modal-rename-title').textContent = t('modalRenameTitle');
  $('lbl-wr-name').textContent = t('lblRenameName');
  $('btn-wr-cancel').textContent = t('cancel');
  $('btn-wr-save').textContent = t('btnSave');
  $('sec-recent').textContent = t('secRecent');
  $('sec-running').textContent = t('secRunning');
  $('sec-import').textContent = t('secImport');
  $('flt-all').textContent = t('fltAll');
  $('modal-open-title').textContent = state.modalMode === 'new' ? t('modalNewTitle') : t('modalOpenTitle');
  $('lbl-path').textContent = t('lblPath');
  $('w-path').placeholder = t('pathPh');
  $('btn-fill-cwd').textContent = t('fillCwd');
  $('lbl-create-dir').textContent = t('lblCreateDir');
  $('lbl-init-git').textContent = t('lblInitGit');
  $('lbl-preset').textContent = t('lblPreset');
  $('opt-empty').textContent = t('optEmpty');
  $('opt-peers').textContent = t('optPeers');
  $('opt-codex').textContent = t('optCodex');
  $('opt-agy').textContent = t('optAgy');
  $('btn-w-modal-cancel').textContent = t('cancel');
  $('btn-w-open').textContent = t('btnOpen');
  $('btn-w-newtab').textContent = t('btnNewTab');
  $('status-right').innerHTML = t('statusRight');
  $('btn-lang').textContent = t('langToggle');
  applyTheme(state.themePref, false);
}

function getFilteredImportItems() {
  return state.importFilter === 'codex'
    ? state.discoveredProjects.codex || []
    : state.importFilter === 'agy'
      ? state.discoveredProjects.agy || []
      : state.discoveredProjects.all || [];
}

function openSplitAll() {
  if (state.runningProjects.length < 2) return;
  const first = state.runningProjects[0];
  const urls = state.runningProjects.slice(0, 4).map((p) => p.url).join(',');
  window.location.href = `${first.url}/?split=1&urls=${encodeURIComponent(urls)}`;
}

function renderAll() {
  const nRun = state.runningProjects.length;
  $('act-open-split').classList.toggle('hidden', nRun < 2);

  // Spotlight CTA adapts smoothly to live state
  $('spotlight-title').textContent = nRun > 0 ? t('spotlightTitleLive', { n: nRun }) : t('spotlightTitleIdle');
  const pri = $('btn-spotlight-primary');
  const sec = $('btn-spotlight-secondary');
  if (nRun >= 2) {
    pri.textContent = t('spotlightSplitAll', { n: nRun });
    pri.dataset.action = 'split';
    sec.textContent = t('spotlightOpen');
    sec.classList.remove('hidden');
  } else if (nRun === 1) {
    pri.textContent = t('spotlightEnterOne', { name: state.runningProjects[0].name });
    pri.dataset.action = 'enter-one';
    sec.textContent = t('spotlightOpen');
    sec.classList.remove('hidden');
  } else {
    pri.textContent = t('spotlightOpen');
    pri.dataset.action = 'open';
    sec.classList.add('hidden');
  }

  // Bottom status bar
  $('status-left').textContent = t('statusLeft', { n: nRun });
  $('status-dot').className = nRun > 0 ? 'live-dot ok' : 'live-dot';

  // 1. Recent Projects (VS Code single-line style: blue name + muted ~/parent)
  const recEl = $('recent-list');
  recEl.innerHTML = '';
  if (!state.recentProjects.length) {
    recEl.innerHTML = `<div class="muted small">${escapeHtml(t('noRecent'))}</div>`;
  } else {
    for (const r of state.recentProjects.slice(0, 10)) {
      const row = document.createElement('div');
      row.className = 'welcome-recent-row';
      const parentText = formatTildePath(r.projectRoot, { parentOnly: true });
      const liveDot = r.alreadyRunning ? '<span class="live-dot ok"></span>' : '';
      const mainTag =
        r.alreadyRunning && r.liveUrl
          ? `<a class="welcome-recent-main" href="${escapeHtml(r.liveUrl)}" title="${escapeHtml(r.projectRoot)}">
               <span class="welcome-recent-name">${liveDot}${escapeHtml(r.name)}</span>
               <span class="welcome-recent-path">${escapeHtml(parentText)}</span>
             </a>`
          : `<button type="button" class="welcome-recent-main" data-reopen-root="${escapeHtml(r.projectRoot)}" title="${escapeHtml(r.projectRoot)}">
               <span class="welcome-recent-name">${escapeHtml(r.name)}</span>
               <span class="welcome-recent-path">${escapeHtml(parentText)}</span>
             </button>`;
      row.innerHTML = `
        ${mainTag}
        <button type="button" class="welcome-recent-del" data-rename-root="${escapeHtml(r.projectRoot)}" data-rename-name="${escapeHtml(r.name)}" title="${escapeHtml(t('btnRename'))}">✎</button>
        <button type="button" class="welcome-recent-del" data-del-recent="${escapeHtml(r.projectRoot)}" title="${escapeHtml(t('btnRemove'))}">✕</button>
      `;
      recEl.appendChild(row);
    }
  }

  // 2. Running Swarms (compact live cards)
  $('sec-running-wrap').classList.toggle('hidden', nRun === 0);
  $('running-count').textContent = String(nRun);
  const runEl = $('running-list');
  runEl.innerHTML = '';
  for (const p of state.runningProjects) {
    const card = document.createElement('div');
    card.className = 'walkthrough-card source-live';
    const port = p.url ? p.url.replace(/^https?:\/\/[^:]+:/, ':') : '';
    card.innerHTML = `
      <div class="walkthrough-info">
        <div class="walkthrough-title-row">
          <span class="live-dot ok"></span>
          <span class="walkthrough-name">${escapeHtml(p.name)}</span>
          ${port ? `<span class="pill pill-xs pill-muted" style="font-family:var(--mono)">${escapeHtml(port)}</span>` : ''}
        </div>
        <div class="walkthrough-path" title="${escapeHtml(p.projectRoot)}">${escapeHtml(formatTildePath(p.projectRoot))}</div>
      </div>
      <div class="walkthrough-actions">
        <a class="btn btn-primary btn-xs" href="${escapeHtml(p.url)}">${escapeHtml(t('btnEnter'))}</a>
        <button type="button" class="btn btn-ghost btn-xs" data-rename-root="${escapeHtml(p.projectRoot)}" data-rename-name="${escapeHtml(p.name)}" title="${escapeHtml(t('btnRename'))}">✎</button>
        <button type="button" class="btn btn-ghost btn-xs" data-stop-url="${escapeHtml(p.url)}" data-stop-root="${escapeHtml(p.projectRoot)}" data-stop-pid="${escapeHtml(p.pid)}" data-stop-name="${escapeHtml(p.name)}">${escapeHtml(t('btnStop'))}</button>
      </div>
    `;
    runEl.appendChild(card);
  }

  // 3. Import from Codex / AGY (VS Code Walkthrough-style sleek horizontal cards)
  for (const btn of document.querySelectorAll('[data-filter]')) {
    btn.classList.toggle('active', btn.dataset.filter === state.importFilter);
  }
  const items = getFilteredImportItems();
  const visible = state.importExpanded ? items : items.slice(0, 6);
  const impEl = $('import-list');
  impEl.innerHTML = '';
  if (!items.length) {
    impEl.innerHTML = `<div class="muted small">${escapeHtml(t('noImport'))}</div>`;
  } else {
    visible.forEach((item, idx) => {
      const card = document.createElement('div');
      card.className = `walkthrough-card source-${escapeHtml(item.source)}`;
      card.innerHTML = `
        <div class="walkthrough-info">
          <div class="walkthrough-title-row">
            <span class="pill pill-xs pill-${escapeHtml(item.source)}">${item.source === 'codex' ? 'Codex' : 'AGY'}</span>
            <span class="walkthrough-name">${escapeHtml(item.name)}</span>
            ${item.alreadyRunning ? `<span class="pill pill-xs pill-ok">${escapeHtml(t('liveBadge'))}</span>` : ''}
            ${item.sessionId ? `<span class="muted tiny" style="font-family:var(--mono)">#${escapeHtml(item.sessionId.slice(0, 7))}</span>` : ''}
          </div>
          <div class="walkthrough-path" title="${escapeHtml(item.projectRoot)}">${escapeHtml(formatTildePath(item.projectRoot))}</div>
        </div>
        <div class="walkthrough-actions">
          ${
            item.alreadyRunning && item.liveUrl
              ? `<a class="btn btn-primary btn-xs" href="${escapeHtml(item.liveUrl)}">${escapeHtml(t('btnEnter'))}</a>`
              : `<button type="button" class="btn btn-secondary btn-xs" data-imp-idx="${idx}">${escapeHtml(t('btnImport'))}</button>`
          }
        </div>
      `;
      impEl.appendChild(card);
    });
  }

  const moreWrap = $('import-more-wrap');
  const moreBtn = $('btn-import-more');
  if (items.length > 6) {
    moreWrap.classList.remove('hidden');
    moreBtn.textContent = state.importExpanded ? t('lessItems') : t('moreItems', { n: items.length - 6 });
  } else {
    moreWrap.classList.add('hidden');
  }
}

async function refresh() {
  const data = await api('GET', '/api/launcher/state');
  const qCwd = new URLSearchParams(window.location.search).get('cwd');
  state.cwd = qCwd || data.cwd || '';
  state.homeDir = data.homeDir || '';
  state.runningProjects = data.runningProjects || [];
  state.recentProjects = data.recentProjects || [];
  state.discoveredProjects = data.discoveredProjects || { codex: [], agy: [], all: [] };
  renderAll();
}

async function launchProject({ projectPath, createDir, initGit, preset, approvalMode, newTab = false }) {
  const errEl = $('w-error');
  errEl.classList.add('hidden');
  const popup = newTab ? window.open('about:blank', '_blank') : null;
  const openBtn = $('btn-w-open');
  openBtn.disabled = true;
  const prev = openBtn.textContent;
  openBtn.textContent = t('launching');
  try {
    const res = await api('POST', '/api/projects/spawn', {
      projectPath,
      createDir,
      initGit,
      preset,
      approvalMode,
    });
    if (res.project?.url) {
      if (newTab) {
        if (popup && !popup.closed) popup.location.href = res.project.url;
        else window.open(res.project.url, '_blank');
        closeProjectModal();
        await refresh();
      } else {
        window.location.href = res.project.url;
      }
    } else if (popup && !popup.closed) {
      popup.close();
    }
  } catch (err) {
    if (popup && !popup.closed) popup.close();
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
    if ($('welcome-open-modal').classList.contains('hidden')) {
      showToast(err.message);
    }
  } finally {
    openBtn.disabled = false;
    openBtn.textContent = prev;
  }
}

// ---- Events ----

$('btn-theme').addEventListener('click', () => {
  const order = ['system', 'light', 'dark'];
  applyTheme(order[(order.indexOf(state.themePref) + 1) % order.length], true);
});

$('btn-lang').addEventListener('click', () => {
  state.lang = state.lang === 'zh' ? 'en' : 'zh';
  try {
    localStorage.setItem('swarm-it.lang', state.lang);
  } catch {}
  renderStaticText();
  renderAll();
});

$('btn-welcome-refresh').addEventListener('click', () => refresh().catch((e) => showToast(e.message)));

async function pickFolderAndOpen({ promptText, launchImmediately = true, initGit = false } = {}) {
  try {
    const res = await api('POST', '/api/pick-folder', {
      prompt: promptText || (state.lang === 'zh' ? '选择项目文件夹' : 'Select Project Folder'),
    });
    if (res.cancelled || !res.path) return;
    if (launchImmediately) {
      await launchProject({
        projectPath: res.path,
        createDir: false,
        initGit,
        preset: 'empty',
        approvalMode: null,
        newTab: false,
      });
    } else {
      $('w-path').value = res.path;
      $('w-path').focus();
    }
  } catch (err) {
    showToast(err.message);
  }
}

let renameOpenerEl = null;
function openRenameModal(projectRoot, currentName) {
  renameOpenerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  $('wr-error').classList.add('hidden');
  $('wr-root').value = projectRoot;
  $('wr-name').value = currentName || '';
  document.querySelector('.welcome-shell')?.setAttribute('inert', '');
  $('welcome-rename-modal').classList.remove('hidden');
  $('wr-name').focus();
  $('wr-name').select();
}

function closeRenameModal() {
  $('welcome-rename-modal').classList.add('hidden');
  document.querySelector('.welcome-shell')?.removeAttribute('inert');
  renameOpenerEl?.focus?.();
  renameOpenerEl = null;
}

$('btn-spotlight-primary').addEventListener('click', (e) => {
  const act = e.currentTarget.dataset.action;
  if (act === 'split') openSplitAll();
  else if (act === 'enter-one' && state.runningProjects[0]?.url) {
    window.location.href = state.runningProjects[0].url;
  } else {
    pickFolderAndOpen({ launchImmediately: true });
  }
});

$('btn-spotlight-secondary').addEventListener('click', () => pickFolderAndOpen({ launchImmediately: true }));
$('act-open-folder').addEventListener('click', () => pickFolderAndOpen({ launchImmediately: true }));
$('act-new-folder').addEventListener('click', () =>
  pickFolderAndOpen({
    promptText: state.lang === 'zh' ? '选择或新建项目文件夹' : 'Select or Create Project Folder',
    launchImmediately: true,
    initGit: true,
  })
);
$('act-open-manual').addEventListener('click', () => openProjectModal('open'));
$('btn-w-browse').addEventListener('click', () => pickFolderAndOpen({ launchImmediately: false }));
$('act-open-split').addEventListener('click', openSplitAll);
$('act-import-jump').addEventListener('click', () => {
  $('sec-import-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

$('btn-w-modal-close').addEventListener('click', closeProjectModal);
$('btn-w-modal-cancel').addEventListener('click', closeProjectModal);
$('welcome-open-modal').addEventListener('click', (e) => {
  if (e.target === $('welcome-open-modal')) closeProjectModal();
});
$('btn-wr-close').addEventListener('click', closeRenameModal);
$('btn-wr-cancel').addEventListener('click', closeRenameModal);
$('welcome-rename-modal').addEventListener('click', (e) => {
  if (e.target === $('welcome-rename-modal')) closeRenameModal();
});
$('welcome-rename-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('wr-error');
  errEl.classList.add('hidden');
  const projectRoot = $('wr-root').value;
  const name = $('wr-name').value.trim();
  if (!name) return;
  try {
    await api('POST', '/api/launcher/rename', { projectRoot, name });
    closeRenameModal();
    showToast(t('renamedToast', { name }));
    await refresh();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeProjectModal();
    closeRenameModal();
  }
});

$('btn-fill-cwd').addEventListener('click', () => {
  $('w-path').value = state.cwd;
  $('w-path').focus();
});

$('welcome-open-form').addEventListener('submit', (e) => {
  e.preventDefault();
  launchProject({
    projectPath: $('w-path').value.trim(),
    createDir: $('w-create-dir').checked,
    initGit: $('w-init-git').checked,
    preset: $('w-preset').value,
    approvalMode: null,
    newTab: false,
  });
});

$('btn-w-newtab').addEventListener('click', () => {
  const p = $('w-path').value.trim();
  if (!p) {
    $('w-path').focus();
    return;
  }
  launchProject({
    projectPath: p,
    createDir: $('w-create-dir').checked,
    initGit: $('w-init-git').checked,
    preset: $('w-preset').value,
    approvalMode: null,
    newTab: true,
  });
});

let pendingStopKey = null;
let pendingStopTimer = null;

$('running-list').addEventListener('click', async (e) => {
  const ren = e.target.closest('[data-rename-root]');
  if (ren) {
    openRenameModal(ren.dataset.renameRoot, ren.dataset.renameName);
    return;
  }
  const btn = e.target.closest('[data-stop-url]');
  if (!btn) return;
  const name = btn.dataset.stopName;
  const key = btn.dataset.stopUrl;
  if (pendingStopKey !== key) {
    pendingStopKey = key;
    btn.classList.add('confirming');
    btn.textContent = t('confirmStopBtn');
    clearTimeout(pendingStopTimer);
    pendingStopTimer = setTimeout(() => {
      pendingStopKey = null;
      renderAll();
    }, 3500);
    return;
  }
  clearTimeout(pendingStopTimer);
  pendingStopKey = null;
  try {
    await api('POST', '/api/projects/stop', {
      url: btn.dataset.stopUrl,
      projectRoot: btn.dataset.stopRoot,
      pid: Number(btn.dataset.stopPid),
    });
    showToast(t('stoppedToast', { name }));
    await refresh();
  } catch (err) {
    showToast(err.message);
  }
});

$('recent-list').addEventListener('click', async (e) => {
  const ren = e.target.closest('[data-rename-root]');
  if (ren) {
    openRenameModal(ren.dataset.renameRoot, ren.dataset.renameName);
    return;
  }
  const del = e.target.closest('[data-del-recent]');
  if (del) {
    await api('DELETE', '/api/launcher/recent', { projectRoot: del.dataset.delRecent }).catch(() => {});
    await refresh();
    return;
  }
  const openBtn = e.target.closest('[data-reopen-root]');
  if (openBtn) {
    await launchProject({
      projectPath: openBtn.dataset.reopenRoot,
      createDir: false,
      initGit: false,
      preset: 'empty',
      approvalMode: null,
      newTab: false,
    });
  }
});

document.querySelectorAll('[data-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.importFilter = btn.dataset.filter;
    state.importExpanded = false;
    renderAll();
  });
});

$('btn-import-more').addEventListener('click', () => {
  state.importExpanded = !state.importExpanded;
  renderAll();
});

$('import-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-imp-idx]');
  if (!btn) return;
  const items = getFilteredImportItems();
  const item = items[Number(btn.dataset.impIdx)];
  if (!item) return;
  btn.disabled = true;
  const prev = btn.textContent;
  btn.textContent = t('launching');
  try {
    const res = await api('POST', '/api/projects/import', {
      projectPath: item.projectRoot,
      importFrom: item.source,
      importSession: item.sessionId,
      importTitle: item.title,
    });
    showToast(t('importedToast', { name: res.project.name, source: item.source.toUpperCase() }));
    if (res.project?.url) window.location.href = res.project.url;
  } catch (err) {
    showToast(err.message);
    btn.disabled = false;
    btn.textContent = prev;
  }
});

state.lang = detectLang();
state.themePref = detectTheme();
renderStaticText();
refresh().catch((e) => showToast(e.message));
