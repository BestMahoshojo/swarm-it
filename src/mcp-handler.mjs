import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getStatePaths, parseMentionsFromText } from './constants.mjs';
import { findRunningProject, listRecentProjects, listRunningProjects } from './registry.mjs';
import { SwarmStore } from './store.mjs';

export const SWARM_MCP_TOOLS = [
  {
    name: 'board_read',
    description: 'Read posts from this project’s shared Swarm message board.',
    inputSchema: {
      type: 'object',
      properties: {
        since_id: { type: 'integer', description: 'Return posts with id > since_id (default 0).' },
        limit: { type: 'integer', description: 'Max posts to return (default 50).' },
      },
    },
  },
  {
    name: 'board_post',
    description:
      'Post a message to the Swarm board with full audience and wakeup control. Visibility options: "public" (all), "human_only" (private to human only), "only" + visible_to (single target or subset), "except" + hidden_from (hide from specific members). Pass `to: []` explicitly when no teammate needs to wake up next.',
    inputSchema: {
      type: 'object',
      required: ['body'],
      properties: {
        to: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Exact teammate names to wake (e.g. ["天狼星"], ["all"], or [] to wake nobody even if names appear in text). Omit to infer from @mentions in body.',
        },
        body: { type: 'string', description: 'Concise message body (Markdown supported).' },
        topic: { type: 'string', description: 'Optional short topic tag.' },
        visibility: {
          type: 'string',
          enum: ['public', 'only', 'except', 'human_only'],
          description:
            'Audience visibility: "public" (everyone), "human_only" (only the human sees this), "only" (only visible_to + human), "except" (everyone except hidden_from). Omit to inherit active private turn scope.',
        },
        visible_to: {
          type: 'array',
          items: { type: 'string' },
          description: 'Member names allowed to read this post (implies visibility="only"; pass ["human"] for human-only).',
        },
        hidden_from: {
          type: 'array',
          items: { type: 'string' },
          description: 'Member names hidden from reading this post (implies visibility="except").',
        },
        task_id: {
          type: 'integer',
          description:
            'Optional Quest ID to post inside that Quest’s focused discussion room (auto-scopes visibility to that Quest’s participants and keeps the main Council Hall clean).',
        },
      },
    },
  },
  {
    name: 'board_pass',
    description:
      'Silently pass your current turn without posting a chat bubble to the Council Hall (e.g. when a question is outside your domain or already covered by earlier speakers). Logs a quiet notice in the Notifications drawer and immediately hands the floor to the next speaker.',
    inputSchema: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          description: 'Optional brief reason for passing (e.g. "UI-only change, backend unaffected" or "agree with @member above").',
        },
      },
    },
  },
  {
    name: 'memory_read',
    description:
      'Read this project’s Shared Project Memory (agreed decisions, contracts, verified facts). For personal/private memory, use your own official native memory directly.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['shared'],
          description: 'Always "shared" (optional).',
        },
      },
    },
  },
  {
    name: 'memory_write',
    description:
      'Write to this project’s Shared Project Memory (append or optimistic-rev replace).',
    inputSchema: {
      type: 'object',
      required: ['content'],
      properties: {
        mode: { type: 'string', enum: ['append', 'replace'], default: 'append' },
        content: { type: 'string' },
        expected_rev: {
          type: 'integer',
          description: 'Optional revision guard when replacing shared memory.',
        },
      },
    },
  },
  {
    name: 'member_list',
    description:
      'List active Swarm team members, engines (agy/codex), leader designation, workspaces, and statuses.',
    inputSchema: {
      type: 'object',
      properties: {
        include_killed: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'member_add',
    description:
      'Dynamically spawn and invite a new Gemini (agy) or GPT (codex) specialist into this project Swarm.',
    inputSchema: {
      type: 'object',
      required: ['engine', 'brief'],
      properties: {
        name: { type: 'string', description: 'Optional teammate name (English/CJK). Leave empty to auto-assign a realistic name.' },
        engine: { type: 'string', enum: ['agy', 'codex'] },
        model: { type: 'string', description: 'Optional model override.' },
        effort: { type: 'string', description: 'Optional reasoning effort.' },
        role: { type: 'string', description: 'Short job title.' },
        brief: { type: 'string', description: 'Clear ownership and definition of done.' },
        workspace: { type: 'string', enum: ['inherit', 'worktree'], default: 'inherit' },
        readonly: { type: 'boolean', default: false },
        wake: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'member_fork',
    description:
      'Fork an existing teammate (native AGY session/fork or Codex thread/fork, or a clean fresh_session handoff when context is nearly exhausted).',
    inputSchema: {
      type: 'object',
      required: ['source_member'],
      properties: {
        source_member: { type: 'string', description: 'Existing teammate name to fork from.' },
        name: { type: 'string', description: 'Optional new teammate name; leave empty to auto-assign a realistic name.' },
        role: { type: 'string', description: 'Optional new role title.' },
        brief: { type: 'string', description: 'Optional assignment brief for the forked member.' },
        workspace: { type: 'string', enum: ['inherit', 'worktree'], default: 'inherit' },
        model: { type: 'string', description: 'Optional model override.' },
        effort: { type: 'string', description: 'Optional effort override.' },
        fresh_session: {
          type: 'boolean',
          default: false,
          description: 'Set true to start with a brand-new clean context window instead of cloning a nearly full session.',
        },
        replace: {
          type: 'boolean',
          default: false,
          description: 'Set true to roll over the source member in-place (archive old session and keep same name/role/worktree) instead of adding a new member.',
        },
        wake: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'member_rollover',
    description:
      'Archive a member session into history and replace it in-place with a fresh clean context window (preserving exact name, role, Leader status, and worktree/branch). Preferred over spawning a duplicate when context is degraded.',
    inputSchema: {
      type: 'object',
      properties: {
        member: {
          type: 'string',
          description: 'Target member name to roll over (defaults to yourself).',
        },
        summary: {
          type: 'string',
          description: 'Concise handoff summary of current progress, active files, and next step for the fresh session.',
        },
        wake: {
          type: 'boolean',
          default: false,
          description: 'Set true to immediately wake the fresh session to continue remaining work.',
        },
      },
    },
  },
  {
    name: 'member_update',
    description:
      'Modify an existing teammate (or yourself): rename @handle, switch role identity / brief, toggle read-only, or change engine/model/effort.',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'Current teammate handle to modify.' },
        new_name: { type: 'string', description: 'Optional new lowercase @handle.' },
        role: { type: 'string', description: 'Optional new role identity title.' },
        brief: { type: 'string', description: 'Optional new ownership brief / instructions.' },
        engine: { type: 'string', enum: ['agy', 'codex'], description: 'Optional engine switch (idle members only).' },
        model: { type: 'string', description: 'Optional model override.' },
        effort: { type: 'string', description: 'Optional reasoning effort.' },
        readonly: { type: 'boolean', description: 'Optional read-only flag.' },
      },
    },
  },
  {
    name: 'member_remove',
    description:
      'Retire/remove a teammate from the Swarm (dirty worktrees are always preserved safely on disk).',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', description: 'Teammate handle to retire/remove.' },
        remove_worktree: {
          type: 'boolean',
          default: false,
          description: 'Remove clean worktree if true (dirty worktrees are never force-deleted).',
        },
      },
    },
  },
  {
    name: 'leader_set',
    description:
      'Elect a teammate as Swarm Leader or pass empty/null to switch to Leaderless Peer Mode.',
    inputSchema: {
      type: 'object',
      properties: {
        member: {
          type: ['string', 'null'],
          description: 'Member handle to elect as Leader, or null / "" for Leaderless Peer Mode.',
        },
      },
    },
  },
  {
    name: 'task_list',
    description: 'List shared Quests/tasks with issuer, assignees, reviewers, sign-offs, and statuses.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending', 'in_progress', 'in_review', 'done', 'blocked'] },
      },
    },
  },
  {
    name: 'task_create',
    description:
      'Post a new Quest on the Swarm Quest Board with explicit Assignees (who executes) and Reviewers (who verifies and signs off before reporting consensus).',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        acceptance_criteria: {
          type: 'string',
          description: 'Concise definition of done / acceptance checklist.',
        },
        owner: { type: 'string', description: 'Optional single pre-assigned member name.' },
        assignees: {
          type: 'array',
          items: { type: 'string' },
          description: 'Member name(s) assigned to execute this Quest (woken automatically).',
        },
        reviewers: {
          type: 'array',
          items: { type: 'string' },
          description: 'Member name(s) and/or "human" designated to verify & sign off before completion.',
        },
        depends_on: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Optional list of dependency task IDs.',
        },
        wake: {
          type: 'boolean',
          default: true,
          description: 'Automatically wake assigned AI members (default true).',
        },
      },
    },
  },
  {
    name: 'task_claim',
    description:
      'Atomically claim an unclaimed pending Quest so no two peers duplicate the same work.',
    inputSchema: {
      type: 'object',
      required: ['task_id'],
      properties: {
        task_id: { type: 'integer' },
      },
    },
  },
  {
    name: 'task_submit',
    description:
      'Submit completed Quest deliverables for review. Runs the project verify command automatically if set, then wakes designated reviewers (or settles immediately if no reviewers).',
    inputSchema: {
      type: 'object',
      required: ['task_id', 'summary'],
      properties: {
        task_id: { type: 'integer' },
        summary: { type: 'string', description: 'Concise summary of deliverables, key files, and test evidence.' },
        skip_verify: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'task_review',
    description:
      'Sign off on a submitted Quest as a designated reviewer ("approve" or "reject"). Rejections automatically return the Quest to assignees; full consensus reports cleanly to the issuer/human.',
    inputSchema: {
      type: 'object',
      required: ['task_id', 'decision'],
      properties: {
        task_id: { type: 'integer' },
        decision: { type: 'string', enum: ['approve', 'reject'] },
        note: { type: 'string', description: 'Concise approval note or concrete actionable fix list on reject.' },
      },
    },
  },
  {
    name: 'task_update',
    description: 'Update the status, assignees, reviewers, or result summary of a shared Quest.',
    inputSchema: {
      type: 'object',
      required: ['task_id', 'status'],
      properties: {
        task_id: { type: 'integer' },
        status: { type: 'string', enum: ['pending', 'in_progress', 'in_review', 'done', 'blocked'] },
        assignees: { type: 'array', items: { type: 'string' } },
        reviewers: { type: 'array', items: { type: 'string' } },
        acceptance_criteria: { type: 'string' },
        result: { type: 'string', description: 'Concise outcome or blocker reason.' },
      },
    },
  },
  {
    name: 'project_list',
    description:
      'List all external projects explicitly authorized for cross-project access (ro or rw) and whether they have a live running Swarm Hub.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'project_read',
    description:
      'Read from an explicitly linked project (shared_memory, board, tasks, ls, or file). Requires the project to be linked via `swarmit link`.',
    inputSchema: {
      type: 'object',
      required: ['project', 'target'],
      properties: {
        project: { type: 'string', description: 'Linked project alias or path.' },
        target: {
          type: 'string',
          enum: ['shared_memory', 'board', 'tasks', 'file', 'ls'],
        },
        path: {
          type: 'string',
          description: 'Relative file or directory path inside the linked project (for target="file" or "ls").',
        },
        since_id: { type: 'integer', description: 'Optional post ID cursor when target="board".' },
        limit: { type: 'integer', description: 'Optional limit when target="board".' },
      },
    },
  },
  {
    name: 'project_write',
    description:
      'Write to an explicitly linked project (shared_memory, board, task, or file). Requires explicit `rw` permission granted by the human.',
    inputSchema: {
      type: 'object',
      required: ['project', 'target'],
      properties: {
        project: { type: 'string', description: 'Linked project alias or path.' },
        target: {
          type: 'string',
          enum: ['shared_memory', 'board', 'task', 'file'],
        },
        content: { type: 'string', description: 'Text content for shared_memory or file.' },
        mode: {
          type: 'string',
          enum: ['append', 'replace'],
          description: 'For shared_memory (default: append) or file (default: replace).',
        },
        body: { type: 'string', description: 'Message body when target="board".' },
        to: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional mentions when target="board".',
        },
        title: { type: 'string', description: 'Task title when target="task".' },
        description: { type: 'string', description: 'Task description when target="task".' },
        path: { type: 'string', description: 'Relative file path when target="file".' },
      },
    },
  },
];

function isWithinRoot(canonicalRoot, targetPath) {
  const rel = path.relative(canonicalRoot, targetPath);
  return !(rel.startsWith('..') || path.isAbsolute(rel));
}

function resolveSafeSubpath(rootDir, relPath = '.') {
  const canonicalRoot = fs.realpathSync(rootDir);
  const candidate = path.resolve(canonicalRoot, String(relPath || '.'));
  if (!isWithinRoot(canonicalRoot, candidate)) {
    throw new Error(`Path "${relPath}" escapes the linked project root.`);
  }
  // Walk up using lstatSync (detects dangling symlinks too, unlike existsSync).
  let probe = candidate;
  const tailSegments = [];
  while (true) {
    let st = null;
    try {
      st = fs.lstatSync(probe);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    if (st) {
      if (st.isSymbolicLink()) {
        // Resolve existing symlink via realpathSync, or check dangling symlink target explicitly.
        try {
          const realTarget = fs.realpathSync(probe);
          if (!isWithinRoot(canonicalRoot, realTarget)) {
            throw new Error(`Resolved symlink for "${relPath}" escapes the linked project root.`);
          }
          return tailSegments.length ? path.join(realTarget, ...tailSegments) : realTarget;
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err;
          // Dangling symlink: resolve its link target recursively within canonicalRoot.
          const linkDest = fs.readlinkSync(probe);
          const absLinkTarget = path.resolve(path.dirname(probe), linkDest);
          const relFromRoot = path.relative(canonicalRoot, absLinkTarget);
          const safeDest = resolveSafeSubpath(canonicalRoot, relFromRoot);
          return tailSegments.length ? path.join(safeDest, ...tailSegments) : safeDest;
        }
      }
      const realAncestor = fs.realpathSync(probe);
      if (!isWithinRoot(canonicalRoot, realAncestor)) {
        throw new Error(`Resolved symlink for "${relPath}" escapes the linked project root.`);
      }
      return tailSegments.length ? path.join(realAncestor, ...tailSegments) : realAncestor;
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    tailSegments.unshift(path.basename(probe));
    probe = parent;
  }
  return candidate;
}

async function fetchLiveHubJson(hubUrl, method, pathname, body = undefined) {
  const res = await fetch(`${hubUrl}${pathname}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Remote Hub HTTP ${res.status}`);
  return data;
}

function listEffectiveProjectsForMcp(store) {
  const explicit = store.listLinkedProjects();
  const policy = store.getSwarmState().crossProjectAccess || 'off';
  if (policy === 'off') return explicit;

  const selfRoot = path.resolve(store.paths.projectRoot);
  const byPath = new Map();
  for (const l of explicit) {
    byPath.set(path.resolve(l.path), { ...l, auto: false });
  }
  const usedAliases = new Set([...byPath.values()].map((x) => x.alias.toLowerCase()));
  for (const item of [...listRunningProjects(), ...listRecentProjects()]) {
    const p = item?.projectRoot ? path.resolve(String(item.projectRoot)) : null;
    if (!p || p === selfRoot) continue;
    if (byPath.has(p)) {
      const cur = byPath.get(p);
      if (policy === 'rw' && cur.mode !== 'rw') byPath.set(p, { ...cur, mode: 'rw' });
      continue;
    }
    let alias =
      String(item.name || path.basename(p) || 'project')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'project';
    if (usedAliases.has(alias)) {
      alias = `${alias}-${crypto.createHash('sha1').update(p).digest('hex').slice(0, 4)}`;
    }
    usedAliases.add(alias);
    byPath.set(p, { alias, path: p, mode: policy, auto: true });
  }
  return [...byPath.values()];
}

function resolveEffectiveProject(store, aliasOrPath) {
  const direct = store.getLinkedProject(aliasOrPath);
  const policy = store.getSwarmState().crossProjectAccess || 'off';
  if (direct) {
    if (policy === 'rw' && direct.mode !== 'rw') return { ...direct, mode: 'rw' };
    return direct;
  }
  if (policy === 'off') return null;
  const raw = String(aliasOrPath || '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const abs = path.resolve(raw);
  const all = listEffectiveProjectsForMcp(store);
  return all.find((p) => p.alias.toLowerCase() === lower || path.resolve(p.path) === abs) || null;
}

async function handleProjectRead({ args, store }) {
  const linked = resolveEffectiveProject(store, args.project);
  if (!linked) {
    throw new Error(
      `Cross-project access denied: "${args.project}" is not linked or authorized. Enable Cross-Project Access in Settings (⚙) or run \`swarmit link <path> --ro|--rw\`.`
    );
  }
  const live = findRunningProject(linked.path);

  if (args.target === 'ls') {
    const dir = resolveSafeSubpath(linked.path, args.path || '.');
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.name !== '.git' && e.name !== 'node_modules')
      .slice(0, 200)
      .map((e) => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file' }));
    return { project: linked.alias, mode: linked.mode, path: args.path || '.', entries };
  }

  if (args.target === 'file') {
    if (!args.path) throw new Error('Parameter "path" is required when target="file".');
    const file = resolveSafeSubpath(linked.path, args.path);
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      throw new Error(`File not found in linked project "${linked.alias}": ${args.path}`);
    }
    const raw = fs.readFileSync(file, 'utf8');
    const truncated = raw.length > 64000;
    return {
      project: linked.alias,
      mode: linked.mode,
      path: args.path,
      content: truncated ? `${raw.slice(0, 64000)}\n...(truncated)` : raw,
      truncated,
    };
  }

  if (args.target === 'shared_memory') {
    if (live) {
      const mem = await fetchLiveHubJson(live.url, 'GET', '/api/memory/shared');
      return { project: linked.alias, liveHub: live.url, ...mem };
    }
    const diskPath = getStatePaths(linked.path).sharedMemoryPath;
    if (!fs.existsSync(diskPath)) {
      return { project: linked.alias, liveHub: null, content: '(No shared memory file yet.)' };
    }
    return { project: linked.alias, liveHub: null, content: fs.readFileSync(diskPath, 'utf8') };
  }

  if (args.target === 'board') {
    if (!live) {
      throw new Error(
        `Linked project "${linked.alias}" has no live Swarm Hub running (start it with \`swarmit up ${linked.path}\`).`
      );
    }
    const since = Number(args.since_id || 0);
    const limit = Math.min(100, Math.max(1, Number(args.limit || 30)));
    const data = await fetchLiveHubJson(live.url, 'GET', `/api/board?since=${since}&limit=${limit}`);
    return { project: linked.alias, liveHub: live.url, ...data };
  }

  if (args.target === 'tasks') {
    if (!live) {
      throw new Error(
        `Linked project "${linked.alias}" has no live Swarm Hub running (start it with \`swarmit up ${linked.path}\`).`
      );
    }
    const data = await fetchLiveHubJson(live.url, 'GET', '/api/tasks');
    return { project: linked.alias, liveHub: live.url, ...data };
  }

  throw new Error(`Unsupported project_read target: "${args.target}"`);
}

async function handleProjectWrite({ args, store, actorName, actorEngine, identity }) {
  const linked = resolveEffectiveProject(store, args.project);
  if (!linked) {
    throw new Error(
      `Cross-project write denied: "${args.project}" is not linked or authorized. Enable Cross-Project Read/Write in Settings (⚙) or run \`swarmit link <path> --rw\`.`
    );
  }
  if (linked.mode !== 'rw') {
    throw new Error(
      `Cross-project write denied: "${linked.alias}" is authorized read-only (ro). Switch Cross-Project Access to Read/Write in Settings (⚙) or run \`swarmit link ${linked.path} --rw\`.`
    );
  }

  const originSwarm = store.getSwarmState().swarmName;
  const originTag = `[from ${originSwarm}/@${actorName}]`;
  const live = findRunningProject(linked.path);

  if (args.target === 'file') {
    if (identity?.kind === 'member' && identity.member?.readonly) {
      throw new Error(
        `Cross-project file write denied: @${actorName} is configured as read-only.`
      );
    }
    if (!args.path) throw new Error('Parameter "path" is required when target="file".');
    if (typeof args.content !== 'string') {
      throw new Error('Parameter "content" (string) is required when target="file".');
    }
    const file = resolveSafeSubpath(linked.path, args.path);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = args.content;
    if (args.mode === 'append' && fs.existsSync(file)) {
      fs.appendFileSync(file, text, 'utf8');
    } else {
      fs.writeFileSync(file, text, 'utf8');
    }
    return { ok: true, project: linked.alias, path: args.path, bytes: Buffer.byteLength(text) };
  }

  if (args.target === 'shared_memory') {
    const content = String(args.content ?? '').trim();
    if (!content) throw new Error('Parameter "content" is required.');
    if (live) {
      const updated = await fetchLiveHubJson(live.url, 'PUT', '/api/memory/shared', {
        mode: args.mode || 'append',
        content: `${originTag} ${content}`,
      });
      return { project: linked.alias, liveHub: live.url, ...updated };
    }
    const targetPaths = getStatePaths(linked.path);
    if (fs.existsSync(targetPaths.dbPath)) {
      const offlineStore = new SwarmStore(linked.path);
      try {
        const updated = offlineStore.writeSharedMemory({
          mode: args.mode || 'append',
          content: `${originTag} ${content}`,
          author: originTag,
        });
        return { project: linked.alias, liveHub: null, ...updated };
      } finally {
        offlineStore.close();
      }
    }
    const diskPath = targetPaths.sharedMemoryPath;
    fs.mkdirSync(path.dirname(diskPath), { recursive: true });
    const ts = new Date().toISOString();
    const entry = `\n\n### [${originTag} · ${ts}]\n${content}\n`;
    if (args.mode === 'replace') fs.writeFileSync(diskPath, content, 'utf8');
    else fs.appendFileSync(diskPath, entry, 'utf8');
    return { ok: true, project: linked.alias, liveHub: null, path: diskPath };
  }

  if (args.target === 'board') {
    if (!live) {
      throw new Error(`Cannot post to "${linked.alias}" board: no live Swarm Hub running.`);
    }
    const body = String(args.body || args.content || '').trim();
    if (!body) throw new Error('Parameter "body" is required when target="board".');
    const res = await fetchLiveHubJson(live.url, 'POST', '/api/board', {
      to: Array.isArray(args.to) ? args.to : [],
      body: `${originTag} ${body}`,
      topic: 'cross-project',
      crossProject: {
        fromProject: originSwarm,
        fromMember: actorName,
        fromEngine: actorEngine,
      },
    });
    return { project: linked.alias, liveHub: live.url, ...res };
  }

  if (args.target === 'task') {
    if (!live) {
      throw new Error(`Cannot create task in "${linked.alias}": no live Swarm Hub running.`);
    }
    const res = await fetchLiveHubJson(live.url, 'POST', '/api/tasks', {
      title: String(args.title || '').trim(),
      description: `${originTag} ${args.description || ''}`.trim(),
    });
    return { project: linked.alias, liveHub: live.url, ...res };
  }

  throw new Error(`Unsupported project_write target: "${args.target}"`);
}

/**
 * Execute an MCP JSON-RPC request directly against the Hub's store & dispatcher.
 */
export async function handleHubMcpRpc({ rpc, identity, store, dispatcher }) {
  const { id, method, params } = rpc || {};
  if (id === undefined) return { notification: true };

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'swarm-it', version: '1.0.0' },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: SWARM_MCP_TOOLS } };
  }

  if (method !== 'tools/call') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  const toolName = params?.name;
  const args = params?.arguments || {};
  const actorName = identity.kind === 'member' ? identity.name : 'human';
  const actorEngine = identity.kind === 'member' ? identity.member.engine : 'human';

  try {
    let data;
    switch (toolName) {
      case 'board_read':
        data = {
          posts: store.listPosts({
            sinceId: Number(args.since_id || 0),
            limit: Math.min(200, Math.max(1, Number(args.limit || 50))),
            tail: true,
            viewer: identity.kind === 'member' ? identity.name : null,
          }),
          latestPostId: store.getLatestPostId(),
        };
        break;

      case 'board_post': {
        const knownNames = new Set(
          store.listMembers({ includeKilled: false }).map((m) => m.name)
        );
        // When `to` is explicitly provided as an array (even `[]`), trust it strictly so mentioning
        // teammate names in prose never causes accidental ping-pong wakeups.
        const mentions = Array.isArray(args.to)
          ? args.to
          : parseMentionsFromText(args.body || '', {
              knownNames,
              exclude: identity.kind === 'member' ? identity.name : null,
            });
        const activeTurnId =
          identity.kind === 'member' ? dispatcher.getActiveTurnId(identity.name) : null;

        data = store.addPost({
          author: actorName,
          authorEngine: actorEngine,
          mentions,
          visibility: args.visibility ?? null,
          visibleTo: args.visible_to ?? null,
          hiddenFrom: args.hidden_from ?? null,
          taskId: args.task_id ?? null,
          body: args.body,
          topic: args.topic || null,
          turnId: activeTurnId,
          kind: 'chat',
          isHuman: identity.kind === 'human',
        });
        dispatcher.schedule();
        break;
      }

      case 'board_pass': {
        if (identity.kind !== 'member') {
          throw new Error('board_pass can only be called by an AI member during its turn.');
        }
        const activeTurnId = dispatcher.getActiveTurnId(identity.name);
        data = store.passTurn(activeTurnId, identity.name, args.reason || '');
        break;
      }

      case 'memory_read':
        if (args.scope === 'private' && identity.kind === 'member') {
          data = store.getPrivateMemory(identity.name);
        } else {
          data = store.getSharedMemory();
        }
        break;

      case 'memory_write':
        if (args.scope === 'private' && identity.kind === 'member') {
          data = store.writePrivateMemory({
            memberName: identity.name,
            mode: args.mode || 'append',
            content: args.content,
          });
        } else {
          data = store.writeSharedMemory({
            mode: args.mode || 'append',
            content: args.content,
            author: actorName,
            expectedRev: args.expected_rev ?? null,
          });
        }
        break;

      case 'member_list':
        data = {
          leaderMemberId: store.getSwarmState().leaderMemberId,
          members: store.listMembers({ includeKilled: Boolean(args.include_killed) }),
        };
        break;

      case 'member_add':
        data = dispatcher.provisionAndAddMember({
          name: args.name,
          engine: args.engine || 'agy',
          model: args.model,
          effort: args.effort,
          role: args.role || '',
          brief: args.brief || '',
          workspaceMode: args.workspace || 'inherit',
          readonly: Boolean(args.readonly),
          createdBy: actorName,
          wakeImmediately: args.wake !== false,
          wakeFromHuman: identity.kind === 'human',
          postBrief: true,
        });
        break;

      case 'member_fork':
        if (args.replace) {
          data = await dispatcher.rolloverMember(args.source_member || actorName, {
            summary: args.brief || '',
            reason: 'In-place rollover via member_fork(replace=true)',
            actor: actorName,
            wakeImmediately: Boolean(args.wake),
            wakeFromHuman: identity.kind === 'human',
          });
          break;
        }
        data = await dispatcher.forkMember({
          sourceName: args.source_member,
          name: args.name,
          role: args.role,
          brief: args.brief,
          workspaceMode: args.workspace || 'inherit',
          model: args.model,
          effort: args.effort,
          freshSession: Boolean(args.fresh_session),
          createdBy: actorName,
          wakeImmediately: args.wake !== false,
          wakeFromHuman: identity.kind === 'human',
        });
        break;

      case 'member_rollover': {
        const target = args.member || (identity.kind === 'member' ? identity.name : null);
        if (!target) throw new Error('Parameter "member" is required when calling member_rollover as human.');
        data = await dispatcher.rolloverMember(target, {
          summary: args.summary || '',
          reason:
            identity.kind === 'member' && String(target).replace(/^@+/, '').toLowerCase() === actorName
              ? 'Self-rollover on context pressure'
              : `Rollover requested by ${actorName}`,
          actor: actorName,
          wakeImmediately: Boolean(args.wake),
          wakeFromHuman: identity.kind === 'human',
        });
        break;
      }

      case 'member_update':
        data = {
          member: await dispatcher.updateMemberConfig(args.name, {
            newName: args.new_name,
            role: args.role,
            brief: args.brief,
            engine: args.engine,
            model: args.model,
            effort: args.effort,
            readonly: args.readonly,
          }),
        };
        break;

      case 'member_remove':
        data = await dispatcher.killMember(args.name, {
          removeWorktree: Boolean(args.remove_worktree),
          forceWorktree: false,
        });
        break;

      case 'leader_set':
        data = { swarm: dispatcher.setLeader(args.member || null) };
        break;

      case 'task_list':
        data = { tasks: store.listTasks({ status: args.status || null }) };
        break;

      case 'task_create':
        data = dispatcher.createQuest({
          title: args.title,
          description: args.description || '',
          acceptanceCriteria: args.acceptance_criteria || '',
          owner: args.owner || null,
          assignees: args.assignees || null,
          reviewers: args.reviewers || null,
          dependsOn: args.depends_on || [],
          createdBy: actorName,
          wake: args.wake !== false,
        });
        break;

      case 'task_claim':
        data = store.claimTask(args.task_id, actorName);
        break;

      case 'task_submit':
        data = await dispatcher.submitQuest(args.task_id, {
          by: actorName,
          summary: args.summary || '',
          skipVerify: Boolean(args.skip_verify),
        });
        break;

      case 'task_review':
        data = dispatcher.reviewQuest(args.task_id, {
          reviewer: actorName,
          decision: args.decision,
          note: args.note || '',
        });
        break;

      case 'task_update':
        data = {
          task: store.updateTask(args.task_id, {
            status: args.status,
            assignees: args.assignees,
            reviewers: args.reviewers,
            acceptanceCriteria: args.acceptance_criteria,
            result: args.result,
          }),
        };
        break;

      case 'project_list': {
        const running = listRunningProjects();
        const links = listEffectiveProjectsForMcp(store).map((l) => {
          const hit = running.find((r) => path.resolve(r.projectRoot) === path.resolve(l.path));
          return {
            ...l,
            liveSwarm: hit ? { name: hit.name, url: hit.url } : null,
          };
        });
        data = {
          currentProject: store.getSwarmState().swarmName,
          crossProjectAccess: store.getSwarmState().crossProjectAccess || 'off',
          linkedProjects: links,
        };
        break;
      }

      case 'project_read':
        data = await handleProjectRead({ args, store });
        break;

      case 'project_write':
        data = await handleProjectWrite({ args, store, actorName, actorEngine, identity });
        break;

      default:
        throw new Error(`Unknown Swarm It MCP tool: ${toolName}`);
    }

    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err.message || 'Tool execution failed' }],
      },
    };
  }
}
