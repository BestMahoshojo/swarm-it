const state = {
  swarm: null,
  currentUrl: '',
  members: [],
  posts: [],
  turns: [],
  tasks: [],
  pendingApprovals: [],
  sharedMemory: { content: '', rev: 1 },
  linkedProjects: [],
  runningProjects: [],
  suggestedModels: { agy: [], codex: [] },
  git: { isGitRepo: false, hasCommits: false, currentBranch: null },
  activities: {},
  selectedDiffMember: null,
  steerTarget: null,
  editingShared: false,
  sharedEditBaseRev: null,
  approvalDrafts: {},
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
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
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
    opt.textContent = p === curEntry ? `${p.name} (current)` : `${p.name} · ${p.url}`;
    switcher.appendChild(opt);
  }
  if (curEntry) switcher.value = curEntry.url;

  $('project-root').textContent = state.swarm.projectRoot;
  $('runtime-pill').textContent =
    state.swarm.runtimeMode === 'persistent' ? 'ACP × App-Server' : 'Batch CLI';

  const used = state.swarm.autoDispatchesUsed;
  const max = state.swarm.maxAutoDispatches;
  const budgetEl = $('budget-pill');
  budgetEl.textContent = `Auto-turns: ${used}/${max}`;
  budgetEl.className = `pill ${used >= max ? 'pill-warn' : 'pill-muted'}`;

  $('approval-mode-select').value = state.swarm.approvalMode || 'auto-safe';
  $('btn-pause').textContent = state.swarm.paused ? 'Resume' : 'Pause';

  const leaderSel = $('leader-select');
  const alive = state.members.filter((m) => m.status !== 'killed');
  leaderSel.innerHTML = '<option value="">Peer Mode (No Leader)</option>';
  for (const m of alive) {
    const opt = document.createElement('option');
    opt.value = m.name;
    opt.textContent = `@${m.name} (${engineLabel(m.engine)})`;
    leaderSel.appendChild(opt);
  }
  leaderSel.value = state.swarm.leaderMemberId || '';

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

  $('git-badge').textContent = state.git.isGitRepo
    ? `git: ${state.git.currentBranch || 'HEAD'}`
    : 'no git repo';
}

function renderApprovals() {
  const box = $('approval-inbox');
  // Preserve any in-progress typed replies before re-rendering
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
                <input data-approval-q="${escapeHtml(key)}" data-aid="${a.id}" data-qid="${escapeHtml(qid)}" value="${escapeHtml(draft)}" placeholder="Type reply..." style="width:100%;margin-top:2px" />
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
            ? `<button class="btn btn-primary btn-xs" data-resolve="${a.id}" data-decision="accept">Send Reply</button>`
            : `<button class="btn btn-primary btn-xs" data-resolve="${a.id}" data-decision="accept">Approve</button>
               <button class="btn btn-secondary btn-xs" data-resolve="${a.id}" data-decision="acceptForSession">Session</button>
               <button class="btn btn-danger btn-xs" data-resolve="${a.id}" data-decision="decline">Decline</button>`
        }
      </div>
    `;
    box.appendChild(card);
  }
}

function renderRoster() {
  const activeCount = state.members.filter((m) => m.status !== 'killed').length;
  $('roster-count').textContent = `${activeCount}/${state.swarm?.maxMembers ?? 8}`;
  $('preset-bar').classList.toggle('hidden', activeCount > 0);
  const leaderId = state.swarm?.leaderMemberId || null;

  const list = $('roster-list');
  list.innerHTML = '';

  for (const m of state.members) {
    const liveActivity = state.activities[m.name] || m.currentActivity;
    const isLeader = leaderId === m.name;
    const card = document.createElement('div');
    card.className = `member-card status-${m.status}`;
    card.innerHTML = `
      <div class="member-top">
        <div class="member-name-wrap">
          <span class="status-dot ${m.status}"></span>
          <span>@${escapeHtml(m.name)}</span>
          ${isLeader ? '<span class="pill pill-xs pill-leader">👑 Leader</span>' : ''}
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
      <div class="muted tiny">${escapeHtml(m.role)}${m.forkedFrom ? ` · forked from @${escapeHtml(m.forkedFrom)}` : ''}</div>
      ${m.status === 'active' && liveActivity ? `<div class="member-activity">⚡ ${escapeHtml(liveActivity)}</div>` : ''}
      ${m.pendingWake && m.status !== 'active' ? `<div class="muted tiny">Queued: ${escapeHtml(m.wakeReason || 'pending')}</div>` : ''}
      ${m.lastError ? `<div class="member-error">${escapeHtml(m.lastError)}</div>` : ''}
      <div class="member-actions">
        ${m.status === 'active' ? `<button class="btn btn-primary btn-xs" data-act="steer" data-name="${escapeHtml(m.name)}">Steer</button>` : ''}
        ${m.status === 'active' ? `<button class="btn btn-danger btn-xs" data-act="abort" data-name="${escapeHtml(m.name)}">Abort</button>` : ''}
        ${m.workspaceMode === 'worktree' ? `<button class="btn btn-secondary btn-xs" data-act="diff" data-name="${escapeHtml(m.name)}">Diff</button>` : ''}
        ${m.status !== 'killed' ? `<button class="btn btn-ghost btn-xs" data-act="fork" data-name="${escapeHtml(m.name)}">Fork</button>` : ''}
        ${m.status !== 'killed' ? `<button class="btn btn-ghost btn-xs" data-act="model" data-name="${escapeHtml(m.name)}">Model</button>` : ''}
        ${m.status === 'waiting' ? `<button class="btn btn-ghost btn-xs" data-act="wake" data-name="${escapeHtml(m.name)}">Wake</button>` : ''}
        ${m.status === 'waiting' ? `<button class="btn btn-ghost btn-xs" data-act="pause" data-name="${escapeHtml(m.name)}">Pause</button>` : ''}
        ${m.status === 'paused' ? `<button class="btn btn-secondary btn-xs" data-act="resume" data-name="${escapeHtml(m.name)}">Resume</button>` : ''}
        ${m.status !== 'killed' ? `<button class="btn btn-ghost btn-xs" data-act="kill" data-name="${escapeHtml(m.name)}">Kill</button>` : ''}
      </div>
    `;
    list.appendChild(card);
  }

  renderTopbar();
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

function renderBoard({ scrollToBottom = false } = {}) {
  $('post-count').textContent = `${state.posts.length} posts`;
  const feed = $('board-feed');
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;

  if (state.posts.length === 0) {
    const leaderHint = state.swarm?.leaderMemberId
      ? `Messages without @mentions automatically route to Leader <code>@${escapeHtml(state.swarm.leaderMemberId)}</code>.`
      : 'Peer Mode active: mention <code>@all</code> or specific teammates, or add tasks on the Task Board.';
    feed.innerHTML = `
      <div class="empty-board">
        <h3>Ready to Swarm (v2)</h3>
        <p>${leaderHint}</p>
        <p class="small">Warm persistent sessions (AGY ACP × Codex App Server) with native MCP, live approvals, mid-turn steering, and native fork.</p>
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

function renderTasks() {
  const list = $('tasks-list');
  list.innerHTML = '';
  if (!state.tasks.length) {
    list.innerHTML = '<p class="muted small">No shared tasks yet. Create one above or let the Swarm populate it via MCP.</p>';
    return;
  }
  for (const t of state.tasks) {
    const pillClass =
      t.status === 'done'
        ? 'pill-ok'
        : t.status === 'in_progress'
          ? 'pill-agy'
          : t.status === 'blocked'
            ? 'pill-danger'
            : 'pill-muted';
    const card = document.createElement('div');
    card.className = 'task-card';
    card.innerHTML = `
      <div class="task-head">
        <strong>#${t.id} ${escapeHtml(t.title)}</strong>
        <span class="pill pill-xs ${pillClass}">${escapeHtml(t.status)}</span>
      </div>
      <div class="muted tiny">Owner: ${t.owner ? `@${escapeHtml(t.owner)}` : 'unassigned'} · by @${escapeHtml(t.createdBy)}</div>
      ${t.description ? `<div class="small">${escapeHtml(t.description)}</div>` : ''}
      ${t.result ? `<div class="muted tiny">Result: ${escapeHtml(t.result)}</div>` : ''}
      <div class="member-actions">
        ${t.status !== 'done' ? `<button class="btn btn-secondary btn-xs" data-task-done="${t.id}">Mark Done</button>` : ''}
        ${t.status === 'done' ? `<button class="btn btn-ghost btn-xs" data-task-reopen="${t.id}">Reopen</button>` : ''}
      </div>
    `;
    list.appendChild(card);
  }
}

function renderSharedMemory() {
  $('shared-rev').textContent = `rev ${state.sharedMemory.rev} · updated by ${state.sharedMemory.updatedBy || 'system'}`;
  $('shared-view').innerHTML = renderMarkdown(state.sharedMemory.content);
  if (!state.editingShared) {
    $('shared-editor').value = state.sharedMemory.content;
  }
}

function renderLinks() {
  const datalist = $('running-project-paths');
  const others = state.runningProjects.filter((p) => p.projectRoot !== state.swarm?.projectRoot);
  datalist.innerHTML = others
    .map((p) => `<option value="${escapeHtml(p.projectRoot)}">${escapeHtml(p.name)} (${escapeHtml(p.url)})</option>`)
    .join('');

  const list = $('links-list');
  list.innerHTML = '';
  if (!state.linkedProjects.length) {
    list.innerHTML =
      '<p class="muted small">No linked external projects. Add a directory above (or run <code>swarmit link &lt;dir&gt; --ro|--rw</code>) to grant cross-project access.</p>';
    return;
  }
  for (const l of state.linkedProjects) {
    const live = state.runningProjects.find((p) => p.projectRoot === l.path);
    const card = document.createElement('div');
    card.className = 'task-card';
    card.innerHTML = `
      <div class="task-head">
        <strong>${escapeHtml(l.alias)}</strong>
        <span class="pill pill-xs ${l.mode === 'rw' ? 'pill-warn' : 'pill-agy'}">${escapeHtml(l.mode.toUpperCase())}</span>
      </div>
      <div class="muted tiny" style="font-family:var(--mono);word-break:break-all">${escapeHtml(l.path)}</div>
      <div class="member-actions">
        ${live ? `<a class="btn btn-secondary btn-xs" href="${escapeHtml(live.url)}" target="_blank" style="text-decoration:none">Open Swarm ↗</a>` : ''}
        <button class="btn btn-ghost btn-xs" data-unlink="${escapeHtml(l.alias)}">Revoke</button>
      </div>
    `;
    list.appendChild(card);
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
  if (tabName === 'links') {
    refreshProjectsAndLinks();
  }
  if (tabName === 'diff' && state.selectedDiffMember) {
    loadDiff(state.selectedDiffMember);
  }
  if (tabName === 'turns') {
    refreshTurns();
  }
}

async function refreshProjectsAndLinks() {
  try {
    const [pData, lData] = await Promise.all([api('GET', '/api/projects'), api('GET', '/api/links')]);
    state.runningProjects = pData.projects || [];
    state.linkedProjects = lData.links || [];
    renderTopbar();
    renderLinks();
  } catch {
    // Ignore transient refresh errors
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
  state.suggestedModels = data.suggestedModels || { agy: [], codex: [] };
  state.git = data.git || state.git;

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
  renderRoster();
}

function upsertTask(task) {
  const idx = state.tasks.findIndex((t) => t.id === task.id);
  if (idx === -1) state.tasks.push(task);
  else state.tasks[idx] = task;
  renderTasks();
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

  es.addEventListener('resync', () => bootstrap().catch(() => {}));
  es.addEventListener('swarm.updated', (e) => {
    trackId(e);
    state.swarm = JSON.parse(e.data);
    renderRoster();
  });
  es.addEventListener('swarm.idle_with_open_tasks', (e) => {
    const d = JSON.parse(e.data);
    showToast(`Swarm idle with ${d.openTaskCount} open task(s) on the Task Board.`);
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

function updateModelSuggestions() {
  const engine = $('m-engine').value;
  const list = $('model-suggestions');
  const models = state.suggestedModels[engine] || [];
  list.innerHTML = models.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
  $('m-model').placeholder = models[0] ? `Default: ${models[0]}` : 'Model ID';
  const canWt = state.git.isGitRepo && state.git.hasCommits;
  for (const selId of ['m-workspace', 'f-workspace']) {
    const wtOpt = $(selId)?.querySelector('option[value="worktree"]');
    if (wtOpt) wtOpt.disabled = !canWt;
  }
}

// Topbar controls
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
    showToast(val ? `Leader switched to @${val}` : 'Switched to Leaderless Peer mode');
  } catch (err) {
    showToast(err.message);
    renderTopbar();
  }
});

$('approval-mode-select').addEventListener('change', async (e) => {
  try {
    await api('PATCH', '/api/swarm', { approvalMode: e.target.value });
    showToast(`Approval mode: ${e.target.value}`);
  } catch (err) {
    showToast(err.message);
  }
});

$('approval-inbox').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-resolve]');
  if (!btn) return;
  const id = Number(btn.dataset.resolve);
  const decision = btn.dataset.decision;
  const qInputs = [...$('approval-inbox').querySelectorAll(`[data-aid="${id}"]`)];
  const answers = qInputs.length
    ? Object.fromEntries(qInputs.map((inp) => [inp.dataset.qid, inp.value]))
    : undefined;
  try {
    await api('POST', `/api/approvals/${id}/resolve`, {
      decision,
      answers,
      text: qInputs[0]?.value,
    });
    for (const inp of qInputs) delete state.approvalDrafts[inp.dataset.approvalQ];
    showToast(`Approval #${id} -> ${decision}`);
  } catch (err) {
    showToast(err.message);
  }
});

// Composer & Steer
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
    showToast(`Steered @${state.steerTarget}`);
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
    if (act === 'diff') {
      state.selectedDiffMember = name;
      $('diff-member-select').value = name;
      switchTab('diff');
      return;
    }
    if (act === 'steer') {
      state.steerTarget = name;
      $('steer-target-label').textContent = `Steer @${name}`;
      $('steer-bar').classList.remove('hidden');
      $('steer-input').focus();
      return;
    }
    if (act === 'fork') {
      $('f-source').value = name;
      $('fork-modal-title').textContent = `Fork @${name} (Native Session Fork)`;
      $('f-name').value = `${name}-fork`;
      $('fork-error').classList.add('hidden');
      updateModelSuggestions();
      $('fork-modal-backdrop').classList.remove('hidden');
      $('f-name').focus();
      return;
    }
    if (act === 'model') {
      const m = state.members.find((x) => x.name === name);
      if (!m) return;
      $('s-name').value = name;
      $('model-modal-title').textContent = `Switch Model for @${name} (Keep Session)`;
      $('s-model').value = m.model;
      $('s-effort').value = m.effort || 'high';
      const models = state.suggestedModels[m.engine] || [];
      $('switch-model-suggestions').innerHTML = models.map((x) => `<option value="${escapeHtml(x)}"></option>`).join('');
      $('model-modal-backdrop').classList.remove('hidden');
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

// Tasks
$('task-create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('task-title-input').value.trim();
  if (!title) return;
  try {
    await api('POST', '/api/tasks', { title });
    $('task-title-input').value = '';
  } catch (err) {
    showToast(err.message);
  }
});

$('tasks-list').addEventListener('click', async (e) => {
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

// Cross-project links controls
$('link-create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const projectPath = $('link-path-input').value.trim();
  const alias = $('link-alias-input').value.trim() || null;
  const mode = $('link-mode-select').value;
  if (!projectPath) return;
  try {
    const res = await api('POST', '/api/links', { path: projectPath, alias, mode });
    $('link-path-input').value = '';
    $('link-alias-input').value = '';
    state.linkedProjects = res.links || [];
    renderLinks();
    showToast(`Linked ${res.link.alias} [${res.link.mode.toUpperCase()}]`);
  } catch (err) {
    showToast(err.message);
  }
});

$('links-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-unlink]');
  if (!btn) return;
  try {
    const res = await api('DELETE', `/api/links/${encodeURIComponent(btn.dataset.unlink)}`);
    state.linkedProjects = res.links || [];
    renderLinks();
    showToast(`Revoked link ${btn.dataset.unlink}`);
  } catch (err) {
    showToast(err.message);
  }
});

// Diff & Turns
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
$('btn-diff-prune').addEventListener('click', async () => {
  try {
    const res = await api('POST', '/api/worktrees/prune', {});
    showToast(`Pruned ${res.removed.length} worktree(s).`);
  } catch (err) {
    showToast(err.message);
  }
});
$('btn-turns-refresh').addEventListener('click', refreshTurns);

// Modals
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

// Fork modal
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
    showToast(`Forked @${source} -> @${res.member.name} (${res.nativeForked ? 'native session fork' : 'fresh session'})`);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

// Model switch modal
$('btn-model-close').addEventListener('click', () => $('model-modal-backdrop').classList.add('hidden'));
$('btn-model-cancel').addEventListener('click', () => $('model-modal-backdrop').classList.add('hidden'));
$('model-switch-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const target = $('s-name').value;
  try {
    const res = await api('PATCH', `/api/members/${encodeURIComponent(target)}`, {
      model: $('s-model').value.trim(),
      effort: $('s-effort').value,
    });
    $('model-modal-backdrop').classList.add('hidden');
    showToast(`Switched @${target} -> ${res.member.model} (session kept)`);
  } catch (err) {
    showToast(err.message);
  }
});

bootstrap().then(connectSse).catch((err) => {
  showToast(`Failed to connect: ${err.message}`);
});
