import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_EFFORTS,
  DEFAULT_MODELS,
  DEFAULT_TURN_TIMEOUT_MS,
  TEAM_PRESETS,
  normalizeMemberName,
  parseMentionsFromText,
  pickRandomMemberName,
  resolveTurnReplyScope,
} from './constants.mjs';
import { buildSystemInstructions, buildTurnPrompt } from './prompt.mjs';
import { listRecentProjects, listRunningProjects } from './registry.mjs';
import { RuntimeManager } from './runtime/index.mjs';
import {
  createMemberWorktree,
  ensureGitExclude,
  ensureGitWorktreeReady,
  getWorktreeFingerprint,
  inspectGitRepo,
  mergeMemberWorktree,
  removeMemberWorktree,
  runWorktreeVerification,
  summarizeWorktreeChanges,
} from './worktree.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_DIR = path.resolve(__dirname, '..', 'bin');
const BIN_PATH = path.join(BIN_DIR, 'swarm-it');

export class SwarmDispatcher {
  constructor(store, options = {}) {
    this.store = store;
    this.hubUrlProvider = options.hubUrlProvider || (() => '');
    this.permissions = options.permissions || 'unrestricted';
    this._explicitTurnTimeoutMs = options.turnTimeoutMs || null;
    this.turnTimeoutMs = options.turnTimeoutMs || DEFAULT_TURN_TIMEOUT_MS;
    this.runtimeManager = new RuntimeManager({
      runtimeMode: options.runtimeMode || store.getSwarmState().runtimeMode || 'persistent',
      customRunners: options.customRunners || {},
    });
    this.activeTurns = new Map(); // memberName -> { turnId, controller, promise, member }
    this.transitioningMembers = new Set(); // members mid-engine-switch (blocked from dispatch)
    this.pendingRollovers = new Set(); // members that self-rolled over mid-turn (close old runtime after turn finishes)
    this.pendingApprovals = new Map(); // approvalId -> { memberName, resolve }
    this.liveStreams = new Map(); // memberName -> { memberName, engine, text, thought, tool, updatedAt }
    this.contextUsages = new Map(); // memberName -> { used, size, pct }
    this._lastCharterHashByMember = new Map(); // memberName -> last injected SWARM.md sha1
    this._lastDeliveredWorktreeSig = new Map(); // memberName -> worktree fingerprint already surfaced on a Delivery Card
    this._activityListeners = new Set();
    this._streamListeners = new Set();
    this._contextListeners = new Set();
    this._scheduling = false;
    this._shuttingDown = false;

    ensureGitExclude(this.store.paths.projectRoot);
  }

  onActivity(fn) {
    this._activityListeners.add(fn);
    return () => this._activityListeners.delete(fn);
  }

  onStream(fn) {
    this._streamListeners.add(fn);
    return () => this._streamListeners.delete(fn);
  }

  onContextUsage(fn) {
    this._contextListeners.add(fn);
    return () => this._contextListeners.delete(fn);
  }

  getLiveStreams() {
    return Object.fromEntries(this.liveStreams.entries());
  }

  getContextUsages() {
    const out = {};
    for (const m of this.store.listMembers({ includeKilled: false })) {
      if (m.contextSize > 0) {
        out[m.name] = {
          memberName: m.name,
          used: m.contextUsed,
          size: m.contextSize,
          pct: m.contextPct,
          compactCount: m.compactCount,
        };
      }
    }
    for (const [k, v] of this.contextUsages.entries()) {
      out[k] = v;
    }
    return out;
  }

  getNativeCommands() {
    const base = [
      { name: 'compact', source: 'native', usage: '/compact [@member|@all]', description: 'Native context compaction (Codex / AGY)', descriptionZh: '调用原生上下文压缩（Codex / AGY）' },
      { name: 'rollover', source: 'swarm', usage: '/rollover @member [summary]', description: 'Archive old session & start fresh context in-place', descriptionZh: '原位换新会话（保留角色/worktree，归档旧会话）' },
      { name: 'fork', source: 'native', usage: '/fork @source <new-name> [-w] [brief]', description: 'Native session fork (Codex / AGY)', descriptionZh: '原生分叉成员会话（Codex / AGY）' },
      { name: 'plan', source: 'native', usage: '/plan [@member] <task>', description: 'Native planning mode (AGY / Codex)', descriptionZh: '调用原 Agent 规划模式' },
      { name: 'review', source: 'codex', usage: '/review [@codex] [scope]', description: 'Native code review (Codex / AGY)', descriptionZh: '调用原 Agent 代码审查' },
      { name: 'browser', source: 'agy', usage: '/browser [@gemini] <task>', description: 'Native browser agent (AGY)', descriptionZh: '调用 AGY 原生浏览器指令' },
      { name: 'goal', source: 'agy', usage: '/goal [@gemini] <objective>', description: 'Native goal runner (AGY)', descriptionZh: '调用 AGY 原生 /goal 指令' },
      { name: 'grill-me', source: 'agy', usage: '/grill-me [@gemini] <topic>', description: 'Native design interview (AGY)', descriptionZh: '调用 AGY 原生 /grill-me 访谈' },
      { name: 'boost', source: 'agy', usage: '/boost [@gemini] <task>', description: 'Native deep-thinking mode (AGY)', descriptionZh: '调用 AGY 原生 /boost 指令' },
      { name: 'learn', source: 'agy', usage: '/learn [@gemini] [lesson]', description: 'Native skill/rule learning (AGY)', descriptionZh: '调用 AGY 原生 /learn 指令' },
      { name: 'steer', source: 'swarm', usage: '/steer @member <guidance>', description: 'Mid-turn guidance without abort', descriptionZh: '向运行中成员发送中途纠偏' },
      { name: 'wake', source: 'swarm', usage: '/wake @member', description: 'Manually wake an idle member', descriptionZh: '手动唤醒空闲成员' },
      { name: 'pause', source: 'swarm', usage: '/pause @member', description: 'Pause member scheduling', descriptionZh: '暂停成员调度' },
      { name: 'resume', source: 'swarm', usage: '/resume @member', description: 'Resume paused member', descriptionZh: '恢复已暂停成员' },
    ];
    const seen = new Set(base.map((c) => c.name));
    for (const rt of this.runtimeManager.runtimes.values()) {
      if (Array.isArray(rt?.availableCommands)) {
        for (const cmd of rt.availableCommands) {
          if (cmd?.name && !seen.has(cmd.name)) {
            seen.add(cmd.name);
            base.push({
              name: cmd.name,
              source: rt.engine || 'agy',
              usage: `/${cmd.name} [@member]`,
              description: cmd.description || '',
              descriptionZh: cmd.description || '',
            });
          }
        }
      }
    }
    return base;
  }

  _emitStream(payload) {
    for (const fn of this._streamListeners) {
      try {
        fn(payload);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  _emitContextUsage(memberName, usage) {
    const used = Number(usage?.used || 0);
    const size = Number(usage?.size || 0);
    if (size <= 0) return;
    const saved = this.store.recordMemberContextUsage(memberName, { used, size });
    const pct = saved?.pct ?? Math.min(100, Math.round((used / size) * 100));
    const compactCount = saved?.compactCount ?? 0;
    const entry = { memberName, used, size, pct, compactCount };
    this.contextUsages.set(memberName, entry);
    for (const fn of this._contextListeners) {
      try {
        fn(entry);
      } catch {
        // Ignore
      }
    }
  }

  clearMemberStream(memberName) {
    const clean = String(memberName || '').replace(/^@+/, '').toLowerCase();
    if (!this.liveStreams.has(clean)) return;
    this.liveStreams.delete(clean);
    this._emitStream({ memberName: clean, done: true, text: '', thought: '', tool: '' });
  }

  _emitActivity(memberName, activity) {
    for (const fn of this._activityListeners) {
      try {
        fn({ memberName, activity, timestamp: new Date().toISOString() });
      } catch {
        // Ignore subscriber error
      }
    }
  }

  getActiveTurnId(memberName) {
    const clean = String(memberName || '').replace(/^@+/, '').toLowerCase();
    return this.activeTurns.get(clean)?.turnId ?? null;
  }

  applyPreset(presetName, { lang = 'zh' } = {}) {
    const preset = TEAM_PRESETS[presetName];
    if (!preset) {
      throw new Error(
        `Unknown preset "${presetName}". Available presets: ${Object.keys(TEAM_PRESETS).join(', ')}`
      );
    }
    const gitInfo = inspectGitRepo(this.store.paths.projectRoot);
    const canWorktree = gitInfo.isGitRepo && Boolean(gitInfo.headCommit);
    const takenNames = this.store.listMembers({ includeKilled: true }).map((m) => m.name);
    const slotToName = new Map();
    for (const spec of preset.members) {
      const assigned = pickRandomMemberName(takenNames, { lang });
      takenNames.push(assigned);
      slotToName.set(spec.name, assigned);
    }

    const rewriteBrief = (rawBrief) => {
      let text = String(rawBrief || '');
      for (const [slot, actual] of slotToName.entries()) {
        text = text.replace(new RegExp(`@${slot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), `@${actual}`);
      }
      return text;
    };

    const added = [];
    for (const spec of preset.members) {
      const generatedName = slotToName.get(spec.name);
      const mode = spec.workspace === 'worktree' && canWorktree ? 'worktree' : 'inherit';
      const { member } = this.provisionAndAddMember({
        ...spec,
        name: generatedName,
        lang,
        brief: rewriteBrief(spec.brief),
        workspaceMode: mode,
        createdBy: 'human',
        wakeImmediately: false,
        postBrief: false,
      });
      added.push(member);
    }
    if (preset.leader !== undefined) {
      const mappedLeader = preset.leader ? slotToName.get(preset.leader) || preset.leader : null;
      this.store.setLeader(mappedLeader, { announce: false });
    }
    return added;
  }

  _resolveWorkspaceMode(workspaceMode, readonly) {
    if (workspaceMode === 'worktree' || workspaceMode === 'inherit') return workspaceMode;
    if (!readonly) {
      const gitInfo = inspectGitRepo(this.store.paths.projectRoot);
      const canWt = gitInfo.isGitRepo && Boolean(gitInfo.headCommit);
      const existingInheritWriters = this.store
        .listMembers({ includeKilled: false })
        .filter((m) => m.workspaceMode === 'inherit' && !m.readonly);
      if (canWt && existingInheritWriters.length >= 1) return 'worktree';
    }
    return 'inherit';
  }

  provisionAndAddMember({
    name,
    lang = 'zh',
    displayName = null,
    avatarColor = null,
    engine = 'agy',
    model,
    effort,
    role = '',
    brief = '',
    workspaceMode = 'inherit',
    readonly = false,
    nativePolicy = 'native',
    sessionId = null,
    forkedFrom = null,
    token = null,
    createdBy = 'human',
    wakeImmediately = false,
    wakeFromHuman = false,
    postBrief = true,
  }) {
    const resolvedWorkspaceMode = this._resolveWorkspaceMode(workspaceMode, readonly);

    const cleanName = this.store.validateNewMember({ name, engine, workspaceMode: resolvedWorkspaceMode, lang });
    let workspacePath = this.store.paths.projectRoot;
    let branchName = null;
    let baseCommit = null;

    if (resolvedWorkspaceMode === 'worktree') {
      const occupiedPaths = this.store
        .listMembers({ includeKilled: false })
        .map((m) => m.workspacePath)
        .filter(Boolean);
      const wt = createMemberWorktree(this.store.paths.projectRoot, cleanName, { occupiedPaths });
      workspacePath = wt.workspacePath;
      branchName = wt.branchName;
      baseCommit = wt.baseCommit;
    }

    const result = this.store.addMember({
      name: cleanName,
      displayName,
      avatarColor,
      engine,
      model,
      effort,
      role,
      brief,
      workspaceMode: resolvedWorkspaceMode,
      workspacePath,
      branchName,
      baseCommit,
      readonly,
      nativePolicy,
      sessionId,
      forkedFrom,
      token,
      createdBy,
      wakeImmediately,
      wakeFromHuman,
      postBrief,
    });

    if (wakeImmediately) {
      this.schedule();
    }
    return result;
  }

  /**
   * Align existing parallel writable `inherit` members with multi-model Git worktree isolation.
   * - If `initGit` is true (or repo is Git with 0 commits), ensures Git + initial commit first.
   * - In Leader mode, keeps Leader on `inherit` (if applicable) and moves other writers to worktrees.
   * - In Peer mode (no Leader), moves all parallel writers to isolated worktrees.
   */
  async isolateInheritWriters({ initGit = false } = {}) {
    let gitInfo = inspectGitRepo(this.store.paths.projectRoot);
    if (!gitInfo.isGitRepo || !gitInfo.headCommit) {
      if (!initGit && !gitInfo.isGitRepo) {
        throw new Error('Project is not a Git repository. Pass initGit=true to initialize Git first.');
      }
      gitInfo = ensureGitWorktreeReady(this.store.paths.projectRoot);
    }

    const leaderId = this.store.getSwarmState().leaderMemberId || null;
    const activeMembers = this.store.listMembers({ includeKilled: false });
    const inheritWriters = activeMembers.filter((m) => m.workspaceMode === 'inherit' && !m.readonly);
    if (inheritWriters.length < 2) {
      return { isolated: [], git: gitInfo };
    }

    const toIsolate = leaderId
      ? inheritWriters.filter((m) => m.name !== leaderId)
      : inheritWriters;
    if (toIsolate.length === 0) {
      return { isolated: [], git: gitInfo };
    }

    const busy = toIsolate.find((m) => this.activeTurns.has(m.name));
    if (busy) {
      throw new Error(`Member "@${busy.name}" is currently running a turn. Wait or stop it before isolating worktrees.`);
    }

    const occupiedPaths = activeMembers.map((m) => m.workspacePath).filter(Boolean);
    const isolated = [];
    for (const m of toIsolate) {
      const wt = createMemberWorktree(this.store.paths.projectRoot, m.name, { occupiedPaths });
      occupiedPaths.push(wt.workspacePath);
      await this.runtimeManager.closeMember(m.name);
      const updated = this.store.updateMember(m.name, {
        workspaceMode: 'worktree',
        workspacePath: wt.workspacePath,
        branchName: wt.branchName,
        baseCommit: wt.baseCommit,
        // Fresh session cleanly binds the native agent to the new worktree cwd
        sessionId: null,
      });
      isolated.push(updated);
    }

    if (isolated.length > 0) {
      this.store.addPost({
        author: 'system',
        authorEngine: 'system',
        body: `已按多模型并行规范将 ${isolated.map((m) => `@${m.name}`).join('、')} 切入独立 Git worktree 分支隔离`,
        topic: 'git',
        kind: 'system',
      });
    }

    return { isolated, git: inspectGitRepo(this.store.paths.projectRoot) };
  }

  async forkMember({
    sourceName,
    name,
    lang = 'zh',
    role,
    brief,
    workspaceMode = 'inherit',
    model,
    effort,
    readonly,
    freshSession = false,
    createdBy = 'human',
    wakeImmediately = true,
    wakeFromHuman = true,
  }) {
    const source = this.store.getMember(sourceName, { includeToken: true });
    if (!source) throw new Error(`Source member "@${sourceName}" not found.`);

    const resolvedReadonly = readonly !== undefined ? Boolean(readonly) : source.readonly;
    const resolvedWorkspaceMode = this._resolveWorkspaceMode(workspaceMode, resolvedReadonly);

    const cleanName = this.store.validateNewMember({
      name,
      engine: source.engine,
      workspaceMode: resolvedWorkspaceMode,
      lang,
    });

    let workspacePath = this.store.paths.projectRoot;
    let branchName = null;
    let baseCommit = null;
    if (resolvedWorkspaceMode === 'worktree') {
      const occupiedPaths = this.store
        .listMembers({ includeKilled: false })
        .map((m) => m.workspacePath)
        .filter(Boolean);
      const wt = createMemberWorktree(this.store.paths.projectRoot, cleanName, { occupiedPaths });
      workspacePath = wt.workspacePath;
      branchName = wt.branchName;
      baseCommit = wt.baseCommit;
    }

    const newToken = crypto.randomBytes(24).toString('hex');
    const swarmState = this.store.getSwarmState();
    const resolvedModel = model || source.model;
    const resolvedEffort = effort || source.effort;
    const resolvedRole = role || `${source.role} (Fork)`;
    const resolvedBrief = brief || source.brief;
    const resolvedPolicy = source.nativePolicy || 'native';

    const devInstructions = buildSystemInstructions({
      member: {
        name: cleanName,
        engine: source.engine,
        model: resolvedModel,
        role: resolvedRole,
        brief: resolvedBrief,
        workspaceMode: resolvedWorkspaceMode,
        workspacePath,
        readonly: resolvedReadonly,
      },
      swarmState,
      linkedProjects: this.store.listLinkedProjects(),
      projectCharter: this.store.getProjectCharter(),
      useMcpTools: true,
    });

    let forkedSessionId = null;
    const liveRuntime = this.runtimeManager.getRuntime(source.name);
    const effectiveSourceSessionId =
      source.sessionId || liveRuntime?.sessionId || liveRuntime?.threadId || null;
    if (!freshSession && effectiveSourceSessionId) {
      try {
        forkedSessionId = await this.runtimeManager.forkNativeSession({
          sourceMember: { ...source, sessionId: effectiveSourceSessionId },
          newMemberToken: newToken,
          cwd: workspacePath,
          model: resolvedModel,
          developerInstructions: devInstructions,
          hubUrl: this.hubUrlProvider(),
          approvalMode: swarmState.approvalMode,
          isolateMemories: swarmState.isolateCodexMemories,
        });
      } catch {
        forkedSessionId = null;
      }
    }

    const added = this.store.addMember({
      name: cleanName,
      engine: source.engine,
      model: resolvedModel,
      effort: resolvedEffort,
      role: resolvedRole,
      brief: resolvedBrief,
      workspaceMode: resolvedWorkspaceMode,
      workspacePath,
      branchName,
      baseCommit,
      readonly: resolvedReadonly,
      nativePolicy: resolvedPolicy,
      sessionId: forkedSessionId,
      forkedFrom: source.name,
      token: newToken,
      createdBy,
      wakeImmediately,
      wakeFromHuman,
      postBrief: true,
    });

    // Seed forked member's private memory with a snapshot of the source member's private notes
    try {
      const srcPriv = this.store.getPrivateMemory(source.name);
      if (srcPriv?.content) {
        this.store.writePrivateMemory({
          memberName: cleanName,
          mode: 'append',
          content: `Inherited private notes from @${source.name} at fork:\n\n${srcPriv.content}`,
        });
      }
    } catch {
      // Non-fatal
    }

    if (wakeImmediately) this.schedule();
    return { ...added, nativeForked: Boolean(forkedSessionId) };
  }

  /**
   * Archive a member's current session into sessionHistory and switch it to a fresh clean
   * context window IN-PLACE (keeping exact name, role, Leader status, nativePolicy & worktree).
   * Handles both external/idle rollovers and safe mid-turn self-rollovers cleanly.
   */
  async rolloverMember(
    name,
    { summary = '', reason = 'Context rollover', actor = 'human', wakeImmediately = false, wakeFromHuman = true } = {}
  ) {
    const clean = String(name || '').replace(/^@+/, '').toLowerCase();
    const current = this.store.getMember(clean);
    if (!current) throw new Error(`Member "@${clean}" not found.`);
    if (current.status === 'killed') throw new Error(`Cannot rollover killed member "@${clean}".`);

    const isSelfMidTurn =
      this.activeTurns.has(clean) &&
      String(actor || '').replace(/^@+/, '').toLowerCase() === clean;

    if (isSelfMidTurn) {
      // Defer closing the old runtime process until the current MCP turn completes cleanly
      this.pendingRollovers.add(clean);
      this.contextUsages.delete(clean);
      const res = this.store.rolloverMemberSession(clean, {
        summary,
        reason,
        actor,
        wakeImmediately: Boolean(wakeImmediately),
        wakeFromHuman: Boolean(wakeFromHuman),
        announce: true,
      });
      return { ...res, deferredUntilTurnEnd: true };
    }

    // External or idle rollover: abort any active turn and close old runtime session immediately
    this.transitioningMembers.add(clean);
    try {
      this.abortMemberTurn(clean);
      this._cancelPendingApprovalsForMember(clean);
      await this.runtimeManager.closeMember(clean);
      this.contextUsages.delete(clean);
      const res = this.store.rolloverMemberSession(clean, {
        summary,
        reason,
        actor,
        wakeImmediately: Boolean(wakeImmediately),
        wakeFromHuman: Boolean(wakeFromHuman),
        announce: true,
      });
      if (wakeImmediately) this.schedule();
      return { ...res, deferredUntilTurnEnd: false };
    } finally {
      this.transitioningMembers.delete(clean);
      this.schedule();
    }
  }

  async updateMemberConfig(
    name,
    { newName, name: altNewName, displayName, avatarColor, engine, model, effort, role, brief, readonly, nativePolicy, lastError } = {}
  ) {
    let clean = String(name || '').replace(/^@+/, '').toLowerCase();
    const current = this.store.getMember(clean);
    if (!current) throw new Error(`Member "@${clean}" not found.`);

    const switchingEngine = engine !== undefined && engine !== current.engine;
    // Validate engine-switch eligibility BEFORE mutating member identity so combined rename+engine never partially commits
    if (switchingEngine && (this.activeTurns.has(clean) || this.transitioningMembers.has(clean))) {
      const err = new Error(`Cannot switch engine for @${clean} while a turn or transition is active.`);
      err.statusCode = 409;
      throw err;
    }

    const requestedName = newName ?? (altNewName && altNewName !== clean ? altNewName : undefined);
    const normalizedNew = requestedName !== undefined ? normalizeMemberName(requestedName) : clean;

    if (switchingEngine) {
      this.transitioningMembers.add(clean);
      this.transitioningMembers.add(normalizedNew);
    }

    try {
      if (normalizedNew !== clean) {
        this.store.renameMember(clean, normalizedNew);
        this.runtimeManager.renameMember(clean, normalizedNew);
        const active = this.activeTurns.get(clean);
        if (active) {
          this.activeTurns.delete(clean);
          active.member.name = normalizedNew;
          this.activeTurns.set(normalizedNew, active);
        }
        for (const entry of this.pendingApprovals.values()) {
          if (entry.memberName === clean) entry.memberName = normalizedNew;
        }
        clean = normalizedNew;
      }

      const patch = { displayName, avatarColor, model, effort, role, brief, readonly, nativePolicy, lastError };
      if (switchingEngine) {
        await this.runtimeManager.closeMember(clean);
        patch.engine = engine;
        patch.sessionId = null;
        patch.contextUsed = 0;
        patch.contextSize = 0;
        patch.compactCount = 0;
        this.contextUsages.delete(clean);
        if (patch.model === undefined) {
          patch.model = DEFAULT_MODELS[engine] || DEFAULT_MODELS.agy;
        }
        if (patch.effort === undefined) {
          patch.effort = DEFAULT_EFFORTS[engine] || 'high';
        }
      }

      return this.store.updateMember(clean, patch);
    } finally {
      if (switchingEngine) {
        this.transitioningMembers.delete(current.name);
        this.transitioningMembers.delete(normalizedNew);
        this.schedule();
      }
    }
  }

  async steerMember(name, text) {
    const clean = String(name || '').replace(/^@+/, '').toLowerCase();
    const trimmed = String(text || '').trim();
    if (!trimmed) throw new Error('Steer text cannot be empty.');
    const member = this.store.getMember(clean);
    if (!member) throw new Error(`Member "@${clean}" not found.`);

    const active = this.activeTurns.get(clean);
    if (active && this.runtimeManager.usesPersistent(member.engine)) {
      const steered = await this.runtimeManager.steer(clean, trimmed);
      this.store.addPost({
        author: 'human',
        authorEngine: 'human',
        mentions: [],
        topic: 'steer',
        body: `[Steer -> @${clean}] ${trimmed}`,
        kind: 'system',
        isHuman: false,
      });
      return steered;
    }

    // Fallback when member is idle or running in batch mode: post directly to board & wake
    const posted = this.store.addPost({
      author: 'human',
      authorEngine: 'human',
      mentions: [clean],
      topic: 'steer',
      body: `@${clean} ${trimmed}`,
      isHuman: true,
    });
    this.schedule();
    return { steered: false, queuedAsPost: posted.post.id };
  }

  /**
   * Invoke each target member's official native compaction (`/compact` in AGY ACP,
   * `thread/compact/start` in Codex App Server).
   */
  async compactMembers({ targets = null, announce = true } = {}) {
    const allAlive = this.store.listMembers({ includeKilled: false, includeToken: true });
    const wanted =
      Array.isArray(targets) && targets.length > 0 && !targets.includes('all')
        ? targets
            .map((t) => String(t).replace(/^@+/, '').toLowerCase())
            .map((n) => allAlive.find((m) => m.name === n))
            .filter(Boolean)
        : allAlive;

    if (wanted.length === 0) {
      throw new Error('No matching active members to compact.');
    }

    const swarmState = this.store.getSwarmState();
    const linkedProjects = this.listEffectiveLinkedProjects();
    const rwLinkedPaths = linkedProjects.filter((l) => l.mode === 'rw').map((l) => l.path);
    const hubUrl = this.hubUrlProvider();
    const childPath = `${BIN_DIR}${path.delimiter}${process.env.PATH || ''}`;

    const results = [];
    for (const member of wanted) {
      if (this.activeTurns.has(member.name) || this.transitioningMembers.has(member.name)) {
        results.push({ member: member.name, ok: false, error: 'busy (turn or compaction active)' });
        continue;
      }
      this.transitioningMembers.add(member.name);
      try {
        const systemInstructions = buildSystemInstructions({
          member,
          swarmState,
          linkedProjects,
          useMcpTools: true,
        });
        const additionalDirs = member.readonly ? [] : rwLinkedPaths;
        const env = {
          PATH: childPath,
          SWARM_IT_URL: hubUrl,
          SWARM_IT_TOKEN: member.token,
          SWARM_IT_MEMBER: member.name,
          SWARM_IT_BIN: BIN_PATH,
        };
        const res = await this.runtimeManager.compactMember({
          member,
          hubUrl,
          systemPromptAppend: systemInstructions,
          developerInstructions: systemInstructions,
          approvalMode: swarmState.approvalMode,
          isolateMemories: swarmState.isolateCodexMemories,
          additionalDirs,
          rwLinkedPaths,
          env,
          onSessionOpen: (sid) => {
            if (sid && sid !== member.sessionId) {
              try {
                this.store.updateMember(member.name, { sessionId: sid });
              } catch {
                // Ignore
              }
            }
          },
          onActivity: (text) => this._emitActivity(member.name, text),
          onContextUsage: (usage) => this._emitContextUsage(member.name, usage),
          onApprovalRequest: (req) =>
            this.requestApproval({
              memberName: member.name,
              engine: member.engine,
              ...req,
            }),
        });
        this.store.incrementMemberCompactCount(member.name);
        results.push({ member: member.name, ok: true, ...res });
      } catch (err) {
        results.push({ member: member.name, ok: false, error: err.message });
      } finally {
        this._cancelPendingApprovalsForMember(member.name);
        this.transitioningMembers.delete(member.name);
      }
    }

    if (announce) {
      const summary = results
        .map((r) => (r.ok ? `@${r.member} ✓` : `@${r.member} (${r.error})`))
        .join(' · ');
      this.store.addPost({
        author: 'system',
        authorEngine: 'system',
        topic: 'compact',
        body: `/compact -> ${summary}`,
        kind: 'system',
      });
    }

    this.schedule();
    return results;
  }

  setLeader(memberNameOrNull) {
    return this.store.setLeader(memberNameOrNull, { announce: true });
  }

  pauseSwarm(reason = 'manual') {
    return this.store.updateSwarmSettings({ paused: true, pauseReason: reason });
  }

  resumeSwarm({ resetBudget = true } = {}) {
    const state = this.store.updateSwarmSettings({ paused: false, resetBudget });
    this.schedule();
    return state;
  }

  pauseMember(name) {
    this.abortMemberTurn(name);
    return this.store.updateMember(name, { status: 'paused', currentActivity: null });
  }

  resumeMember(name) {
    const member = this.store.getMember(name);
    if (!member) throw new Error(`Member "@${name}" not found.`);
    if (member.status === 'killed') throw new Error(`Cannot resume killed member "@${name}".`);
    const updated = this.store.updateMember(name, { status: 'waiting' });
    this.schedule();
    return updated;
  }

  wakeMember(name, reason = 'Manual wake by human', { fromHuman = true } = {}) {
    const member = this.store.getMember(name);
    if (!member) throw new Error(`Member "@${name}" not found.`);
    if (member.status === 'killed') throw new Error(`Cannot wake killed member "@${name}".`);
    const updated = this.store.updateMember(name, {
      status: member.status === 'paused' ? 'waiting' : member.status,
      pendingWake: true,
      wakeReason: reason,
      wakeFromHuman: fromHuman,
    });
    this.schedule();
    return updated;
  }

  async killMember(name, { removeWorktree = false, forceWorktree = false } = {}) {
    const member = this.store.getMember(name);
    if (!member) throw new Error(`Member "@${name}" not found.`);
    this.abortMemberTurn(name);
    this._cancelPendingApprovalsForMember(member.name);
    await this.runtimeManager.closeMember(member.name);

    let worktreeResult = null;
    if (removeWorktree && member.workspaceMode === 'worktree') {
      worktreeResult = removeMemberWorktree(this.store.paths.projectRoot, member.workspacePath, {
        force: forceWorktree,
      });
    }

    const updated = this.store.updateMember(name, {
      status: 'killed',
      pendingWake: false,
      currentActivity: null,
    });
    return { member: updated, worktreeResult };
  }

  mergeMember(name, { postId = null } = {}) {
    const member = this.store.getMember(name);
    if (!member) throw new Error(`Member "@${name}" not found.`);
    const merged = mergeMemberWorktree(this.store.paths.projectRoot, member);
    const mergedAt = new Date().toISOString();
    let completedTaskId = null;
    if (postId != null) {
      const targetPost = this.store.getPost(postId);
      if (targetPost?.meta?.delivery) {
        const linkedTaskId = targetPost.meta.delivery.taskId ?? null;
        if (linkedTaskId != null) {
          const linked = this.store.listTasks().find((t) => t.id === linkedTaskId);
          if (linked && linked.status !== 'done') {
            this.store.updateTask(linked.id, {
              status: 'done',
              result: `Merged branch ${merged.branchName} (${merged.commit || 'HEAD'})`,
              actor: 'human',
            });
            completedTaskId = linked.id;
          }
        }
        this.store.updatePostMeta(postId, {
          delivery: {
            ...targetPost.meta.delivery,
            merged: true,
            mergedAt,
            taskCompleted: Boolean(completedTaskId),
          },
        });
      }
    }
    // Sync every unmerged Delivery Card referencing this branch so stale "Merge" buttons never linger
    this.store.markBranchDeliveriesMerged({
      branchName: merged.branchName,
      memberName: member.name,
      mergedAt,
      completedTaskId,
    });
    this.store.addPost({
      author: 'system',
      authorEngine: 'system',
      body: completedTaskId
        ? `Merged branch \`${merged.branchName}\` from @${member.name} into main workspace and marked Task #${completedTaskId} done.`
        : `Merged branch \`${merged.branchName}\` from @${member.name} into main workspace.`,
      topic: 'git',
      kind: 'system',
    });
    return { ...merged, completedTaskId };
  }

  async verifyMemberWorkspace(name, { command = null, postId = null } = {}) {
    const member = this.store.getMember(name);
    if (!member) throw new Error(`Member "@${name}" not found.`);
    const swarmState = this.store.getSwarmState();
    const cmd = String(command || swarmState.verifyCommand || '').trim();
    if (!cmd) {
      throw new Error('No verification command configured. Set one in Project Settings (⚙).');
    }
    const verify = await runWorktreeVerification(member.workspacePath, cmd);
    let updatedPost = null;
    if (postId != null) {
      const existing = this.store.getPost(postId);
      if (existing?.meta?.delivery) {
        updatedPost = this.store.updatePostMeta(postId, {
          delivery: { ...existing.meta.delivery, verify },
        });
      }
    }
    return { member: member.name, verify, post: updatedPost };
  }

  requestCrossEngineReview(name, { reviewer = null, postId = null } = {}) {
    const author = this.store.getMember(name);
    if (!author) throw new Error(`Member "@${name}" not found.`);
    const alive = this.store
      .listMembers({ includeKilled: false })
      .filter((m) => m.name !== author.name && m.status !== 'paused');

    let target = null;
    if (reviewer) {
      const cleanRev = String(reviewer).trim().replace(/^@+/, '').toLowerCase();
      target = alive.find((m) => m.name === cleanRev);
      if (!target) throw new Error(`Reviewer "@${cleanRev}" is not available or paused.`);
    } else {
      const otherEngine = alive.filter((m) => m.engine !== author.engine);
      target =
        otherEngine.find((m) => m.readonly) ||
        otherEngine[0] ||
        alive.find((m) => m.readonly) ||
        alive[0] ||
        null;
      if (!target) {
        throw new Error('No available teammate to perform cross-engine review.');
      }
    }

    const summary = summarizeWorktreeChanges(author.workspacePath, author.baseCommit);
    const filesText = (summary.files || [])
      .slice(0, 8)
      .map((f) => `- \`${f.path}\` (+${f.additions}/-${f.deletions})`)
      .join('\n');
    const reviewBody = [
      `@${target.name} 请对 @${author.name}（${author.engine}）的分支 \`${summary.branch || author.branchName || 'worktree'}\` 进行独立只读代码审查（共 ${summary.fileCount} 个文件，+${summary.additions}/-${summary.deletions}）：`,
      filesText || '- (查看工作区变更)',
      `工作目录：\`${author.workspacePath}\`。请聚焦真实正确性、边界条件与安全隐患，给出简洁审查结论（若无阻断项直接确认，不需要回环讨论请传 \`to: []\`）。`,
    ].join('\n');

    const res = this.store.addPost({
      author: 'human',
      authorEngine: 'human',
      mentions: [target.name],
      body: reviewBody,
      topic: 'cross-review',
      kind: 'chat',
      isHuman: true,
    });
    if (postId != null) {
      const existing = this.store.getPost(postId);
      if (existing?.meta?.delivery) {
        this.store.updatePostMeta(postId, {
          delivery: { ...existing.meta.delivery, reviewer: target.name, reviewPostId: res.post.id },
        });
      }
    }
    this.schedule();
    return { reviewer: target.name, post: res.post, wokeMembers: res.wokeMembers };
  }

  triggerBlindCritique(roundId) {
    let round = this.store.getBlindRound(roundId);
    if (!round) throw new Error(`Blind round #${roundId} not found.`);
    if (round.status !== 'revealed') {
      round = this.store.revealBlindRound(roundId).round;
    }
    const participants = (round.participants || []).filter((pName) => {
      const m = this.store.getMember(pName);
      return m && m.status !== 'killed' && m.status !== 'paused';
    });
    if (participants.length < 2) {
      throw new Error('At least 2 ready participants are needed for cross-critique.');
    }
    const body = [
      `${participants.map((n) => `@${n}`).join(' ')} 双盲答案已全部揭示，请各用 **1 轮** 互相挑刺：`,
      `1. 指出对方方案中 1~3 个最关键的硬伤、盲区或风险；`,
      `2. 给出你认可对方优于自己的部分与整合建议；`,
      `3. 本轮结束后交由人类拍板，发帖时请传 \`to: []\`（不要继续互相唤醒）。`,
    ].join('\n');

    const res = this.store.addPost({
      author: 'human',
      authorEngine: 'human',
      mentions: participants,
      visibility: round.targetVisibility,
      visibilityTargets: round.targetVisibilityTargets,
      body,
      topic: 'blind-critique',
      kind: 'chat',
      isHuman: true,
    });
    this.schedule();
    return { round, post: res.post, wokeMembers: res.wokeMembers };
  }

  /**
   * Combine explicitly linked projects with auto-authorized Swarm projects
   * when `crossProjectAccess` is enabled (`ro` or `rw`) in Settings.
   */
  listEffectiveLinkedProjects() {
    const explicit = this.store.listLinkedProjects();
    const policy = this.store.getSwarmState().crossProjectAccess || 'off';
    if (policy === 'off') return explicit;

    const byPath = new Map();
    const selfRoot = path.resolve(this.store.paths.projectRoot);
    for (const l of explicit) {
      byPath.set(path.resolve(l.path), { ...l, auto: false });
    }
    const candidates = [...listRunningProjects(), ...listRecentProjects()];
    const usedAliases = new Set([...byPath.values()].map((x) => x.alias.toLowerCase()));
    for (const item of candidates) {
      const p = item?.projectRoot ? path.resolve(String(item.projectRoot)) : null;
      if (!p || p === selfRoot) continue;
      if (byPath.has(p)) {
        const cur = byPath.get(p);
        if (policy === 'rw' && cur.mode !== 'rw') {
          byPath.set(p, { ...cur, mode: 'rw' });
        }
        continue;
      }
      let alias = String(item.name || path.basename(p) || 'project')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'project';
      if (usedAliases.has(alias)) {
        alias = `${alias}-${crypto.createHash('sha1').update(p).digest('hex').slice(0, 4)}`;
      }
      usedAliases.add(alias);
      byPath.set(p, { alias, path: p, mode: policy, auto: true, createdAt: item.lastOpenedAt || item.startedAt || null });
    }
    return [...byPath.values()];
  }

  _wakeMembersQuietly(names, reason, { fromHuman = false, exclude = null } = {}) {
    const woke = [];
    const ex = exclude ? String(exclude).toLowerCase() : null;
    for (const raw of names || []) {
      const clean = String(raw || '').trim().replace(/^@+/, '').toLowerCase();
      if (!clean || clean === 'human' || clean === 'system' || clean === ex) continue;
      const m = this.store.getMember(clean);
      if (!m || m.status === 'killed' || m.status === 'paused') continue;
      this.store.updateMember(clean, {
        pendingWake: true,
        wakeReason: reason,
        wakeFromHuman: fromHuman,
      });
      woke.push(clean);
    }
    if (woke.length > 0) this.schedule();
    return woke;
  }

  _buildDeliveryMetaForMember(memberName, task, verify = null) {
    if (!memberName || memberName === 'human') return null;
    const member = this.store.getMember(memberName);
    if (!member || member.workspaceMode !== 'worktree') return null;
    const wtSummary = summarizeWorktreeChanges(member.workspacePath, member.baseCommit);
    if (!wtSummary.hasChanges) return null;
    this._lastDeliveredWorktreeSig.set(member.name, getWorktreeFingerprint(member.workspacePath));
    return {
      memberName: member.name,
      engine: member.engine,
      branch: wtSummary.branch || member.branchName || null,
      fileCount: wtSummary.fileCount,
      additions: wtSummary.additions,
      deletions: wtSummary.deletions,
      files: wtSummary.files.slice(0, 8),
      commitsAhead: wtSummary.commitsAhead,
      dirty: wtSummary.dirty,
      taskId: task?.id ?? null,
      taskTitle: task?.title ?? null,
      verifyCommand: this.store.getSwarmState().verifyCommand || '',
      verify: verify || null,
      merged: false,
    };
  }

  /**
   * Create a Quest with Issuer (`createdBy`), Assignees (`assignees`), and Reviewers (`reviewers`).
   * Logs a clean system notification (routed to the Notifications tab) and automatically wakes AI assignees.
   */
  createQuest({
    title,
    description = '',
    acceptanceCriteria = '',
    owner = null,
    assignees = null,
    reviewers = null,
    dependsOn = [],
    createdBy = 'human',
    wake = true,
  }) {
    const task = this.store.createTask({
      title,
      description,
      acceptanceCriteria,
      owner,
      assignees,
      reviewers,
      dependsOn,
      createdBy,
    });
    const assigneesText = task.assignees.length
      ? task.assignees.map((n) => (n === 'human' ? '人类' : `@${n}`)).join(', ')
      : '待认领';
    const reviewersText = task.reviewers.length
      ? task.reviewers.map((n) => (n === 'human' ? '人类' : `@${n}`)).join(', ')
      : '无指定验收人';
    this.store.addPost({
      author: 'system',
      authorEngine: 'system',
      body: `新悬赏 #${task.id}「${task.title}」· 委托人: ${task.createdBy === 'human' ? '人类' : `@${task.createdBy}`} · 执行: ${assigneesText} · 验收: ${reviewersText}`,
      topic: 'quest',
      kind: 'system',
    });
    const wokeMembers =
      wake !== false && task.assignees.length
        ? this._wakeMembersQuietly(
            task.assignees,
            `Assigned Quest #${task.id}: ${task.title}`,
            { fromHuman: createdBy === 'human', exclude: createdBy }
          )
        : [];
    return { task, wokeMembers };
  }

  /**
   * Assignee submits Quest deliverable. Runs project verifyCommand automatically first if set;
   * fails fast back to assignee without bothering reviewers on test failure.
   */
  async submitQuest(taskId, { by = 'human', summary = '', skipVerify = false } = {}) {
    const existing = this.store.getTask(taskId);
    if (!existing) throw new Error(`Task #${taskId} not found.`);
    const actor = String(by || 'human').trim().replace(/^@+/, '').toLowerCase();
    const submitterMember = actor !== 'human' ? this.store.getMember(actor) : null;
    const swarmState = this.store.getSwarmState();

    let verify = null;
    if (!skipVerify && swarmState.verifyCommand && submitterMember?.workspacePath) {
      verify = await runWorktreeVerification(submitterMember.workspacePath, swarmState.verifyCommand);
      if (!verify.ok) {
        return {
          ok: false,
          submitted: false,
          verify,
          task: existing,
          message: `Verification command failed (exit ${verify.exitCode}). Fix issues locally before submitting Quest #${taskId} for review.`,
        };
      }
    }

    const { task, outcome } = this.store.submitTask(taskId, {
      by: actor,
      summary,
      branch: submitterMember?.branchName || null,
      worktreePath: submitterMember?.workspacePath || null,
      verify,
    });
    if (actor !== 'human') {
      this.store.markTurnSettled(this.getActiveTurnId(actor));
    }

    const aiReviewers = task.reviewers.filter((r) => r !== 'human');
    let wokeMembers = [];
    let councilPost = null;

    if (outcome === 'in_review' && aiReviewers.length > 0) {
      this.store.addPost({
        author: 'system',
        authorEngine: 'system',
        body: `任务 #${task.id}「${task.title}」已由 @${actor} 提交验收，自动通知验收人：${aiReviewers.map((r) => `@${r}`).join(', ')}`,
        topic: 'quest',
        kind: 'system',
      });
      wokeMembers = this._wakeMembersQuietly(
        aiReviewers,
        `Review Quest #${task.id}: ${task.title}`,
        { fromHuman: false, exclude: actor }
      );
    } else if (outcome === 'in_review' && task.reviewers.includes('human')) {
      const delivery = this._buildDeliveryMetaForMember(actor, task, verify);
      const bodyLines = [
        `**任务 #${task.id} 已提交，待你终审**：${task.title}`,
        summary ? summary : '',
        verify?.ok ? `✓ 自动验证通过（${(verify.durationMs / 1000).toFixed(1)}s）` : '',
      ].filter(Boolean);
      const postRes = this.store.addPost({
        author: actor,
        authorEngine: submitterMember?.engine || 'human',
        mentions: [],
        body: bodyLines.join('\n\n'),
        topic: 'quest',
        kind: 'chat',
        isHuman: false,
      });
      councilPost = postRes.post;
      if (delivery && councilPost) {
        councilPost = this.store.updatePostMeta(councilPost.id, { delivery });
      }
    } else if (outcome === 'done') {
      const delivery = this._buildDeliveryMetaForMember(actor, task, verify);
      if (task.createdBy === 'human' || delivery) {
        const postRes = this.store.addPost({
          author: actor,
          authorEngine: submitterMember?.engine || 'human',
          mentions: [],
          body: [`**任务 #${task.id} 已完成**：${task.title}`, summary].filter(Boolean).join('\n\n'),
          topic: 'quest',
          kind: 'chat',
          isHuman: false,
        });
        councilPost = postRes.post;
        if (delivery && councilPost) {
          councilPost = this.store.updatePostMeta(councilPost.id, { delivery });
        }
      } else {
        this.store.addPost({
          author: 'system',
          authorEngine: 'system',
          body: `任务 #${task.id}「${task.title}」已由 @${actor} 完成并回告委托人 @${task.createdBy}`,
          topic: 'quest',
          kind: 'system',
        });
        wokeMembers = this._wakeMembersQuietly(
          [task.createdBy],
          `Quest #${task.id} completed by @${actor}`,
          { fromHuman: false, exclude: actor }
        );
      }
    }

    return { ok: true, submitted: true, outcome, task, verify, wokeMembers, councilPost };
  }

  /**
   * Reviewer approves or rejects a Quest deliverable.
   * - `reject` sends Quest back to `in_progress` and auto-wakes assignees quietly.
   * - Full AI consensus posts one concise executive summary (+ Delivery Card) to the council board.
   */
  reviewQuest(taskId, { reviewer = 'human', decision = 'approve', note = '' } = {}) {
    const cleanReviewer = String(reviewer || 'human').trim().replace(/^@+/, '').toLowerCase();
    const { task, outcome } = this.store.reviewTask(taskId, {
      reviewer: cleanReviewer,
      decision,
      note,
    });
    if (cleanReviewer !== 'human') {
      this.store.markTurnSettled(this.getActiveTurnId(cleanReviewer));
    }

    let wokeMembers = [];
    let councilPost = null;
    const revLabel = cleanReviewer === 'human' ? '人类' : `@${cleanReviewer}`;

    if (outcome === 'escalated_blocked') {
      this.store.addPost({
        author: 'system',
        authorEngine: 'system',
        body: `任务 #${task.id}「${task.title}」连续被打回 ${task.revisionCount} 轮仍未达成一致，已自动熔断挂起并呈报主会议室裁决`,
        topic: 'quest',
        kind: 'system',
      });
      const revMember = cleanReviewer !== 'human' ? this.store.getMember(cleanReviewer) : null;
      const bodyParts = [
        `**任务 #${task.id} 连续打回 ${task.revisionCount} 轮未达成一致 · 已熔断待裁决**：${task.title}`,
        task.submission?.summary ? `执行方交付（@${task.submission.by}）：${task.submission.summary}` : '',
        `验收方异议（${revLabel}）：${note || '仍存在未解决分歧'}`,
        `已停止后台自动返工，请人类或 Leader 拍板后再继续。`,
      ].filter(Boolean);
      const postRes = this.store.addPost({
        author: revMember ? revMember.name : 'system',
        authorEngine: revMember?.engine || 'system',
        mentions: [],
        body: bodyParts.join('\n\n'),
        topic: 'quest',
        kind: revMember ? 'chat' : 'system',
        isHuman: false,
      });
      councilPost = postRes.post;
    } else if (outcome === 'rejected') {
      this.store.addPost({
        author: 'system',
        authorEngine: 'system',
        body: `任务 #${task.id}「${task.title}」被 ${revLabel} 打回修改（第 ${task.revisionCount} 轮）${note ? `：${note}` : ''}`,
        topic: 'quest',
        kind: 'system',
      });
      wokeMembers = this._wakeMembersQuietly(
        task.assignees,
        `Quest #${task.id} rejected by ${revLabel}: ${note || 'please revise'}`,
        { fromHuman: cleanReviewer === 'human', exclude: cleanReviewer }
      );
    } else if (outcome === 'consensus_done' || outcome === 'ai_consensus_human_pending') {
      const submitter = task.submission?.by || task.owner || cleanReviewer;
      const delivery = this._buildDeliveryMetaForMember(submitter, task, task.submission?.verify || null);
      const revLines = task.reviewers
        .filter((r) => task.approvals?.[r]?.decision === 'approve')
        .map((r) => {
          const n = task.approvals[r]?.note;
          const who = r === 'human' ? '人类' : `@${r}`;
          return n ? `- ${who} ✓：${n}` : `- ${who} ✓`;
        });
      const headline =
        outcome === 'consensus_done'
          ? `**任务 #${task.id} 验收达成一致 · 已完成**：${task.title}`
          : `**任务 #${task.id} AI 验收已全票通过 · 待你终审**：${task.title}`;
      const shouldPostToCouncil =
        outcome === 'ai_consensus_human_pending' ||
        task.createdBy === 'human' ||
        task.reviewers.includes('human') ||
        Boolean(delivery);

      if (shouldPostToCouncil) {
        const revMember = cleanReviewer !== 'human' ? this.store.getMember(cleanReviewer) : null;
        const postAuthor = revMember ? revMember.name : submitter !== 'human' ? submitter : 'system';
        const postAuthorMember = postAuthor !== 'system' ? this.store.getMember(postAuthor) : null;
        const bodyParts = [
          headline,
          task.submission?.summary ? `交付摘要：${task.submission.summary}` : '',
          revLines.length ? `验收签字：\n${revLines.join('\n')}` : '',
        ].filter(Boolean);
        const postRes = this.store.addPost({
          author: postAuthor,
          authorEngine: postAuthorMember?.engine || 'system',
          mentions: [],
          body: bodyParts.join('\n\n'),
          topic: 'quest',
          kind: postAuthor === 'system' ? 'system' : 'chat',
          isHuman: false,
        });
        councilPost = postRes.post;
        if (delivery && councilPost) {
          councilPost = this.store.updatePostMeta(councilPost.id, { delivery });
        }
      } else {
        this.store.addPost({
          author: 'system',
          authorEngine: 'system',
          body: `任务 #${task.id}「${task.title}」全部验收通过，自动回告委托人 @${task.createdBy}`,
          topic: 'quest',
          kind: 'system',
        });
        wokeMembers = this._wakeMembersQuietly(
          [task.createdBy],
          `Quest #${task.id} reached review consensus`,
          { fromHuman: false, exclude: cleanReviewer }
        );
      }
    } else {
      this.store.addPost({
        author: 'system',
        authorEngine: 'system',
        body: `${revLabel} 已签字通过任务 #${task.id}「${task.title}」，等待其余验收人确认`,
        topic: 'quest',
        kind: 'system',
      });
    }

    return { ok: true, outcome, task, wokeMembers, councilPost };
  }

  abortMemberTurn(name) {
    const clean = String(name || '').replace(/^@+/, '').toLowerCase();
    this._cancelPendingApprovalsForMember(clean);
    const active = this.activeTurns.get(clean);
    if (active) {
      active.controller.abort();
      this.runtimeManager.interrupt(clean);
      return true;
    }
    return false;
  }

  _cancelPendingApprovalsForMember(memberName) {
    for (const [id, entry] of this.pendingApprovals.entries()) {
      if (entry.memberName === memberName) {
        this.pendingApprovals.delete(id);
        try {
          this.store.resolveApproval(id, { status: 'cancelled', decision: { decision: 'cancel' } });
        } catch {
          // Ignore
        }
        entry.resolve({ decision: 'cancel' });
      }
    }
  }

  requestApproval({ memberName, engine, externalRequestId = null, kind, title, detail, options }) {
    const approval = this.store.createApproval({
      memberName,
      engine,
      kind,
      title,
      detail,
      options,
    });
    this._emitActivity(memberName, `Waiting for approval: ${title}`);
    return new Promise((resolve) => {
      this.pendingApprovals.set(approval.id, { memberName, externalRequestId, resolve });
    });
  }

  cancelApprovalByExternalId(memberName, externalRequestId) {
    if (!externalRequestId) return;
    for (const [id, entry] of this.pendingApprovals.entries()) {
      if (entry.memberName === memberName && entry.externalRequestId === String(externalRequestId)) {
        this.pendingApprovals.delete(id);
        try {
          this.store.resolveApproval(id, { status: 'cancelled', decision: { decision: 'cancel' } });
        } catch {
          // Ignore if already resolved
        }
        entry.resolve({ decision: 'cancel' });
      }
    }
  }

  resolveApproval(approvalId, payload = {}) {
    const id = Number(approvalId);
    const entry = this.pendingApprovals.get(id);
    const decision = payload.decision || (payload.optionId ? 'accept' : 'decline');
    const status =
      decision === 'accept' || decision === 'acceptForSession'
        ? 'approved'
        : decision === 'cancel'
          ? 'cancelled'
          : 'denied';
    const updated = this.store.resolveApproval(id, { status, decision: payload });
    if (entry) {
      this.pendingApprovals.delete(id);
      entry.resolve(payload);
    }
    return updated;
  }

  async shutdownAndWait(timeoutMs = 5000) {
    this._shuttingDown = true;
    for (const [id, entry] of this.pendingApprovals.entries()) {
      this.pendingApprovals.delete(id);
      try {
        this.store.resolveApproval(id, { status: 'cancelled', decision: { decision: 'cancel' } });
      } catch {
        // Ignore if already resolved
      }
      entry.resolve({ decision: 'cancel' });
    }
    const pending = [];
    for (const active of this.activeTurns.values()) {
      active.controller.abort();
      if (active.promise) pending.push(active.promise);
    }
    if (pending.length > 0) {
      await Promise.race([
        Promise.allSettled(pending),
        new Promise((r) => setTimeout(r, timeoutMs)),
      ]);
    }
    await this.runtimeManager.closeAll();
  }

  schedule() {
    if (this._shuttingDown || this._scheduling) return;
    this._scheduling = true;
    queueMicrotask(() => {
      this._scheduling = false;
      this._drainQueue();
    });
  }

  _drainQueue() {
    if (this._shuttingDown) return;
    while (true) {
      const excluded = [...this.activeTurns.keys(), ...this.transitioningMembers];
      const claimed = this.store.claimNextTurn({ excludeNames: excluded });
      if (!claimed || claimed.budgetPaused) break;
      this._launchTurn(claimed);
    }
  }

  _launchTurn(claimed) {
    const controller = new AbortController();
    const entry = { turnId: claimed.turnId, controller, promise: null, member: claimed.member };
    this.activeTurns.set(claimed.member.name, entry);
    entry.promise = this._runTurnAsync(claimed, controller).finally(() => {
      if (this.activeTurns.get(claimed.member.name)?.turnId === claimed.turnId) {
        this.activeTurns.delete(claimed.member.name);
      }
      if (!this._shuttingDown) {
        this.schedule();
        this._checkStallWatchdog();
      }
    });
  }

  _checkStallWatchdog() {
    if (this.activeTurns.size > 0) return;
    try {
      const st = this.store.getSwarmState();
      if (st.paused) return;
      const members = this.store.listMembers({ includeKilled: false });
      if (members.some((m) => m.pendingWake || m.status === 'active')) return;
      const openTasks = this.store
        .listTasks()
        .filter((t) => t.status === 'pending' || t.status === 'in_progress');
      if (openTasks.length > 0) {
        this.store.emitEvent('swarm.idle_with_open_tasks', {
          openTaskCount: openTasks.length,
          leaderMemberId: st.leaderMemberId,
        });
      }
    } catch {
      // Ignore during shutdown
    }
  }

  async _runTurnAsync({ turnId, claimedUpToPostId, logPath, member }, controller) {
    const sharedMemory = this.store.getSharedMemory();
    const projectCharter = this.store.getProjectCharter();
    const roster = this.store.listMembers({ includeKilled: false });
    const tasks = this.store.listTasks();
    const linkedProjects = this.listEffectiveLinkedProjects();
    const swarmState = this.store.getSwarmState();
    const isPersistent = this.runtimeManager.usesPersistent(member.engine);
    const isFirstTurn = !member.sessionId;
    const prevCharterHash = this._lastCharterHashByMember.get(member.name);
    const curCharterHash = projectCharter.exists ? projectCharter.hash : '';
    const charterChanged =
      !isFirstTurn &&
      curCharterHash !== '' &&
      prevCharterHash !== undefined &&
      prevCharterHash !== curCharterHash;
    this._lastCharterHashByMember.set(member.name, curCharterHash);

    const deltaPosts = this.store.listPosts({
      sinceId: isFirstTurn ? 0 : member.lastSeenPostId,
      upToId: claimedUpToPostId,
      limit: isFirstTurn ? 40 : 100,
      tail: true,
      excludeAuthor: isFirstTurn ? null : member.name,
      viewer: member.name,
    });

    // Check if an unread triggering post belongs to an open Blind Independent Round for this member
    let activeBlindRound = null;
    for (let i = deltaPosts.length - 1; i >= 0; i -= 1) {
      const rid = deltaPosts[i]?.meta?.blind?.roundId;
      if (rid != null && deltaPosts[i]?.meta?.blind?.role === 'prompt') {
        const br = this.store.getBlindRound(rid);
        if (
          br &&
          br.status === 'open' &&
          br.participants.includes(member.name) &&
          !br.submitted.includes(member.name)
        ) {
          activeBlindRound = br;
          break;
        }
      }
    }

    const replyScope = activeBlindRound
      ? { visibility: 'only', visibilityTargets: [member.name] }
      : resolveTurnReplyScope({
          memberName: member.name,
          deltaPosts,
          leaderMemberId: swarmState.leaderMemberId,
        });
    this.store.setTurnReplyScope(turnId, replyScope);
    this.store.setTurnBlindRound(turnId, activeBlindRound ? activeBlindRound.id : null);

    const systemInstructions = buildSystemInstructions({
      member,
      swarmState,
      linkedProjects,
      projectCharter,
      useMcpTools: isPersistent,
    });

    let prompt = buildTurnPrompt({
      member,
      swarmState,
      roster,
      tasks,
      linkedProjects,
      deltaPosts,
      sharedMemory,
      projectCharter,
      charterChanged,
      replyScope,
      blindRound: activeBlindRound,
      isFirstTurn,
      useMcpTools: isPersistent,
      inlineSystemInstructions: !isPersistent,
    });

    // Preserve official native slash commands (e.g. `/plan`, `/browser`, `/review`, `/goal`, `/grill-me`, `/boost`)
    // right at line 1 of the prompt on warm sessions so AGY ACP / Codex genuinely triggers its native command!
    const lastDelta = deltaPosts[deltaPosts.length - 1];
    if (isPersistent && lastDelta?.authorEngine === 'human' && /^\/([a-z][a-z0-9_-]*)(?:\s|$)/i.test(lastDelta.body || '')) {
      const cleanedCmd = String(lastDelta.body)
        .replace(new RegExp(`^(\\/[a-z][a-z0-9_-]*)(?:\\s+@${member.name}\\b|\\s+@all\\b)+`, 'i'), '$1')
        .trim();
      prompt = `${cleanedCmd}\n\n${prompt}`;
    }

    const rwLinkedPaths = linkedProjects.filter((l) => l.mode === 'rw').map((l) => l.path);
    // Only grant direct filesystem access (--add-dir / writableRoots) for RW-linked projects
    // when the member itself is writable; RO-linked projects are served strictly via MCP project_read.
    const additionalDirs = member.readonly ? [] : rwLinkedPaths;

    const hubUrl = this.hubUrlProvider();
    const childPath = `${BIN_DIR}${path.delimiter}${process.env.PATH || ''}`;
    const env = {
      PATH: childPath,
      SWARM_IT_URL: hubUrl,
      SWARM_IT_TOKEN: member.token,
      SWARM_IT_MEMBER: member.name,
      SWARM_IT_TURN_ID: String(turnId),
      SWARM_IT_BIN: BIN_PATH,
    };

    const deltaAttachments = [];
    const seenAtt = new Set();
    for (const p of deltaPosts) {
      for (const a of p.attachments || []) {
        if (a?.id && !seenAtt.has(a.id)) {
          seenAtt.add(a.id);
          deltaAttachments.push(a);
        }
      }
    }

    let lastActivityPush = 0;
    const onActivity = (text) => {
      const now = Date.now();
      if (now - lastActivityPush < 180) return;
      lastActivityPush = now;
      this._emitActivity(member.name, text);
    };

    const streamBuf = {
      memberName: member.name,
      engine: member.engine,
      text: '',
      thought: '',
      tool: '',
      done: false,
      updatedAt: new Date().toISOString(),
    };
    let lastStreamPush = 0;
    let streamTimer = null;
    const flushStream = () => {
      if (streamTimer) {
        clearTimeout(streamTimer);
        streamTimer = null;
      }
      lastStreamPush = Date.now();
      streamBuf.updatedAt = new Date().toISOString();
      this.liveStreams.set(member.name, { ...streamBuf });
      this._emitStream({ ...streamBuf });
    };
    const onStream = (ev) => {
      if (!ev) return;
      if (ev.kind === 'text' && ev.delta) {
        streamBuf.text += ev.delta;
        if (streamBuf.text.length > 32000) streamBuf.text = streamBuf.text.slice(-32000);
      } else if (ev.kind === 'thought' && ev.delta) {
        streamBuf.thought = (streamBuf.thought + ev.delta).slice(-600);
      } else if (ev.kind === 'tool' && ev.label) {
        streamBuf.tool = ev.label;
      }
      const elapsed = Date.now() - lastStreamPush;
      if (elapsed >= 80) {
        flushStream();
      } else if (!streamTimer) {
        streamTimer = setTimeout(flushStream, 80 - elapsed);
        streamTimer.unref?.();
      }
    };
    const onContextUsage = (usage) => this._emitContextUsage(member.name, usage);

    const onApprovalRequest = (req) =>
      this.requestApproval({
        memberName: member.name,
        engine: member.engine,
        ...req,
      });

    const onServerRequestResolved = (externalRequestId) =>
      this.cancelApprovalByExternalId(member.name, externalRequestId);

    const onSessionOpen = (sid) => {
      if (!sid || sid === member.sessionId || this.pendingRollovers.has(member.name)) return;
      try {
        this.store.updateMember(member.name, { sessionId: sid });
      } catch {
        // Ignore during shutdown
      }
    };

    let result;
    try {
      result = await this.runtimeManager.runTurn({
        member,
        hubUrl,
        systemPromptAppend: systemInstructions,
        developerInstructions: systemInstructions,
        prompt,
        attachments: deltaAttachments,
        cwd: member.workspacePath,
        model: member.model,
        effort: member.effort,
        readonly: member.readonly,
        permissions: this.permissions,
        approvalMode: swarmState.approvalMode,
        isolateMemories: swarmState.isolateCodexMemories,
        additionalDirs,
        rwLinkedPaths,
        sessionId: member.sessionId,
        env,
        mcpBridge: hubUrl
          ? { binPath: BIN_PATH, hubUrl, token: member.token, turnId }
          : null,
        timeoutMs: this._explicitTurnTimeoutMs ?? (swarmState.turnTimeoutSec || 600) * 1000,
        logPath,
        signal: controller.signal,
        turnId,
        onSessionOpen,
        onActivity,
        onStream,
        onContextUsage,
        onApprovalRequest,
        onServerRequestResolved,
      });
    } catch (err) {
      result = { ok: false, aborted: controller.signal.aborted, error: err.message };
    } finally {
      if (streamTimer) clearTimeout(streamTimer);
      this.clearMemberStream(member.name);
      this._cancelPendingApprovalsForMember(member.name);
    }

    const knownNames = new Set(
      this.store.listMembers({ includeKilled: false }).map((m) => m.name)
    );
    const fallbackMentions =
      result.ok && result.reply
        ? parseMentionsFromText(result.reply, { knownNames, exclude: member.name })
        : [];

    const rolledOverMidTurn = this.pendingRollovers.delete(member.name);
    if (rolledOverMidTurn) {
      try {
        await this.runtimeManager.closeMember(member.name);
      } catch {
        // Ignore close error on rollover
      }
      this.contextUsages.delete(member.name);
    }

    try {
      const completed = this.store.completeTurn({
        turnId,
        memberName: member.name,
        claimedUpToPostId,
        sharedRevSeen: sharedMemory.rev,
        sessionId: rolledOverMidTurn ? null : result.sessionId || null,
        clearSessionAfterRollover: rolledOverMidTurn,
        consumedHandoff: Boolean(isFirstTurn && member.handoffSummary && result.ok && !rolledOverMidTurn),
        ok: Boolean(result.ok),
        reply: result.reply || '',
        fallbackMentions,
        inputTokens: result.inputTokens || 0,
        outputTokens: result.outputTokens || 0,
        error: result.error || null,
        aborted: Boolean(result.aborted),
      });

      // Attach inline Worktree Delivery Card ONLY when this member's worktree has new unreported changes
      // (deduplicated by worktree fingerprint so subsequent review/chat turns never re-attach stale cards)
      if (result.ok && member.workspaceMode === 'worktree' && !member.readonly) {
        const afterWorktreeSig = getWorktreeFingerprint(member.workspacePath);
        const prevDeliveredSig = this._lastDeliveredWorktreeSig.get(member.name);
        if (afterWorktreeSig && afterWorktreeSig !== prevDeliveredSig) {
          const wtSummary = summarizeWorktreeChanges(member.workspacePath, member.baseCommit);
          if (wtSummary.hasChanges) {
            const targetPost = completed?.fallbackPost || this.store.getLatestPostForTurn(turnId);
            if (targetPost && !targetPost.meta?.delivery) {
              const activeTask =
                this.store
                  .listTasks()
                  .find((t) => t.owner === member.name && t.status === 'in_progress') || null;
              this.store.updatePostMeta(targetPost.id, {
                delivery: {
                  memberName: member.name,
                  engine: member.engine,
                  branch: wtSummary.branch || member.branchName || null,
                  fileCount: wtSummary.fileCount,
                  additions: wtSummary.additions,
                  deletions: wtSummary.deletions,
                  files: wtSummary.files.slice(0, 8),
                  commitsAhead: wtSummary.commitsAhead,
                  dirty: wtSummary.dirty,
                  taskId: activeTask?.id ?? null,
                  taskTitle: activeTask?.title ?? null,
                  verifyCommand: this.store.getSwarmState().verifyCommand || '',
                  verify: null,
                  merged: false,
                },
              });
              this._lastDeliveredWorktreeSig.set(member.name, afterWorktreeSig);
            }
          }
        }
      }
    } catch {
      // Hub may already be shutting down and closing SQLite.
    }
  }
}
