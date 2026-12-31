import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CONTEXT_REPEAT_COMPACT_COUNT,
  CONTEXT_REPEAT_COMPACT_PCT,
  CONTEXT_WARN_PCT,
  DEFAULT_EFFORTS,
  DEFAULT_MAX_AUTO_DISPATCHES,
  DEFAULT_MAX_MEMBERS,
  DEFAULT_MODELS,
  DEFAULT_TURN_TIMEOUT_SEC,
  MAX_QUEST_REVISIONS,
  VALID_APPROVAL_MODES,
  VALID_AVATAR_COLORS,
  VALID_CONTEXT_OVERFLOW_POLICIES,
  VALID_CROSS_PROJECT_MODES,
  VALID_ENGINES,
  VALID_LINK_MODES,
  VALID_TASK_STATUSES,
  VALID_WORKSPACES,
  canMemberSeePost,
  getStatePaths,
  normalizeMemberName,
  normalizeNativePolicy,
  normalizeVisibility,
  pickAutoAvatarColor,
  pickRandomMemberName,
} from './constants.mjs';

const INITIAL_SHARED_MEMORY = `# Shared Project Memory\n\nRecord agreed architecture decisions, interfaces, constraints, and verified facts here.\n`;

function nowIso() {
  return new Date().toISOString();
}

function randomToken() {
  return crypto.randomBytes(24).toString('hex');
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export class SwarmStore {
  constructor(projectRoot, options = {}) {
    this.paths = getStatePaths(projectRoot);
    fs.mkdirSync(this.paths.stateDir, { recursive: true });
    fs.mkdirSync(this.paths.memoryDir, { recursive: true });
    fs.mkdirSync(this.paths.privateMemoryDir, { recursive: true });
    fs.mkdirSync(this.paths.logsDir, { recursive: true });
    fs.mkdirSync(this.paths.worktreesDir, { recursive: true });
    fs.mkdirSync(this.paths.attachmentsDir, { recursive: true });

    this.db = new DatabaseSync(this.paths.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');

    this._initSchema();
    this._migrateSchema();
    this._initDefaults(options);
    this._syncSharedMemoryFile();
    this._listeners = new Set();
  }

  close() {
    this.db.close();
  }

  onEvent(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _notify(event) {
    for (const fn of this._listeners) {
      try {
        fn(event);
      } catch {
        // Ignore listener errors so store operations never fail.
      }
    }
  }

  _transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors.
      }
      throw err;
    }
  }

  _initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS members (
        name TEXT PRIMARY KEY,
        display_name TEXT,
        avatar_color TEXT,
        engine TEXT NOT NULL,
        model TEXT NOT NULL,
        effort TEXT NOT NULL,
        role TEXT NOT NULL,
        brief TEXT NOT NULL,
        workspace_mode TEXT NOT NULL DEFAULT 'inherit',
        workspace_path TEXT NOT NULL,
        branch_name TEXT,
        base_commit TEXT,
        readonly INTEGER NOT NULL DEFAULT 0,
        native_policy TEXT NOT NULL DEFAULT 'native',
        status TEXT NOT NULL DEFAULT 'waiting',
        session_id TEXT,
        forked_from TEXT,
        token TEXT NOT NULL UNIQUE,
        last_seen_post_id INTEGER NOT NULL DEFAULT 0,
        last_seen_shared_rev INTEGER NOT NULL DEFAULT 0,
        pending_wake INTEGER NOT NULL DEFAULT 0,
        wake_reason TEXT,
        wake_from_human INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT 'human',
        total_turns INTEGER NOT NULL DEFAULT 0,
        total_input_tokens INTEGER NOT NULL DEFAULT 0,
        total_output_tokens INTEGER NOT NULL DEFAULT 0,
        context_used INTEGER NOT NULL DEFAULT 0,
        context_size INTEGER NOT NULL DEFAULT 0,
        compact_count INTEGER NOT NULL DEFAULT 0,
        session_history_json TEXT NOT NULL DEFAULT '[]',
        handoff_summary TEXT,
        current_activity TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        author TEXT NOT NULL,
        author_engine TEXT NOT NULL,
        mentions_json TEXT NOT NULL DEFAULT '[]',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        visibility TEXT NOT NULL DEFAULT 'public',
        visibility_targets_json TEXT NOT NULL DEFAULT '[]',
        meta_json TEXT NOT NULL DEFAULT '{}',
        task_id INTEGER,
        topic TEXT,
        body TEXT NOT NULL,
        turn_id INTEGER,
        kind TEXT NOT NULL DEFAULT 'chat',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        kind TEXT NOT NULL,
        size INTEGER NOT NULL,
        path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        member_name TEXT NOT NULL,
        claimed_up_to_post_id INTEGER NOT NULL DEFAULT 0,
        from_human INTEGER NOT NULL DEFAULT 0,
        reply_visibility TEXT NOT NULL DEFAULT 'public',
        reply_visibility_targets_json TEXT NOT NULL DEFAULT '[]',
        reply_task_id INTEGER,
        blind_round_id INTEGER,
        passed INTEGER NOT NULL DEFAULT 0,
        pass_reason TEXT,
        settled INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        status TEXT NOT NULL DEFAULT 'running',
        explicit_posts INTEGER NOT NULL DEFAULT 0,
        reply_excerpt TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        log_path TEXT,
        FOREIGN KEY (member_name) REFERENCES members(name)
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        acceptance_criteria TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        owner TEXT,
        assignees_json TEXT NOT NULL DEFAULT '[]',
        reviewers_json TEXT NOT NULL DEFAULT '[]',
        approvals_json TEXT NOT NULL DEFAULT '{}',
        submission_json TEXT,
        revision_count INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT 'human',
        depends_on_json TEXT NOT NULL DEFAULT '[]',
        result TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approvals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        member_name TEXT NOT NULL,
        engine TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        detail_json TEXT NOT NULL DEFAULT '{}',
        options_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending',
        decision_json TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS shared_memory (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        content TEXT NOT NULL,
        rev INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS private_memory (
        member_name TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        rev INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (member_name) REFERENCES members(name)
      );

      CREATE TABLE IF NOT EXISTS linked_projects (
        alias TEXT PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        mode TEXT NOT NULL CHECK (mode IN ('ro', 'rw')),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS blind_rounds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        prompt_post_id INTEGER NOT NULL,
        participants_json TEXT NOT NULL DEFAULT '[]',
        submitted_json TEXT NOT NULL DEFAULT '[]',
        target_visibility TEXT NOT NULL DEFAULT 'public',
        target_visibility_targets_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL,
        revealed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  _migrateSchema() {
    // Seamless upgrade for older databases missing new columns
    const memberCols = new Set(
      this.db
        .prepare('PRAGMA table_info(members)')
        .all()
        .map((r) => r.name)
    );
    if (!memberCols.has('forked_from')) {
      this.db.exec('ALTER TABLE members ADD COLUMN forked_from TEXT');
    }
    if (!memberCols.has('native_policy')) {
      this.db.exec("ALTER TABLE members ADD COLUMN native_policy TEXT NOT NULL DEFAULT 'native'");
    }
    if (!memberCols.has('display_name')) {
      this.db.exec('ALTER TABLE members ADD COLUMN display_name TEXT');
    }
    if (!memberCols.has('avatar_color')) {
      this.db.exec('ALTER TABLE members ADD COLUMN avatar_color TEXT');
    }
    if (!memberCols.has('context_used')) {
      this.db.exec('ALTER TABLE members ADD COLUMN context_used INTEGER NOT NULL DEFAULT 0');
    }
    if (!memberCols.has('context_size')) {
      this.db.exec('ALTER TABLE members ADD COLUMN context_size INTEGER NOT NULL DEFAULT 0');
    }
    if (!memberCols.has('compact_count')) {
      this.db.exec('ALTER TABLE members ADD COLUMN compact_count INTEGER NOT NULL DEFAULT 0');
    }
    if (!memberCols.has('session_history_json')) {
      this.db.exec("ALTER TABLE members ADD COLUMN session_history_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!memberCols.has('handoff_summary')) {
      this.db.exec('ALTER TABLE members ADD COLUMN handoff_summary TEXT');
    }
    const postCols = new Set(
      this.db
        .prepare('PRAGMA table_info(posts)')
        .all()
        .map((r) => r.name)
    );
    if (!postCols.has('attachments_json')) {
      this.db.exec("ALTER TABLE posts ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!postCols.has('visibility')) {
      this.db.exec("ALTER TABLE posts ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'");
    }
    if (!postCols.has('visibility_targets_json')) {
      this.db.exec("ALTER TABLE posts ADD COLUMN visibility_targets_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!postCols.has('meta_json')) {
      this.db.exec("ALTER TABLE posts ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'");
    }
    if (!postCols.has('task_id')) {
      this.db.exec('ALTER TABLE posts ADD COLUMN task_id INTEGER');
    }
    const turnCols = new Set(
      this.db
        .prepare('PRAGMA table_info(turns)')
        .all()
        .map((r) => r.name)
    );
    if (!turnCols.has('reply_visibility')) {
      this.db.exec("ALTER TABLE turns ADD COLUMN reply_visibility TEXT NOT NULL DEFAULT 'public'");
    }
    if (!turnCols.has('reply_visibility_targets_json')) {
      this.db.exec("ALTER TABLE turns ADD COLUMN reply_visibility_targets_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!turnCols.has('reply_task_id')) {
      this.db.exec('ALTER TABLE turns ADD COLUMN reply_task_id INTEGER');
    }
    if (!turnCols.has('blind_round_id')) {
      this.db.exec('ALTER TABLE turns ADD COLUMN blind_round_id INTEGER');
    }
    if (!turnCols.has('passed')) {
      this.db.exec('ALTER TABLE turns ADD COLUMN passed INTEGER NOT NULL DEFAULT 0');
    }
    if (!turnCols.has('pass_reason')) {
      this.db.exec('ALTER TABLE turns ADD COLUMN pass_reason TEXT');
    }
    if (!turnCols.has('settled')) {
      this.db.exec('ALTER TABLE turns ADD COLUMN settled INTEGER NOT NULL DEFAULT 0');
    }
    const taskCols = new Set(
      this.db
        .prepare('PRAGMA table_info(tasks)')
        .all()
        .map((r) => r.name)
    );
    if (!taskCols.has('acceptance_criteria')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN acceptance_criteria TEXT NOT NULL DEFAULT ''");
    }
    if (!taskCols.has('assignees_json')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN assignees_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!taskCols.has('reviewers_json')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN reviewers_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!taskCols.has('approvals_json')) {
      this.db.exec("ALTER TABLE tasks ADD COLUMN approvals_json TEXT NOT NULL DEFAULT '{}'");
    }
    if (!taskCols.has('submission_json')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN submission_json TEXT');
    }
    if (!taskCols.has('revision_count')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN revision_count INTEGER NOT NULL DEFAULT 0');
    }
  }

  _initDefaults(options) {
    const projectName = options.swarmName || path.basename(this.paths.projectRoot);
    const approvalMode = VALID_APPROVAL_MODES.has(options.approvalMode)
      ? options.approvalMode
      : 'native';
    const defaults = [
      ['project_root', this.paths.projectRoot],
      ['swarm_name', projectName],
      ['swarm_goal', options.swarmGoal || ''],
      ['verify_command', options.verifyCommand || ''],
      ['leader_member_id', options.leaderMemberId || ''],
      ['approval_mode', approvalMode],
      [
        'context_overflow_policy',
        VALID_CONTEXT_OVERFLOW_POLICIES.has(options.contextOverflowPolicy)
          ? options.contextOverflowPolicy
          : 'warn',
      ],
      ['context_warn_pct', String(options.contextWarnPct ?? CONTEXT_WARN_PCT)],
      ['context_repeat_compact_count', String(options.contextRepeatCompactCount ?? CONTEXT_REPEAT_COMPACT_COUNT)],
      ['context_repeat_compact_pct', String(options.contextRepeatCompactPct ?? CONTEXT_REPEAT_COMPACT_PCT)],
      [
        'cross_project_access',
        VALID_CROSS_PROJECT_MODES.has(options.crossProjectAccess) ? options.crossProjectAccess : 'off',
      ],
      ['runtime_mode', options.runtimeMode || 'persistent'],
      ['isolate_codex_memories', options.isolateCodexMemories === true ? '1' : '0'],
      ['paused', '0'],
      ['pause_reason', ''],
      ['floor_queue_json', ''],
      ['auto_dispatches_used', '0'],
      ['max_auto_dispatches', String(options.maxAutoDispatches ?? DEFAULT_MAX_AUTO_DISPATCHES)],
      ['max_members', String(options.maxMembers ?? DEFAULT_MAX_MEMBERS)],
      [
        'turn_timeout_sec',
        String(
          options.turnTimeoutSec ??
            (options.turnTimeoutMs ? Math.max(10, Math.round(options.turnTimeoutMs / 1000)) : DEFAULT_TURN_TIMEOUT_SEC)
        ),
      ],
      ['human_token', randomToken()],
    ];
    const insertMeta = this.db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
    for (const [k, v] of defaults) {
      insertMeta.run(k, v);
    }
    // Always reflect explicit runtime options on startup if provided
    if (options.approvalMode && VALID_APPROVAL_MODES.has(options.approvalMode)) {
      this.setMeta('approval_mode', options.approvalMode);
    }
    if (options.runtimeMode) {
      this.setMeta('runtime_mode', options.runtimeMode);
    }
    if (typeof options.isolateCodexMemories === 'boolean') {
      this.setMeta('isolate_codex_memories', options.isolateCodexMemories ? '1' : '0');
    }

    const existingShared = this.db.prepare('SELECT id FROM shared_memory WHERE id = 1').get();
    if (!existingShared) {
      let initial = INITIAL_SHARED_MEMORY;
      if (fs.existsSync(this.paths.sharedMemoryPath)) {
        const disk = fs.readFileSync(this.paths.sharedMemoryPath, 'utf8');
        if (disk.trim()) initial = disk;
      }
      this.db
        .prepare(
          'INSERT INTO shared_memory (id, content, rev, updated_by, updated_at) VALUES (1, ?, 1, ?, ?)'
        )
        .run(initial, 'system', nowIso());
    }
  }

  recoverInterruptedTurns() {
    const activeMembers = this.db
      .prepare("SELECT name FROM members WHERE status = 'active'")
      .all();
    const pendingApprovals = this.db
      .prepare("SELECT id FROM approvals WHERE status = 'pending'")
      .all();
    if (activeMembers.length === 0 && pendingApprovals.length === 0) return 0;

    const ts = nowIso();
    this._transaction(() => {
      this.db
        .prepare(
          "UPDATE turns SET status = 'interrupted', ended_at = ?, error = 'Hub restarted while turn was active' WHERE status = 'running'"
        )
        .run(ts);
      this.db
        .prepare(
          "UPDATE members SET status = 'waiting', current_activity = NULL, last_error = NULL, updated_at = ? WHERE status = 'active'"
        )
        .run(ts);
      this.db
        .prepare(
          "UPDATE approvals SET status = 'cancelled', resolved_at = ? WHERE status = 'pending'"
        )
        .run(ts);
    });
    return activeMembers.length;
  }

  _recordEvent(type, payload) {
    const ts = nowIso();
    const res = this.db
      .prepare('INSERT INTO events (type, payload_json, created_at) VALUES (?, ?, ?)')
      .run(type, JSON.stringify(payload), ts);
    return {
      id: Number(res.lastInsertRowid),
      type,
      payload,
      createdAt: ts,
    };
  }

  emitEvent(type, payload) {
    const ev = this._recordEvent(type, payload);
    this._notify(ev);
    return ev;
  }

  getLatestEventId() {
    const row = this.db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM events').get();
    return Number(row?.max_id || 0);
  }

  listEventsSince(sinceId = 0, limit = 2000) {
    const rows = this.db
      .prepare('SELECT id, type, payload_json, created_at FROM events WHERE id > ? ORDER BY id ASC LIMIT ?')
      .all(Number(sinceId) || 0, limit);
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      payload: safeJsonParse(r.payload_json, {}),
      createdAt: r.created_at,
    }));
  }

  getMeta(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  setMeta(key, value) {
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value));
  }

  getHumanToken() {
    return this.getMeta('human_token');
  }

  getSwarmState() {
    const leaderId = this.getMeta('leader_member_id', '') || null;
    return {
      swarmName: this.getMeta('swarm_name'),
      swarmGoal: this.getMeta('swarm_goal', ''),
      verifyCommand: this.getMeta('verify_command', ''),
      projectRoot: this.paths.projectRoot,
      leaderMemberId: leaderId,
      approvalMode: this.getMeta('approval_mode', 'native'),
      contextOverflowPolicy: this.getMeta('context_overflow_policy', 'warn'),
      contextWarnPct: Number(this.getMeta('context_warn_pct', String(CONTEXT_WARN_PCT))),
      contextRepeatCompactCount: Number(
        this.getMeta('context_repeat_compact_count', String(CONTEXT_REPEAT_COMPACT_COUNT))
      ),
      contextRepeatCompactPct: Number(
        this.getMeta('context_repeat_compact_pct', String(CONTEXT_REPEAT_COMPACT_PCT))
      ),
      crossProjectAccess: this.getMeta('cross_project_access', 'off'),
      runtimeMode: this.getMeta('runtime_mode', 'persistent'),
      isolateCodexMemories: this.getMeta('isolate_codex_memories', '0') === '1',
      paused: this.getMeta('paused') === '1',
      pauseReason: this.getMeta('pause_reason') || '',
      autoDispatchesUsed: Number(this.getMeta('auto_dispatches_used', '0')),
      maxAutoDispatches: Number(
        this.getMeta('max_auto_dispatches', String(DEFAULT_MAX_AUTO_DISPATCHES))
      ),
      maxMembers: Number(this.getMeta('max_members', String(DEFAULT_MAX_MEMBERS))),
      turnTimeoutSec: Number(this.getMeta('turn_timeout_sec', String(DEFAULT_TURN_TIMEOUT_SEC))),
      latestPostId: this.getLatestPostId(),
      sharedMemoryRev: this.getSharedMemory().rev,
      floorQueue: this.getFloorQueue(),
    };
  }

  getFloorQueue() {
    const raw = this.getMeta('floor_queue_json', '');
    if (!raw) return null;
    const parsed = safeJsonParse(raw, null);
    if (!parsed || !parsed.current) return null;
    return parsed;
  }

  clearFloorQueue() {
    this.setMeta('floor_queue_json', '');
  }

  setLeader(memberNameOrNull, { announce = true } = {}) {
    const target = memberNameOrNull
      ? String(memberNameOrNull).trim().replace(/^@+/, '').toLowerCase()
      : null;

    if (target) {
      const m = this.getMember(target);
      if (!m || m.status === 'killed') {
        throw new Error(`Cannot elect "@${target}" as leader: member is missing or killed.`);
      }
    }

    const prev = this.getMeta('leader_member_id', '') || null;
    const events = this._transaction(() => {
      const emitted = [];
      this.setMeta('leader_member_id', target || '');
      if (announce && prev !== target) {
        const ts = nowIso();
        const msg = target
          ? `Leadership assigned to @${target} (${this.getMember(target).engine}). All native sessions retained.`
          : 'Switched to Leaderless Peer Swarm mode. Members coordinate directly via @mentions and atomic task claims.';
        const res = this.db
          .prepare(
            `INSERT INTO posts (author, author_engine, mentions_json, topic, body, kind, created_at)
             VALUES ('system', 'system', '[]', 'leadership', ?, 'system', ?)`
          )
          .run(msg, ts);
        emitted.push(this._recordEvent('post.created', this.getPost(Number(res.lastInsertRowid))));
      }
      emitted.push(this._recordEvent('swarm.updated', this.getSwarmState()));
      return emitted;
    });

    for (const ev of events) this._notify(ev);
    return this.getSwarmState();
  }

  updateSwarmSettings({
    paused,
    pauseReason,
    maxAutoDispatches,
    maxMembers,
    turnTimeoutSec,
    resetBudget,
    approvalMode,
    contextOverflowPolicy,
    contextWarnPct,
    contextRepeatCompactCount,
    contextRepeatCompactPct,
    crossProjectAccess,
    swarmName,
    swarmGoal,
    verifyCommand,
    isolateCodexMemories,
  } = {}) {
    if (approvalMode !== undefined && !VALID_APPROVAL_MODES.has(approvalMode)) {
      throw new Error(`Invalid approvalMode "${approvalMode}". Use: native, auto-safe, ask-human, auto-all.`);
    }
    if (contextOverflowPolicy !== undefined && !VALID_CONTEXT_OVERFLOW_POLICIES.has(contextOverflowPolicy)) {
      throw new Error(
        `Invalid contextOverflowPolicy "${contextOverflowPolicy}". Use: warn, allow-self-fork, off.`
      );
    }
    if (crossProjectAccess !== undefined && !VALID_CROSS_PROJECT_MODES.has(crossProjectAccess)) {
      throw new Error(`Invalid crossProjectAccess "${crossProjectAccess}". Use: off, ro, rw.`);
    }
    const ev = this._transaction(() => {
      if (typeof paused === 'boolean') {
        this.setMeta('paused', paused ? '1' : '0');
        if (paused) this.setMeta('floor_queue_json', '');
        if (!paused) this.setMeta('pause_reason', '');
      }
      if (typeof pauseReason === 'string') {
        this.setMeta('pause_reason', pauseReason);
      }
      if (maxAutoDispatches !== undefined) {
        const n = Number(maxAutoDispatches);
        if (!Number.isInteger(n) || n < 1 || n > 1000) {
          throw new Error('maxAutoDispatches must be an integer between 1 and 1000.');
        }
        this.setMeta('max_auto_dispatches', String(n));
      }
      if (maxMembers !== undefined) {
        const n = Number(maxMembers);
        if (!Number.isInteger(n) || n < 1 || n > 64) {
          throw new Error('maxMembers must be an integer between 1 and 64.');
        }
        this.setMeta('max_members', String(n));
      }
      if (turnTimeoutSec !== undefined) {
        const n = Number(turnTimeoutSec);
        if (!Number.isInteger(n) || n < 15 || n > 7200) {
          throw new Error('turnTimeoutSec must be an integer between 15 and 7200 seconds.');
        }
        this.setMeta('turn_timeout_sec', String(n));
      }
      if (approvalMode !== undefined) {
        this.setMeta('approval_mode', approvalMode);
      }
      if (contextOverflowPolicy !== undefined) {
        this.setMeta('context_overflow_policy', contextOverflowPolicy);
      }
      if (contextWarnPct !== undefined) {
        const n = Number(contextWarnPct);
        if (!Number.isInteger(n) || n < 30 || n > 99) {
          throw new Error('contextWarnPct must be an integer between 30 and 99.');
        }
        this.setMeta('context_warn_pct', String(n));
      }
      if (contextRepeatCompactCount !== undefined) {
        const n = Number(contextRepeatCompactCount);
        if (!Number.isInteger(n) || n < 1 || n > 20) {
          throw new Error('contextRepeatCompactCount must be an integer between 1 and 20.');
        }
        this.setMeta('context_repeat_compact_count', String(n));
      }
      if (contextRepeatCompactPct !== undefined) {
        const n = Number(contextRepeatCompactPct);
        if (!Number.isInteger(n) || n < 20 || n > 99) {
          throw new Error('contextRepeatCompactPct must be an integer between 20 and 99.');
        }
        this.setMeta('context_repeat_compact_pct', String(n));
      }
      if (crossProjectAccess !== undefined) {
        this.setMeta('cross_project_access', crossProjectAccess);
      }
      if (typeof swarmName === 'string' && swarmName.trim()) {
        this.setMeta('swarm_name', swarmName.trim().slice(0, 80));
      }
      if (typeof swarmGoal === 'string') {
        this.setMeta('swarm_goal', swarmGoal);
      }
      if (typeof verifyCommand === 'string') {
        this.setMeta('verify_command', verifyCommand.trim().slice(0, 500));
      }
      if (typeof isolateCodexMemories === 'boolean') {
        this.setMeta('isolate_codex_memories', isolateCodexMemories ? '1' : '0');
      }
      if (resetBudget) {
        this.setMeta('auto_dispatches_used', '0');
      }
      return this._recordEvent('swarm.updated', this.getSwarmState());
    });
    this._notify(ev);
    return this.getSwarmState();
  }

  getLatestPostId() {
    const row = this.db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM posts').get();
    return Number(row?.max_id || 0);
  }

  _mapMemberRow(row, { includeToken = false } = {}) {
    if (!row) return null;
    const out = {
      name: row.name,
      displayName: row.display_name || null,
      avatarColor: row.avatar_color || null,
      engine: row.engine,
      model: row.model,
      effort: row.effort,
      role: row.role,
      brief: row.brief,
      workspaceMode: row.workspace_mode,
      workspacePath: row.workspace_path,
      branchName: row.branch_name || null,
      baseCommit: row.base_commit || null,
      readonly: Boolean(row.readonly),
      nativePolicy: row.native_policy || 'native',
      status: row.status,
      sessionId: row.session_id || null,
      forkedFrom: row.forked_from || null,
      lastSeenPostId: Number(row.last_seen_post_id || 0),
      lastSeenSharedRev: Number(row.last_seen_shared_rev || 0),
      pendingWake: Boolean(row.pending_wake),
      wakeReason: row.wake_reason || null,
      wakeFromHuman: Boolean(row.wake_from_human),
      createdBy: row.created_by,
      totalTurns: Number(row.total_turns || 0),
      totalInputTokens: Number(row.total_input_tokens || 0),
      totalOutputTokens: Number(row.total_output_tokens || 0),
      contextUsed: Number(row.context_used || 0),
      contextSize: Number(row.context_size || 0),
      contextPct:
        Number(row.context_size || 0) > 0
          ? Math.min(100, Math.round((Number(row.context_used || 0) / Number(row.context_size || 0)) * 100))
          : null,
      compactCount: Number(row.compact_count || 0),
      sessionHistory: safeJsonParse(row.session_history_json || '[]', []),
      handoffSummary: row.handoff_summary || null,
      currentActivity: row.current_activity || null,
      lastError: row.last_error || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    if (includeToken) out.token = row.token;
    return out;
  }

  listMembers({ includeKilled = true, includeToken = false } = {}) {
    const sql = includeKilled
      ? 'SELECT * FROM members ORDER BY created_at ASC'
      : "SELECT * FROM members WHERE status != 'killed' ORDER BY created_at ASC";
    return this.db.prepare(sql).all().map((r) => this._mapMemberRow(r, { includeToken }));
  }

  getMember(name, { includeToken = false } = {}) {
    const clean = String(name || '').replace(/^@+/, '').toLowerCase();
    const row = this.db.prepare('SELECT * FROM members WHERE name = ?').get(clean);
    return this._mapMemberRow(row, { includeToken });
  }

  getMemberByToken(token) {
    if (!token || typeof token !== 'string') return null;
    const row = this.db.prepare('SELECT * FROM members WHERE token = ?').get(token);
    return this._mapMemberRow(row, { includeToken: true });
  }

  validateNewMember({ name, engine = 'agy', workspaceMode = 'inherit', lang = 'zh' }) {
    const raw = String(name || '').trim();
    const existingNames = this.db.prepare('SELECT name FROM members').all().map((r) => r.name);
    const chosen = raw || pickRandomMemberName(existingNames, { lang });
    const cleanName = normalizeMemberName(chosen);
    if (!VALID_ENGINES.has(engine)) {
      throw new Error(`Unsupported engine "${engine}". Expected one of: agy, codex.`);
    }
    if (!VALID_WORKSPACES.has(workspaceMode)) {
      throw new Error(`Unsupported workspace mode "${workspaceMode}". Expected inherit or worktree.`);
    }

    const activeCount = Number(
      this.db.prepare("SELECT COUNT(*) AS c FROM members WHERE status != 'killed'").get().c
    );
    const maxMembers = Number(this.getMeta('max_members', String(DEFAULT_MAX_MEMBERS)));
    if (activeCount >= maxMembers) {
      throw new Error(`Member limit reached (${activeCount}/${maxMembers}). Retire a member or raise maxMembers.`);
    }

    const existing = this.db.prepare('SELECT name, status FROM members WHERE name = ?').get(cleanName);
    if (existing) {
      throw new Error(`Member "@${cleanName}" already exists (status=${existing.status}).`);
    }
    return cleanName;
  }

  addMember({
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
    workspacePath,
    branchName = null,
    baseCommit = null,
    readonly = false,
    nativePolicy = 'native',
    sessionId = null,
    forkedFrom = null,
    token = null,
    createdBy = 'human',
    wakeImmediately = false,
    wakeFromHuman = false,
    postBrief = false,
  }) {
    const cleanName = this.validateNewMember({ name, engine, workspaceMode, lang });
    const resolvedModel = model || DEFAULT_MODELS[engine] || DEFAULT_MODELS.agy;
    const resolvedEffort = effort || DEFAULT_EFFORTS[engine] || 'medium';
    const resolvedPolicy = normalizeNativePolicy(nativePolicy, engine);
    const resolvedWorkspace = workspacePath || this.paths.projectRoot;
    const cleanDisplayName =
      typeof displayName === 'string' && displayName.trim() ? displayName.trim().slice(0, 48) : null;
    const existingColors = this.db
      .prepare("SELECT avatar_color FROM members WHERE status != 'killed' AND avatar_color IS NOT NULL")
      .all()
      .map((r) => r.avatar_color);
    const resolvedColor =
      avatarColor && VALID_AVATAR_COLORS.has(String(avatarColor).trim().toLowerCase())
        ? String(avatarColor).trim().toLowerCase()
        : pickAutoAvatarColor(existingColors, cleanName);
    const ts = nowIso();
    const resolvedToken = token || randomToken();

    const { member, events, post } = this._transaction(() => {
      const emitted = [];
      this.db
        .prepare(
          `INSERT INTO members (
            name, display_name, avatar_color, engine, model, effort, role, brief, workspace_mode, workspace_path,
            branch_name, base_commit, readonly, native_policy, status, session_id, forked_from, token,
            pending_wake, wake_reason, wake_from_human, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          cleanName,
          cleanDisplayName,
          resolvedColor,
          engine,
          resolvedModel,
          resolvedEffort,
          role || `${engine.toUpperCase()} Specialist`,
          brief || `Collaborate on the project as @${cleanName}.`,
          workspaceMode,
          resolvedWorkspace,
          branchName,
          baseCommit,
          readonly ? 1 : 0,
          resolvedPolicy,
          sessionId,
          forkedFrom,
          resolvedToken,
          wakeImmediately ? 1 : 0,
          wakeImmediately ? (forkedFrom ? `Forked from @${forkedFrom} by ${createdBy}` : `Spawned by ${createdBy}`) : null,
          wakeFromHuman ? 1 : 0,
          createdBy,
          ts,
          ts
        );

      const initPrivate = `# Private Memory — @${cleanName}\n\nPersonal scratchpad, working hypotheses, and private notes (only visible to @${cleanName} and the human supervisor).\n`;
      this.db
        .prepare(
          'INSERT INTO private_memory (member_name, content, rev, updated_at) VALUES (?, ?, 1, ?)'
        )
        .run(cleanName, initPrivate, ts);

      const created = this.getMember(cleanName);
      emitted.push(this._recordEvent('member.added', created));

      let briefPost = null;
      if (postBrief) {
        const forkNote = forkedFrom ? ` (forked from @${forkedFrom})` : '';
        const postRes = this.db
          .prepare(
            `INSERT INTO posts (author, author_engine, mentions_json, topic, body, kind, created_at)
             VALUES (?, ?, ?, ?, ?, 'brief', ?)`
          )
          .run(
            createdBy,
            createdBy === 'human' ? 'human' : this.getMember(createdBy)?.engine || 'system',
            JSON.stringify([cleanName]),
            'roster',
            `Added @${cleanName}${forkNote} (${engine}/${resolvedModel}, ${workspaceMode}${readonly ? ', readonly' : ''}): ${brief || role}`,
            ts
          );
        briefPost = this.getPost(Number(postRes.lastInsertRowid));
        emitted.push(this._recordEvent('post.created', briefPost));
      }

      return { member: created, events: emitted, post: briefPost };
    });

    this._syncPrivateMemoryFile(cleanName);
    for (const ev of events) this._notify(ev);
    return { member, post };
  }

  updateMember(name, patch = {}) {
    const cleanName = String(name || '').replace(/^@+/, '').toLowerCase();
    const current = this.getMember(cleanName);
    if (!current) throw new Error(`Member "@${cleanName}" not found.`);

    const fields = [];
    const values = [];
    const map = {
      displayName: 'display_name',
      avatarColor: 'avatar_color',
      engine: 'engine',
      model: 'model',
      effort: 'effort',
      role: 'role',
      brief: 'brief',
      workspaceMode: 'workspace_mode',
      workspacePath: 'workspace_path',
      branchName: 'branch_name',
      baseCommit: 'base_commit',
      readonly: 'readonly',
      nativePolicy: 'native_policy',
      status: 'status',
      sessionId: 'session_id',
      lastSeenPostId: 'last_seen_post_id',
      lastSeenSharedRev: 'last_seen_shared_rev',
      pendingWake: 'pending_wake',
      wakeReason: 'wake_reason',
      wakeFromHuman: 'wake_from_human',
      currentActivity: 'current_activity',
      lastError: 'last_error',
      contextUsed: 'context_used',
      contextSize: 'context_size',
      compactCount: 'compact_count',
    };

    if (patch.displayName !== undefined) {
      patch = {
        ...patch,
        displayName:
          typeof patch.displayName === 'string' && patch.displayName.trim()
            ? patch.displayName.trim().slice(0, 48)
            : null,
      };
    }
    if (patch.avatarColor !== undefined) {
      const rawColor = String(patch.avatarColor || '').trim().toLowerCase();
      patch = {
        ...patch,
        avatarColor: VALID_AVATAR_COLORS.has(rawColor) ? rawColor : null,
      };
    }
    if (patch.engine !== undefined && !VALID_ENGINES.has(patch.engine)) {
      throw new Error(`Invalid engine "${patch.engine}". Use: agy or codex.`);
    }
    if (patch.nativePolicy !== undefined) {
      patch = {
        ...patch,
        nativePolicy: normalizeNativePolicy(patch.nativePolicy, patch.engine || current.engine),
      };
    } else if (patch.engine !== undefined && patch.engine !== current.engine) {
      patch = {
        ...patch,
        nativePolicy: normalizeNativePolicy(current.nativePolicy, patch.engine),
      };
    }

    for (const [jsKey, col] of Object.entries(map)) {
      if (patch[jsKey] !== undefined) {
        fields.push(`${col} = ?`);
        if (typeof patch[jsKey] === 'boolean') values.push(patch[jsKey] ? 1 : 0);
        else values.push(patch[jsKey]);
      }
    }
    if (fields.length === 0) return current;

    fields.push('updated_at = ?');
    values.push(nowIso());
    values.push(cleanName);

    const { updated, events } = this._transaction(() => {
      const emitted = [];
      this.db.prepare(`UPDATE members SET ${fields.join(', ')} WHERE name = ?`).run(...values);
      // If the leader was killed, automatically return to peer mode
      if (patch.status === 'killed' && this.getMeta('leader_member_id', '') === cleanName) {
        this.setMeta('leader_member_id', '');
        emitted.push(this._recordEvent('swarm.updated', this.getSwarmState()));
      }
      const next = this.getMember(cleanName);
      emitted.push(this._recordEvent('member.updated', next));
      return { updated: next, events: emitted };
    });
    for (const ev of events) this._notify(ev);
    return updated;
  }

  recordMemberContextUsage(name, { used = 0, size = 0 } = {}) {
    const cleanName = String(name || '').replace(/^@+/, '').toLowerCase();
    const numUsed = Math.max(0, Math.round(Number(used) || 0));
    const numSize = Math.max(0, Math.round(Number(size) || 0));
    if (numSize <= 0) return null;

    const current = this.getMember(cleanName);
    if (!current) return null;

    // Detect official native auto-compaction: sharp drop (>35%) from an already high (>=45%) context window
    const prevPct = current.contextSize > 0 ? current.contextUsed / current.contextSize : 0;
    const autoCompacted =
      current.contextUsed > 0 && prevPct >= 0.45 && numUsed > 0 && numUsed < current.contextUsed * 0.65;
    const nextCompactCount = autoCompacted ? current.compactCount + 1 : current.compactCount;
    const nextPct = Math.min(100, Math.round((numUsed / numSize) * 100));
    const pctChanged = current.contextPct !== nextPct || autoCompacted || current.contextSize !== numSize;

    const ts = nowIso();
    let updated = null;
    let ev = null;
    this._transaction(() => {
      this.db
        .prepare(
          'UPDATE members SET context_used = ?, context_size = ?, compact_count = ?, updated_at = ? WHERE name = ?'
        )
        .run(numUsed, numSize, nextCompactCount, ts, cleanName);
      updated = this.getMember(cleanName);
      if (pctChanged) {
        ev = this._recordEvent('member.updated', updated);
      }
    });
    if (ev) this._notify(ev);
    return { member: updated, autoCompacted, compactCount: nextCompactCount, pct: nextPct };
  }

  incrementMemberCompactCount(name) {
    const cleanName = String(name || '').replace(/^@+/, '').toLowerCase();
    const current = this.getMember(cleanName);
    if (!current) return null;
    return this.updateMember(cleanName, { compactCount: current.compactCount + 1 });
  }

  /**
   * Archive the member's current native session into `session_history_json` and reset
   * to a fresh clean context window in-place (preserving name, role, Leader, worktree & branch).
   */
  rolloverMemberSession(
    name,
    {
      summary = '',
      reason = 'Context rollover',
      actor = 'human',
      wakeImmediately = false,
      wakeFromHuman = true,
      announce = true,
    } = {}
  ) {
    const cleanName = String(name || '').replace(/^@+/, '').toLowerCase();
    const current = this.getMember(cleanName);
    if (!current) throw new Error(`Member "@${cleanName}" not found.`);
    if (current.status === 'killed') throw new Error(`Cannot rollover killed member "@${cleanName}".`);

    const ts = nowIso();
    const cleanSummary = String(summary || '').trim().slice(0, 4000);
    const snapshot = {
      archivedAt: ts,
      sessionId: current.sessionId || null,
      engine: current.engine,
      model: current.model,
      contextUsed: current.contextUsed,
      contextSize: current.contextSize,
      contextPct: current.contextPct,
      compactCount: current.compactCount,
      totalTurns: current.totalTurns,
      reason: String(reason || 'Context rollover').slice(0, 200),
      actor: String(actor || 'human'),
      summary: cleanSummary || null,
    };
    const nextHistory = [...(Array.isArray(current.sessionHistory) ? current.sessionHistory : []), snapshot].slice(-20);

    let updated = null;
    const events = [];
    this._transaction(() => {
      this.db
        .prepare(
          `UPDATE members
           SET session_id = NULL,
               context_used = 0,
               context_size = 0,
               compact_count = 0,
               session_history_json = ?,
               handoff_summary = ?,
               last_error = NULL,
               pending_wake = CASE WHEN ? = 1 THEN 1 ELSE pending_wake END,
               wake_reason = CASE WHEN ? = 1 THEN ? ELSE wake_reason END,
               wake_from_human = CASE WHEN ? = 1 THEN ? ELSE wake_from_human END,
               updated_at = ?
           WHERE name = ?`
        )
        .run(
          JSON.stringify(nextHistory),
          cleanSummary || null,
          wakeImmediately ? 1 : 0,
          wakeImmediately ? 1 : 0,
          `Fresh session rollover by ${actor}`,
          wakeImmediately ? 1 : 0,
          wakeFromHuman ? 1 : 0,
          ts,
          cleanName
        );
      updated = this.getMember(cleanName);
      events.push(this._recordEvent('member.updated', updated));
      if (announce) {
        const prevStats =
          snapshot.contextPct != null
            ? ` (prev: ${snapshot.contextPct}% ctx, ${snapshot.compactCount}× compacted)`
            : '';
        const body = cleanSummary
          ? `Rolled over @${cleanName} to a fresh clean session in-place${prevStats}. Previous session archived (#${nextHistory.length}). Handoff: ${cleanSummary.slice(0, 240)}`
          : `Rolled over @${cleanName} to a fresh clean session in-place${prevStats}. Previous session archived (#${nextHistory.length}); role, worktree & leadership preserved.`;
        const res = this.db
          .prepare(
            `INSERT INTO posts (author, author_engine, mentions_json, topic, body, kind, created_at)
             VALUES ('system', 'system', '[]', 'rollover', ?, 'system', ?)`
          )
          .run(body, ts);
        events.push(this._recordEvent('post.created', this.getPost(Number(res.lastInsertRowid))));
      }
    });
    for (const ev of events) this._notify(ev);
    return { member: updated, archived: snapshot };
  }

  renameMember(oldName, newName) {
    const cleanOld = String(oldName || '').replace(/^@+/, '').toLowerCase();
    const cleanNew = normalizeMemberName(newName);
    const existing = this.getMember(cleanOld);
    if (!existing) throw new Error(`Member "@${cleanOld}" not found.`);
    if (cleanOld === cleanNew) return existing;
    if (this.getMember(cleanNew)) {
      const err = new Error(`Member name "@${cleanNew}" is already in use.`);
      err.statusCode = 409;
      throw err;
    }

    const ts = nowIso();
    let updated;
    let events;
    // Temporarily disable FK checks during atomic primary-key rename across referencing tables
    this.db.exec('PRAGMA foreign_keys = OFF;');
    try {
      const res = this._transaction(() => {
        const emitted = [];
        this.db.prepare('UPDATE members SET name = ?, updated_at = ? WHERE name = ?').run(cleanNew, ts, cleanOld);
        this.db.prepare('UPDATE members SET forked_from = ? WHERE forked_from = ?').run(cleanNew, cleanOld);
        this.db.prepare('UPDATE members SET created_by = ? WHERE created_by = ?').run(cleanNew, cleanOld);
        this.db.prepare('UPDATE turns SET member_name = ? WHERE member_name = ?').run(cleanNew, cleanOld);
        this.db.prepare('UPDATE private_memory SET member_name = ?, updated_at = ? WHERE member_name = ?').run(cleanNew, ts, cleanOld);
        this.db.prepare('UPDATE tasks SET owner = ? WHERE owner = ?').run(cleanNew, cleanOld);
        this.db.prepare('UPDATE tasks SET created_by = ? WHERE created_by = ?').run(cleanNew, cleanOld);
        this.db.prepare('UPDATE approvals SET member_name = ? WHERE member_name = ?').run(cleanNew, cleanOld);
        this.db.prepare('UPDATE posts SET author = ? WHERE author = ?').run(cleanNew, cleanOld);
        if (this.getMeta('leader_member_id', '') === cleanOld) {
          this.setMeta('leader_member_id', cleanNew);
          emitted.push(this._recordEvent('swarm.updated', this.getSwarmState()));
        }
        const postRes = this.db
          .prepare(
            `INSERT INTO posts (author, author_engine, mentions_json, topic, body, kind, created_at)
             VALUES ('system', 'system', '[]', 'roster', ?, 'system', ?)`
          )
          .run(`Renamed @${cleanOld} → @${cleanNew}.`, ts);
        emitted.push(this._recordEvent('post.created', this.getPost(Number(postRes.lastInsertRowid))));
        const renamed = this.getMember(cleanNew);
        emitted.push(this._recordEvent('member.renamed', { oldName: cleanOld, newName: cleanNew, member: renamed }));
        emitted.push(this._recordEvent('resync', { reason: 'member.renamed' }));
        return { updated: renamed, events: emitted };
      });
      updated = res.updated;
      events = res.events;
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON;');
    }

    try {
      const oldFile = path.join(this.paths.privateMemoryDir, `${cleanOld}.md`);
      const newFile = path.join(this.paths.privateMemoryDir, `${cleanNew}.md`);
      if (fs.existsSync(oldFile)) fs.renameSync(oldFile, newFile);
    } catch {
      // Non-fatal mirror rename
    }

    for (const ev of events) this._notify(ev);
    return updated;
  }

  // ---- Shared Quest / Task Board (Issuer · Assignees · Reviewers consensus loop) ----

  _normalizeActorList(raw, { allowHuman = false } = {}) {
    const arr = Array.isArray(raw)
      ? raw
      : typeof raw === 'string' && raw.trim()
        ? raw.split(',')
        : [];
    const out = [];
    const seen = new Set();
    for (const item of arr) {
      let clean = String(item || '').trim().replace(/^@+/, '').toLowerCase();
      if (!clean || clean === 'all' || clean === 'system') continue;
      if (clean === 'user' || clean === '用户' || clean === '人类') clean = 'human';
      if (clean === 'human' && !allowHuman) continue;
      if (seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    return out;
  }

  _mapTaskRow(row) {
    if (!row) return null;
    const storedAssignees = safeJsonParse(row.assignees_json || '[]', []);
    const owner = row.owner || storedAssignees[0] || null;
    const assignees =
      Array.isArray(storedAssignees) && storedAssignees.length > 0
        ? storedAssignees
        : owner
          ? [owner]
          : [];
    const reviewers = safeJsonParse(row.reviewers_json || '[]', []);
    const approvals = safeJsonParse(row.approvals_json || '{}', {});
    const submission = row.submission_json ? safeJsonParse(row.submission_json, null) : null;
    return {
      id: Number(row.id),
      title: row.title,
      description: row.description,
      acceptanceCriteria: row.acceptance_criteria || '',
      status: row.status,
      owner,
      assignees,
      reviewers: Array.isArray(reviewers) ? reviewers : [],
      approvals: approvals && typeof approvals === 'object' ? approvals : {},
      submission,
      revisionCount: Number(row.revision_count || 0),
      createdBy: row.created_by,
      dependsOn: safeJsonParse(row.depends_on_json, []),
      result: row.result || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listTasks({ status = null } = {}) {
    const rows = status
      ? this.db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY id ASC').all(status)
      : this.db.prepare('SELECT * FROM tasks ORDER BY id ASC').all();
    return rows.map((r) => this._mapTaskRow(r));
  }

  getTask(id) {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id));
    return this._mapTaskRow(row);
  }

  createTask({
    title,
    description = '',
    acceptanceCriteria = '',
    owner = null,
    assignees = null,
    reviewers = null,
    dependsOn = [],
    createdBy = 'human',
  }) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('Task title is required.');
    const assigneeList = this._normalizeActorList(
      assignees != null ? assignees : owner ? [owner] : [],
      { allowHuman: false }
    );
    const cleanOwner = assigneeList[0] || null;
    const reviewerList = this._normalizeActorList(reviewers || [], { allowHuman: true });
    const deps = Array.isArray(dependsOn) ? dependsOn.map(Number).filter(Number.isInteger) : [];
    const ts = nowIso();

    const { task, ev } = this._transaction(() => {
      const res = this.db
        .prepare(
          `INSERT INTO tasks (title, description, acceptance_criteria, status, owner, assignees_json, reviewers_json, approvals_json, created_by, depends_on_json, created_at, updated_at)
           VALUES (?, ?, ?, 'pending', ?, ?, ?, '{}', ?, ?, ?, ?)`
        )
        .run(
          cleanTitle,
          String(description || ''),
          String(acceptanceCriteria || '').trim(),
          cleanOwner,
          JSON.stringify(assigneeList),
          JSON.stringify(reviewerList),
          createdBy,
          JSON.stringify(deps),
          ts,
          ts
        );
      const created = this.getTask(Number(res.lastInsertRowid));
      return { task: created, ev: this._recordEvent('task.updated', created) };
    });
    this._notify(ev);
    return task;
  }

  claimTask(taskId, memberName) {
    const cleanName = String(memberName || '').trim().replace(/^@+/, '').toLowerCase();
    const ts = nowIso();
    const { task, claimed, reason, ev } = this._transaction(() => {
      const existing = this.getTask(taskId);
      if (!existing) throw new Error(`Task #${taskId} not found.`);
      if (existing.status === 'done') {
        return { task: existing, claimed: false, reason: 'Task is already done.', ev: null };
      }
      for (const depId of existing.dependsOn) {
        const dep = this.getTask(depId);
        if (dep && dep.status !== 'done') {
          return {
            task: existing,
            claimed: false,
            reason: `Blocked by unfinished dependency task #${depId} (${dep.status}).`,
            ev: null,
          };
        }
      }
      const alreadyAssigned = existing.assignees.includes(cleanName);
      if (existing.owner && !alreadyAssigned && existing.status === 'in_progress') {
        return {
          task: existing,
          claimed: false,
          reason: `Already claimed by @${existing.owner}.`,
          ev: null,
        };
      }
      const nextAssignees = alreadyAssigned ? existing.assignees : [...existing.assignees, cleanName];
      const nextOwner = existing.owner || cleanName;
      this.db
        .prepare(
          `UPDATE tasks SET status = 'in_progress', owner = ?, assignees_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(nextOwner, JSON.stringify(nextAssignees), ts, Number(taskId));
      const next = this.getTask(taskId);
      return { task: next, claimed: true, reason: null, ev: this._recordEvent('task.updated', next) };
    });
    if (ev) this._notify(ev);
    return { task, claimed, reason };
  }

  updateTask(taskId, { status, owner, assignees, reviewers, acceptanceCriteria, result, description }) {
    if (status !== undefined && !VALID_TASK_STATUSES.has(status)) {
      throw new Error(`Invalid task status "${status}". Use: pending, in_progress, in_review, done, blocked.`);
    }
    const ts = nowIso();
    const { task, ev } = this._transaction(() => {
      const cur = this.getTask(taskId);
      if (!cur) throw new Error(`Task #${taskId} not found.`);
      const nextStatus = status ?? cur.status;
      const nextAssignees =
        assignees !== undefined
          ? this._normalizeActorList(assignees, { allowHuman: false })
          : owner !== undefined
            ? owner
              ? [String(owner).replace(/^@+/, '').toLowerCase()]
              : []
            : cur.assignees;
      const nextOwner = nextAssignees[0] || null;
      const nextReviewers =
        reviewers !== undefined
          ? this._normalizeActorList(reviewers, { allowHuman: true })
          : cur.reviewers;
      const nextCriteria =
        acceptanceCriteria === undefined ? cur.acceptanceCriteria : String(acceptanceCriteria || '').trim();
      const nextResult = result === undefined ? cur.result : String(result);
      const nextDesc = description === undefined ? cur.description : String(description);
      this.db
        .prepare(
          `UPDATE tasks
           SET status = ?, owner = ?, assignees_json = ?, reviewers_json = ?, acceptance_criteria = ?, result = ?, description = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          nextStatus,
          nextOwner,
          JSON.stringify(nextAssignees),
          JSON.stringify(nextReviewers),
          nextCriteria,
          nextResult,
          nextDesc,
          ts,
          Number(taskId)
        );
      const updated = this.getTask(taskId);
      return { task: updated, ev: this._recordEvent('task.updated', updated) };
    });
    this._notify(ev);
    return task;
  }

  /**
   * Submit a Quest deliverable for reviewer sign-off (or auto-complete if no reviewers).
   */
  submitTask(taskId, { by = 'human', summary = '', branch = null, worktreePath = null, verify = null } = {}) {
    const actor = String(by || 'human').trim().replace(/^@+/, '').toLowerCase();
    const ts = nowIso();
    let outcome = 'in_review';
    const { task, events } = this._transaction(() => {
      const cur = this.getTask(taskId);
      if (!cur) throw new Error(`Task #${taskId} not found.`);
      const submission = {
        by: actor,
        summary: String(summary || '').trim(),
        branch: branch || null,
        worktreePath: worktreePath || null,
        verify: verify || null,
        submittedAt: ts,
      };
      const hasReviewers = cur.reviewers.length > 0;
      const nextStatus = hasReviewers ? 'in_review' : 'done';
      outcome = hasReviewers ? 'in_review' : 'done';
      const nextAssignees =
        actor !== 'human' && !cur.assignees.includes(actor) ? [...cur.assignees, actor] : cur.assignees;
      const nextOwner = cur.owner || nextAssignees[0] || null;
      this.db
        .prepare(
          `UPDATE tasks
           SET status = ?, owner = ?, assignees_json = ?, approvals_json = '{}', submission_json = ?, result = COALESCE(NULLIF(?, ''), result), updated_at = ?
           WHERE id = ?`
        )
        .run(
          nextStatus,
          nextOwner,
          JSON.stringify(nextAssignees),
          JSON.stringify(submission),
          submission.summary,
          ts,
          Number(taskId)
        );
      const updated = this.getTask(taskId);
      return { task: updated, events: [this._recordEvent('task.updated', updated)] };
    });
    for (const ev of events) this._notify(ev);
    return { task, outcome };
  }

  /**
   * Record a reviewer's sign-off (`approve` or `reject`).
   * - `reject` returns Quest to `in_progress` and increments `revisionCount`.
   * - `approve` settles Quest as `done` once all listed reviewers have approved, or flags `ai_consensus_human_pending` when all AI reviewers approved and only `human` remains.
   */
  reviewTask(taskId, { reviewer = 'human', decision = 'approve', note = '' } = {}) {
    const cleanReviewer = String(reviewer || 'human').trim().replace(/^@+/, '').toLowerCase();
    const cleanDecision = String(decision || '').trim().toLowerCase();
    if (cleanDecision !== 'approve' && cleanDecision !== 'reject') {
      throw new Error('Review decision must be "approve" or "reject".');
    }
    const ts = nowIso();
    let outcome = 'partial_approval';
    const { task, events } = this._transaction(() => {
      const cur = this.getTask(taskId);
      if (!cur) throw new Error(`Task #${taskId} not found.`);
      const reviewers = cur.reviewers.includes(cleanReviewer)
        ? cur.reviewers
        : [...cur.reviewers, cleanReviewer];
      const nextApprovals = {
        ...(cur.approvals || {}),
        [cleanReviewer]: {
          decision: cleanDecision,
          note: String(note || '').trim(),
          at: ts,
        },
      };

      let nextStatus = cur.status;
      let nextRevCount = cur.revisionCount;
      if (cleanDecision === 'reject') {
        nextRevCount += 1;
        if (nextRevCount >= MAX_QUEST_REVISIONS) {
          nextStatus = 'blocked';
          outcome = 'escalated_blocked';
        } else {
          nextStatus = 'in_progress';
          outcome = 'rejected';
        }
      } else {
        const allApproved = reviewers.every((r) => nextApprovals[r]?.decision === 'approve');
        const aiReviewers = reviewers.filter((r) => r !== 'human');
        const allAiApproved = aiReviewers.every((r) => nextApprovals[r]?.decision === 'approve');
        if (allApproved) {
          nextStatus = 'done';
          outcome = 'consensus_done';
        } else if (allAiApproved && reviewers.includes('human') && nextApprovals.human?.decision !== 'approve') {
          nextStatus = 'in_review';
          outcome = 'ai_consensus_human_pending';
        } else {
          nextStatus = 'in_review';
          outcome = 'partial_approval';
        }
      }

      this.db
        .prepare(
          `UPDATE tasks
           SET status = ?, reviewers_json = ?, approvals_json = ?, revision_count = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          nextStatus,
          JSON.stringify(reviewers),
          JSON.stringify(nextApprovals),
          nextRevCount,
          ts,
          Number(taskId)
        );
      const updated = this.getTask(taskId);
      return { task: updated, events: [this._recordEvent('task.updated', updated)] };
    });
    for (const ev of events) this._notify(ev);
    return { task, outcome };
  }

  // ---- Interactive Approvals & Questions ----

  _mapApprovalRow(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      memberName: row.member_name,
      engine: row.engine,
      kind: row.kind,
      title: row.title,
      detail: safeJsonParse(row.detail_json, {}),
      options: safeJsonParse(row.options_json, []),
      status: row.status,
      decision: row.decision_json ? safeJsonParse(row.decision_json, null) : null,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at || null,
    };
  }

  createApproval({ memberName, engine, kind, title, detail = {}, options = [] }) {
    const ts = nowIso();
    const { approval, ev } = this._transaction(() => {
      const res = this.db
        .prepare(
          `INSERT INTO approvals (member_name, engine, kind, title, detail_json, options_json, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
        )
        .run(memberName, engine, kind, title, JSON.stringify(detail), JSON.stringify(options), ts);
      const created = this._mapApprovalRow(
        this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(Number(res.lastInsertRowid))
      );
      return { approval: created, ev: this._recordEvent('approval.created', created) };
    });
    this._notify(ev);
    return approval;
  }

  resolveApproval(id, { status, decision = null }) {
    const ts = nowIso();
    const { approval, ev } = this._transaction(() => {
      const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(Number(id));
      if (!row) throw new Error(`Approval #${id} not found.`);
      if (row.status !== 'pending') {
        const err = new Error(`Approval #${id} was already resolved (${row.status}).`);
        err.statusCode = 409;
        throw err;
      }
      const res = this.db
        .prepare(
          "UPDATE approvals SET status = ?, decision_json = ?, resolved_at = ? WHERE id = ? AND status = 'pending'"
        )
        .run(status, JSON.stringify(decision), ts, Number(id));
      if (res.changes === 0) {
        const err = new Error(`Approval #${id} was already resolved.`);
        err.statusCode = 409;
        throw err;
      }
      const updated = this._mapApprovalRow(
        this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(Number(id))
      );
      return { approval: updated, ev: this._recordEvent('approval.resolved', updated) };
    });
    this._notify(ev);
    return approval;
  }

  listApprovals({ pendingOnly = false, limit = 50 } = {}) {
    const rows = pendingOnly
      ? this.db
          .prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY id ASC LIMIT ?")
          .all(limit)
      : this.db.prepare('SELECT * FROM approvals ORDER BY id DESC LIMIT ?').all(limit);
    return rows.map((r) => this._mapApprovalRow(r));
  }

  // ---- Cross-Project Explicit Read/Write Links ----

  _mapLinkRow(row) {
    if (!row) return null;
    return {
      alias: row.alias,
      path: row.path,
      mode: row.mode,
      createdAt: row.created_at,
    };
  }

  // ---- Project Collaboration Charter (SWARM.md, similar to AGENTS.md) ----

  getProjectCharter() {
    const candidates = [
      { path: this.paths.charterRootPath, relativePath: 'SWARM.md', location: 'root' },
      { path: this.paths.charterStatePath, relativePath: '.swarm-it/SWARM.md', location: 'state' },
    ];
    for (const c of candidates) {
      if (fs.existsSync(c.path)) {
        try {
          const stat = fs.statSync(c.path);
          if (!stat.isFile()) continue;
          const content = fs.readFileSync(c.path, 'utf8');
          const hash = crypto.createHash('sha1').update(content).digest('hex').slice(0, 12);
          return {
            exists: true,
            path: c.path,
            relativePath: c.relativePath,
            location: c.location,
            content,
            updatedAt: stat.mtime.toISOString(),
            hash,
          };
        } catch {
          // Try next candidate
        }
      }
    }
    return {
      exists: false,
      path: this.paths.charterRootPath,
      relativePath: 'SWARM.md',
      location: 'root',
      content: '',
      updatedAt: null,
      hash: '',
    };
  }

  writeProjectCharter({ content = '', location = null } = {}) {
    const text = String(content ?? '');
    const current = this.getProjectCharter();
    const targetLocation =
      location === 'state' || location === 'root'
        ? location
        : current.exists
          ? current.location
          : 'root';
    const targetPath =
      targetLocation === 'state' ? this.paths.charterStatePath : this.paths.charterRootPath;
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, text, 'utf8');
    const updated = this.getProjectCharter();
    const ev = this._recordEvent('charter.updated', {
      exists: updated.exists,
      relativePath: updated.relativePath,
      updatedAt: updated.updatedAt,
      hash: updated.hash,
    });
    this._notify(ev);
    return updated;
  }

  listLinkedProjects() {
    return this.db
      .prepare('SELECT alias, path, mode, created_at FROM linked_projects ORDER BY alias ASC')
      .all()
      .map((r) => this._mapLinkRow(r));
  }

  getLinkedProject(aliasOrPath) {
    const raw = String(aliasOrPath || '').trim();
    if (!raw) return null;
    const byAlias = this.db
      .prepare('SELECT alias, path, mode, created_at FROM linked_projects WHERE alias = ?')
      .get(raw.toLowerCase());
    if (byAlias) return this._mapLinkRow(byAlias);
    let canonical = path.resolve(raw);
    try {
      canonical = fs.realpathSync(canonical);
    } catch {
      // Use resolved path
    }
    const byPath = this.db
      .prepare('SELECT alias, path, mode, created_at FROM linked_projects WHERE path = ?')
      .get(canonical);
    return this._mapLinkRow(byPath);
  }

  linkProject({ projectPath, alias = null, mode = 'ro' }) {
    if (!VALID_LINK_MODES.has(mode)) {
      throw new Error(`Invalid link mode "${mode}". Expected "ro" or "rw".`);
    }
    const rawPath = String(projectPath || '').trim();
    if (!rawPath) {
      throw new Error('Linked project path is required.');
    }
    const resolved = path.resolve(rawPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Linked project directory does not exist: ${resolved}`);
    }
    const canonical = fs.realpathSync(resolved);
    let selfCanonical = this.paths.projectRoot;
    try {
      selfCanonical = fs.realpathSync(this.paths.projectRoot);
    } catch {
      // Keep projectRoot
    }
    if (canonical === selfCanonical) {
      throw new Error('Cannot link a project to itself.');
    }

    const rawAlias = (alias || path.basename(canonical))
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .replace(/^-+|-+$/g, '');
    const baseAlias =
      rawAlias || `proj-${crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 6)}`;

    const ts = nowIso();
    const { link, ev } = this._transaction(() => {
      const existingByPath = this.db
        .prepare('SELECT alias FROM linked_projects WHERE path = ?')
        .get(canonical);
      if (existingByPath) {
        this.db
          .prepare('UPDATE linked_projects SET mode = ?, alias = ? WHERE path = ?')
          .run(mode, baseAlias, canonical);
      } else {
        this.db
          .prepare(
            `INSERT INTO linked_projects (alias, path, mode, created_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(alias) DO UPDATE SET path = excluded.path, mode = excluded.mode`
          )
          .run(baseAlias, canonical, mode, ts);
      }
      const saved = this.getLinkedProject(baseAlias);
      return { link: saved, ev: this._recordEvent('links.updated', this.listLinkedProjects()) };
    });
    this._notify(ev);
    return link;
  }

  unlinkProject(aliasOrPath) {
    const found = this.getLinkedProject(aliasOrPath);
    if (!found) throw new Error(`Linked project "${aliasOrPath}" not found.`);
    const ev = this._transaction(() => {
      this.db.prepare('DELETE FROM linked_projects WHERE alias = ?').run(found.alias);
      return this._recordEvent('links.updated', this.listLinkedProjects());
    });
    this._notify(ev);
    return { unlinked: found };
  }

  // ---- Attachments (Images, Audio, Files) ----

  _inferMimeAndKind(filename, explicitMime = '') {
    const ext = path.extname(String(filename || '')).toLowerCase();
    const extMap = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.bmp': 'image/bmp',
      '.svg': 'image/svg+xml',
      '.wav': 'audio/wav',
      '.mp3': 'audio/mpeg',
      '.m4a': 'audio/mp4',
      '.ogg': 'audio/ogg',
      '.pdf': 'application/pdf',
      '.json': 'application/json',
      '.md': 'text/markdown',
      '.txt': 'text/plain',
      '.csv': 'text/csv',
      '.html': 'text/html',
      '.css': 'text/css',
      '.js': 'text/javascript',
      '.mjs': 'text/javascript',
      '.ts': 'text/typescript',
      '.py': 'text/x-python',
    };
    const mimeType =
      (explicitMime && explicitMime !== 'application/octet-stream' ? explicitMime : '') ||
      extMap[ext] ||
      explicitMime ||
      'application/octet-stream';
    const kind = mimeType.startsWith('image/') && mimeType !== 'image/svg+xml'
      ? 'image'
      : mimeType.startsWith('audio/')
        ? 'audio'
        : 'file';
    return { mimeType, kind };
  }

  _mapAttachmentRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      mimeType: row.mime_type,
      kind: row.kind,
      size: Number(row.size || 0),
      path: row.path,
      url: `/api/attachments/${encodeURIComponent(row.id)}`,
      createdAt: row.created_at,
    };
  }

  saveAttachment({ name = 'attachment', mimeType = '', buffer }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error('Attachment content is empty.');
    }
    const maxBytes = 25 * 1024 * 1024;
    if (buffer.length > maxBytes) {
      const err = new Error('Attachment exceeds 25 MB limit.');
      err.statusCode = 413;
      throw err;
    }
    const safeBase = path
      .basename(String(name || 'file'))
      .replace(/[^\p{L}\p{N}._-]+/gu, '_')
      .replace(/^\.+/, '')
      .slice(0, 96) || 'file';
    const id = `att_${crypto.randomBytes(6).toString('hex')}`;
    const { mimeType: resolvedMime, kind } = this._inferMimeAndKind(safeBase, mimeType);
    fs.mkdirSync(this.paths.attachmentsDir, { recursive: true });
    const filePath = path.join(this.paths.attachmentsDir, `${id}-${safeBase}`);
    fs.writeFileSync(filePath, buffer);
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO attachments (id, name, mime_type, kind, size, path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, safeBase, resolvedMime, kind, buffer.length, filePath, ts);
    return this.getAttachment(id);
  }

  registerLocalAttachment(localPath) {
    const resolved = path.resolve(String(localPath || '').trim());
    if (!resolved || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`Attachment file not found: ${localPath}`);
    }
    const buf = fs.readFileSync(resolved);
    return this.saveAttachment({ name: path.basename(resolved), buffer: buf });
  }

  getAttachment(id) {
    if (!id || !/^[a-z0-9_-]{4,64}$/i.test(String(id))) return null;
    const row = this.db.prepare('SELECT * FROM attachments WHERE id = ?').get(String(id));
    return this._mapAttachmentRow(row);
  }

  resolveAttachments(rawList) {
    if (!Array.isArray(rawList) || rawList.length === 0) return [];
    const out = [];
    const seen = new Set();
    for (const item of rawList) {
      const id = typeof item === 'string' ? item : item && typeof item === 'object' ? item.id : null;
      const resolved = id ? this.getAttachment(id) : null;
      if (resolved && !seen.has(resolved.id)) {
        seen.add(resolved.id);
        out.push(resolved);
      }
    }
    return out;
  }

  // ---- Posts & Turn Lifecycle ----

  _mapPostRow(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      author: row.author,
      authorEngine: row.author_engine,
      mentions: safeJsonParse(row.mentions_json, []),
      attachments: safeJsonParse(row.attachments_json || '[]', []),
      visibility: row.visibility || 'public',
      visibilityTargets: safeJsonParse(row.visibility_targets_json || '[]', []),
      meta: safeJsonParse(row.meta_json || '{}', {}),
      taskId: row.task_id != null ? Number(row.task_id) : null,
      topic: row.topic || null,
      body: row.body,
      turnId: row.turn_id != null ? Number(row.turn_id) : null,
      kind: row.kind,
      createdAt: row.created_at,
    };
  }

  getPost(id) {
    const row = this.db.prepare('SELECT * FROM posts WHERE id = ?').get(Number(id));
    return this._mapPostRow(row);
  }

  getLatestPostForTurn(turnId) {
    if (turnId == null) return null;
    const row = this.db
      .prepare('SELECT * FROM posts WHERE turn_id = ? AND kind != ? ORDER BY id DESC LIMIT 1')
      .get(Number(turnId), 'system');
    return this._mapPostRow(row);
  }

  updatePostMeta(postId, metaPatch = {}) {
    const current = this.getPost(postId);
    if (!current) return null;
    const merged = { ...(current.meta || {}), ...(metaPatch || {}) };
    const { updated, ev } = this._transaction(() => {
      this.db
        .prepare('UPDATE posts SET meta_json = ? WHERE id = ?')
        .run(JSON.stringify(merged), Number(postId));
      const next = this.getPost(postId);
      return { updated: next, ev: this._recordEvent('post.updated', next) };
    });
    this._notify(ev);
    return updated;
  }

  _mapBlindRoundRow(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      promptPostId: Number(row.prompt_post_id),
      participants: safeJsonParse(row.participants_json || '[]', []),
      submitted: safeJsonParse(row.submitted_json || '[]', []),
      targetVisibility: row.target_visibility || 'public',
      targetVisibilityTargets: safeJsonParse(row.target_visibility_targets_json || '[]', []),
      status: row.status || 'open',
      createdAt: row.created_at,
      revealedAt: row.revealed_at || null,
    };
  }

  getBlindRound(roundId) {
    if (roundId == null) return null;
    const row = this.db.prepare('SELECT * FROM blind_rounds WHERE id = ?').get(Number(roundId));
    return this._mapBlindRoundRow(row);
  }

  listBlindRounds({ openOnly = false, limit = 50 } = {}) {
    const rows = openOnly
      ? this.db
          .prepare("SELECT * FROM blind_rounds WHERE status = 'open' ORDER BY id DESC LIMIT ?")
          .all(limit)
      : this.db.prepare('SELECT * FROM blind_rounds ORDER BY id DESC LIMIT ?').all(limit);
    return rows.map((r) => this._mapBlindRoundRow(r));
  }

  setTurnBlindRound(turnId, blindRoundId) {
    if (turnId == null) return;
    this.db
      .prepare('UPDATE turns SET blind_round_id = ? WHERE id = ?')
      .run(blindRoundId != null ? Number(blindRoundId) : null, Number(turnId));
  }

  getTurnBlindRound(turnId) {
    if (turnId == null) return null;
    const row = this.db.prepare('SELECT blind_round_id FROM turns WHERE id = ?').get(Number(turnId));
    if (!row || row.blind_round_id == null) return null;
    return this.getBlindRound(row.blind_round_id);
  }

  revealBlindRound(roundId) {
    const existing = this.getBlindRound(roundId);
    if (!existing) throw new Error(`Blind round #${roundId} not found.`);
    if (existing.status === 'revealed') return { round: existing, revealedPosts: [] };

    const ts = nowIso();
    const { round, revealedPosts, events } = this._transaction(() => {
      const emitted = [];
      this.db
        .prepare("UPDATE blind_rounds SET status = 'revealed', revealed_at = ? WHERE id = ?")
        .run(ts, existing.id);

      const nextRound = this.getBlindRound(existing.id);

      // Reveal every submission post belonging to this blind round
      const allPosts = this.db
        .prepare('SELECT * FROM posts WHERE id > ? ORDER BY id ASC')
        .all(existing.promptPostId);
      const revealed = [];
      for (const row of allPosts) {
        const meta = safeJsonParse(row.meta_json || '{}', {});
        if (meta?.blind?.roundId === existing.id && meta?.blind?.role === 'submission') {
          const nextMeta = {
            ...meta,
            blind: { ...meta.blind, status: 'revealed', revealedAt: ts },
          };
          this.db
            .prepare(
              'UPDATE posts SET visibility = ?, visibility_targets_json = ?, meta_json = ? WHERE id = ?'
            )
            .run(
              existing.targetVisibility,
              JSON.stringify(existing.targetVisibilityTargets),
              JSON.stringify(nextMeta),
              row.id
            );
          const updatedPost = this.getPost(row.id);
          revealed.push(updatedPost);
          emitted.push(this._recordEvent('post.updated', updatedPost));
        }
      }

      // Update prompt post's blind status badge
      const promptPost = this.getPost(existing.promptPostId);
      if (promptPost) {
        const nextPromptMeta = {
          ...(promptPost.meta || {}),
          blind: {
            ...(promptPost.meta?.blind || {}),
            roundId: existing.id,
            role: 'prompt',
            participants: nextRound.participants,
            submitted: nextRound.submitted,
            status: 'revealed',
            revealedAt: ts,
          },
        };
        this.db
          .prepare('UPDATE posts SET meta_json = ? WHERE id = ?')
          .run(JSON.stringify(nextPromptMeta), promptPost.id);
        emitted.push(this._recordEvent('post.updated', this.getPost(promptPost.id)));
      }

      emitted.push(this._recordEvent('blind.revealed', nextRound));
      return { round: nextRound, revealedPosts: revealed, events: emitted };
    });

    for (const ev of events) this._notify(ev);
    return { round, revealedPosts };
  }

  _recordBlindSubmissionTx(roundId, memberName, postId, emitted) {
    const row = this.db.prepare('SELECT * FROM blind_rounds WHERE id = ?').get(Number(roundId));
    if (!row || row.status !== 'open') return null;
    const round = this._mapBlindRoundRow(row);
    const clean = String(memberName || '').toLowerCase();
    if (!round.participants.includes(clean)) return round;
    const submitted = round.submitted.includes(clean)
      ? round.submitted
      : [...round.submitted, clean];
    this.db
      .prepare('UPDATE blind_rounds SET submitted_json = ? WHERE id = ?')
      .run(JSON.stringify(submitted), round.id);

    const promptPost = this.getPost(round.promptPostId);
    if (promptPost) {
      const nextMeta = {
        ...(promptPost.meta || {}),
        blind: {
          ...(promptPost.meta?.blind || {}),
          roundId: round.id,
          role: 'prompt',
          participants: round.participants,
          submitted,
          status: 'open',
        },
      };
      this.db
        .prepare('UPDATE posts SET meta_json = ? WHERE id = ?')
        .run(JSON.stringify(nextMeta), promptPost.id);
      emitted.push(this._recordEvent('post.updated', this.getPost(promptPost.id)));
    }
    return { ...round, submitted, allSubmitted: round.participants.every((p) => submitted.includes(p)) };
  }

  setTurnReplyScope(turnId, { visibility = 'public', visibilityTargets = [], taskId = null } = {}) {
    if (turnId == null) return;
    const norm = normalizeVisibility({ visibility, visibilityTargets });
    const cleanTaskId = taskId != null && Number.isInteger(Number(taskId)) ? Number(taskId) : null;
    this.db
      .prepare('UPDATE turns SET reply_visibility = ?, reply_visibility_targets_json = ?, reply_task_id = ? WHERE id = ?')
      .run(norm.visibility, JSON.stringify(norm.visibilityTargets), cleanTaskId, Number(turnId));
  }

  getTurnReplyScope(turnId) {
    if (turnId == null) return { visibility: 'public', visibilityTargets: [], taskId: null };
    const row = this.db
      .prepare('SELECT reply_visibility, reply_visibility_targets_json, reply_task_id FROM turns WHERE id = ?')
      .get(Number(turnId));
    if (!row) return { visibility: 'public', visibilityTargets: [], taskId: null };
    return {
      visibility: row.reply_visibility || 'public',
      visibilityTargets: safeJsonParse(row.reply_visibility_targets_json || '[]', []),
      taskId: row.reply_task_id != null ? Number(row.reply_task_id) : null,
    };
  }

  markTurnSettled(turnId) {
    if (turnId == null) return;
    this.db.prepare('UPDATE turns SET settled = 1 WHERE id = ?').run(Number(turnId));
  }

  markBranchDeliveriesMerged({ branchName = null, memberName = null, mergedAt = null, completedTaskId = null } = {}) {
    const cleanBranch = branchName ? String(branchName).trim() : null;
    const cleanMember = memberName ? String(memberName).trim().replace(/^@+/, '').toLowerCase() : null;
    if (!cleanBranch && !cleanMember) return [];
    const ts = mergedAt || nowIso();
    const rows = this.db
      .prepare(`SELECT id, meta_json FROM posts WHERE meta_json LIKE '%"delivery"%'`)
      .all();
    const updatedPosts = [];
    for (const row of rows) {
      const meta = safeJsonParse(row.meta_json || '{}', {});
      const d = meta?.delivery;
      if (!d || d.merged) continue;
      const branchMatch = cleanBranch && d.branch === cleanBranch;
      const memberMatch = cleanMember && !cleanBranch && String(d.memberName || '').toLowerCase() === cleanMember;
      if (!branchMatch && !memberMatch) continue;
      const nextDelivery = {
        ...d,
        merged: true,
        mergedAt: ts,
        taskCompleted:
          Boolean(d.taskCompleted) ||
          (completedTaskId != null && Number(d.taskId) === Number(completedTaskId)),
      };
      const updated = this.updatePostMeta(Number(row.id), { delivery: nextDelivery });
      if (updated) updatedPosts.push(updated);
    }
    return updatedPosts;
  }

  passTurn(turnId, memberName, reason = '') {
    const cleanName = String(memberName || '').trim().replace(/^@+/, '').toLowerCase();
    const cleanReason = String(reason || '').trim().slice(0, 300);
    const ts = nowIso();
    const { notice, events } = this._transaction(() => {
      const emitted = [];
      if (turnId != null) {
        this.db
          .prepare('UPDATE turns SET passed = 1, pass_reason = ? WHERE id = ?')
          .run(cleanReason || null, Number(turnId));
      }
      const body = cleanReason
        ? `@${cleanName} 本轮选择静默跳过（${cleanReason}）`
        : `@${cleanName} 本轮选择静默跳过发言`;
      const res = this.db
        .prepare(
          `INSERT INTO posts (author, author_engine, mentions_json, topic, body, turn_id, kind, created_at)
           VALUES ('system', 'system', '[]', 'pass', ?, ?, 'system', ?)`
        )
        .run(body, turnId ?? null, ts);
      const post = this.getPost(Number(res.lastInsertRowid));
      emitted.push(this._recordEvent('post.created', post));
      return { notice: post, events: emitted };
    });
    for (const ev of events) this._notify(ev);
    return { passed: true, member: cleanName, reason: cleanReason || null, notice };
  }

  listPosts({
    sinceId = 0,
    upToId = null,
    limit = 200,
    tail = false,
    excludeAuthor = null,
    viewer = null,
    visibilityFilter = null,
  } = {}) {
    const where = ['id > ?'];
    const params = [Number(sinceId) || 0];
    if (upToId != null) {
      where.push('id <= ?');
      params.push(Number(upToId));
    }
    if (excludeAuthor) {
      where.push('author != ?');
      params.push(excludeAuthor);
    }
    if (visibilityFilter === 'public') {
      where.push("visibility = 'public'");
    }
    const cleanViewer =
      viewer && viewer !== 'human' && viewer !== 'system'
        ? String(viewer).trim().replace(/^@+/, '').toLowerCase()
        : null;
    if (cleanViewer) {
      where.push(
        `(visibility = 'public' OR lower(author) = ? OR (visibility = 'only' AND EXISTS (SELECT 1 FROM json_each(visibility_targets_json) WHERE value = ?)) OR (visibility = 'except' AND NOT EXISTS (SELECT 1 FROM json_each(visibility_targets_json) WHERE value = ?)))`
      );
      params.push(cleanViewer, cleanViewer, cleanViewer);
    }
    const whereSql = where.join(' AND ');
    if (tail) {
      const rows = this.db
        .prepare(
          `SELECT * FROM (SELECT * FROM posts WHERE ${whereSql} ORDER BY id DESC LIMIT ?) ORDER BY id ASC`
        )
        .all(...params, limit);
      return rows.map((r) => this._mapPostRow(r));
    }
    const rows = this.db
      .prepare(`SELECT * FROM posts WHERE ${whereSql} ORDER BY id ASC LIMIT ?`)
      .all(...params, limit);
    return rows.map((r) => this._mapPostRow(r));
  }

  addPost({
    author,
    authorEngine = 'system',
    mentions = [],
    attachments = [],
    visibility = null,
    visibleTo = null,
    hiddenFrom = null,
    visibilityTargets = null,
    meta = null,
    taskId = null,
    blind = false,
    body = '',
    topic = null,
    turnId = null,
    kind = 'chat',
    isHuman = false,
  }) {
    const cleanAttachments = Array.isArray(attachments) ? attachments : [];
    const trimmed = String(body || '').trim();
    if (!trimmed && cleanAttachments.length === 0) throw new Error('Post body cannot be empty.');
    const finalBody = trimmed || (cleanAttachments.length === 1 ? `[${cleanAttachments[0].name}]` : `[${cleanAttachments.length} attachments]`);

    const cleanMentions = [
      ...new Set(
        (Array.isArray(mentions) ? mentions : [])
          .map((m) => String(m || '').trim().replace(/^@+/, '').toLowerCase())
          .filter(Boolean)
      ),
    ];

    const hasExplicitVisibility =
      (visibility != null && String(visibility).trim() !== '') ||
      (Array.isArray(visibleTo) ? visibleTo.length > 0 : Boolean(String(visibleTo || '').trim())) ||
      (Array.isArray(hiddenFrom) ? hiddenFrom.length > 0 : Boolean(String(hiddenFrom || '').trim())) ||
      (Array.isArray(visibilityTargets) ? visibilityTargets.length > 0 : Boolean(String(visibilityTargets || '').trim()));

    const ts = nowIso();
    let autoRevealRoundId = null;
    const { post, wokeMembers, queuedMembers, blindRound, events } = this._transaction(() => {
      const emitted = [];
      const activeRows = this.db
        .prepare("SELECT name, status FROM members WHERE status != 'killed'")
        .all();
      const knownNames = new Set(activeRows.map((r) => r.name));

      const activeBlindForTurn =
        !isHuman && turnId != null ? this.getTurnBlindRound(turnId) : null;
      const inOpenBlindTurn = Boolean(activeBlindForTurn && activeBlindForTurn.status === 'open');
      const inheritedTurnScope = !isHuman && turnId != null ? this.getTurnReplyScope(turnId) : null;
      let resolvedTaskId =
        taskId != null && Number.isInteger(Number(taskId))
          ? Number(taskId)
          : !hasExplicitVisibility && inheritedTurnScope?.taskId != null
            ? inheritedTurnScope.taskId
            : null;
      const linkedQuest = resolvedTaskId != null ? this.getTask(resolvedTaskId) : null;
      if (resolvedTaskId != null && !linkedQuest) {
        resolvedTaskId = null;
      }

      let scope;
      if (inOpenBlindTurn) {
        // Blind submission MUST remain private to this author (+ human) until round reveals
        scope = { visibility: 'only', visibilityTargets: [String(author).toLowerCase()] };
      } else if (!hasExplicitVisibility && linkedQuest && kind !== 'system') {
        // Quest Room posts automatically scope to that Quest's AI participants (Assignees + Reviewers + AI Issuer)
        const questParticipants = [
          ...new Set(
            [
              ...(linkedQuest.assignees || []),
              ...(linkedQuest.reviewers || []),
              linkedQuest.createdBy,
            ]
              .map((n) => String(n || '').trim().toLowerCase())
              .filter((n) => n && n !== 'human' && n !== 'system' && knownNames.has(n))
          ),
        ];
        if (questParticipants.length > 0) {
          scope = normalizeVisibility({
            visibility: 'only',
            visibilityTargets: questParticipants,
            author,
          });
        } else {
          scope = { visibility: 'public', visibilityTargets: [] };
        }
      } else if (!hasExplicitVisibility && inheritedTurnScope) {
        // Re-normalize cleanly (without failing if an old target was killed mid-turn)
        scope = normalizeVisibility({
          visibility: inheritedTurnScope.visibility,
          visibilityTargets: inheritedTurnScope.visibilityTargets,
          author,
        });
      } else {
        scope = normalizeVisibility({
          visibility,
          visibleTo,
          hiddenFrom,
          visibilityTargets,
          knownNames: kind === 'system' ? null : knownNames,
          author,
        });
      }

      const scopeDraft = { author, visibility: scope.visibility, visibilityTargets: scope.visibilityTargets };
      const effectiveMentions = inOpenBlindTurn
        ? []
        : cleanMentions.filter((m) => m === 'all' || canMemberSeePost(m, scopeDraft));

      // Validate human Blind Round BEFORE inserting post so invalid blind requests fail cleanly
      let blindParticipants = null;
      if (blind && isHuman) {
        const readyVisible = activeRows.filter(
          (r) => r.status !== 'paused' && canMemberSeePost(r.name, scopeDraft)
        );
        const explicitSet = new Set();
        for (const m of effectiveMentions) {
          if (m === 'all') {
            for (const r of readyVisible) explicitSet.add(r.name);
          } else if (readyVisible.some((r) => r.name === m)) {
            explicitSet.add(m);
          }
        }
        blindParticipants =
          explicitSet.size > 0
            ? [...explicitSet]
            : scope.visibility === 'only'
              ? readyVisible.filter((r) => scope.visibilityTargets.includes(r.name)).map((r) => r.name)
              : readyVisible.map((r) => r.name);
        if (blindParticipants.length < 2) {
          throw new Error('Blind independent round requires at least 2 active (non-paused) members in scope.');
        }
      }

      const postMeta = { ...(meta && typeof meta === 'object' ? meta : {}) };
      if (inOpenBlindTurn) {
        postMeta.blind = {
          roundId: activeBlindForTurn.id,
          role: 'submission',
          status: 'open',
        };
      }

      const res = this.db
        .prepare(
          `INSERT INTO posts (author, author_engine, mentions_json, attachments_json, visibility, visibility_targets_json, meta_json, task_id, topic, body, turn_id, kind, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          author,
          authorEngine,
          JSON.stringify(effectiveMentions),
          JSON.stringify(cleanAttachments),
          scope.visibility,
          JSON.stringify(scope.visibilityTargets),
          JSON.stringify(postMeta),
          resolvedTaskId,
          topic,
          finalBody,
          turnId,
          kind,
          ts
        );

      const postId = Number(res.lastInsertRowid);
      if (turnId != null) {
        this.db.prepare('UPDATE turns SET explicit_posts = explicit_posts + 1 WHERE id = ?').run(turnId);
      }

      if (isHuman) {
        this.setMeta('auto_dispatches_used', '0');
        // New human message supersedes a previous floor queue in the same channel (or targeting its current speaker)
        const prevFq = this.getFloorQueue();
        const isSingleDm =
          resolvedTaskId == null && scope.visibility === 'only' && scope.visibilityTargets.length === 1;
        const supersedesFloor =
          !prevFq ||
          (!isSingleDm && (prevFq.taskId ?? null) === (resolvedTaskId ?? null)) ||
          (isSingleDm && prevFq.current === scope.visibilityTargets[0]);
        if (supersedesFloor) {
          this.setMeta('floor_queue_json', '');
        }
        if (this.getMeta('paused') === '1' && this.getMeta('pause_reason') === 'budget') {
          this.setMeta('paused', '0');
          this.setMeta('pause_reason', '');
        }
      }

      let createdBlind = null;
      if (blindParticipants) {
        const brRes = this.db
          .prepare(
            `INSERT INTO blind_rounds (prompt_post_id, participants_json, submitted_json, target_visibility, target_visibility_targets_json, status, created_at)
             VALUES (?, ?, '[]', ?, ?, 'open', ?)`
          )
          .run(
            postId,
            JSON.stringify(blindParticipants),
            scope.visibility,
            JSON.stringify(scope.visibilityTargets),
            ts
          );
        const roundId = Number(brRes.lastInsertRowid);
        createdBlind = this.getBlindRound(roundId);
        const updatedPromptMeta = {
          ...postMeta,
          blind: {
            roundId,
            role: 'prompt',
            participants: blindParticipants,
            submitted: [],
            status: 'open',
          },
        };
        this.db
          .prepare('UPDATE posts SET meta_json = ? WHERE id = ?')
          .run(JSON.stringify(updatedPromptMeta), postId);
        emitted.push(this._recordEvent('blind.created', createdBlind));
      }

      const createdPost = this.getPost(postId);
      const targetNames = new Set();
      if (blindParticipants) {
        for (const pName of blindParticipants) targetNames.add(pName);
      } else if (!inOpenBlindTurn) {
        for (const m of effectiveMentions) {
          if (m === 'all') {
            for (const row of activeRows) {
              if (row.name !== author && row.status !== 'paused' && canMemberSeePost(row.name, createdPost)) {
                targetNames.add(row.name);
              }
            }
          } else {
            const hit = activeRows.find((r) => r.name === m);
            if (hit && hit.name !== author && hit.status !== 'paused' && canMemberSeePost(hit.name, createdPost)) {
              targetNames.add(hit.name);
            }
          }
        }

        // Unmentioned human posts (ignoring invisible names merely referenced in prose):
        // - In `only` (DM / private group): auto-wake all non-paused target members in that scope.
        // - In `public` or `except`: auto-route to active Leader if visible and not paused;
        //   in Leaderless Peer Mode (or when Leader is hidden by `except`), auto-wake all non-paused visible members!
        if (isHuman && targetNames.size === 0 && effectiveMentions.length === 0) {
          if (scope.visibility === 'only') {
            for (const tName of scope.visibilityTargets) {
              const hit = activeRows.find((r) => r.name === tName && r.status !== 'paused');
              if (hit) targetNames.add(hit.name);
            }
          } else {
            const leaderId = this.getMeta('leader_member_id', '');
            const leaderHit = leaderId
              ? activeRows.find(
                  (r) => r.name === leaderId && r.status !== 'paused' && canMemberSeePost(r.name, createdPost)
                )
              : null;
            if (leaderHit) {
              targetNames.add(leaderHit.name);
            } else {
              for (const row of activeRows) {
                if (row.status !== 'paused' && canMemberSeePost(row.name, createdPost)) {
                  targetNames.add(row.name);
                }
              }
            }
          }
        }
      }

      // Ordered Floor Control (Turn-by-Turn Relay):
      // For non-blind human multi-member council posts, wake speakers ONE BY ONE in order
      // so later speakers read earlier speakers' points instead of racing/repeating blindly.
      // Only Blind Independent Rounds (`blindParticipants`) wake multiple members simultaneously.
      const activeFq = !isHuman ? this.getFloorQueue() : null;
      const queuedSet =
        activeFq && activeFq.current === author && Array.isArray(activeFq.remaining)
          ? new Set(activeFq.remaining)
          : null;
      const orderedTargets = [...targetNames].filter((n) => !queuedSet || !queuedSet.has(n));
      let immediateWake = orderedTargets;
      let queued = [];
      if (isHuman && !blindParticipants && kind === 'chat' && orderedTargets.length >= 2) {
        immediateWake = [orderedTargets[0]];
        queued = orderedTargets.slice(1);
        this.setMeta(
          'floor_queue_json',
          JSON.stringify({
            postId,
            current: orderedTargets[0],
            remaining: queued,
            taskId: resolvedTaskId,
            createdAt: ts,
          })
        );
      }

      if (isHuman) {
        emitted.push(this._recordEvent('swarm.updated', this.getSwarmState()));
      }

      const wakeStmt = this.db.prepare(
        `UPDATE members
         SET pending_wake = 1,
             wake_reason = ?,
             wake_from_human = CASE WHEN wake_from_human = 1 OR ? = 1 THEN 1 ELSE 0 END,
             updated_at = ?
         WHERE name = ?`
      );
      for (const name of immediateWake) {
        const wakeTag = blindParticipants
          ? `Blind independent round #${createdBlind.id} (post #${postId})`
          : queued.length > 0
            ? `Ordered council floor #1/${orderedTargets.length} (post #${postId})`
            : scope.visibility === 'only'
              ? `Private message from @${author} in post #${postId}`
              : `Mentioned by @${author} in post #${postId}`;
        wakeStmt.run(wakeTag, isHuman ? 1 : 0, ts, name);
        emitted.push(this._recordEvent('member.updated', this.getMember(name)));
      }

      emitted.push(this._recordEvent('post.created', createdPost));

      if (inOpenBlindTurn) {
        const subRes = this._recordBlindSubmissionTx(activeBlindForTurn.id, author, postId, emitted);
        if (subRes?.allSubmitted) autoRevealRoundId = activeBlindForTurn.id;
      }

      return {
        post: createdPost,
        wokeMembers: immediateWake,
        queuedMembers: queued,
        blindRound: createdBlind,
        events: emitted,
      };
    });

    for (const ev of events) this._notify(ev);
    if (autoRevealRoundId != null) {
      this.revealBlindRound(autoRevealRoundId);
    }
    return { post: this.getPost(post.id) || post, wokeMembers, queuedMembers, blindRound };
  }

  claimNextTurn({ excludeNames = null } = {}) {
    let result = null;
    const events = [];

    this._transaction(() => {
      if (this.getMeta('paused') === '1') return;

      const excluded = excludeNames ? [...excludeNames] : [];
      const excludeClause =
        excluded.length > 0 ? `AND name NOT IN (${excluded.map(() => '?').join(', ')})` : '';
      const candidate = this.db
        .prepare(
          `SELECT * FROM members
           WHERE status = 'waiting' AND pending_wake = 1 ${excludeClause}
           ORDER BY wake_from_human DESC, updated_at ASC
           LIMIT 1`
        )
        .get(...excluded);
      if (!candidate) return;

      const used = Number(this.getMeta('auto_dispatches_used', '0'));
      const maxAuto = Number(
        this.getMeta('max_auto_dispatches', String(DEFAULT_MAX_AUTO_DISPATCHES))
      );
      const fromHuman = Boolean(candidate.wake_from_human);

      if (!fromHuman && used >= maxAuto) {
        this.setMeta('paused', '1');
        this.setMeta('pause_reason', 'budget');
        const ts = nowIso();
        const noticeRes = this.db
          .prepare(
            `INSERT INTO posts (author, author_engine, mentions_json, topic, body, kind, created_at)
             VALUES ('system', 'system', '[]', 'guardrail', ?, 'system', ?)`
          )
          .run(
            `Auto-dispatch budget reached (${used}/${maxAuto} turns since last human message). Queued wakeups are preserved — review the board and post a message or click Resume to continue.`,
            ts
          );
        events.push(this._recordEvent('post.created', this.getPost(Number(noticeRes.lastInsertRowid))));
        events.push(this._recordEvent('swarm.updated', this.getSwarmState()));
        result = { budgetPaused: true };
        return;
      }

      const latestPostId = this.getLatestPostId();
      const ts = nowIso();
      if (!fromHuman) {
        this.setMeta('auto_dispatches_used', String(used + 1));
      }

      const turnRes = this.db
        .prepare(
          `INSERT INTO turns (member_name, claimed_up_to_post_id, from_human, started_at, status)
           VALUES (?, ?, ?, ?, 'running')`
        )
        .run(candidate.name, latestPostId, fromHuman ? 1 : 0, ts);
      const turnId = Number(turnRes.lastInsertRowid);
      const logPath = path.join(this.paths.logsDir, `${candidate.name}-turn-${turnId}.jsonl`);
      this.db.prepare('UPDATE turns SET log_path = ? WHERE id = ?').run(logPath, turnId);

      this.db
        .prepare(
          `UPDATE members
           SET status = 'active',
               pending_wake = 0,
               wake_from_human = 0,
               current_activity = 'Starting turn...',
               last_error = NULL,
               updated_at = ?
           WHERE name = ?`
        )
        .run(ts, candidate.name);

      const member = this.getMember(candidate.name, { includeToken: true });
      events.push(this._recordEvent('member.updated', this.getMember(candidate.name)));
      events.push(this._recordEvent('swarm.updated', this.getSwarmState()));
      result = {
        budgetPaused: false,
        turnId,
        claimedUpToPostId: latestPostId,
        logPath,
        member,
      };
    });

    for (const ev of events) this._notify(ev);
    return result;
  }

  completeTurn({
    turnId,
    memberName,
    claimedUpToPostId,
    sharedRevSeen,
    sessionId,
    clearSessionAfterRollover = false,
    consumedHandoff = false,
    ok,
    reply = '',
    fallbackMentions = [],
    inputTokens = 0,
    outputTokens = 0,
    error = null,
    aborted = false,
  }) {
    const ts = nowIso();
    let autoRevealRoundId = null;
    const { fallbackPost, events } = this._transaction(() => {
      const emitted = [];
      const turn = this.db.prepare('SELECT * FROM turns WHERE id = ?').get(turnId);
      const member = this.db.prepare('SELECT * FROM members WHERE name = ?').get(memberName);
      if (!turn || !member) return { fallbackPost: null, events: emitted };

      let autoPost = null;
      let nextSeenPostId = Number(member.last_seen_post_id || 0);

      const turnBlind = turn.blind_round_id != null ? this.getBlindRound(turn.blind_round_id) : null;
      const inOpenBlind = Boolean(turnBlind && turnBlind.status === 'open');
      const turnVis = inOpenBlind ? 'only' : turn.reply_visibility || 'public';
      const turnVisTargets = inOpenBlind
        ? [String(memberName).toLowerCase()]
        : safeJsonParse(turn.reply_visibility_targets_json || '[]', []);
      const turnTaskId = turn.reply_task_id != null ? Number(turn.reply_task_id) : null;
      const didPass = Number(turn.passed || 0) === 1;
      const didSettle = Number(turn.settled || 0) === 1;

      if (ok) {
        nextSeenPostId = Math.max(nextSeenPostId, Number(claimedUpToPostId || 0));
        if (!didPass && !didSettle && Number(turn.explicit_posts || 0) === 0 && reply && reply.trim()) {
          const autoScopeDraft = { author: memberName, visibility: turnVis, visibilityTargets: turnVisTargets };
          const cleanMentions = inOpenBlind
            ? []
            : [
                ...new Set(
                  fallbackMentions
                    .map((m) => String(m || '').replace(/^@+/, '').toLowerCase())
                    .filter((m) => m && m !== memberName && (m === 'all' || canMemberSeePost(m, autoScopeDraft)))
                ),
              ];
          const autoMeta = inOpenBlind
            ? { blind: { roundId: turnBlind.id, role: 'submission', status: 'open' } }
            : {};
          const postRes = this.db
            .prepare(
              `INSERT INTO posts (author, author_engine, mentions_json, visibility, visibility_targets_json, meta_json, task_id, body, turn_id, kind, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'auto_reply', ?)`
            )
            .run(
              memberName,
              member.engine,
              JSON.stringify(cleanMentions),
              turnVis,
              JSON.stringify(turnVisTargets),
              JSON.stringify(autoMeta),
              turnTaskId,
              reply.trim(),
              turnId,
              ts
            );
          const autoPostId = Number(postRes.lastInsertRowid);
          autoPost = this.getPost(autoPostId);

          if (!inOpenBlind) {
            const activeRows = this.db
              .prepare("SELECT name, status FROM members WHERE status != 'killed'")
              .all();
            const targets = new Set();
            for (const m of cleanMentions) {
              if (m === 'all') {
                for (const r of activeRows) {
                  if (r.name !== memberName && r.status !== 'paused' && canMemberSeePost(r.name, autoPost)) {
                    targets.add(r.name);
                  }
                }
              } else {
                const hit = activeRows.find((r) => r.name === m);
                if (hit && hit.name !== memberName && hit.status !== 'paused' && canMemberSeePost(hit.name, autoPost)) {
                  targets.add(hit.name);
                }
              }
            }
            const wakeStmt = this.db.prepare(
              'UPDATE members SET pending_wake = 1, wake_reason = ?, updated_at = ? WHERE name = ?'
            );
            for (const target of targets) {
              wakeStmt.run(`Mentioned by @${memberName} in post #${autoPostId}`, ts, target);
              emitted.push(this._recordEvent('member.updated', this.getMember(target)));
            }
          }
          emitted.push(this._recordEvent('post.created', autoPost));
          if (inOpenBlind) {
            const subRes = this._recordBlindSubmissionTx(turnBlind.id, memberName, autoPostId, emitted);
            if (subRes?.allSubmitted) autoRevealRoundId = turnBlind.id;
          }
        }
      }

      const finalTurnStatus = aborted ? 'aborted' : ok ? 'completed' : 'failed';
      this.db
        .prepare(
          `UPDATE turns
           SET ended_at = ?, status = ?, reply_excerpt = ?, input_tokens = ?, output_tokens = ?, error = ?
           WHERE id = ?`
        )
        .run(
          ts,
          finalTurnStatus,
          reply ? reply.slice(0, 500) : null,
          Number(inputTokens) || 0,
          Number(outputTokens) || 0,
          error ? String(error) : null,
          turnId
        );

      const isQuotaError = !ok && !aborted && /quota|rate.?limit|429|exhausted/i.test(String(error || ''));
      const nextMemberStatus =
        member.status === 'killed' || member.status === 'paused'
          ? member.status
          : isQuotaError
            ? 'paused'
            : 'waiting';

      this.db
        .prepare(
          `UPDATE members
           SET status = ?,
               session_id = CASE WHEN ? = 1 THEN NULL ELSE COALESCE(?, session_id) END,
               handoff_summary = CASE WHEN ? = 1 THEN NULL ELSE handoff_summary END,
               last_seen_post_id = ?,
               last_seen_shared_rev = CASE WHEN ? > last_seen_shared_rev THEN ? ELSE last_seen_shared_rev END,
               total_turns = total_turns + 1,
               total_input_tokens = total_input_tokens + ?,
               total_output_tokens = total_output_tokens + ?,
               current_activity = NULL,
               last_error = ?,
               updated_at = ?
           WHERE name = ?`
        )
        .run(
          nextMemberStatus,
          clearSessionAfterRollover ? 1 : 0,
          sessionId || null,
          consumedHandoff ? 1 : 0,
          nextSeenPostId,
          ok ? Number(sharedRevSeen || 0) : 0,
          ok ? Number(sharedRevSeen || 0) : 0,
          Number(inputTokens) || 0,
          Number(outputTokens) || 0,
          ok || aborted ? null : String(error || 'Turn failed'),
          ts,
          memberName
        );

      if (!ok && !aborted) {
        const prefix = isQuotaError
          ? `@${memberName} paused due to quota/rate limit (switch model & resume to keep conversation): `
          : `@${memberName} turn #${turnId} failed: `;
        const errPostRes = this.db
          .prepare(
            `INSERT INTO posts (author, author_engine, mentions_json, visibility, visibility_targets_json, topic, body, turn_id, kind, created_at)
             VALUES ('system', 'system', '[]', ?, ?, 'error', ?, ?, 'system', ?)`
          )
          .run(turnVis, JSON.stringify(turnVisTargets), `${prefix}${error || 'unknown error'}`, turnId, ts);
        emitted.push(this._recordEvent('post.created', this.getPost(Number(errPostRes.lastInsertRowid))));
      }

      // Advance Ordered Floor Queue to the next speaker once current speaker finishes (or passes)
      const fq = this.getFloorQueue();
      if (fq && fq.current === memberName) {
        if (aborted) {
          this.setMeta('floor_queue_json', '');
        } else {
          const rest = Array.isArray(fq.remaining) ? [...fq.remaining] : [];
          let nextSpeaker = null;
          while (rest.length > 0) {
            const cand = rest.shift();
            const row = this.db.prepare('SELECT name, status FROM members WHERE name = ?').get(cand);
            if (row && row.status !== 'killed' && row.status !== 'paused') {
              nextSpeaker = row.name;
              break;
            }
          }
          if (nextSpeaker) {
            const nextFq = { ...fq, current: nextSpeaker, remaining: rest };
            this.setMeta('floor_queue_json', JSON.stringify(nextFq));
            this.db
              .prepare(
                `UPDATE members
                 SET pending_wake = 1,
                     wake_reason = ?,
                     wake_from_human = 1,
                     updated_at = ?
                 WHERE name = ?`
              )
              .run(`Ordered council turn (after @${memberName})`, ts, nextSpeaker);
            emitted.push(this._recordEvent('member.updated', this.getMember(nextSpeaker)));
          } else {
            this.setMeta('floor_queue_json', '');
          }
        }
        emitted.push(this._recordEvent('swarm.updated', this.getSwarmState()));
      }

      emitted.push(this._recordEvent('member.updated', this.getMember(memberName)));
      emitted.push(
        this._recordEvent('turn.completed', {
          turnId,
          memberName,
          status: finalTurnStatus,
          inputTokens: Number(inputTokens) || 0,
          outputTokens: Number(outputTokens) || 0,
          error: error ? String(error) : null,
        })
      );

      return { fallbackPost: autoPost, events: emitted };
    });

    for (const ev of events) this._notify(ev);
    if (autoRevealRoundId != null) {
      this.revealBlindRound(autoRevealRoundId);
    }
    return { fallbackPost: fallbackPost ? this.getPost(fallbackPost.id) || fallbackPost : null };
  }

  listTurns({ memberName = null, limit = 50 } = {}) {
    const rows = memberName
      ? this.db
          .prepare('SELECT * FROM turns WHERE member_name = ? ORDER BY id DESC LIMIT ?')
          .all(memberName, limit)
      : this.db.prepare('SELECT * FROM turns ORDER BY id DESC LIMIT ?').all(limit);
    return rows.map((r) => ({
      id: Number(r.id),
      memberName: r.member_name,
      claimedUpToPostId: Number(r.claimed_up_to_post_id || 0),
      fromHuman: Boolean(r.from_human),
      startedAt: r.started_at,
      endedAt: r.ended_at || null,
      status: r.status,
      explicitPosts: Number(r.explicit_posts || 0),
      replyExcerpt: r.reply_excerpt || null,
      inputTokens: Number(r.input_tokens || 0),
      outputTokens: Number(r.output_tokens || 0),
      error: r.error || null,
      logPath: r.log_path || null,
    }));
  }

  // ---- Memory (SQLite source of truth + atomic Markdown mirror) ----

  _syncSharedMemoryFile() {
    const row = this.getSharedMemory();
    const tmp = `${this.paths.sharedMemoryPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, row.content, 'utf8');
    fs.renameSync(tmp, this.paths.sharedMemoryPath);
  }

  _syncPrivateMemoryFile(memberName) {
    const row = this.getPrivateMemory(memberName);
    const target = path.join(this.paths.privateMemoryDir, `${memberName}.md`);
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, row.content, 'utf8');
    fs.renameSync(tmp, target);
  }

  getSharedMemory() {
    const row = this.db.prepare('SELECT content, rev, updated_by, updated_at FROM shared_memory WHERE id = 1').get();
    return {
      content: row.content,
      rev: Number(row.rev),
      updatedBy: row.updated_by,
      updatedAt: row.updated_at,
      path: this.paths.sharedMemoryPath,
    };
  }

  writeSharedMemory({ mode = 'append', content, author = 'human', expectedRev = null }) {
    const text = String(content ?? '');
    const ts = nowIso();
    const { updated, ev } = this._transaction(() => {
      const cur = this.db
        .prepare('SELECT content, rev FROM shared_memory WHERE id = 1')
        .get();
      const curRev = Number(cur.rev);
      if (mode === 'replace' && expectedRev != null && Number(expectedRev) !== curRev) {
        const err = new Error(
          `Shared memory conflict: expected rev ${expectedRev}, current rev is ${curRev}. Re-read shared memory before replacing.`
        );
        err.code = 'REV_CONFLICT';
        err.currentRev = curRev;
        err.currentContent = cur.content;
        throw err;
      }

      let nextContent;
      if (mode === 'replace') {
        nextContent = text;
      } else {
        const entry = text.trim();
        if (!entry) throw new Error('Shared memory append content cannot be empty.');
        const stamp = `\n\n### [${author} · ${ts}]\n${entry}\n`;
        nextContent = cur.content.trimEnd() + stamp;
      }

      const nextRev = curRev + 1;
      this.db
        .prepare(
          'UPDATE shared_memory SET content = ?, rev = ?, updated_by = ?, updated_at = ? WHERE id = 1'
        )
        .run(nextContent, nextRev, author, ts);

      const snapshot = this.getSharedMemory();
      const event = this._recordEvent('memory.shared.updated', {
        rev: snapshot.rev,
        updatedBy: author,
        updatedAt: ts,
      });
      return { updated: snapshot, ev: event };
    });

    this._syncSharedMemoryFile();
    this._notify(ev);
    return updated;
  }

  getPrivateMemory(memberName) {
    const clean = String(memberName || '').replace(/^@+/, '').toLowerCase();
    const row = this.db
      .prepare('SELECT member_name, content, rev, updated_at FROM private_memory WHERE member_name = ?')
      .get(clean);
    if (!row) throw new Error(`Private memory not found for "@${clean}".`);
    return {
      memberName: row.member_name,
      content: row.content,
      rev: Number(row.rev),
      updatedAt: row.updated_at,
      path: path.join(this.paths.privateMemoryDir, `${clean}.md`),
    };
  }

  writePrivateMemory({ memberName, mode = 'append', content }) {
    const clean = String(memberName || '').replace(/^@+/, '').toLowerCase();
    const text = String(content ?? '');
    const ts = nowIso();
    const { updated, ev } = this._transaction(() => {
      const cur = this.db
        .prepare('SELECT content, rev FROM private_memory WHERE member_name = ?')
        .get(clean);
      if (!cur) throw new Error(`Private memory not found for "@${clean}".`);

      let nextContent;
      if (mode === 'replace') {
        nextContent = text;
      } else {
        const entry = text.trim();
        if (!entry) throw new Error('Private memory append content cannot be empty.');
        nextContent = cur.content.trimEnd() + `\n\n### [${ts}]\n${entry}\n`;
      }

      const nextRev = Number(cur.rev) + 1;
      this.db
        .prepare('UPDATE private_memory SET content = ?, rev = ?, updated_at = ? WHERE member_name = ?')
        .run(nextContent, nextRev, ts, clean);

      const snapshot = this.getPrivateMemory(clean);
      const event = this._recordEvent('memory.private.updated', {
        memberName: clean,
        rev: snapshot.rev,
        updatedAt: ts,
      });
      return { updated: snapshot, ev: event };
    });

    this._syncPrivateMemoryFile(clean);
    this._notify(ev);
    return updated;
  }
}
