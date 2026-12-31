import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTEXT_REPEAT_COMPACT_COUNT,
  CONTEXT_REPEAT_COMPACT_PCT,
  CONTEXT_WARN_PCT,
  DEFAULT_SWARM_CHARTER_TEMPLATE,
  MEMBER_AVATAR_COLORS,
  NATIVE_EFFORTS,
  NATIVE_POLICIES,
  REALISTIC_MEMBER_NAMES_EN,
  REALISTIC_MEMBER_NAMES_ZH,
  ROLE_PRESETS,
  SUGGESTED_MODELS,
  TEAM_PRESETS,
  parseMentionsFromText,
} from './constants.mjs';
import { SwarmDispatcher } from './dispatcher.mjs';
import { disposeFolderPicker, pickNativeFolder, warmNativeFolderPicker } from './folder-picker.mjs';
import { createDirectoryForPicker, listDirectoryForPicker } from './fs-browser.mjs';
import { discoverImportableProjects } from './importer.mjs';
import { handleHubMcpRpc } from './mcp-handler.mjs';
import { spawnDetachedProjectHub } from './launcher.mjs';
import { detectExternalApps, openInExternalApp, revealInFinder } from './open-external.mjs';
import {
  findRunningProject,
  getRunningLauncher,
  isPidAlive,
  listRecentProjects,
  listRunningProjects,
  recordRecentProject,
  registerProject,
  unregisterProject,
} from './registry.mjs';
import { SwarmStore } from './store.mjs';
import {
  getWorktreeStatusAndDiff,
  inspectGitRepo,
  measureStateDiskUsage,
  pruneCleanWorktrees,
} from './worktree.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const ACTIVE_HUB_ROOTS = new Set();

async function readRawBody(req, maxBytes = 25 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Request body too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Request body too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON request body');
    err.statusCode = 400;
    throw err;
  }
}

function sendJson(res, statusCode, payload) {
  const data = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function serveStaticFile(res, urlPathname) {
  const rel = urlPathname === '/' ? 'index.html' : urlPathname.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, rel);
  if (!resolved.startsWith(PUBLIC_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return false;
  }
  const ext = path.extname(resolved);
  const content = fs.readFileSync(resolved);
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Content-Length': content.length,
    'Cache-Control': 'no-cache',
  });
  res.end(content);
  return true;
}

export class SwarmHub {
  constructor(projectRoot, options = {}) {
    this.projectRoot = path.resolve(projectRoot);
    this.port = options.port ?? 0;
    this.autoPort = Boolean(options.autoPort);
    this.host = '127.0.0.1';
    this._assertNoLiveHub();
    ACTIVE_HUB_ROOTS.add(this.projectRoot);
    try {
      this.store = new SwarmStore(this.projectRoot, options);
    } catch (err) {
      ACTIVE_HUB_ROOTS.delete(this.projectRoot);
      throw err;
    }
    this.dispatcher = new SwarmDispatcher(this.store, {
      hubUrlProvider: () => this.url,
      permissions: options.permissions || 'unrestricted',
      runtimeMode: options.runtimeMode || 'persistent',
      turnTimeoutMs: options.turnTimeoutMs,
      customRunners: options.customRunners,
    });
    this.url = '';
    this.server = null;
    this._sseClients = new Set();

    this._unsubStore = this.store.onEvent((ev) => {
      if (ev.type === 'post.created' && ev.payload?.author && ev.payload.authorEngine !== 'human' && ev.payload.authorEngine !== 'system') {
        this.dispatcher.clearMemberStream(ev.payload.author);
      }
      this._broadcastSse(ev.id, ev.type, ev.payload);
    });
    this._unsubActivity = this.dispatcher.onActivity((payload) => {
      this._broadcastSse(null, 'member.activity', payload);
    });
    this._unsubStream = this.dispatcher.onStream((payload) => {
      this._broadcastSse(null, 'member.stream', payload);
    });
    this._unsubContext = this.dispatcher.onContextUsage((payload) => {
      this._broadcastSse(null, 'member.context', payload);
    });
  }

  _assertNoLiveHub() {
    if (ACTIVE_HUB_ROOTS.has(this.projectRoot)) {
      throw new Error(`A Swarm it Hub is already running for this project (${this.projectRoot}).`);
    }
    const runtimePath = path.join(this.projectRoot, '.swarm-it', 'runtime.json');
    if (!fs.existsSync(runtimePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
      if (raw?.pid && raw.pid !== process.pid && isPidAlive(raw.pid)) {
        throw new Error(
          `A Swarm it Hub is already running for this project at ${raw.url || 'unknown URL'} (pid ${raw.pid}). Run \`swarm-it stop\` first.`
        );
      }
    } catch (err) {
      if (err.message?.includes('already running')) throw err;
    }
  }

  _broadcastSse(id, type, payload) {
    let chunk = '';
    if (id != null) chunk += `id: ${id}\n`;
    chunk += `event: ${type}\n`;
    chunk += `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of this._sseClients) {
      try {
        res.write(chunk);
      } catch {
        this._sseClients.delete(res);
      }
    }
  }

  _resolveToken(token) {
    if (token === this.store.getHumanToken()) {
      return { kind: 'human', name: 'human' };
    }
    const member = this.store.getMemberByToken(token);
    if (!member) {
      const err = new Error('Invalid Swarm It authentication token');
      err.statusCode = 401;
      throw err;
    }
    return { kind: 'member', name: member.name, member };
  }

  _resolveIdentity(req) {
    const auth = req.headers.authorization || '';
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match) {
      return this._resolveToken(match[1].trim());
    }
    return { kind: 'human', name: 'human' };
  }

  _requireHuman(identity) {
    if (identity.kind !== 'human') {
      const err = new Error('This action is restricted to the human supervisor.');
      err.statusCode = 403;
      throw err;
    }
  }

  async _handleMcpRoute(req, res, rawToken) {
    const token = decodeURIComponent(rawToken || '');
    const identity = this._resolveToken(token);

    if (req.method === 'GET') {
      // Track MCP SSE connections so hub.stop() drains them immediately without hanging.
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(': mcp-ready\n\n');
      this._sseClients.add(res);
      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepAlive);
          this._sseClients.delete(res);
        }
      }, 25000);
      keepAlive.unref?.();
      req.on('close', () => {
        clearInterval(keepAlive);
        this._sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'DELETE') {
      res.writeHead(204).end();
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }

    const body = await readJsonBody(req);
    const response = await handleHubMcpRpc({
      rpc: body,
      identity,
      store: this.store,
      dispatcher: this.dispatcher,
    });
    if (response?.notification) {
      res.writeHead(202).end();
      return;
    }
    sendJson(res, 200, response);
  }

  async _handleRequest(req, res) {
    const reqUrl = new URL(req.url || '/', this.url || 'http://127.0.0.1');
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';

    // Native Streamable HTTP MCP endpoint: /mcp/:token
    const mcpMatch = /^\/mcp\/([^/]+)$/.exec(pathname);
    if (mcpMatch) {
      await this._handleMcpRoute(req, res, mcpMatch[1]);
      return;
    }

    // Serve Web UI static assets for non-API routes
    if (!pathname.startsWith('/api/')) {
      if (method === 'GET' && serveStaticFile(res, pathname)) return;
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const identity = this._resolveIdentity(req);

    // SSE live event stream (human god-view; block member tokens so private posts never leak over SSE)
    if (method === 'GET' && pathname === '/api/events') {
      this._requireHuman(identity);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');

      const lastEventId = Number(
        req.headers['last-event-id'] || reqUrl.searchParams.get('since') || 0
      );
      if (lastEventId > 0) {
        const missed = this.store.listEventsSince(lastEventId, 2001);
        if (missed.length > 2000) {
          res.write('event: resync\ndata: {}\n\n');
        } else {
          for (const ev of missed) {
            res.write(`id: ${ev.id}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev.payload)}\n\n`);
          }
        }
      }

      this._sseClients.add(res);
      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepAlive);
          this._sseClients.delete(res);
        }
      }, 20000);
      keepAlive.unref?.();

      req.on('close', () => {
        clearInterval(keepAlive);
        this._sseClients.delete(res);
      });
      return;
    }

    // Full snapshot for Web UI / status CLI
    if (method === 'GET' && pathname === '/api/state') {
      const members = this.store.listMembers({ includeKilled: true });
      const viewer = identity.kind === 'member' ? identity.name : null;
      const posts = this.store.listPosts({ sinceId: 0, limit: 300, tail: true, viewer });
      const turns = this.store.listTurns({ limit: 80 });
      const tasks = this.store.listTasks();
      const pendingApprovals = this.store.listApprovals({ pendingOnly: true });
      const blindRounds = this.store.listBlindRounds({ limit: 30 });
      const sharedMemory = this.store.getSharedMemory();
      const linkedProjects = this.store.listLinkedProjects();
      const runningProjects = listRunningProjects();
      const gitInfo = inspectGitRepo(this.projectRoot);
      const presets = Object.fromEntries(
        Object.entries(TEAM_PRESETS).map(([k, v]) => [
          k,
          { label: v.label, description: v.description, count: v.members.length, leader: v.leader },
        ])
      );
      const swarm = this.store.getSwarmState();
      sendJson(res, 200, {
        url: this.url,
        launcherUrl: getRunningLauncher()?.url || null,
        latestEventId: this.store.getLatestEventId(),
        swarm,
        members,
        posts,
        turns,
        tasks,
        pendingApprovals,
        blindRounds,
        sharedMemory,
        projectCharter: this.store.getProjectCharter(),
        defaultCharterTemplate: DEFAULT_SWARM_CHARTER_TEMPLATE,
        linkedProjects,
        runningProjects,
        liveStreams: this.dispatcher.getLiveStreams(),
        contextUsages: this.dispatcher.getContextUsages(),
        nativePolicies: NATIVE_POLICIES,
        nativeEfforts: NATIVE_EFFORTS,
        avatarColors: MEMBER_AVATAR_COLORS,
        realisticNames: { zh: REALISTIC_MEMBER_NAMES_ZH, en: REALISTIC_MEMBER_NAMES_EN },
        contextThresholds: {
          warnPct: swarm.contextWarnPct ?? CONTEXT_WARN_PCT,
          repeatCompactCount: swarm.contextRepeatCompactCount ?? CONTEXT_REPEAT_COMPACT_COUNT,
          repeatCompactPct: swarm.contextRepeatCompactPct ?? CONTEXT_REPEAT_COMPACT_PCT,
        },
        slashCommands: this.dispatcher.getNativeCommands(),
        presets,
        rolePresets: ROLE_PRESETS,
        suggestedModels: SUGGESTED_MODELS,
        externalApps: detectExternalApps(),
        git: {
          isGitRepo: gitInfo.isGitRepo,
          hasCommits: Boolean(gitInfo.headCommit),
          currentBranch: gitInfo.currentBranch,
        },
      });
      return;
    }

    // List all parallel running Swarm projects from global registry
    if (method === 'GET' && pathname === '/api/projects') {
      sendJson(res, 200, { projects: listRunningProjects() });
      return;
    }

    // Discover local Codex & Antigravity (AGY) projects available to import
    if (method === 'GET' && pathname === '/api/projects/discover') {
      const source = reqUrl.searchParams.get('source') || 'all';
      sendJson(res, 200, discoverImportableProjects({ source }));
      return;
    }

    // Fast local directory browser for instant (<10ms) Finder-style folder picking
    if (method === 'GET' && pathname === '/api/fs/list') {
      this._requireHuman(identity);
      const targetPath = reqUrl.searchParams.get('path') || null;
      const showHidden = reqUrl.searchParams.get('hidden') === '1' || reqUrl.searchParams.get('hidden') === 'true';
      const data = listDirectoryForPicker(targetPath, {
        defaultPath: path.dirname(this.projectRoot),
        showHidden,
        recentProjects: listRecentProjects(),
      });
      sendJson(res, 200, data);
      return;
    }

    if (method === 'POST' && pathname === '/api/fs/mkdir') {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      const created = createDirectoryForPicker(
        body.parentPath || body.path || path.dirname(this.projectRoot),
        body.name
      );
      sendJson(res, 201, created);
      return;
    }

    // Open OS native folder picker dialog (macOS Finder / Linux zenity / Windows)
    if (method === 'POST' && pathname === '/api/pick-folder') {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      const picked = await pickNativeFolder({
        prompt: body.prompt || 'Select Project Folder',
        defaultPath: body.defaultPath || path.dirname(this.projectRoot),
      });
      sendJson(res, 200, picked);
      return;
    }

    // Create / launch or import another project Swarm Hub in parallel (human only)
    if (method === 'POST' && (pathname === '/api/projects/spawn' || pathname === '/api/projects/import')) {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      const isImport = pathname === '/api/projects/import' || Boolean(body.importFrom);
      const result = await spawnDetachedProjectHub({
        projectPath: body.projectPath || body.path,
        createDir: isImport ? false : Boolean(body.createDir),
        initGit: isImport ? false : Boolean(body.initGit),
        preset: isImport ? 'empty' : body.preset || 'empty',
        approvalMode: body.approvalMode || null,
        port: body.port || null,
        leader: body.leader || null,
        importFrom: body.importFrom || body.source || null,
        importSession: body.importSession || body.sessionId || null,
        importTitle: body.importTitle || body.title || '',
        maxAutoDispatches: body.maxAutoDispatches ? Number(body.maxAutoDispatches) : null,
        maxMembers: body.maxMembers ? Number(body.maxMembers) : null,
        turnTimeoutSec: body.turnTimeoutSec ? Number(body.turnTimeoutSec) : null,
        swarmGoal: body.swarmGoal || '',
        isolateMemories: Boolean(body.isolateMemories),
      });
      const linkMode = body.linkMode === 'ro' || body.linkMode === 'rw' ? body.linkMode : null;
      let linkError = null;
      if (linkMode && result.project?.projectRoot) {
        let selfCanonical = this.projectRoot;
        try {
          selfCanonical = fs.realpathSync(this.projectRoot);
        } catch {
          // Keep projectRoot
        }
        if (result.project.projectRoot !== selfCanonical) {
          try {
            this.store.linkProject({ projectPath: result.project.projectRoot, mode: linkMode });
          } catch (err) {
            linkError = err.message;
          }
        }
      }
      sendJson(res, result.alreadyRunning ? 200 : 201, {
        ok: true,
        ...result,
        linkError,
        projects: listRunningProjects(),
        links: this.store.listLinkedProjects(),
      });
      return;
    }

    // Stop another registered running Swarm project cleanly (human only)
    if (method === 'POST' && pathname === '/api/projects/stop') {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      const running = listRunningProjects();
      const target =
        (body.projectRoot && findRunningProject(body.projectRoot)) ||
        (body.url && running.find((p) => p.url === body.url));
      if (!target) {
        sendJson(res, 404, { error: 'Target running Swarm project not found.' });
        return;
      }
      if (body.pid != null && Number(body.pid) !== target.pid) {
        sendJson(res, 409, {
          error: `Project registry changed (expected pid ${body.pid}, live pid ${target.pid}). Refresh and retry.`,
        });
        return;
      }
      if (target.url === this.url) {
        sendJson(res, 200, { stopped: true, self: true });
        setTimeout(() => this.stop(), 50);
        return;
      }
      const shutRes = await fetch(`${target.url}/api/shutdown`, { method: 'POST' });
      if (!shutRes.ok) {
        const errData = await shutRes.json().catch(() => ({}));
        sendJson(res, 502, { error: errData.error || `Remote Hub rejected shutdown (HTTP ${shutRes.status})` });
        return;
      }
      const deadline = Date.now() + 5000;
      let stillLive = true;
      while (Date.now() < deadline) {
        const cur = findRunningProject(target.projectRoot);
        if (!cur || cur.pid !== target.pid) {
          stillLive = false;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      sendJson(res, stillLive ? 504 : 200, {
        stopped: !stillLive,
        timedOut: stillLive,
        error: stillLive ? `Timed out waiting for ${target.name} to shut down.` : undefined,
        projects: listRunningProjects(),
      });
      return;
    }

    // Explicit cross-project links
    if (pathname === '/api/links') {
      if (method === 'GET') {
        const running = listRunningProjects();
        const links = this.store.listLinkedProjects().map((l) => {
          const hit = running.find((r) => r.projectRoot === l.path);
          return { ...l, liveSwarm: hit ? { name: hit.name, url: hit.url } : null };
        });
        sendJson(res, 200, { links });
        return;
      }
      if (method === 'POST') {
        this._requireHuman(identity);
        const body = await readJsonBody(req);
        const link = this.store.linkProject({
          projectPath: body.path || body.projectPath,
          alias: body.alias || null,
          mode: body.mode || 'ro',
        });
        sendJson(res, 201, { link, links: this.store.listLinkedProjects() });
        return;
      }
    }

    const linkDelMatch = /^\/api\/links\/([^/]+)$/.exec(pathname);
    if (linkDelMatch && method === 'DELETE') {
      this._requireHuman(identity);
      const resDel = this.store.unlinkProject(decodeURIComponent(linkDelMatch[1]));
      sendJson(res, 200, { ...resDel, links: this.store.listLinkedProjects() });
      return;
    }

    // Disk usage & worktree prune
    if (method === 'GET' && pathname === '/api/disk') {
      sendJson(res, 200, measureStateDiskUsage(this.projectRoot));
      return;
    }
    if (method === 'POST' && pathname === '/api/worktrees/prune') {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      const pruned = pruneCleanWorktrees(this.projectRoot, this.store.listMembers({ includeKilled: true }), {
        force: Boolean(body.force),
      });
      sendJson(res, 200, { ...pruned, disk: measureStateDiskUsage(this.projectRoot) });
      return;
    }

    // Update swarm settings (pause/resume/budget/maxMembers/turnTimeoutSec/swarmName/leader/approvalMode/goal)
    if (method === 'PATCH' && pathname === '/api/swarm') {
      const body = await readJsonBody(req);
      // Members are allowed to adjust leader via leader_set; all other swarm settings remain human-only
      const isLeaderOnly =
        body.leaderMemberId !== undefined &&
        Object.keys(body).every((k) => k === 'leaderMemberId');
      if (!isLeaderOnly) {
        this._requireHuman(identity);
      }
      if (body.leaderMemberId !== undefined) {
        this.dispatcher.setLeader(body.leaderMemberId);
      }
      let state;
      if (body.paused === true) {
        state = this.dispatcher.pauseSwarm(body.pauseReason || 'manual');
      } else if (body.paused === false) {
        state = this.dispatcher.resumeSwarm({ resetBudget: body.resetBudget !== false });
      } else {
        state = this.store.updateSwarmSettings({
          maxAutoDispatches: body.maxAutoDispatches,
          maxMembers: body.maxMembers,
          turnTimeoutSec: body.turnTimeoutSec,
          resetBudget: Boolean(body.resetBudget),
          approvalMode: body.approvalMode,
          contextOverflowPolicy: body.contextOverflowPolicy,
          contextWarnPct: body.contextWarnPct,
          contextRepeatCompactCount: body.contextRepeatCompactCount,
          contextRepeatCompactPct: body.contextRepeatCompactPct,
          crossProjectAccess: body.crossProjectAccess,
          swarmName: body.swarmName,
          swarmGoal: body.swarmGoal,
          verifyCommand: body.verifyCommand,
          isolateCodexMemories: body.isolateCodexMemories,
        });
      }
      if (typeof body.swarmName === 'string' && body.swarmName.trim() && this.url) {
        registerProject({
          name: state.swarmName,
          projectRoot: this.projectRoot,
          port: this.port,
          url: this.url,
          pid: process.pid,
        });
        recordRecentProject({ projectRoot: this.projectRoot, name: state.swarmName });
      }
      sendJson(res, 200, { swarm: state, runningProjects: listRunningProjects() });
      return;
    }

    // Apply team preset
    if (method === 'POST' && pathname === '/api/preset') {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      const added = this.dispatcher.applyPreset(body.preset || 'peers', { lang: body.lang || 'zh' });
      sendJson(res, 200, {
        added,
        swarm: this.store.getSwarmState(),
        members: this.store.listMembers(),
      });
      return;
    }

    // Upload attachment: raw bytes when `?name=` is provided (so `.json` files upload intact),
    // or structured `{ name, mimeType, dataBase64 }` JSON otherwise. Never accepts server-local paths.
    if (method === 'POST' && pathname === '/api/attachments') {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      const hasRawName = reqUrl.searchParams.has('name');
      let attachment;
      if (!hasRawName && ct.includes('application/json')) {
        const body = await readJsonBody(req, 34 * 1024 * 1024);
        const b64 = String(body.dataBase64 || body.data || '').replace(/^data:[^;]+;base64,/, '');
        const buf = Buffer.from(b64, 'base64');
        attachment = this.store.saveAttachment({
          name: body.name || 'attachment',
          mimeType: body.mimeType || '',
          buffer: buf,
        });
      } else {
        const buf = await readRawBody(req, 25 * 1024 * 1024);
        const name = reqUrl.searchParams.get('name') || 'attachment';
        attachment = this.store.saveAttachment({
          name,
          mimeType: ct.split(';')[0].trim(),
          buffer: buf,
        });
      }
      sendJson(res, 201, { attachment });
      return;
    }

    // Serve uploaded attachment by ID (ASCII fallback + RFC 5987 UTF-8 filename* for CJK names)
    const attGetMatch = /^\/api\/attachments\/([^/]+)$/.exec(pathname);
    if (attGetMatch && method === 'GET') {
      const att = this.store.getAttachment(decodeURIComponent(attGetMatch[1]));
      if (!att || !att.path || !fs.existsSync(att.path)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Attachment not found');
        return;
      }
      const resolved = path.resolve(att.path);
      if (!resolved.startsWith(this.store.paths.attachmentsDir)) {
        res.writeHead(403).end();
        return;
      }
      const data = fs.readFileSync(resolved);
      const disp = att.kind === 'image' || att.kind === 'audio' ? 'inline' : 'attachment';
      const ext = path.extname(att.name || '').replace(/[^a-zA-Z0-9.]/g, '');
      const asciiFallback =
        att.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;\r\n]/g, '_').replace(/^_+$/, '') ||
        `attachment${ext}`;
      const utf8Encoded = encodeURIComponent(att.name).replace(/'/g, '%27');
      res.writeHead(200, {
        'Content-Type': att.mimeType || 'application/octet-stream',
        'Content-Length': data.length,
        'Content-Disposition': `${disp}; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
      });
      res.end(data);
      return;
    }

    // Native context compaction across one, several, or all members
    if (method === 'POST' && pathname === '/api/compact') {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      const targets = Array.isArray(body.targets)
        ? body.targets
        : body.member
          ? [body.member]
          : null;
      const results = await this.dispatcher.compactMembers({ targets });
      sendJson(res, 200, { compacted: true, results });
      return;
    }

    // Board read
    if (method === 'GET' && pathname === '/api/board') {
      const since = Number(reqUrl.searchParams.get('since') || 0);
      const limit = Math.min(500, Math.max(1, Number(reqUrl.searchParams.get('limit') || 100)));
      const viewer =
        identity.kind === 'member'
          ? identity.name
          : reqUrl.searchParams.get('viewer') || null;
      const visibilityFilter = reqUrl.searchParams.get('visibility') || null;
      const posts = this.store.listPosts({ sinceId: since, limit, viewer, visibilityFilter });
      sendJson(res, 200, { posts, latestPostId: this.store.getLatestPostId() });
      return;
    }

    // Board post
    if (method === 'POST' && pathname === '/api/board') {
      const body = await readJsonBody(req);
      const text = String(body.body || '').trim();
      const attachments = this.store.resolveAttachments(body.attachments);

      const knownNames = new Set(
        this.store.listMembers({ includeKilled: false }).map((m) => m.name)
      );

      // Swarm / native control slash commands straight from board composer (human only)
      const crossProjectCheck = identity.kind === 'human' && body.crossProject && typeof body.crossProject === 'object';
      if (identity.kind === 'human' && !crossProjectCheck && text.startsWith('/')) {
        if (/^\/compact(?:\s|$)/i.test(text)) {
          const argTokens = text
            .replace(/^\/compact\b/i, '')
            .trim()
            .split(/[\s,]+/)
            .map((s) => s.replace(/^@+/, '').toLowerCase())
            .filter(Boolean);
          let targets = null;
          if (argTokens.length > 0 && !argTokens.includes('all')) {
            const unknown = argTokens.filter((n) => !knownNames.has(n));
            if (unknown.length > 0) {
              sendJson(res, 400, { error: `Unknown member(s) for /compact: ${unknown.map((n) => `@${n}`).join(', ')}` });
              return;
            }
            targets = [...new Set(argTokens)];
          }
          const results = await this.dispatcher.compactMembers({ targets });
          sendJson(res, 200, { compacted: true, results });
          return;
        }

        if (/^\/fork(?:\s|$)/i.test(text)) {
          const tokens = text.replace(/^\/fork\b/i, '').trim().split(/\s+/).filter(Boolean);
          const rawSrc = tokens[0]?.replace(/^@+/, '').toLowerCase();
          const rawDst = tokens[1]?.replace(/^@+/, '').toLowerCase();
          if (!rawSrc || !rawDst) {
            sendJson(res, 400, { error: 'Usage: /fork @source <new-name> [-w] [brief...]' });
            return;
          }
          let workspaceMode = 'inherit';
          const briefTokens = [];
          for (const tok of tokens.slice(2)) {
            if (tok === '-w' || tok === '--worktree') workspaceMode = 'worktree';
            else briefTokens.push(tok);
          }
          const resFork = await this.dispatcher.forkMember({
            sourceName: rawSrc,
            name: rawDst,
            workspaceMode,
            brief: briefTokens.join(' ').trim() || undefined,
            createdBy: 'human',
            wakeImmediately: true,
            wakeFromHuman: true,
          });
          sendJson(res, 201, { forked: true, ...resFork });
          return;
        }

        if (/^\/rollover(?:\s|$)/i.test(text)) {
          const tokens = text.replace(/^\/rollover\b/i, '').trim().split(/\s+/).filter(Boolean);
          const rawTarget = tokens[0]?.replace(/^@+/, '').toLowerCase();
          if (!rawTarget || !knownNames.has(rawTarget)) {
            sendJson(res, 400, { error: 'Usage: /rollover @member [handoff summary...]' });
            return;
          }
          const summary = tokens.slice(1).join(' ').trim();
          const resRoll = await this.dispatcher.rolloverMember(rawTarget, {
            summary,
            reason: 'Manual /rollover command',
            actor: 'human',
            wakeImmediately: Boolean(summary),
            wakeFromHuman: true,
          });
          sendJson(res, 200, { rolledOver: true, ...resRoll });
          return;
        }

        if (/^\/(wake|pause|resume)(?:\s|$)/i.test(text)) {
          const [, op, restRaw = ''] = /^\/(wake|pause|resume)(?:\s+(.*))?$/i.exec(text) || [];
          const target = restRaw.trim().split(/\s+/)[0]?.replace(/^@+/, '').toLowerCase();
          if (!target) {
            sendJson(res, 400, { error: `Usage: /${op.toLowerCase()} @member` });
            return;
          }
          const cmdLower = op.toLowerCase();
          const member =
            cmdLower === 'wake'
              ? this.dispatcher.wakeMember(target, 'Woken via /wake command')
              : cmdLower === 'pause'
                ? this.dispatcher.pauseMember(target)
                : this.dispatcher.resumeMember(target);
          sendJson(res, 200, { command: cmdLower, member });
          return;
        }

        if (/^\/steer(?:\s|$)/i.test(text)) {
          const rest = text.replace(/^\/steer\b/i, '').trim();
          const spaceIdx = rest.search(/\s/);
          if (spaceIdx === -1) {
            sendJson(res, 400, { error: 'Usage: /steer @member <guidance>' });
            return;
          }
          const target = rest.slice(0, spaceIdx).replace(/^@+/, '').toLowerCase();
          const guidance = rest.slice(spaceIdx + 1).trim();
          const resSteer = await this.dispatcher.steerMember(target, guidance);
          sendJson(res, 200, { command: 'steer', target, ...resSteer });
          return;
        }
      }

      if (!text && attachments.length === 0) {
        sendJson(res, 400, { error: 'Post body or attachment is required.' });
        return;
      }

      const explicitTo = Array.isArray(body.to)
        ? body.to
        : typeof body.to === 'string' && body.to.trim()
          ? body.to.split(',').map((s) => s.trim())
          : [];
      const parsedFromBody = parseMentionsFromText(text, {
        knownNames,
        exclude: identity.kind === 'member' ? identity.name : null,
      });

      const mentions =
        explicitTo.length > 0
          ? [...new Set([...explicitTo, ...parsedFromBody])]
          : parsedFromBody;

      const rawTurnHeader = req.headers['x-swarm-turn-id'];
      const turnId =
        identity.kind === 'member'
          ? Number(body.turnId || rawTurnHeader || this.dispatcher.getActiveTurnId(identity.name) || 0) || null
          : null;

      const crossProject =
        identity.kind === 'human' && body.crossProject && typeof body.crossProject === 'object'
          ? body.crossProject
          : null;
      const isHumanPost = identity.kind === 'human' && !crossProject;
      const author = crossProject
        ? `${String(crossProject.fromProject || 'linked')}/@${String(crossProject.fromMember || 'agent')}`
        : identity.kind === 'member'
          ? identity.name
          : 'human';
      const authorEngine = crossProject
        ? String(crossProject.fromEngine || 'cross-project')
        : identity.kind === 'member'
          ? identity.member.engine
          : 'human';

      const { post, wokeMembers, queuedMembers, blindRound } = this.store.addPost({
        author,
        authorEngine,
        mentions,
        attachments,
        visibility: body.visibility ?? null,
        visibleTo: body.visibleTo ?? body.visible_to ?? null,
        hiddenFrom: body.hiddenFrom ?? body.hidden_from ?? null,
        visibilityTargets: body.visibilityTargets ?? null,
        taskId: body.taskId ?? body.task_id ?? null,
        blind: isHumanPost && Boolean(body.blind),
        body: text,
        topic: body.topic || null,
        turnId,
        kind: 'chat',
        isHuman: isHumanPost,
      });

      this.dispatcher.schedule();
      sendJson(res, 201, {
        post,
        wokeMembers,
        queuedMembers: queuedMembers || [],
        blindRound: blindRound || null,
      });
      return;
    }

    // Members list
    if (method === 'GET' && pathname === '/api/members') {
      const includeKilled = reqUrl.searchParams.get('all') === '1';
      sendJson(res, 200, {
        leaderMemberId: this.store.getSwarmState().leaderMemberId,
        members: this.store.listMembers({ includeKilled }),
      });
      return;
    }

    // Spawn / add member
    if (method === 'POST' && pathname === '/api/members') {
      const body = await readJsonBody(req);
      const { member, post } = this.dispatcher.provisionAndAddMember({
        name: body.name,
        lang: body.lang || 'zh',
        displayName: body.displayName ?? null,
        avatarColor: body.avatarColor ?? null,
        engine: body.engine || 'agy',
        model: body.model,
        effort: body.effort,
        role: body.role || '',
        brief: body.brief || '',
        workspaceMode: body.workspace || body.workspaceMode || 'auto',
        readonly: Boolean(body.readonly),
        nativePolicy: body.nativePolicy || 'native',
        createdBy: identity.kind === 'member' ? identity.name : 'human',
        wakeImmediately: Boolean(body.wake || body.wakeImmediately),
        wakeFromHuman: identity.kind === 'human',
        postBrief: body.postBrief !== false,
      });
      sendJson(res, 201, { member, post });
      return;
    }

    // Hot-update member config (rename / engine / model / effort / role / brief / readonly): PATCH /api/members/:name
    const memberPatchMatch = /^\/api\/members\/([^/]+)$/.exec(pathname);
    if (memberPatchMatch && method === 'PATCH') {
      const targetName = decodeURIComponent(memberPatchMatch[1]);
      const body = await readJsonBody(req);
      const updated = await this.dispatcher.updateMemberConfig(targetName, body);
      sendJson(res, 200, { member: updated });
      return;
    }

    // Blind Independent Round actions: /api/blind/:id/reveal | /api/blind/:id/critique
    const blindActionMatch = /^\/api\/blind\/(\d+)\/(reveal|critique)$/.exec(pathname);
    if (blindActionMatch && method === 'POST') {
      this._requireHuman(identity);
      const roundId = Number(blindActionMatch[1]);
      const action = blindActionMatch[2];
      if (action === 'reveal') {
        const resReveal = this.store.revealBlindRound(roundId);
        sendJson(res, 200, resReveal);
        return;
      }
      if (action === 'critique') {
        const resCrit = this.dispatcher.triggerBlindCritique(roundId);
        sendJson(res, 201, resCrit);
        return;
      }
    }

    // Member actions: /api/members/:name/:action
    const memberActionMatch = /^\/api\/members\/([^/]+)\/([a-z-]+)$/.exec(pathname);
    if (memberActionMatch) {
      const targetName = decodeURIComponent(memberActionMatch[1]);
      const action = memberActionMatch[2];

      if (method === 'GET' && action === 'diff') {
        const member = this.store.getMember(targetName);
        if (!member) {
          sendJson(res, 404, { error: `Member "@${targetName}" not found.` });
          return;
        }
        const diff = getWorktreeStatusAndDiff(member.workspacePath, member.baseCommit);
        sendJson(res, 200, { member: member.name, workspaceMode: member.workspaceMode, ...diff });
        return;
      }

      if (method === 'POST') {
        const body = await readJsonBody(req);
        if (action === 'fork') {
          const result = await this.dispatcher.forkMember({
            sourceName: targetName,
            name: body.name,
            lang: body.lang || 'zh',
            role: body.role,
            brief: body.brief,
            workspaceMode: body.workspace || body.workspaceMode || 'auto',
            model: body.model,
            effort: body.effort,
            readonly: body.readonly,
            freshSession: Boolean(body.freshSession || body.fresh_session),
            createdBy: identity.kind === 'member' ? identity.name : 'human',
            wakeImmediately: body.wake !== false && body.wakeImmediately !== false,
            wakeFromHuman: identity.kind === 'human',
          });
          sendJson(res, 201, result);
          return;
        }

        if (action === 'rollover') {
          const result = await this.dispatcher.rolloverMember(targetName, {
            summary: body.summary || '',
            reason: body.reason || 'In-place session rollover',
            actor: identity.kind === 'member' ? identity.name : 'human',
            wakeImmediately: Boolean(body.wake || body.wakeImmediately),
            wakeFromHuman: identity.kind === 'human',
          });
          sendJson(res, 200, { rolledOver: true, ...result });
          return;
        }

        if (action === 'kill') {
          const result = await this.dispatcher.killMember(targetName, {
            removeWorktree: Boolean(body.removeWorktree),
            forceWorktree: identity.kind === 'human' ? Boolean(body.forceWorktree) : false,
          });
          sendJson(res, 200, result);
          return;
        }

        this._requireHuman(identity);
        if (action === 'steer') {
          const result = await this.dispatcher.steerMember(targetName, body.text || body.message);
          sendJson(res, 200, result);
          return;
        }
        if (action === 'pause') {
          sendJson(res, 200, { member: this.dispatcher.pauseMember(targetName) });
          return;
        }
        if (action === 'resume') {
          sendJson(res, 200, { member: this.dispatcher.resumeMember(targetName) });
          return;
        }
        if (action === 'wake') {
          sendJson(res, 200, {
            member: this.dispatcher.wakeMember(targetName, body.reason || 'Manual wake by human'),
          });
          return;
        }
        if (action === 'abort') {
          sendJson(res, 200, { aborted: this.dispatcher.abortMemberTurn(targetName) });
          return;
        }
        if (action === 'compact') {
          const results = await this.dispatcher.compactMembers({ targets: [targetName] });
          sendJson(res, 200, { compacted: true, result: results[0] || null, results });
          return;
        }
        if (action === 'merge') {
          const result = this.dispatcher.mergeMember(targetName, {
            postId: body.postId != null ? Number(body.postId) : null,
          });
          sendJson(res, 200, result);
          return;
        }
        if (action === 'verify') {
          const result = await this.dispatcher.verifyMemberWorkspace(targetName, {
            command: body.command || null,
            postId: body.postId != null ? Number(body.postId) : null,
          });
          sendJson(res, 200, result);
          return;
        }
        if (action === 'cross-review') {
          const result = this.dispatcher.requestCrossEngineReview(targetName, {
            reviewer: body.reviewer || null,
            postId: body.postId != null ? Number(body.postId) : null,
          });
          sendJson(res, 201, result);
          return;
        }
      }
    }

    // Shared Task Board routes
    if (pathname === '/api/tasks') {
      if (method === 'GET') {
        const status = reqUrl.searchParams.get('status') || null;
        sendJson(res, 200, { tasks: this.store.listTasks({ status }) });
        return;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const created = this.dispatcher.createQuest({
          title: body.title,
          description: body.description || '',
          acceptanceCriteria: body.acceptanceCriteria || body.acceptance_criteria || '',
          owner: body.owner || null,
          assignees: body.assignees || null,
          reviewers: body.reviewers || null,
          dependsOn: body.dependsOn || body.depends_on || [],
          createdBy: identity.kind === 'member' ? identity.name : 'human',
          wake: body.wake !== false,
        });
        sendJson(res, 201, created);
        return;
      }
    }

    const taskClaimMatch = /^\/api\/tasks\/(\d+)\/claim$/.exec(pathname);
    if (taskClaimMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const claimer = identity.kind === 'member' ? identity.name : body.owner || 'human';
      const result = this.store.claimTask(Number(taskClaimMatch[1]), claimer);
      sendJson(res, result.claimed ? 200 : 409, result);
      return;
    }

    const taskSubmitMatch = /^\/api\/tasks\/(\d+)\/submit$/.exec(pathname);
    if (taskSubmitMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const by = identity.kind === 'member' ? identity.name : body.by || 'human';
      const result = await this.dispatcher.submitQuest(Number(taskSubmitMatch[1]), {
        by,
        summary: body.summary || body.result || '',
        skipVerify: Boolean(body.skipVerify || body.skip_verify),
      });
      sendJson(res, result.ok ? 200 : 422, result);
      return;
    }

    const taskReviewMatch = /^\/api\/tasks\/(\d+)\/review$/.exec(pathname);
    if (taskReviewMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const reviewer = identity.kind === 'member' ? identity.name : body.reviewer || 'human';
      const result = this.dispatcher.reviewQuest(Number(taskReviewMatch[1]), {
        reviewer,
        decision: body.decision || 'approve',
        note: body.note || '',
      });
      sendJson(res, 200, result);
      return;
    }

    const taskPatchMatch = /^\/api\/tasks\/(\d+)$/.exec(pathname);
    if (taskPatchMatch && method === 'PATCH') {
      const body = await readJsonBody(req);
      const task = this.store.updateTask(Number(taskPatchMatch[1]), body);
      sendJson(res, 200, { task });
      return;
    }

    // Interactive Approvals routes
    if (method === 'GET' && pathname === '/api/approvals') {
      const pendingOnly = reqUrl.searchParams.get('pending') === '1';
      sendJson(res, 200, { approvals: this.store.listApprovals({ pendingOnly }) });
      return;
    }

    const approvalResolveMatch = /^\/api\/approvals\/(\d+)\/resolve$/.exec(pathname);
    if (approvalResolveMatch && method === 'POST') {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      const approval = this.dispatcher.resolveApproval(Number(approvalResolveMatch[1]), body);
      sendJson(res, 200, { approval });
      return;
    }

    // Turns log
    if (method === 'GET' && pathname === '/api/turns') {
      const memberName = reqUrl.searchParams.get('member') || null;
      const limit = Math.min(200, Math.max(1, Number(reqUrl.searchParams.get('limit') || 50)));
      sendJson(res, 200, { turns: this.store.listTurns({ memberName, limit }) });
      return;
    }

    // Shared memory
    if (pathname === '/api/memory/shared') {
      if (method === 'GET') {
        sendJson(res, 200, this.store.getSharedMemory());
        return;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        try {
          const updated = this.store.writeSharedMemory({
            mode: body.mode || 'append',
            content: body.content,
            author: identity.kind === 'member' ? identity.name : 'human',
            expectedRev: body.expectedRev ?? null,
          });
          sendJson(res, 200, updated);
        } catch (err) {
          if (err.code === 'REV_CONFLICT') {
            sendJson(res, 409, {
              error: err.message,
              currentRev: err.currentRev,
              currentContent: err.currentContent,
            });
            return;
          }
          throw err;
        }
        return;
      }
    }

    // Private memory (strictly scoped to caller when authenticated as a member)
    if (pathname === '/api/memory/private') {
      const requested = reqUrl.searchParams.get('member');
      if (method === 'GET') {
        const target = identity.kind === 'member' ? identity.name : requested;
        if (!target) {
          sendJson(res, 400, { error: 'Query parameter ?member=<name> is required for human reads.' });
          return;
        }
        sendJson(res, 200, this.store.getPrivateMemory(target));
        return;
      }
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const target = identity.kind === 'member' ? identity.name : body.member || requested;
        if (!target) {
          sendJson(res, 400, { error: 'Field "member" is required for human private memory writes.' });
          return;
        }
        const updated = this.store.writePrivateMemory({
          memberName: target,
          mode: body.mode || 'append',
          content: body.content,
        });
        sendJson(res, 200, updated);
        return;
      }
    }

    // Reveal a file or folder directly in OS Finder / file manager (human only)
    if (method === 'POST' && pathname === '/api/reveal-file') {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      const memberPaths = this.store
        .listMembers({ includeKilled: false })
        .map((m) => m.workspacePath)
        .filter(Boolean);
      const revealed = revealInFinder(body.path || this.projectRoot, {
        projectRoot: this.projectRoot,
        memberPaths,
      });
      sendJson(res, 200, revealed);
      return;
    }

    // Open project root or a member's isolated worktree directly in Finder / external app (human only)
    if (method === 'POST' && pathname === '/api/open-workspace') {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      let targetPath = this.projectRoot;
      if (body.member) {
        const m = this.store.getMember(body.member);
        if (!m) {
          sendJson(res, 404, { error: `Member "@${body.member}" not found.` });
          return;
        }
        targetPath = m.workspacePath || this.projectRoot;
      }
      const opened = openInExternalApp(targetPath, body.app || 'auto');
      sendJson(res, 200, opened);
      return;
    }

    // Project Collaboration Charter (SWARM.md — similar to AGENTS.md)
    if (pathname === '/api/charter') {
      if (method === 'GET') {
        sendJson(res, 200, {
          charter: this.store.getProjectCharter(),
          defaultTemplate: DEFAULT_SWARM_CHARTER_TEMPLATE,
        });
        return;
      }
      if (method === 'PUT') {
        this._requireHuman(identity);
        const body = await readJsonBody(req);
        const charter = this.store.writeProjectCharter({
          content: body.content ?? '',
          location: body.location ?? null,
        });
        sendJson(res, 200, { charter });
        return;
      }
    }

    // Isolate parallel writable inherit members into Git worktrees (human only)
    if (method === 'POST' && pathname === '/api/worktrees/isolate') {
      this._requireHuman(identity);
      const body = await readJsonBody(req);
      const result = await this.dispatcher.isolateInheritWriters({
        initGit: Boolean(body.initGit),
      });
      const git = result.git || inspectGitRepo(this.projectRoot);
      sendJson(res, 200, {
        ok: true,
        isolated: result.isolated,
        git: {
          isGitRepo: git.isGitRepo,
          hasCommits: Boolean(git.headCommit),
          currentBranch: git.currentBranch,
        },
      });
      return;
    }

    // Shutdown endpoint (human only, used by `swarm-it stop`)
    if (method === 'POST' && pathname === '/api/shutdown') {
      this._requireHuman(identity);
      sendJson(res, 200, { stopping: true });
      setTimeout(() => this.stop(), 50);
      return;
    }

    sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
  }

  async start() {
    this.server = http.createServer((req, res) => {
      this._handleRequest(req, res).catch((err) => {
        const code = err.statusCode || 400;
        if (!res.headersSent) {
          sendJson(res, code, { error: err.message || 'Internal Server Error' });
        }
      });
    });

    const tryListen = (candidatePort) =>
      new Promise((resolve, reject) => {
        this.server.once('error', reject);
        this.server.listen(candidatePort, this.host, () => {
          this.server.removeListener('error', reject);
          resolve();
        });
      });

    if (this.autoPort && this.port > 0) {
      let bound = false;
      for (let p = this.port; p <= this.port + 50; p++) {
        try {
          await tryListen(p);
          bound = true;
          break;
        } catch (err) {
          if (err?.code !== 'EADDRINUSE') throw err;
        }
      }
      if (!bound) await tryListen(0);
    } else {
      await tryListen(this.port);
    }

    const addr = this.server.address();
    this.port = addr.port;
    this.url = `http://${this.host}:${this.port}`;

    this.store.recoverInterruptedTurns();

    const startedAt = new Date().toISOString();
    fs.writeFileSync(
      this.store.paths.runtimePath,
      JSON.stringify(
        {
          pid: process.pid,
          port: this.port,
          url: this.url,
          projectRoot: this.projectRoot,
          startedAt,
        },
        null,
        2
      ),
      'utf8'
    );

    registerProject({
      name: this.store.getSwarmState().swarmName,
      projectRoot: this.projectRoot,
      port: this.port,
      url: this.url,
      pid: process.pid,
      startedAt,
    });

    this.dispatcher.schedule();
    if (this.autoPort || this.port > 0) warmNativeFolderPicker();
    return { url: this.url, port: this.port };
  }

  async stop() {
    disposeFolderPicker();
    await this.dispatcher.shutdownAndWait(4000);
    this._unsubStore?.();
    this._unsubActivity?.();
    this._unsubStream?.();
    this._unsubContext?.();
    for (const res of this._sseClients) {
      try {
        res.end();
      } catch {
        // Ignore
      }
    }
    this._sseClients.clear();

    if (this.server) {
      await new Promise((resolve) => this.server.close(() => resolve()));
      this.server = null;
    }
    try {
      if (fs.existsSync(this.store.paths.runtimePath)) {
        const raw = JSON.parse(fs.readFileSync(this.store.paths.runtimePath, 'utf8'));
        if (raw.pid === process.pid) fs.unlinkSync(this.store.paths.runtimePath);
      }
    } catch {
      // Ignore cleanup errors
    }
    unregisterProject(this.projectRoot, process.pid);
    this.store.close();
    ACTIVE_HUB_ROOTS.delete(this.projectRoot);
  }
}
