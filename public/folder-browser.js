/**
 * Swarm it — Instant (<10ms) Finder-style In-App Folder Browser
 * Shared by Welcome Home (`welcome.html`) and Project Hub (`index.html`).
 * Offers zero-latency local folder navigation, Favorites sidebar, Breadcrumbs,
 * Git/Swarm badges, inline New Folder creation, and 1-click fallback to the OS Native Finder.
 */
(function () {
  const I18N = {
    zh: {
      titleOpen: '选择项目文件夹',
      titleNew: '选择或新建项目文件夹',
      favorites: '个人收藏',
      recent: '最近项目',
      filterPlaceholder: '筛选当前文件夹...',
      pathPlaceholder: '输入路径后按回车跳转...',
      showHidden: '显示隐藏目录',
      newFolder: '新建文件夹',
      newFolderPlaceholder: '输入新文件夹名称...',
      create: '创建',
      cancel: '取消',
      open: '打开',
      selectCurrent: '选择此文件夹',
      openSelected: '打开所选',
      nativeFinder: '系统 Finder…',
      nativeOpening: '调起系统窗口中…',
      emptyDir: '此目录下没有子文件夹',
      noMatch: '没有匹配的文件夹',
      backTitle: '返回',
      upTitle: '上级目录',
      editPathTitle: '直接输入路径',
      selectedPrefix: '将打开：',
      loading: '加载中…',
    },
    en: {
      titleOpen: 'Select Project Folder',
      titleNew: 'Choose or Create Project Folder',
      favorites: 'Favorites',
      recent: 'Recent',
      filterPlaceholder: 'Filter folders...',
      pathPlaceholder: 'Type path and press Enter...',
      showHidden: 'Hidden',
      newFolder: 'New Folder',
      newFolderPlaceholder: 'New folder name...',
      create: 'Create',
      cancel: 'Cancel',
      open: 'Open',
      selectCurrent: 'Select Folder',
      openSelected: 'Open Selected',
      nativeFinder: 'System Finder…',
      nativeOpening: 'Opening system dialog…',
      emptyDir: 'No subfolders in this directory',
      noMatch: 'No matching folders',
      backTitle: 'Back',
      upTitle: 'Parent folder',
      editPathTitle: 'Enter path directly',
      selectedPrefix: 'Target: ',
      loading: 'Loading…',
    },
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function shortcutIcon(icon) {
    switch (icon) {
      case 'home':
        return '<svg class="fb-ico" viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5"></path><path d="M5 9.5V20h14V9.5"></path></svg>';
      case 'desktop':
        return '<svg class="fb-ico" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"></rect><line x1="8" y1="20" x2="16" y2="20"></line><line x1="12" y1="16" x2="12" y2="20"></line></svg>';
      case 'docs':
        return '<svg class="fb-ico" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>';
      case 'downloads':
        return '<svg class="fb-ico" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';
      case 'drive':
        return '<svg class="fb-ico" viewBox="0 0 24 24"><rect x="2" y="6" width="20" height="12" rx="2.5"></rect><circle cx="7" cy="12" r="1.2" fill="currentColor" stroke="none"></circle><line x1="11" y1="12" x2="18" y2="12"></line></svg>';
      default:
        return '<svg class="fb-ico" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>';
    }
  }

  let backdropEl = null;
  let activeSession = null;

  function ensureModal() {
    if (backdropEl) return backdropEl;
    const el = document.createElement('div');
    el.id = 'swarm-folder-browser';
    el.className = 'modal-backdrop fb-backdrop hidden';
    el.innerHTML = `
      <div class="modal fb-modal" role="dialog" aria-modal="true" aria-labelledby="fb-title">
        <div class="modal-header fb-header">
          <div class="fb-header-left">
            <button type="button" id="fb-btn-back" class="icon-btn fb-nav-btn" disabled>
              <svg class="icon" viewBox="0 0 24 24"><polyline points="15 18 9 12 15 6"></polyline></svg>
            </button>
            <button type="button" id="fb-btn-up" class="icon-btn fb-nav-btn" disabled>
              <svg class="icon" viewBox="0 0 24 24"><polyline points="18 15 12 9 6 15"></polyline></svg>
            </button>
            <h3 id="fb-title"></h3>
          </div>
          <div class="fb-header-right">
            <div class="fb-search-wrap">
              <svg class="fb-search-ico" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"></circle><line x1="20" y1="20" x2="16.2" y2="16.2"></line></svg>
              <input id="fb-filter" type="text" autocomplete="off" spellcheck="false" />
            </div>
            <button type="button" id="fb-btn-hidden" class="btn btn-ghost btn-xs fb-hidden-toggle" title="."></button>
            <button type="button" id="fb-btn-close" class="btn btn-ghost btn-xs">✕</button>
          </div>
        </div>

        <div class="fb-pathbar">
          <div id="fb-breadcrumbs" class="fb-breadcrumbs"></div>
          <form id="fb-path-form" class="fb-path-form hidden">
            <input id="fb-path-input" type="text" autocomplete="off" spellcheck="false" />
          </form>
          <button type="button" id="fb-btn-edit-path" class="btn btn-ghost btn-xs fb-edit-path-btn">/</button>
        </div>

        <div class="fb-body">
          <aside class="fb-sidebar">
            <div class="fb-side-section">
              <div id="fb-lbl-favorites" class="fb-side-title"></div>
              <div id="fb-shortcuts" class="fb-side-list"></div>
            </div>
            <div id="fb-recent-section" class="fb-side-section hidden">
              <div id="fb-lbl-recent" class="fb-side-title"></div>
              <div id="fb-recent" class="fb-side-list"></div>
            </div>
          </aside>

          <section class="fb-main">
            <form id="fb-mkdir-bar" class="fb-mkdir-bar hidden">
              <input id="fb-mkdir-input" type="text" autocomplete="off" spellcheck="false" />
              <button type="submit" id="fb-mkdir-submit" class="btn btn-primary btn-xs"></button>
              <button type="button" id="fb-mkdir-cancel" class="btn btn-ghost btn-xs"></button>
            </form>
            <div id="fb-error" class="fb-error hidden"></div>
            <div id="fb-list" class="fb-list" tabindex="0"></div>
          </section>
        </div>

        <div class="fb-footer">
          <div class="fb-footer-left">
            <button type="button" id="fb-btn-mkdir" class="btn btn-secondary btn-xs"></button>
            <button type="button" id="fb-btn-native" class="btn btn-ghost btn-xs"></button>
          </div>
          <div class="fb-footer-right">
            <span id="fb-selected-hint" class="fb-selected-hint"></span>
            <button type="button" id="fb-btn-cancel" class="btn btn-ghost"></button>
            <button type="button" id="fb-btn-confirm" class="btn btn-primary"></button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    backdropEl = el;
    bindEvents(el);
    return el;
  }

  function dict() {
    const lang = activeSession?.lang === 'en' ? 'en' : 'zh';
    return I18N[lang];
  }

  async function apiJson(method, url, body) {
    const opts = { method, headers: {} };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function closeModal(result) {
    if (!backdropEl) return;
    backdropEl.classList.add('hidden');
    const session = activeSession;
    activeSession = null;
    if (session?.resolve) session.resolve(result || { cancelled: true, path: null });
  }

  function getFilteredEntries() {
    if (!activeSession?.data) return [];
    const q = (activeSession.filter || '').trim().toLowerCase();
    const list = activeSession.data.entries || [];
    if (!q) return list;
    return list.filter((e) => e.name.toLowerCase().includes(q));
  }

  function renderSelectedHint() {
    if (!activeSession?.data) return;
    const d = dict();
    const target = activeSession.selectedPath || activeSession.data.path;
    const base = target.split(/[\\/]/).filter(Boolean).pop() || target;
    const hintEl = backdropEl.querySelector('#fb-selected-hint');
    hintEl.textContent = `${d.selectedPrefix}${base}`;
    hintEl.title = target;
    const confirmBtn = backdropEl.querySelector('#fb-btn-confirm');
    confirmBtn.textContent = activeSession.selectedPath ? d.openSelected : d.open;
  }

  function renderList() {
    const listEl = backdropEl.querySelector('#fb-list');
    const d = dict();
    const entries = getFilteredEntries();
    if (!entries.length) {
      const msg = activeSession.filter ? d.noMatch : d.emptyDir;
      listEl.innerHTML = `<div class="fb-empty">${esc(msg)}</div>`;
      renderSelectedHint();
      return;
    }

    listEl.innerHTML = entries
      .map((entry) => {
        const selected = activeSession.selectedPath === entry.path;
        const badges = [];
        if (entry.hasSwarm) badges.push('<span class="fb-badge fb-badge-swarm">swarm</span>');
        if (entry.isGit) badges.push('<span class="fb-badge fb-badge-git">git</span>');
        return `
          <div class="fb-row${selected ? ' selected' : ''}" data-path="${esc(entry.path)}" role="option" aria-selected="${selected ? 'true' : 'false'}">
            <svg class="fb-folder-ico" viewBox="0 0 24 24">
              <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.9c.7 0 1.3.3 1.7.8l1.1 1.2h6.3A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-11z"></path>
            </svg>
            <span class="fb-row-name">${esc(entry.name)}</span>
            ${badges.length ? `<span class="fb-row-badges">${badges.join('')}</span>` : ''}
            <svg class="fb-chevron" viewBox="0 0 24 24"><polyline points="9 6 15 12 9 18"></polyline></svg>
          </div>
        `;
      })
      .join('');
    renderSelectedHint();
  }

  function renderAll() {
    if (!activeSession?.data) return;
    const data = activeSession.data;
    const d = dict();
    const isZh = activeSession.lang !== 'en';

    backdropEl.querySelector('#fb-btn-back').disabled = activeSession.history.length === 0;
    backdropEl.querySelector('#fb-btn-up').disabled = !data.parentPath;
    backdropEl.querySelector('#fb-btn-hidden').classList.toggle('active', activeSession.showHidden);

    // Breadcrumbs
    const crumbsEl = backdropEl.querySelector('#fb-breadcrumbs');
    const crumbs = data.breadcrumbs || [];
    crumbsEl.innerHTML = crumbs
      .map((c, idx) => {
        const isLast = idx === crumbs.length - 1;
        const sep = idx > 0 ? '<span class="fb-crumb-sep">›</span>' : '';
        return `${sep}<button type="button" class="fb-crumb${isLast ? ' current' : ''}" data-nav="${esc(c.path)}">${esc(c.name)}</button>`;
      })
      .join('');
    crumbsEl.scrollLeft = crumbsEl.scrollWidth;

    // Favorites sidebar
    const shortcutsEl = backdropEl.querySelector('#fb-shortcuts');
    shortcutsEl.innerHTML = (data.shortcuts || [])
      .map((s) => {
        const active = data.path === s.path;
        return `
          <button type="button" class="fb-side-item${active ? ' active' : ''}" data-nav="${esc(s.path)}" title="${esc(s.path)}">
            ${shortcutIcon(s.icon)}
            <span>${esc(isZh ? s.labelZh || s.label : s.label)}</span>
          </button>
        `;
      })
      .join('');

    // Recent projects sidebar
    const recentSec = backdropEl.querySelector('#fb-recent-section');
    const recentEl = backdropEl.querySelector('#fb-recent');
    const recent = data.recent || [];
    if (recent.length > 0) {
      recentSec.classList.remove('hidden');
      recentEl.innerHTML = recent
        .map((r) => {
          const active = data.path === r.path;
          return `
            <button type="button" class="fb-side-item${active ? ' active' : ''}" data-nav="${esc(r.path)}" title="${esc(r.path)}">
              ${shortcutIcon('folder')}
              <span>${esc(r.name)}</span>
            </button>
          `;
        })
        .join('');
    } else {
      recentSec.classList.add('hidden');
    }

    renderList();
  }

  function showError(msg) {
    const errEl = backdropEl.querySelector('#fb-error');
    if (!msg) {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    } else {
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    }
  }

  function togglePathEdit(show) {
    const crumbs = backdropEl.querySelector('#fb-breadcrumbs');
    const form = backdropEl.querySelector('#fb-path-form');
    const input = backdropEl.querySelector('#fb-path-input');
    if (show) {
      crumbs.classList.add('hidden');
      form.classList.remove('hidden');
      input.value = activeSession?.data?.path || '';
      input.focus();
      input.select();
    } else {
      form.classList.add('hidden');
      crumbs.classList.remove('hidden');
    }
  }

  function toggleMkdir(show) {
    const bar = backdropEl.querySelector('#fb-mkdir-bar');
    const input = backdropEl.querySelector('#fb-mkdir-input');
    if (show) {
      bar.classList.remove('hidden');
      input.value = '';
      input.focus();
    } else {
      bar.classList.add('hidden');
      input.value = '';
    }
  }

  async function navigateTo(targetPath, { pushHistory = true, selectPath = null } = {}) {
    if (!activeSession) return;
    const prevPath = activeSession.data?.path || null;
    showError('');
    togglePathEdit(false);
    const params = new URLSearchParams();
    if (targetPath) params.set('path', targetPath);
    if (activeSession.showHidden) params.set('hidden', '1');
    try {
      const data = await apiJson('GET', `/api/fs/list?${params.toString()}`);
      if (!activeSession) return;
      if (pushHistory && prevPath && prevPath !== data.path) {
        activeSession.history.push(prevPath);
        if (activeSession.history.length > 40) activeSession.history.shift();
      }
      activeSession.data = data;
      activeSession.selectedPath = selectPath || null;
      activeSession.filter = '';
      const filterInput = backdropEl.querySelector('#fb-filter');
      if (filterInput) filterInput.value = '';
      renderAll();
      if (selectPath) {
        const row = backdropEl.querySelector(`.fb-row[data-path="${CSS.escape(selectPath)}"]`);
        row?.scrollIntoView({ block: 'nearest' });
      }
    } catch (err) {
      showError(err.message);
    }
  }

  function bindEvents(el) {
    el.addEventListener('click', (e) => {
      if (e.target === el) closeModal({ cancelled: true, path: null });
    });

    el.querySelector('#fb-btn-close').addEventListener('click', () => closeModal({ cancelled: true, path: null }));
    el.querySelector('#fb-btn-cancel').addEventListener('click', () => closeModal({ cancelled: true, path: null }));

    el.querySelector('#fb-btn-back').addEventListener('click', () => {
      if (!activeSession?.history.length) return;
      const prev = activeSession.history.pop();
      navigateTo(prev, { pushHistory: false });
    });

    el.querySelector('#fb-btn-up').addEventListener('click', () => {
      const parent = activeSession?.data?.parentPath;
      if (parent) navigateTo(parent);
    });

    el.querySelector('#fb-btn-hidden').addEventListener('click', () => {
      if (!activeSession) return;
      activeSession.showHidden = !activeSession.showHidden;
      navigateTo(activeSession.data?.path, { pushHistory: false });
    });

    el.querySelector('#fb-filter').addEventListener('input', (e) => {
      if (!activeSession) return;
      activeSession.filter = e.target.value;
      renderList();
    });

    el.querySelector('#fb-btn-edit-path').addEventListener('click', () => {
      const form = el.querySelector('#fb-path-form');
      togglePathEdit(form.classList.contains('hidden'));
    });

    el.querySelector('#fb-path-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = el.querySelector('#fb-path-input').value.trim();
      if (val) navigateTo(val);
      else togglePathEdit(false);
    });

    el.querySelector('#fb-path-input').addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        togglePathEdit(false);
      }
    });

    el.querySelector('#fb-breadcrumbs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-nav]');
      if (btn) navigateTo(btn.dataset.nav);
    });

    el.querySelector('.fb-sidebar').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-nav]');
      if (btn) navigateTo(btn.dataset.nav);
    });

    el.querySelector('#fb-list').addEventListener('click', (e) => {
      const row = e.target.closest('.fb-row');
      if (!row || !activeSession) return;
      const p = row.dataset.path;
      activeSession.selectedPath = activeSession.selectedPath === p ? null : p;
      renderList();
    });

    el.querySelector('#fb-list').addEventListener('dblclick', (e) => {
      const row = e.target.closest('.fb-row');
      if (!row || !activeSession) return;
      navigateTo(row.dataset.path);
    });

    el.querySelector('#fb-btn-mkdir').addEventListener('click', () => {
      const bar = el.querySelector('#fb-mkdir-bar');
      toggleMkdir(bar.classList.contains('hidden'));
    });

    el.querySelector('#fb-mkdir-cancel').addEventListener('click', () => toggleMkdir(false));

    el.querySelector('#fb-mkdir-bar').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeSession?.data) return;
      const name = el.querySelector('#fb-mkdir-input').value.trim();
      if (!name) return;
      showError('');
      try {
        const created = await apiJson('POST', '/api/fs/mkdir', {
          parentPath: activeSession.data.path,
          name,
        });
        toggleMkdir(false);
        await navigateTo(activeSession.data.path, { pushHistory: false, selectPath: created.path });
      } catch (err) {
        showError(err.message);
      }
    });

    el.querySelector('#fb-btn-confirm').addEventListener('click', () => {
      if (!activeSession?.data) return;
      const chosen = activeSession.selectedPath || activeSession.data.path;
      closeModal({ cancelled: false, path: chosen });
    });

    el.querySelector('#fb-btn-native').addEventListener('click', async () => {
      if (!activeSession) return;
      const btn = el.querySelector('#fb-btn-native');
      const d = dict();
      btn.disabled = true;
      btn.textContent = d.nativeOpening;
      showError('');
      try {
        const res = await apiJson('POST', '/api/pick-folder', {
          prompt: activeSession.title || d.titleOpen,
          defaultPath: activeSession.selectedPath || activeSession.data?.path || undefined,
        });
        if (!res.cancelled && res.path) {
          closeModal({ cancelled: false, path: res.path, native: true });
        }
      } catch (err) {
        showError(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = d.nativeFinder;
      }
    });

    document.addEventListener('keydown', (e) => {
      if (!activeSession || el.classList.contains('hidden')) return;
      const tag = document.activeElement?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA';

      if (e.key === 'Escape') {
        if (!el.querySelector('#fb-mkdir-bar').classList.contains('hidden')) {
          toggleMkdir(false);
        } else if (!el.querySelector('#fb-path-form').classList.contains('hidden')) {
          togglePathEdit(false);
        } else {
          closeModal({ cancelled: true, path: null });
        }
        return;
      }
      if (inInput) return;

      const entries = getFilteredEntries();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!entries.length) return;
        const idx = entries.findIndex((x) => x.path === activeSession.selectedPath);
        const nextIdx =
          e.key === 'ArrowDown'
            ? idx < 0
              ? 0
              : Math.min(entries.length - 1, idx + 1)
            : idx <= 0
              ? 0
              : idx - 1;
        activeSession.selectedPath = entries[nextIdx].path;
        renderList();
        el.querySelector('.fb-row.selected')?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (activeSession.selectedPath) {
          navigateTo(activeSession.selectedPath);
        } else if (activeSession.data?.path) {
          closeModal({ cancelled: false, path: activeSession.data.path });
        }
      } else if (e.key === 'Backspace') {
        if (activeSession.data?.parentPath) {
          e.preventDefault();
          navigateTo(activeSession.data.parentPath);
        }
      }
    });
  }

  function open({ title = null, defaultPath = null, lang = 'zh', mode = 'open' } = {}) {
    const el = ensureModal();
    if (activeSession) closeModal({ cancelled: true, path: null });

    return new Promise((resolve) => {
      activeSession = {
        lang: lang === 'en' ? 'en' : 'zh',
        title,
        data: null,
        selectedPath: null,
        history: [],
        showHidden: false,
        filter: '',
        resolve,
      };
      const d = dict();
      el.querySelector('#fb-title').textContent = title || (mode === 'new' ? d.titleNew : d.titleOpen);
      el.querySelector('#fb-lbl-favorites').textContent = d.favorites;
      el.querySelector('#fb-lbl-recent').textContent = d.recent;
      el.querySelector('#fb-filter').placeholder = d.filterPlaceholder;
      el.querySelector('#fb-path-input').placeholder = d.pathPlaceholder;
      el.querySelector('#fb-btn-hidden').textContent = d.showHidden;
      el.querySelector('#fb-btn-back').title = d.backTitle;
      el.querySelector('#fb-btn-up').title = d.upTitle;
      el.querySelector('#fb-btn-edit-path').title = d.editPathTitle;
      el.querySelector('#fb-btn-mkdir').textContent = `+ ${d.newFolder}`;
      el.querySelector('#fb-mkdir-input').placeholder = d.newFolderPlaceholder;
      el.querySelector('#fb-mkdir-submit').textContent = d.create;
      el.querySelector('#fb-mkdir-cancel').textContent = d.cancel;
      el.querySelector('#fb-btn-native').textContent = d.nativeFinder;
      el.querySelector('#fb-btn-cancel').textContent = d.cancel;
      el.querySelector('#fb-btn-confirm').textContent = d.open;
      el.querySelector('#fb-selected-hint').textContent = '';
      el.querySelector('#fb-list').innerHTML = `<div class="fb-empty">${esc(d.loading)}</div>`;
      toggleMkdir(false);
      togglePathEdit(false);
      showError('');

      el.classList.remove('hidden');
      navigateTo(defaultPath || null, { pushHistory: false }).then(() => {
        el.querySelector('#fb-list')?.focus();
      });
    });
  }

  window.SwarmFolderBrowser = { open };
})();
