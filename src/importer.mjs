import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { DEFAULT_EFFORTS, DEFAULT_MODELS, pickRandomMemberName } from './constants.mjs';
import { findRunningProject } from './registry.mjs';
import { inspectGitRepo } from './worktree.mjs';

function canonicalIfExists(dirPath) {
  if (!dirPath) return null;
  try {
    const resolved = path.resolve(dirPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return null;
    return fs.realpathSync(resolved);
  } catch {
    return null;
  }
}

function isTempOrWorktreePath(p) {
  if (!p) return true;
  if (p.includes('/.swarm-it/worktrees/')) return true;
  if (p.startsWith('/var/folders/') || p.startsWith('/private/var/folders/') || p.startsWith('/tmp/') || p.startsWith('/private/tmp/')) {
    return true;
  }
  if (p.includes('/.gemini/antigravity/brain/') && p.includes('/scratch/live-')) {
    return true;
  }
  return false;
}

function readFirstLine(filePath, maxBytes = 512 * 1024) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const chunkSize = 16 * 1024;
    const chunks = [];
    let total = 0;
    while (total < maxBytes) {
      const buf = Buffer.alloc(Math.min(chunkSize, maxBytes - total));
      const bytes = fs.readSync(fd, buf, 0, buf.length, total);
      if (bytes <= 0) break;
      const slice = buf.subarray(0, bytes);
      const nlIdx = slice.indexOf(0x0a);
      if (nlIdx !== -1) {
        chunks.push(slice.subarray(0, nlIdx));
        break;
      }
      chunks.push(slice);
      total += bytes;
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore
      }
    }
  }
}

function collectRolloutFiles(sessionsDir, maxFiles = 120) {
  if (!fs.existsSync(sessionsDir)) return [];
  const found = [];
  const walk = (dir, depth = 0) => {
    if (depth > 4 || found.length >= maxFiles * 2) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile() && ent.name.endsWith('.jsonl')) found.push(full);
      if (found.length >= maxFiles * 2) return;
    }
  };
  walk(sessionsDir);
  return found.slice(0, maxFiles);
}

/**
 * Discover local Codex projects from ~/.codex/sessions + ~/.codex/config.toml.
 */
export function discoverCodexProjects({
  codexHome = process.env.SWARM_IT_CODEX_HOME || path.join(os.homedir(), '.codex'),
  includeTemp = false,
  limit = 40,
} = {}) {
  const byRoot = new Map();

  // 1. Recent rollout sessions (give real sessionId + cwd + timestamp)
  const sessionsDir = path.join(codexHome, 'sessions');
  for (const file of collectRolloutFiles(sessionsDir, 120)) {
    const line1 = readFirstLine(file);
    if (!line1) continue;
    let meta;
    try {
      meta = JSON.parse(line1);
    } catch {
      continue;
    }
    const payload = meta?.payload || {};
    const cwd = payload.cwd || (Array.isArray(payload.runtime_workspace_roots) ? payload.runtime_workspace_roots[0] : null);
    const canonical = canonicalIfExists(cwd);
    if (!canonical) continue;
    if (!includeTemp && isTempOrWorktreePath(canonical)) continue;

    const sessionId = payload.session_id || payload.id || null;
    const ts = payload.timestamp || meta.timestamp || '';
    const prev = byRoot.get(canonical);
    if (!prev || String(ts).localeCompare(String(prev.lastActiveAt || '')) > 0) {
      byRoot.set(canonical, {
        source: 'codex',
        name: path.basename(canonical),
        projectRoot: canonical,
        sessionId,
        title: `Codex session ${sessionId ? sessionId.slice(0, 8) : ''}`.trim(),
        lastActiveAt: ts || '',
      });
    }
  }

  // 2. Trusted projects in ~/.codex/config.toml ([projects."/abs/path"])
  const cfgPath = path.join(codexHome, 'config.toml');
  if (fs.existsSync(cfgPath)) {
    try {
      const raw = fs.readFileSync(cfgPath, 'utf8');
      const re = /^\[projects\."([^"]+)"\]/gm;
      let m;
      while ((m = re.exec(raw)) !== null) {
        const canonical = canonicalIfExists(m[1]);
        if (!canonical) continue;
        if (!includeTemp && isTempOrWorktreePath(canonical)) continue;
        if (!byRoot.has(canonical)) {
          byRoot.set(canonical, {
            source: 'codex',
            name: path.basename(canonical),
            projectRoot: canonical,
            sessionId: null,
            title: 'Codex project (config.toml)',
            lastActiveAt: '',
          });
        }
      }
    } catch {
      // Non-fatal
    }
  }

  return [...byRoot.values()]
    .map((p) => {
      const live = findRunningProject(p.projectRoot);
      return { ...p, alreadyRunning: Boolean(live), liveUrl: live?.url || null };
    })
    .sort((a, b) => String(b.lastActiveAt || '').localeCompare(String(a.lastActiveAt || '')))
    .slice(0, limit);
}

function parseWorkspaceUri(uri) {
  const str = String(uri || '').trim();
  if (!str) return null;
  try {
    if (str.startsWith('file://')) return fileURLToPath(str);
    return str;
  } catch {
    return null;
  }
}

/**
 * Discover local Antigravity (AGY) projects from ~/.gemini/antigravity/conversation_summaries.db + scratch/.
 */
export function discoverAgyProjects({
  agyHome = process.env.SWARM_IT_AGY_HOME || path.join(os.homedir(), '.gemini', 'antigravity'),
  includeTemp = false,
  limit = 40,
} = {}) {
  const byRoot = new Map();

  const dbPath = path.join(agyHome, 'conversation_summaries.db');
  if (fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare(
          `SELECT conversation_id, title, workspace_uris, last_modified_time, step_count
           FROM conversation_summaries
           WHERE workspace_uris != '' AND non_top_level = 0
           ORDER BY last_modified_time DESC
           LIMIT 250`
        )
        .all();
      for (const row of rows) {
        let uris = [];
        try {
          const parsed = JSON.parse(row.workspace_uris);
          if (Array.isArray(parsed)) uris = parsed;
        } catch {
          uris = String(row.workspace_uris || '').split(',');
        }
        for (const u of uris) {
          const fsPath = parseWorkspaceUri(u);
          const canonical = canonicalIfExists(fsPath);
          if (!canonical) continue;
          if (!includeTemp && isTempOrWorktreePath(canonical)) continue;
          if (!byRoot.has(canonical)) {
            byRoot.set(canonical, {
              source: 'agy',
              name: path.basename(canonical),
              projectRoot: canonical,
              sessionId: row.conversation_id || null,
              title: row.title || `AGY conversation ${(row.conversation_id || '').slice(0, 8)}`,
              lastActiveAt: row.last_modified_time || '',
            });
          }
        }
      }
    } catch {
      // Non-fatal if DB locked or schema differs
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore
      }
    }
  }

  // Also include ~/.gemini/antigravity/scratch/* workspaces
  const scratchDir = path.join(agyHome, 'scratch');
  if (fs.existsSync(scratchDir)) {
    try {
      for (const ent of fs.readdirSync(scratchDir, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const canonical = canonicalIfExists(path.join(scratchDir, ent.name));
        if (!canonical) continue;
        if (!byRoot.has(canonical)) {
          let mtime = '';
          try {
            mtime = fs.statSync(canonical).mtime.toISOString();
          } catch {
            // Ignore
          }
          byRoot.set(canonical, {
            source: 'agy',
            name: path.basename(canonical),
            projectRoot: canonical,
            sessionId: null,
            title: 'AGY workspace (scratch)',
            lastActiveAt: mtime,
          });
        }
      }
    } catch {
      // Non-fatal
    }
  }

  return [...byRoot.values()]
    .map((p) => {
      const live = findRunningProject(p.projectRoot);
      return { ...p, alreadyRunning: Boolean(live), liveUrl: live?.url || null };
    })
    .sort((a, b) => String(b.lastActiveAt || '').localeCompare(String(a.lastActiveAt || '')))
    .slice(0, limit);
}

export function discoverImportableProjects(options = {}) {
  const source = options.source || 'all';
  const codex = source === 'agy' ? [] : discoverCodexProjects(options);
  const agy = source === 'codex' ? [] : discoverAgyProjects(options);
  return {
    codex,
    agy,
    all: [...codex, ...agy].sort((a, b) =>
      String(b.lastActiveAt || '').localeCompare(String(a.lastActiveAt || ''))
    ),
  };
}

/**
 * Configure a freshly started Swarm Hub imported from Codex or AGY:
 * - Original AI engine becomes the default Leader (inheriting native sessionId when provided)
 * - Companion peer engine is added alongside it so mixed-engine collaboration works immediately
 */
export function configureImportedSwarm(hub, { source, sessionId = null, title = '', lang = 'zh' } = {}) {
  const src = String(source || '').toLowerCase();
  if (src !== 'codex' && src !== 'agy') {
    throw new Error(`Invalid import source "${source}". Expected "codex" or "agy".`);
  }

  const existingMembers = hub.store.listMembers({ includeKilled: false });
  const allExistingNames = hub.store.listMembers({ includeKilled: true }).map((m) => m.name);
  const gitInfo = inspectGitRepo(hub.projectRoot);
  const peerWs = gitInfo.isGitRepo && gitInfo.headCommit ? 'worktree' : 'inherit';

  const leaderName = pickRandomMemberName(allExistingNames, { lang });
  allExistingNames.push(leaderName);
  const peerName = pickRandomMemberName(allExistingNames, { lang });
  const peerEngine = src === 'codex' ? 'agy' : 'codex';

  let attachedSessionId = null;
  let electedLeader = leaderName;

  if (existingMembers.length === 0) {
    // Provision original AI as Leader (optionally inheriting its native sessionId!)
    const { member: leadMember } = hub.dispatcher.provisionAndAddMember({
      name: leaderName,
      lang,
      engine: src,
      model: DEFAULT_MODELS[src],
      effort: DEFAULT_EFFORTS[src],
      role: src === 'codex' ? 'Codex Original Leader' : 'AGY Original Leader',
      brief:
        src === 'codex'
          ? `Imported from an existing Codex project/session as default Swarm Leader. Continue project context seamlessly, coordinate tasks with @${peerName} (or spawn/modify specialists as needed), and maintain shared memory.`
          : `Imported from an existing Antigravity (AGY) project/session as default Swarm Leader. Continue project context seamlessly, coordinate tasks with @${peerName} (or spawn/modify specialists as needed), and maintain shared memory.`,
      workspaceMode: 'inherit',
      readonly: false,
      createdBy: 'human',
      wakeImmediately: false,
      postBrief: false,
    });
    if (sessionId) {
      hub.store.updateMember(leadMember.name, { sessionId });
      attachedSessionId = sessionId;
    }

    hub.dispatcher.provisionAndAddMember({
      name: peerName,
      lang,
      engine: peerEngine,
      model: DEFAULT_MODELS[peerEngine],
      effort: DEFAULT_EFFORTS[peerEngine],
      role: peerEngine === 'agy' ? 'Gemini Teammate' : 'Codex Teammate',
      brief: `Collaborate alongside imported Leader @${leaderName}. Claim tasks from the shared task board, inspect shared memory, and review/implement cleanly.`,
      workspaceMode: peerWs,
      readonly: false,
      createdBy: 'human',
      wakeImmediately: false,
      postBrief: false,
    });

    hub.dispatcher.setLeader(leaderName);
    electedLeader = leaderName;
  } else {
    // Existing Swarm DB on that project: elect matching engine's member, or provision the original AI if absent
    let match = existingMembers.find((m) => m.engine === src);
    if (!match) {
      const added = hub.dispatcher.provisionAndAddMember({
        name: leaderName,
        lang,
        engine: src,
        model: DEFAULT_MODELS[src],
        effort: DEFAULT_EFFORTS[src],
        role: src === 'codex' ? 'Codex Original Leader' : 'AGY Original Leader',
        brief: `Imported original ${src.toUpperCase()} AI as default Swarm Leader.`,
        workspaceMode: 'inherit',
        readonly: false,
        createdBy: 'human',
        wakeImmediately: false,
        postBrief: false,
      });
      match = added.member;
    }
    if (sessionId && (!match.sessionId || match.sessionId === sessionId)) {
      hub.store.updateMember(match.name, { sessionId });
      attachedSessionId = sessionId;
    }
    hub.dispatcher.setLeader(match.name);
    electedLeader = match.name;
  }

  const label = src === 'codex' ? 'Codex' : 'Antigravity (AGY)';
  const sessionNote = attachedSessionId ? ` (native session \`${attachedSessionId}\` attached)` : '';
  const titleNote = title ? ` — ${title}` : '';
  hub.store.writeSharedMemory({
    mode: 'append',
    author: 'system',
    content: `Imported from ${label}${titleNote}${sessionNote}. Original AI (@${electedLeader}) assigned as default Leader.`,
  });
}
