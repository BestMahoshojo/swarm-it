const WELCOME_I18N = {
  en: {
    pageTitle: 'Swarm it — Welcome Home',
    subtitle: 'Peer-equal Gemini (AGY) × GPT (Codex) multi-project workspace launcher',
    heroTitle: 'Start or Open a Project',
    heroDesc:
      'Pick a folder to launch a dedicated Swarm Hub. Fresh projects start blank (no leader, no forced roles) — or import an existing Codex / AGY project with its original AI as Leader.',
    lblPath: 'Project Directory Path',
    pathPh: 'e.g. ~/code/my-app or /abs/path/to/repo',
    fillCwd: 'Use current dir',
    lblCreateDir: 'Create folder if missing',
    lblInitGit: 'Initialize git repo',
    lblPreset: 'Initial Team Setup',
    optEmpty: 'Blank (Choose roles inside)',
    optPeers: 'Peer Swarm (Gemini + Codex, no Leader)',
    optCodex: 'Codex Lead',
    optAgy: 'AGY Lead',
    lblApprovals: 'Approvals',
    optSafe: 'Auto-Safe',
    optAsk: 'Ask Human',
    optAll: 'Auto-All',
    btnOpen: 'Open Project',
    btnNewTab: 'Open in New Tab',
    launching: 'Starting...',
    refresh: 'Refresh',
    splitAll: '⊞ Open All in Split View',
    secRunning: 'Running Swarm Projects',
    noRunning: 'No running Swarm projects right now. Open or import one to begin.',
    secRecent: 'Recent Projects',
    noRecent: 'No recent Swarm projects yet.',
    secImport: 'Import from Codex / AGY',
    importNote:
      'Discovered from local ~/.codex and ~/.gemini/antigravity. Imported projects automatically set the original AI as default Leader and attach its native session.',
    fltAll: 'All',
    noImport: 'No local Codex or AGY projects discovered.',
    btnEnter: 'Open',
    btnSplit: 'Split ⊞',
    btnStop: 'Stop',
    btnReopen: 'Resume',
    btnRemove: 'Remove',
    btnImport: 'Import (AI Lead)',
    liveBadge: 'LIVE',
    tipsTitle: 'Quick Terminal Shortcuts',
    tipsHtml:
      '<code>swarmit up</code> Welcome Home · <code>swarmit up .</code> Open cwd · <code>swarmit attach --split</code> tmux multi-pane · <code>Ctrl+B % / "</code> Split · <code>swarmit down all</code> Stop all',
    themeSystem: '◐ Auto',
    themeLight: '☀ Light',
    themeDark: '☾ Dark',
    langToggle: '中文',
    confirmStop: 'Stop Swarm Hub for "{name}"?',
    stoppedToast: 'Stopped {name}',
    importedToast: 'Imported {name} from {source}',
  },
  zh: {
    pageTitle: 'Swarm it — 项目启动主页',
    subtitle: 'Gemini (AGY) × GPT (Codex) 多项目协作启动大厅',
    heroTitle: '打开或新建项目',
    heroDesc:
      '选择一个项目目录启动独立 Swarm Hub。新建项目默认空白进入（无 Leader、不擅自划角色），进入后再按需组队；也可直接导入本机 Codex / AGY 项目并保留原 AI 为默认 Leader。',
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
    btnOpen: '启动并进入',
    btnNewTab: '新标签打开',
    launching: '启动中...',
    refresh: '刷新',
    splitAll: '⊞ 一键多项目分屏',
    secRunning: '运行中的 Swarm 项目',
    noRunning: '当前没有运行中的项目，可在左侧打开/新建或下方导入。',
    secRecent: '最近打开的项目',
    noRecent: '暂无最近打开记录。',
    secImport: '从 Codex / AGY 导入项目',
    importNote:
      '自动扫描本机 ~/.codex 与 ~/.gemini/antigravity；导入后自动将原 AI 设为默认 Leader 并续接原生会话 ID。',
    fltAll: '全部',
    noImport: '未发现本机 Codex 或 AGY 项目。',
    btnEnter: '进入看板',
    btnSplit: '分屏 ⊞',
    btnStop: '停止',
    btnReopen: '重新打开',
    btnRemove: '移除记录',
    btnImport: '导入（原 AI 主导）',
    liveBadge: '运行中',
    tipsTitle: '常用终端快捷方式',
    tipsHtml:
      '<code>swarmit up</code> 启动主页 · <code>swarmit up .</code> 打开当前目录 · <code>swarmit attach --split</code> tmux 多窗格分屏 · <code>Ctrl+B % / "</code> 分屏 · <code>swarmit down all</code> 全部停止',
    themeSystem: '◐ 系统',
    themeLight: '☀ 白天',
    themeDark: '☾ 黑夜',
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
  $('btn-theme').textContent = t(key);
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

function renderStaticText() {
  document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
  document.title = t('pageTitle');
  $('welcome-subtitle').textContent = t('subtitle');
  $('hero-title').textContent = t('heroTitle');
  $('hero-desc').textContent = t('heroDesc');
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
  $('lbl-approvals').textContent = t('lblApprovals');
  $('opt-safe').textContent = t('optSafe');
  $('opt-ask').textContent = t('optAsk');
  $('opt-all').textContent = t('optAll');
  $('btn-w-open').textContent = t('btnOpen');
  $('btn-w-newtab').textContent = t('btnNewTab');
  $('btn-welcome-refresh').textContent = t('refresh');
  $('btn-welcome-split').textContent = t('splitAll');
  $('sec-running').textContent = t('secRunning');
  $('sec-recent').textContent = t('secRecent');
  $('sec-import').textContent = t('secImport');
  $('import-note').textContent = t('importNote');
  $('flt-all').textContent = t('fltAll');
  $('tips-title').textContent = t('tipsTitle');
  $('tips-body').innerHTML = t('tipsHtml');
  $('btn-lang').textContent = t('langToggle');
  applyTheme(state.themePref, false);
}

function renderAll() {
  // Show quick "Use current dir" button only when cwd is not $HOME
  const canFillCwd = state.cwd && state.cwd !== state.homeDir && state.cwd !== '/';
  $('btn-fill-cwd').classList.toggle('hidden', !canFillCwd);

  // Split all button when 2+ hubs are live
  $('btn-welcome-split').classList.toggle('hidden', state.runningProjects.length < 2);

  // 1. Running Swarms
  $('running-count').textContent = String(state.runningProjects.length);
  const runEl = $('running-list');
  runEl.innerHTML = '';
  if (!state.runningProjects.length) {
    runEl.innerHTML = `<div class="muted small">${escapeHtml(t('noRunning'))}</div>`;
  } else {
    for (const p of state.runningProjects) {
      const row = document.createElement('div');
      row.className = 'project-row';
      row.innerHTML = `
        <div class="project-row-info">
          <div>
            <strong>${escapeHtml(p.name)}</strong>
            <span class="pill pill-xs pill-ok">${escapeHtml(t('liveBadge'))}</span>
            <span class="muted tiny" style="margin-left:4px">${escapeHtml(p.url)}</span>
          </div>
          <div class="muted tiny" style="font-family:var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(p.projectRoot)}</div>
        </div>
        <div class="project-row-actions">
          <a class="btn btn-primary btn-xs" href="${escapeHtml(p.url)}" style="text-decoration:none">${escapeHtml(t('btnEnter'))}</a>
          <button class="btn btn-danger btn-xs" data-stop-url="${escapeHtml(p.url)}" data-stop-root="${escapeHtml(p.projectRoot)}" data-stop-pid="${escapeHtml(p.pid)}" data-stop-name="${escapeHtml(p.name)}">${escapeHtml(t('btnStop'))}</button>
        </div>
      `;
      runEl.appendChild(row);
    }
  }

  // 2. Recent Projects
  $('recent-count').textContent = String(state.recentProjects.length);
  const recEl = $('recent-list');
  recEl.innerHTML = '';
  if (!state.recentProjects.length) {
    recEl.innerHTML = `<div class="muted small">${escapeHtml(t('noRecent'))}</div>`;
  } else {
    for (const r of state.recentProjects) {
      const row = document.createElement('div');
      row.className = 'project-row';
      row.innerHTML = `
        <div class="project-row-info">
          <div>
            <strong>${escapeHtml(r.name)}</strong>
            ${r.alreadyRunning ? `<span class="pill pill-xs pill-ok">${escapeHtml(t('liveBadge'))}</span>` : ''}
          </div>
          <div class="muted tiny" style="font-family:var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(r.projectRoot)}</div>
        </div>
        <div class="project-row-actions">
          ${
            r.alreadyRunning && r.liveUrl
              ? `<a class="btn btn-primary btn-xs" href="${escapeHtml(r.liveUrl)}" style="text-decoration:none">${escapeHtml(t('btnEnter'))}</a>`
              : `<button class="btn btn-secondary btn-xs" data-reopen-root="${escapeHtml(r.projectRoot)}">${escapeHtml(t('btnReopen'))}</button>`
          }
          <button class="btn btn-ghost btn-xs" data-del-recent="${escapeHtml(r.projectRoot)}" title="${escapeHtml(t('btnRemove'))}">✕</button>
        </div>
      `;
      recEl.appendChild(row);
    }
  }

  // 3. Discovered Codex & AGY Projects
  for (const btn of document.querySelectorAll('[data-filter]')) {
    btn.classList.toggle('btn-primary', btn.dataset.filter === state.importFilter);
    btn.classList.toggle('btn-secondary', btn.dataset.filter !== state.importFilter);
  }
  const items =
    state.importFilter === 'codex'
      ? state.discoveredProjects.codex || []
      : state.importFilter === 'agy'
        ? state.discoveredProjects.agy || []
        : state.discoveredProjects.all || [];
  const impEl = $('import-list');
  impEl.innerHTML = '';
  if (!items.length) {
    impEl.innerHTML = `<div class="muted small">${escapeHtml(t('noImport'))}</div>`;
  } else {
    items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'project-row';
      row.innerHTML = `
        <div class="project-row-info">
          <div>
            <span class="pill pill-xs pill-${escapeHtml(item.source)}">${item.source === 'codex' ? 'Codex' : 'AGY'}</span>
            <strong>${escapeHtml(item.name)}</strong>
            ${item.alreadyRunning ? `<span class="pill pill-xs pill-ok">${escapeHtml(t('liveBadge'))}</span>` : ''}
            ${item.sessionId ? `<span class="muted tiny" style="font-family:var(--mono)">#${escapeHtml(item.sessionId.slice(0, 8))}</span>` : ''}
          </div>
          <div class="muted tiny" style="font-family:var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(item.projectRoot)}</div>
        </div>
        <div class="project-row-actions">
          ${
            item.alreadyRunning && item.liveUrl
              ? `<a class="btn btn-primary btn-xs" href="${escapeHtml(item.liveUrl)}" style="text-decoration:none">${escapeHtml(t('btnEnter'))}</a>`
              : `<button class="btn btn-primary btn-xs" data-imp-idx="${idx}">${escapeHtml(t('btnImport'))}</button>`
          }
        </div>
      `;
      impEl.appendChild(row);
    });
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
  } finally {
    openBtn.disabled = false;
    openBtn.textContent = prev;
  }
}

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

$('btn-fill-cwd').addEventListener('click', () => {
  $('w-path').value = state.cwd;
  $('w-path').focus();
});

$('btn-welcome-refresh').addEventListener('click', () => refresh().catch((e) => showToast(e.message)));

$('btn-welcome-split').addEventListener('click', () => {
  if (state.runningProjects.length < 2) return;
  const first = state.runningProjects[0];
  const urls = state.runningProjects.slice(0, 4).map((p) => p.url).join(',');
  window.location.href = `${first.url}/?split=1&urls=${encodeURIComponent(urls)}`;
});

$('welcome-open-form').addEventListener('submit', (e) => {
  e.preventDefault();
  launchProject({
    projectPath: $('w-path').value.trim(),
    createDir: $('w-create-dir').checked,
    initGit: $('w-init-git').checked,
    preset: $('w-preset').value,
    approvalMode: $('w-approvals').value,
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
    approvalMode: $('w-approvals').value,
    newTab: true,
  });
});

$('running-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-stop-url]');
  if (!btn) return;
  const name = btn.dataset.stopName;
  if (!confirm(t('confirmStop', { name }))) return;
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
    renderAll();
  });
});

$('import-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-imp-idx]');
  if (!btn) return;
  const items =
    state.importFilter === 'codex'
      ? state.discoveredProjects.codex || []
      : state.importFilter === 'agy'
        ? state.discoveredProjects.agy || []
        : state.discoveredProjects.all || [];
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
