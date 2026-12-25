import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TURN_TIMEOUT_MS,
  TEAM_PRESETS,
  parseMentionsFromText,
} from './constants.mjs';
import { createEngineRegistry } from './engines/index.mjs';
import { buildTurnPrompt } from './prompt.mjs';
import {
  createMemberWorktree,
  ensureGitExclude,
  inspectGitRepo,
  mergeMemberWorktree,
  removeMemberWorktree,
} from './worktree.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_DIR = path.resolve(__dirname, '..', 'bin');
const BIN_PATH = path.join(BIN_DIR, 'swarm-it');

export class SwarmDispatcher {
  constructor(store, options = {}) {
    this.store = store;
    this.hubUrlProvider = options.hubUrlProvider || (() => '');
    this.permissions = options.permissions || 'unrestricted';
    this.turnTimeoutMs = options.turnTimeoutMs || DEFAULT_TURN_TIMEOUT_MS;
    this.engines = createEngineRegistry(options.customRunners || {});
    this.activeTurns = new Map(); // memberName -> { turnId, controller }
    this._activityListeners = new Set();
    this._scheduling = false;
    this._shuttingDown = false;

    ensureGitExclude(this.store.paths.projectRoot);
  }

  onActivity(fn) {
    this._activityListeners.add(fn);
    return () => this._activityListeners.delete(fn);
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

  applyPreset(presetName) {
    const preset = TEAM_PRESETS[presetName];
    if (!preset) {
      throw new Error(
        `Unknown preset "${presetName}". Available presets: ${Object.keys(TEAM_PRESETS).join(', ')}`
      );
    }
    const gitInfo = inspectGitRepo(this.store.paths.projectRoot);
    const canWorktree = gitInfo.isGitRepo && Boolean(gitInfo.headCommit);
    const added = [];
    for (const spec of preset.members) {
      if (this.store.getMember(spec.name)) continue;
      const mode = spec.workspace === 'worktree' && canWorktree ? 'worktree' : 'inherit';
      const { member } = this.provisionAndAddMember({
        ...spec,
        workspaceMode: mode,
        createdBy: 'human',
        wakeImmediately: false,
        postBrief: false,
      });
      added.push(member);
    }
    return added;
  }

  provisionAndAddMember({
    name,
    engine = 'agy',
    model,
    effort,
    role = '',
    brief = '',
    workspaceMode = 'inherit',
    readonly = false,
    createdBy = 'human',
    wakeImmediately = false,
    wakeFromHuman = false,
    postBrief = true,
  }) {
    const cleanName = this.store.validateNewMember({ name, engine, workspaceMode });
    let workspacePath = this.store.paths.projectRoot;
    let branchName = null;
    let baseCommit = null;

    if (workspaceMode === 'worktree') {
      const wt = createMemberWorktree(this.store.paths.projectRoot, cleanName);
      workspacePath = wt.workspacePath;
      branchName = wt.branchName;
      baseCommit = wt.baseCommit;
    }

    const result = this.store.addMember({
      name,
      engine,
      model,
      effort,
      role,
      brief,
      workspaceMode,
      workspacePath,
      branchName,
      baseCommit,
      readonly,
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

  killMember(name, { removeWorktree = false, forceWorktree = false } = {}) {
    const member = this.store.getMember(name);
    if (!member) throw new Error(`Member "@${name}" not found.`);
    this.abortMemberTurn(name);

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

  mergeMember(name) {
    const member = this.store.getMember(name);
    if (!member) throw new Error(`Member "@${name}" not found.`);
    const merged = mergeMemberWorktree(this.store.paths.projectRoot, member);
    this.store.addPost({
      author: 'system',
      authorEngine: 'system',
      body: `Merged branch \`${merged.branchName}\` from @${member.name} into main workspace.`,
      topic: 'git',
      kind: 'system',
    });
    return merged;
  }

  abortMemberTurn(name) {
    const clean = String(name || '').replace(/^@+/, '').toLowerCase();
    const active = this.activeTurns.get(clean);
    if (active) {
      active.controller.abort();
      return true;
    }
    return false;
  }

  async shutdownAndWait(timeoutMs = 5000) {
    this._shuttingDown = true;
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
      const claimed = this.store.claimNextTurn({ excludeNames: this.activeTurns.keys() });
      if (!claimed || claimed.budgetPaused) break;
      this._launchTurn(claimed);
    }
  }

  _launchTurn(claimed) {
    const controller = new AbortController();
    const entry = { turnId: claimed.turnId, controller, promise: null };
    this.activeTurns.set(claimed.member.name, entry);
    entry.promise = this._runTurnAsync(claimed, controller).finally(() => {
      if (this.activeTurns.get(claimed.member.name)?.turnId === claimed.turnId) {
        this.activeTurns.delete(claimed.member.name);
      }
      if (!this._shuttingDown) {
        this.schedule();
      }
    });
  }

  async _runTurnAsync({ turnId, claimedUpToPostId, logPath, member }, controller) {
    const sharedMemory = this.store.getSharedMemory();
    const privateMemory = this.store.getPrivateMemory(member.name);
    const roster = this.store.listMembers({ includeKilled: false });
    const swarmState = this.store.getSwarmState();
    const isFirstTurn = !member.sessionId;
    const deltaPosts = this.store.listPosts({
      sinceId: isFirstTurn ? 0 : member.lastSeenPostId,
      upToId: claimedUpToPostId,
      limit: isFirstTurn ? 40 : 100,
      tail: true,
      excludeAuthor: isFirstTurn ? null : member.name,
    });

    const prompt = buildTurnPrompt({
      member,
      swarmState,
      roster,
      deltaPosts,
      sharedMemory,
      privateMemory,
      isFirstTurn,
    });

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

    let lastActivityPush = 0;
    const onActivity = (text) => {
      const now = Date.now();
      if (now - lastActivityPush < 180) return;
      lastActivityPush = now;
      this._emitActivity(member.name, text);
    };

    let result;
    try {
      result = await this.engines.run(member.engine, {
        prompt,
        cwd: member.workspacePath,
        model: member.model,
        effort: member.effort,
        readonly: member.readonly,
        permissions: this.permissions,
        sessionId: member.sessionId,
        env,
        mcpBridge: hubUrl
          ? { binPath: BIN_PATH, hubUrl, token: member.token, turnId }
          : null,
        timeoutMs: this.turnTimeoutMs,
        logPath,
        signal: controller.signal,
        member,
        turnId,
        onActivity,
      });
    } catch (err) {
      result = { ok: false, aborted: controller.signal.aborted, error: err.message };
    }

    const knownNames = new Set(
      this.store.listMembers({ includeKilled: false }).map((m) => m.name)
    );
    const fallbackMentions =
      result.ok && result.reply
        ? parseMentionsFromText(result.reply, { knownNames, exclude: member.name })
        : [];

    try {
      this.store.completeTurn({
        turnId,
        memberName: member.name,
        claimedUpToPostId,
        sharedRevSeen: sharedMemory.rev,
        sessionId: result.sessionId || null,
        ok: Boolean(result.ok),
        reply: result.reply || '',
        fallbackMentions,
        inputTokens: result.inputTokens || 0,
        outputTokens: result.outputTokens || 0,
        error: result.error || null,
        aborted: Boolean(result.aborted),
      });
    } catch {
      // Hub may already be shutting down and closing SQLite.
    }
  }
}
