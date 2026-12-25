import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_EFFORTS,
  DEFAULT_MAX_AUTO_DISPATCHES,
  DEFAULT_MAX_MEMBERS,
  DEFAULT_MODELS,
  VALID_ENGINES,
  VALID_WORKSPACES,
  getStatePaths,
  normalizeMemberName,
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

    this.db = new DatabaseSync(this.paths.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');

    this._initSchema();
    this._initDefaults(options);
    this._syncSharedMemoryFile();
    this._listeners = new Set();
  }

  recoverInterruptedTurns() {
    const activeMembers = this.db
      .prepare("SELECT name FROM members WHERE status = 'active'")
      .all();
    if (activeMembers.length === 0) return 0;
    const ts = nowIso();
    this._transaction(() => {
      this.db
        .prepare(
          "UPDATE turns SET status = 'interrupted', ended_at = ?, error = 'Hub restarted while turn was active' WHERE status = 'running'"
        )
        .run(ts);
      this.db
        .prepare(
          "UPDATE members SET status = 'waiting', current_activity = NULL, last_error = 'Previous turn interrupted by Hub restart', updated_at = ? WHERE status = 'active'"
        )
        .run(ts);
    });
    return activeMembers.length;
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
        status TEXT NOT NULL DEFAULT 'waiting',
        session_id TEXT,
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
        topic TEXT,
        body TEXT NOT NULL,
        turn_id INTEGER,
        kind TEXT NOT NULL DEFAULT 'chat',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        member_name TEXT NOT NULL,
        claimed_up_to_post_id INTEGER NOT NULL DEFAULT 0,
        from_human INTEGER NOT NULL DEFAULT 0,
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

      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  _initDefaults(options) {
    const projectName = options.swarmName || path.basename(this.paths.projectRoot);
    const defaults = [
      ['project_root', this.paths.projectRoot],
      ['swarm_name', projectName],
      ['paused', '0'],
      ['pause_reason', ''],
      ['auto_dispatches_used', '0'],
      ['max_auto_dispatches', String(options.maxAutoDispatches ?? DEFAULT_MAX_AUTO_DISPATCHES)],
      ['max_members', String(options.maxMembers ?? DEFAULT_MAX_MEMBERS)],
      ['human_token', randomToken()],
    ];
    const insertMeta = this.db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
    for (const [k, v] of defaults) {
      insertMeta.run(k, v);
    }

    // Ensure shared memory row exists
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
    return {
      swarmName: this.getMeta('swarm_name'),
      projectRoot: this.paths.projectRoot,
      paused: this.getMeta('paused') === '1',
      pauseReason: this.getMeta('pause_reason') || '',
      autoDispatchesUsed: Number(this.getMeta('auto_dispatches_used', '0')),
      maxAutoDispatches: Number(
        this.getMeta('max_auto_dispatches', String(DEFAULT_MAX_AUTO_DISPATCHES))
      ),
      maxMembers: Number(this.getMeta('max_members', String(DEFAULT_MAX_MEMBERS))),
      latestPostId: this.getLatestPostId(),
      sharedMemoryRev: this.getSharedMemory().rev,
    };
  }

  updateSwarmSettings({ paused, pauseReason, maxAutoDispatches, maxMembers, resetBudget } = {}) {
    const ev = this._transaction(() => {
      if (typeof paused === 'boolean') {
        this.setMeta('paused', paused ? '1' : '0');
        if (!paused) this.setMeta('pause_reason', '');
      }
      if (typeof pauseReason === 'string') {
        this.setMeta('pause_reason', pauseReason);
      }
      if (Number.isInteger(maxAutoDispatches) && maxAutoDispatches >= 1) {
        this.setMeta('max_auto_dispatches', String(maxAutoDispatches));
      }
      if (Number.isInteger(maxMembers) && maxMembers >= 1) {
        this.setMeta('max_members', String(maxMembers));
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
      status: row.status,
      sessionId: row.session_id || null,
      lastSeenPostId: Number(row.last_seen_post_id || 0),
      lastSeenSharedRev: Number(row.last_seen_shared_rev || 0),
      pendingWake: Boolean(row.pending_wake),
      wakeReason: row.wake_reason || null,
      wakeFromHuman: Boolean(row.wake_from_human),
      createdBy: row.created_by,
      totalTurns: Number(row.total_turns || 0),
      totalInputTokens: Number(row.total_input_tokens || 0),
      totalOutputTokens: Number(row.total_output_tokens || 0),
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

  validateNewMember({ name, engine = 'agy', workspaceMode = 'inherit' }) {
    const cleanName = normalizeMemberName(name);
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
    createdBy = 'human',
    wakeImmediately = false,
    wakeFromHuman = false,
    postBrief = false,
  }) {
    const cleanName = this.validateNewMember({ name, engine, workspaceMode });

    const resolvedModel = model || DEFAULT_MODELS[engine] || DEFAULT_MODELS.agy;
    const resolvedEffort = effort || DEFAULT_EFFORTS[engine] || 'medium';
    const resolvedWorkspace = workspacePath || this.paths.projectRoot;
    const ts = nowIso();
    const token = randomToken();

    const { member, events, post } = this._transaction(() => {
      const emitted = [];
      this.db
        .prepare(
          `INSERT INTO members (
            name, engine, model, effort, role, brief, workspace_mode, workspace_path,
            branch_name, base_commit, readonly, status, token, pending_wake, wake_reason,
            wake_from_human, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          cleanName,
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
          token,
          wakeImmediately ? 1 : 0,
          wakeImmediately ? `Spawned by ${createdBy}` : null,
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
            `Added @${cleanName} (${engine}/${resolvedModel}, ${workspaceMode}${readonly ? ', readonly' : ''}): ${brief || role}`,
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
      model: 'model',
      effort: 'effort',
      role: 'role',
      brief: 'brief',
      status: 'status',
      sessionId: 'session_id',
      lastSeenPostId: 'last_seen_post_id',
      lastSeenSharedRev: 'last_seen_shared_rev',
      pendingWake: 'pending_wake',
      wakeReason: 'wake_reason',
      wakeFromHuman: 'wake_from_human',
      currentActivity: 'current_activity',
      lastError: 'last_error',
    };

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

    const { updated, ev } = this._transaction(() => {
      this.db.prepare(`UPDATE members SET ${fields.join(', ')} WHERE name = ?`).run(...values);
      const next = this.getMember(cleanName);
      const event = this._recordEvent('member.updated', next);
      return { updated: next, ev: event };
    });
    this._notify(ev);
    return updated;
  }

  _mapPostRow(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      author: row.author,
      authorEngine: row.author_engine,
      mentions: safeJsonParse(row.mentions_json, []),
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

  listPosts({ sinceId = 0, upToId = null, limit = 200, tail = false, excludeAuthor = null } = {}) {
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

  /**
   * Atomically append a post, update turn explicit_posts counter, reset budget on human post,
   * and enqueue wakeups for mentioned members.
   */
  addPost({
    author,
    authorEngine = 'system',
    mentions = [],
    body,
    topic = null,
    turnId = null,
    kind = 'chat',
    isHuman = false,
  }) {
    const trimmed = String(body || '').trim();
    if (!trimmed) throw new Error('Post body cannot be empty.');

    const cleanMentions = [
      ...new Set(
        (Array.isArray(mentions) ? mentions : [])
          .map((m) => String(m || '').trim().replace(/^@+/, '').toLowerCase())
          .filter(Boolean)
      ),
    ];

    const ts = nowIso();
    const { post, wokeMembers, events } = this._transaction(() => {
      const emitted = [];
      const res = this.db
        .prepare(
          `INSERT INTO posts (author, author_engine, mentions_json, topic, body, turn_id, kind, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(author, authorEngine, JSON.stringify(cleanMentions), topic, trimmed, turnId, kind, ts);

      const postId = Number(res.lastInsertRowid);
      if (turnId != null) {
        this.db.prepare('UPDATE turns SET explicit_posts = explicit_posts + 1 WHERE id = ?').run(turnId);
      }

      if (isHuman) {
        this.setMeta('auto_dispatches_used', '0');
        if (this.getMeta('paused') === '1' && this.getMeta('pause_reason') === 'budget') {
          this.setMeta('paused', '0');
          this.setMeta('pause_reason', '');
        }
        emitted.push(this._recordEvent('swarm.updated', this.getSwarmState()));
      }

      // Resolve target members to wake
      const activeRows = this.db
        .prepare("SELECT name, status FROM members WHERE status != 'killed'")
        .all();
      const targetNames = new Set();
      for (const m of cleanMentions) {
        if (m === 'all') {
          for (const row of activeRows) {
            if (row.name !== author && row.status !== 'paused') {
              targetNames.add(row.name);
            }
          }
        } else {
          const hit = activeRows.find((r) => r.name === m);
          if (hit && hit.name !== author && hit.status !== 'paused') {
            targetNames.add(hit.name);
          }
        }
      }

      const wakeStmt = this.db.prepare(
        `UPDATE members
         SET pending_wake = 1,
             wake_reason = ?,
             wake_from_human = CASE WHEN wake_from_human = 1 OR ? = 1 THEN 1 ELSE 0 END,
             updated_at = ?
         WHERE name = ?`
      );
      for (const name of targetNames) {
        wakeStmt.run(`Mentioned by @${author} in post #${postId}`, isHuman ? 1 : 0, ts, name);
        emitted.push(this._recordEvent('member.updated', this.getMember(name)));
      }

      const createdPost = this.getPost(postId);
      emitted.push(this._recordEvent('post.created', createdPost));
      return { post: createdPost, wokeMembers: [...targetNames], events: emitted };
    });

    for (const ev of events) this._notify(ev);
    return { post, wokeMembers };
  }

  /**
   * Claim the next runnable waiting member with pending_wake=1 inside a transaction.
   * Respects pause state and swarm-wide auto-dispatch budget.
   */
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
    ok,
    reply = '',
    fallbackMentions = [],
    inputTokens = 0,
    outputTokens = 0,
    error = null,
    aborted = false,
  }) {
    const ts = nowIso();
    const { fallbackPost, events } = this._transaction(() => {
      const emitted = [];
      const turn = this.db.prepare('SELECT * FROM turns WHERE id = ?').get(turnId);
      const member = this.db.prepare('SELECT * FROM members WHERE name = ?').get(memberName);
      if (!turn || !member) return { fallbackPost: null, events: emitted };

      let autoPost = null;
      let nextSeenPostId = Number(member.last_seen_post_id || 0);

      if (ok) {
        // Advance only to claimedUpToPostId so intervening posts arriving mid-turn are never skipped.
        nextSeenPostId = Math.max(nextSeenPostId, Number(claimedUpToPostId || 0));
        if (Number(turn.explicit_posts || 0) === 0 && reply && reply.trim()) {
          const cleanMentions = [
            ...new Set(
              fallbackMentions
                .map((m) => String(m || '').replace(/^@+/, '').toLowerCase())
                .filter((m) => m && m !== memberName)
            ),
          ];
          const postRes = this.db
            .prepare(
              `INSERT INTO posts (author, author_engine, mentions_json, body, turn_id, kind, created_at)
               VALUES (?, ?, ?, ?, ?, 'auto_reply', ?)`
            )
            .run(memberName, member.engine, JSON.stringify(cleanMentions), reply.trim(), turnId, ts);
          const autoPostId = Number(postRes.lastInsertRowid);
          autoPost = this.getPost(autoPostId);

          // Wake mentioned peers from fallback auto-reply
          const activeRows = this.db
            .prepare("SELECT name, status FROM members WHERE status != 'killed'")
            .all();
          const targets = new Set();
          for (const m of cleanMentions) {
            if (m === 'all') {
              for (const r of activeRows) {
                if (r.name !== memberName && r.status !== 'paused') targets.add(r.name);
              }
            } else {
              const hit = activeRows.find((r) => r.name === m);
              if (hit && hit.name !== memberName && hit.status !== 'paused') targets.add(hit.name);
            }
          }
          const wakeStmt = this.db.prepare(
            'UPDATE members SET pending_wake = 1, wake_reason = ?, updated_at = ? WHERE name = ?'
          );
          for (const target of targets) {
            wakeStmt.run(`Mentioned by @${memberName} in post #${autoPostId}`, ts, target);
            emitted.push(this._recordEvent('member.updated', this.getMember(target)));
          }
          emitted.push(this._recordEvent('post.created', autoPost));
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

      // Preserve 'killed' or 'paused' if human changed status mid-turn
      const nextMemberStatus =
        member.status === 'killed' || member.status === 'paused' ? member.status : 'waiting';

      this.db
        .prepare(
          `UPDATE members
           SET status = ?,
               session_id = COALESCE(?, session_id),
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
          sessionId || null,
          nextSeenPostId,
          ok ? Number(sharedRevSeen || 0) : 0,
          ok ? Number(sharedRevSeen || 0) : 0,
          Number(inputTokens) || 0,
          Number(outputTokens) || 0,
          ok ? null : String(error || 'Turn failed'),
          ts,
          memberName
        );

      if (!ok && !aborted) {
        const errPostRes = this.db
          .prepare(
            `INSERT INTO posts (author, author_engine, mentions_json, topic, body, turn_id, kind, created_at)
             VALUES ('system', 'system', '[]', 'error', ?, ?, 'system', ?)`
          )
          .run(`@${memberName} turn #${turnId} failed: ${error || 'unknown error'}`, turnId, ts);
        emitted.push(this._recordEvent('post.created', this.getPost(Number(errPostRes.lastInsertRowid))));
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
    return { fallbackPost };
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
    const tmp = `${this.paths.sharedMemoryPath}.tmp`;
    fs.writeFileSync(tmp, row.content, 'utf8');
    fs.renameSync(tmp, this.paths.sharedMemoryPath);
  }

  _syncPrivateMemoryFile(memberName) {
    const row = this.getPrivateMemory(memberName);
    const target = path.join(this.paths.privateMemoryDir, `${memberName}.md`);
    const tmp = `${target}.tmp`;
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
