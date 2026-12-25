const state = {
  swarm: null,
  members: [],
  posts: [],
  turns: [],
  sharedMemory: { content: '', rev: 1 },
  privateMemories: {},
  suggestedModels: { agy: [], codex: [] },
  git: { isGitRepo: false, hasCommits: false, currentBranch: null },
  activities: {},
  selectedPrivateMember: null,
  selectedDiffMember: null,
  editingShared: false,
  sharedEditBaseRev: null,
  editingPrivate: false,
  privateEditTargetMember: null,
  privateLoadSeq: 0,
  lastEventId: 0,
};

const $ = (id) => document.getElementById(id);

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
    .replace(/(^|[\s([{"'，。！？：；、])(@[a-zA-Z0-9][a-zA-Z0-9_-]{0,31})\b/g, '$1<span class="mention-tag">$2</span>');
}

function fmtTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

function fmtTokens(n) {
  if (!n) return '0';
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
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
  if (engine === 'human') return 'Human';
  return engine;
}

function renderTopbar() {
  if (!state.swarm) return;
  $('swarm-name').textContent = state.swarm.swarmName;
  $('project-root').textContent = state.swarm.projectRoot;
  const used = state.swarm.autoDispatchesUsed;
  const max = state.swarm.maxAutoDispatches;
  const budgetEl = $('budget-pill');
  budgetEl.textContent = `Auto-turns: ${used}/${max}`;
  budgetEl.className = `pill ${used >= max ? 'pill-warn' : 'pill-muted'}`;

  const pauseBtn = $('btn-pause');
  pauseBtn.textContent = state.swarm.paused ? 'Resume' : 'Pause';

  const banner = $('pause-banner');
  if (state.swarm.paused) {
    banner.classList.remove('hidden');
    $('pause-banner-text').textContent =
      state.swarm.pauseReason === 'budget'
        ? `Auto-dispatch budget reached (${used}/${max}). Queued wakeups are preserved until you post or resume.`
        : 'Swarm is paused. Queued wakeups will run once resumed.';
  } else {
    banner.classList.add('hidden');
  }

  const gitBadge = $('git-badge');
  gitBadge.textContent = state.git.isGitRepo
    ? `git: ${state.git.currentBranch || 'HEAD'}`
    : 'no git repo';
}

function renderRoster() {
  const activeCount = state.members.filter((m) => m.status !== 'killed').length;
  $('roster-count').textContent = `${activeCount}/${state.swarm?.maxMembers ?? 8}`;
  $('preset-bar').classList.toggle('hidden', activeCount > 0);

  const list = $('roster-list');
  list.innerHTML = '';

  for (const m of state.members) {
    const liveActivity = state.activities[m.name] || m.currentActivity;
    const card = document.createElement('div');
    card.className = `member-card status-${m.status}`;
    card.innerHTML = `
      <div class="member-top">
        <div class="member-name-wrap">
          <span class="status-dot ${m.status}"></span>
          <span>@${escapeHtml(m.name)}</span>
        </div>
        <span class="pill pill-xs pill-${escapeHtml(m.engine)}">${escapeHtml(engineLabel(m.engine))}</span>
      </div>
      <div class="member-meta">
        <span>${escapeHtml(m.model)}</span>
        <span>·</span>
        <span>${escapeHtml(m.workspaceMode)}${m.readonly ? ' · ro' : ''}</span>
        <span>·</span>
        <span>${m.totalTurns}t (${fmtTokens(m.totalInputTokens)}/${fmtTokens(m.totalOutputTokens)})</span>
      </div>
      <div class="muted tiny">${escapeHtml(m.role)}</div>
      ${m.status === 'active' && liveActivity ? `<div class="member-activity">⚡ ${escapeHtml(liveActivity)}</div>` : ''}
      ${m.pendingWake && m.status !== 'active' ? `<div class="muted tiny">Queued wake: ${escapeHtml(m.wakeReason || 'pending')}</div>` : ''}
      ${m.lastError ? `<div class="member-error">${escapeHtml(m.lastError)}</div>` : ''}
      <div class="member-actions">
        ${m.status !== 'killed' ? `<button class="btn btn-secondary btn-xs" data-act="private" data-name="${escapeHtml(m.name)}">Private Mem</button>` : ''}
        ${m.workspaceMode === 'worktree' ? `<button class="btn btn-secondary btn-xs" data-act="diff" data-name="${escapeHtml(m.name)}">Diff</button>` : ''}
        ${m.status === 'active' ? `<button class="btn btn-danger btn-xs" data-act="abort" data-name="${escapeHtml(m.name)}">Abort</button>` : ''}
        ${m.status === 'waiting' ? `<button class="btn btn-ghost btn-xs" data-act="wake" data-name="${escapeHtml(m.name)}">Wake</button>` : ''}
        ${m.status === 'waiting' ? `<button class="btn btn-ghost btn-xs" data-act="pause" data-name="${escapeHtml(m.name)}">Pause</button>` : ''}
        ${m.status === 'paused' ? `<button class="btn btn-secondary btn-xs" data-act="resume" data-name="${escapeHtml(m.name)}">Resume</button>` : ''}
        ${m.status !== 'killed' ? `<button class="btn btn-ghost btn-xs" data-act="kill" data-name="${escapeHtml(m.name)}">Kill</button>` : ''}
      </div>
    `;
    list.appendChild(card);
  }

  renderMentionChips();
  renderMemberSelects();
  renderLiveActivityBar();
}

function renderMentionChips() {
  const bar = $('mention-chips');
  const alive = state.members.filter((m) => m.status !== 'killed');
  bar.innerHTML = `<button type="button" class="chip" data-mention="@all">@all</button>`;
  for (const m of alive) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.dataset.mention = `@${m.name}`;
    btn.textContent = `@${m.name}`;
    bar.appendChild(btn);
  }
}

function renderMemberSelects() {
  const privateSel = $('private-member-select');
  const diffSel = $('diff-member-select');
  const prevPrivate = state.selectedPrivateMember || privateSel.value;
  const prevDiff = state.selectedDiffMember || diffSel.value;

  privateSel.innerHTML = '';
  diffSel.innerHTML = '';

  for (const m of state.members) {
    const opt1 = document.createElement('option');
    opt1.value = m.name;
    opt1.textContent = `@${m.name} (${engineLabel(m.engine)})`;
    privateSel.appendChild(opt1);

    const opt2 = document.createElement('option');
    opt2.value = m.name;
    opt2.textContent = `@${m.name} (${m.workspaceMode})`;
    diffSel.appendChild(opt2);
  }

  if (state.members.length > 0) {
    state.selectedPrivateMember = state.members.some((m) => m.name === prevPrivate)
      ? prevPrivate
      : state.members[0].name;
    privateSel.value = state.selectedPrivateMember;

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

function renderBoard({ scrollToBottom = false } = {}) {
  $('post-count').textContent = `${state.posts.length} posts`;
  const feed = $('board-feed');
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;

  if (state.posts.length === 0) {
    feed.innerHTML = `
      <div class="empty-board">
        <h3>Ready to Swarm</h3>
        <p>Start by posting a project task below mentioning <code>@coordinator</code>, <code>@gemini-dev</code>, <code>@codex-rev</code>, or <code>@all</code>.</p>
        <p class="small">Idle members sleep at 0 tokens and wake up automatically when mentioned.</p>
      </div>
    `;
    return;
  }

  feed.innerHTML = '';
  for (const p of state.posts) {
    const card = document.createElement('article');
    card.className = `post-card engine-${p.authorEngine} kind-${p.kind}`;
    const mentionsHtml = (p.mentions || [])
      .map((m) => `<span class="mention-tag">@${escapeHtml(m)}</span>`)
      .join(' ');
    const badgeClass =
      p.authorEngine === 'agy' || p.authorEngine === 'codex' || p.authorEngine === 'human'
        ? `pill-${p.authorEngine}`
        : 'pill-muted';
    card.innerHTML = `
      <div class="post-header">
        <div class="post-author-group">
          <span class="post-id">#${p.id}</span>
          <span class="post-author">@${escapeHtml(p.author)}</span>
          <span class="pill pill-xs ${badgeClass}">${escapeHtml(engineLabel(p.authorEngine))}</span>
          ${p.kind === 'auto_reply' ? '<span class="pill pill-xs pill-muted">auto-post</span>' : ''}
          ${mentionsHtml ? `<span class="muted">→</span> ${mentionsHtml}` : ''}
        </div>
        <span class="post-time">${escapeHtml(fmtTime(p.createdAt))}</span>
      </div>
      <div class="markdown-body">${renderMarkdown(p.body)}</div>
    `;
    feed.appendChild(card);
  }

  if (scrollToBottom || nearBottom) {
    feed.scrollTop = feed.scrollHeight;
  }
}

function renderSharedMemory() {
  $('shared-rev').textContent = `rev ${state.sharedMemory.rev} · updated by ${state.sharedMemory.updatedBy || 'system'}`;
  $('shared-view').innerHTML = renderMarkdown(state.sharedMemory.content);
  if (!state.editingShared) {
    $('shared-editor').value = state.sharedMemory.content;
  }
}

async function loadPrivateMemory(memberName) {
  if (!memberName) return;
  const seq = ++state.privateLoadSeq;
  $('btn-private-edit').disabled = true;
  if (!state.editingPrivate && state.selectedPrivateMember === memberName) {
    $('private-view').textContent = 'Loading...';
  }
  try {
    const data = await api('GET', `/api/memory/private?member=${encodeURIComponent(memberName)}`);
    state.privateMemories[memberName] = data;
    if (seq === state.privateLoadSeq && state.selectedPrivateMember === memberName) {
      $('private-view').innerHTML = renderMarkdown(data.content);
      if (!state.editingPrivate) $('private-editor').value = data.content;
      $('btn-private-edit').disabled = false;
    }
  } catch (err) {
    if (seq === state.privateLoadSeq && state.selectedPrivateMember === memberName) {
      $('private-view').textContent = err.message;
    }
  }
}

async function loadDiff(memberName) {
  if (!memberName) return;
  try {
    const data = await api('GET', `/api/members/${encodeURIComponent(memberName)}/diff`);
    $('diff-meta').textContent = `Workspace: ${data.workspaceMode} | Branch: ${data.branch || '(main)'} | Dirty: ${data.dirty ? 'yes' : 'no'}`;
    const parts = [];
    if (data.status) parts.push(`--- git status ---\n${data.status}`);
    if (data.diffStat) parts.push(`--- diff stat ---\n${data.diffStat}`);
    if (data.diff) parts.push(`--- diff ---\n${data.diff}`);
    $('diff-output').textContent = parts.length ? parts.join('\n\n') : '(Clean — no changes relative to base commit)';
    $('btn-diff-merge').disabled = data.workspaceMode !== 'worktree';
  } catch (err) {
    $('diff-output').textContent = err.message;
  }
}

function renderTurns() {
  const list = $('turns-list');
  list.innerHTML = '';
  if (!state.turns.length) {
    list.innerHTML = '<p class="muted small">No turns recorded yet.</p>';
    return;
  }
  for (const t of state.turns) {
    const el = document.createElement('div');
    el.className = 'turn-card';
    const pillClass =
      t.status === 'completed' ? 'pill-ok' : t.status === 'running' ? 'pill-agy' : 'pill-danger';
    el.innerHTML = `
      <div class="turn-head">
        <strong>#${t.id} @${escapeHtml(t.memberName)}</strong>
        <span class="pill pill-xs ${pillClass}">${escapeHtml(t.status)}</span>
      </div>
      <div class="muted tiny">${fmtTime(t.startedAt)} · tokens ${fmtTokens(t.inputTokens)}/${fmtTokens(t.outputTokens)} · explicit posts: ${t.explicitPosts}</div>
      ${t.error ? `<div class="member-error">${escapeHtml(t.error)}</div>` : ''}
    `;
    list.appendChild(el);
  }
}

function switchTab(tabName) {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === `tab-${tabName}`);
  });
  if (tabName === 'private' && state.selectedPrivateMember) {
    loadPrivateMemory(state.selectedPrivateMember);
  }
  if (tabName === 'diff' && state.selectedDiffMember) {
    loadDiff(state.selectedDiffMember);
  }
  if (tabName === 'turns') {
    refreshTurns();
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
    // Ignore transient fetch errors
  }
}

async function bootstrap() {
  const data = await api('GET', '/api/state');
  state.lastEventId = Number(data.latestEventId || 0);
  state.swarm = data.swarm;
  state.members = data.members;
  state.posts = data.posts;
  state.turns = data.turns;
  state.sharedMemory = data.sharedMemory;
  state.suggestedModels = data.suggestedModels || { agy: [], codex: [] };
  state.git = data.git || state.git;

  renderTopbar();
  renderRoster();
  renderBoard({ scrollToBottom: true });
  renderSharedMemory();
  renderTurns();
  updateModelSuggestions();

  if (state.selectedPrivateMember) {
    loadPrivateMemory(state.selectedPrivateMember);
  }
}

function upsertMember(member) {
  const idx = state.members.findIndex((m) => m.name === member.name);
  if (idx === -1) state.members.push(member);
  else state.members[idx] = member;
  if (member.status !== 'active') delete state.activities[member.name];
  renderRoster();
}

function connectSse() {
  const es = new EventSource(`/api/events?since=${state.lastEventId || 0}`);
  const pill = $('connection-pill');

  const trackId = (e) => {
    const id = Number(e.lastEventId || 0);
    if (id > state.lastEventId) state.lastEventId = id;
  };

  es.onopen = () => {
    pill.textContent = 'Live';
    pill.className = 'pill pill-ok';
  };
  es.onerror = () => {
    pill.textContent = 'Reconnecting...';
    pill.className = 'pill pill-warn';
  };

  es.addEventListener('resync', () => {
    bootstrap().catch(() => {});
  });

  es.addEventListener('swarm.updated', (e) => {
    trackId(e);
    state.swarm = JSON.parse(e.data);
    renderTopbar();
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

  es.addEventListener('post.created', (e) => {
    trackId(e);
    const post = JSON.parse(e.data);
    if (!state.posts.some((p) => p.id === post.id)) {
      state.posts.push(post);
      renderBoard();
    }
  });

  es.addEventListener('memory.shared.updated', (e) => {
    trackId(e);
    refreshSharedMemory();
  });

  es.addEventListener('memory.private.updated', (e) => {
    trackId(e);
    const payload = JSON.parse(e.data);
    if (payload.memberName === state.selectedPrivateMember) {
      loadPrivateMemory(payload.memberName);
    }
  });

  es.addEventListener('turn.completed', (e) => {
    trackId(e);
    refreshTurns();
  });
}

function updateModelSuggestions() {
  const engine = $('m-engine').value;
  const list = $('model-suggestions');
  const models = state.suggestedModels[engine] || [];
  list.innerHTML = models.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
  $('m-model').placeholder = models[0] ? `Default: ${models[0]}` : 'Model ID';
  const wtOpt = $('m-workspace').querySelector('option[value="worktree"]');
  if (wtOpt) {
    wtOpt.disabled = !(state.git.isGitRepo && state.git.hasCommits);
  }
}

// Event Wiring
$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('composer-input');
  const body = input.value.trim();
  if (!body) return;
  try {
    await api('POST', '/api/board', { body });
    input.value = '';
  } catch (err) {
    showToast(err.message);
  }
});

$('composer-input').addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});

$('mention-chips').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-mention]');
  if (!btn) return;
  const input = $('composer-input');
  const mention = `${btn.dataset.mention} `;
  input.value = `${input.value}${input.value && !input.value.endsWith(' ') ? ' ' : ''}${mention}`;
  input.focus();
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
    await api('POST', '/api/preset', { preset: btn.dataset.preset });
    await bootstrap();
    showToast(`Applied preset: ${btn.dataset.preset}`);
  } catch (err) {
    showToast(err.message);
  }
});

$('roster-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const { act, name } = btn.dataset;
  try {
    if (act === 'private') {
      state.selectedPrivateMember = name;
      $('private-member-select').value = name;
      switchTab('private');
      return;
    }
    if (act === 'diff') {
      state.selectedDiffMember = name;
      $('diff-member-select').value = name;
      switchTab('diff');
      return;
    }
    if (act === 'kill' && !confirm(`Retire @${name}? (Dirty worktrees are preserved on disk.)`)) {
      return;
    }
    await api('POST', `/api/members/${encodeURIComponent(name)}/${act}`, {});
    showToast(`${act} -> @${name}`);
  } catch (err) {
    showToast(err.message);
  }
});

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// Shared Memory Editor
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
    showToast(`Saved shared memory (rev ${updated.rev})`);
  } catch (err) {
    showToast(err.message);
  }
});

// Private Memory Editor
$('private-member-select').addEventListener('change', (e) => {
  state.selectedPrivateMember = e.target.value;
  closePrivateEditor();
  loadPrivateMemory(state.selectedPrivateMember);
});

$('btn-private-edit').addEventListener('click', () => {
  if (!state.selectedPrivateMember || !state.privateMemories[state.selectedPrivateMember]) return;
  state.editingPrivate = true;
  state.privateEditTargetMember = state.selectedPrivateMember;
  $('private-editor').value = state.privateMemories[state.selectedPrivateMember].content;
  $('private-view').classList.add('hidden');
  $('private-editor').classList.remove('hidden');
  $('btn-private-edit').classList.add('hidden');
  $('btn-private-save').classList.remove('hidden');
  $('btn-private-cancel').classList.remove('hidden');
});

function closePrivateEditor() {
  state.editingPrivate = false;
  state.privateEditTargetMember = null;
  $('private-view').classList.remove('hidden');
  $('private-editor').classList.add('hidden');
  $('btn-private-edit').classList.remove('hidden');
  $('btn-private-save').classList.add('hidden');
  $('btn-private-cancel').classList.add('hidden');
}

$('btn-private-cancel').addEventListener('click', closePrivateEditor);
$('btn-private-save').addEventListener('click', async () => {
  const targetMember = state.privateEditTargetMember;
  if (!targetMember) return;
  try {
    await api('PUT', '/api/memory/private', {
      member: targetMember,
      mode: 'replace',
      content: $('private-editor').value,
    });
    closePrivateEditor();
    await loadPrivateMemory(targetMember);
    showToast(`Saved private memory for @${targetMember}`);
  } catch (err) {
    showToast(err.message);
  }
});

// Diff controls
$('diff-member-select').addEventListener('change', (e) => {
  state.selectedDiffMember = e.target.value;
  loadDiff(state.selectedDiffMember);
});
$('btn-diff-refresh').addEventListener('click', () => loadDiff(state.selectedDiffMember));
$('btn-diff-merge').addEventListener('click', async () => {
  if (!state.selectedDiffMember) return;
  try {
    const res = await api('POST', `/api/members/${encodeURIComponent(state.selectedDiffMember)}/merge`, {});
    showToast(`Merged ${res.branchName}`);
    loadDiff(state.selectedDiffMember);
  } catch (err) {
    showToast(err.message);
  }
});
$('btn-turns-refresh').addEventListener('click', refreshTurns);

// Add Member Modal
function openModal() {
  $('modal-error').classList.add('hidden');
  updateModelSuggestions();
  $('modal-backdrop').classList.remove('hidden');
  $('m-name').focus();
}
function closeModal() {
  $('modal-backdrop').classList.add('hidden');
}
$('btn-add-member').addEventListener('click', openModal);
$('btn-modal-close').addEventListener('click', closeModal);
$('btn-modal-cancel').addEventListener('click', closeModal);
$('m-engine').addEventListener('change', updateModelSuggestions);

$('add-member-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('modal-error');
  errEl.classList.add('hidden');
  try {
    await api('POST', '/api/members', {
      name: $('m-name').value.trim(),
      engine: $('m-engine').value,
      model: $('m-model').value.trim() || undefined,
      effort: $('m-effort').value,
      workspaceMode: $('m-workspace').value,
      role: $('m-role').value.trim(),
      brief: $('m-brief').value.trim(),
      readonly: $('m-readonly').checked,
      wakeImmediately: $('m-wake').checked,
    });
    $('add-member-form').reset();
    closeModal();
    showToast('Member spawned!');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

bootstrap().then(connectSse).catch((err) => {
  showToast(`Failed to connect: ${err.message}`);
});
