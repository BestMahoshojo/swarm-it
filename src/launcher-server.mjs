import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { disposeFolderPicker, pickNativeFolder, warmNativeFolderPicker } from './folder-picker.mjs';
import { createDirectoryForPicker, listDirectoryForPicker } from './fs-browser.mjs';
import { discoverImportableProjects } from './importer.mjs';
import { spawnDetachedProjectHub } from './launcher.mjs';
import {
  findRunningProject,
  getRunningLauncher,
  listRecentProjects,
  listRunningProjects,
  recordRecentProject,
  registerLauncher,
  removeRecentProject,
  unregisterLauncher,
} from './registry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'swarm-it');

function computeLauncherBuildId() {
  const h = crypto.createHash('sha1');
  for (const rel of ['launcher-server.mjs', 'folder-picker.mjs', 'fs-browser.mjs', 'importer.mjs']) {
    try {
      h.update(fs.readFileSync(path.join(__dirname, rel)));
    } catch {
      // Ignore missing optional file
    }
  }
  return h.digest('hex').slice(0, 12);
}

const LAUNCHER_BUILD_ID = computeLauncherBuildId();

async function stopStaleLauncher(existing) {
  if (!existing?.url) return;
  try {
    await fetch(`${existing.url}/api/shutdown`, { method: 'POST' });
  } catch {
    // Fallback to SIGTERM if HTTP shutdown unavailable
    try {
      if (existing.pid) process.kill(existing.pid, 'SIGTERM');
    } catch {
      // Ignore
    }
  }
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const cur = getRunningLauncher();
    if (!cur || cur.pid !== existing.pid) return;
    await new Promise((r) => setTimeout(r, 60));
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

async function readJsonBody(req, maxBytes = 1024 * 1024) {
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
  return JSON.parse(raw);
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
  const rel = urlPathname === '/' ? 'welcome.html' : urlPathname.replace(/^\/+/, '');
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

/**
 * Lightweight VS Code-style Welcome / Project Launcher Hub.
 * Does NOT create `.swarm-it/` in any project directory until the user explicitly opens, creates, or imports one.
 */
export class SwarmLauncherServer {
  constructor(options = {}) {
    this.port = options.port ?? 4779;
    this.autoPort = options.autoPort !== false;
    this.host = '127.0.0.1';
    this.defaultCwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
    this.url = '';
    this.server = null;
  }

  async _handleRequest(req, res) {
    const reqUrl = new URL(req.url || '/', this.url || 'http://127.0.0.1');
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';

    if (!pathname.startsWith('/api/')) {
      if (method === 'GET' && serveStaticFile(res, pathname)) return;
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    if (method === 'GET' && pathname === '/api/launcher/state') {
      const source = reqUrl.searchParams.get('source') || 'all';
      sendJson(res, 200, {
        url: this.url,
        cwd: this.defaultCwd,
        homeDir: os.homedir(),
        runningProjects: listRunningProjects(),
        recentProjects: listRecentProjects(),
        discoveredProjects: discoverImportableProjects({ source }),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/fs/list') {
      const targetPath = reqUrl.searchParams.get('path') || null;
      const showHidden = reqUrl.searchParams.get('hidden') === '1' || reqUrl.searchParams.get('hidden') === 'true';
      const data = listDirectoryForPicker(targetPath, {
        defaultPath: this.defaultCwd,
        showHidden,
        recentProjects: listRecentProjects(),
      });
      sendJson(res, 200, data);
      return;
    }

    if (method === 'POST' && pathname === '/api/fs/mkdir') {
      const body = await readJsonBody(req);
      const created = createDirectoryForPicker(body.parentPath || body.path || this.defaultCwd, body.name);
      sendJson(res, 201, created);
      return;
    }

    if (method === 'POST' && pathname === '/api/pick-folder') {
      const body = await readJsonBody(req);
      const picked = await pickNativeFolder({
        prompt: body.prompt || 'Select Project Folder',
        defaultPath: body.defaultPath || this.defaultCwd,
      });
      sendJson(res, 200, picked);
      return;
    }

    if (method === 'POST' && pathname === '/api/launcher/rename') {
      const body = await readJsonBody(req);
      const newName = String(body.name || '').trim().slice(0, 80);
      const projectRoot = body.projectRoot ? path.resolve(String(body.projectRoot)) : null;
      if (!newName || !projectRoot) {
        sendJson(res, 400, { error: 'projectRoot and name are required.' });
        return;
      }
      const live = findRunningProject(projectRoot);
      if (live?.url) {
        const patchRes = await fetch(`${live.url}/api/swarm`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ swarmName: newName }),
        });
        if (!patchRes.ok) {
          const errJson = await patchRes.json().catch(() => ({}));
          sendJson(res, 502, { error: errJson.error || `Failed to rename running project (HTTP ${patchRes.status})` });
          return;
        }
      } else {
        recordRecentProject({ projectRoot, name: newName });
      }
      sendJson(res, 200, {
        ok: true,
        runningProjects: listRunningProjects(),
        recentProjects: listRecentProjects(),
      });
      return;
    }

    if (method === 'DELETE' && pathname === '/api/launcher/recent') {
      const body = await readJsonBody(req);
      removeRecentProject(body.projectRoot);
      sendJson(res, 200, { ok: true, recentProjects: listRecentProjects() });
      return;
    }

    if (method === 'GET' && pathname === '/api/projects') {
      sendJson(res, 200, { projects: listRunningProjects() });
      return;
    }

    if (method === 'GET' && pathname === '/api/projects/discover') {
      const source = reqUrl.searchParams.get('source') || 'all';
      sendJson(res, 200, discoverImportableProjects({ source }));
      return;
    }

    if (method === 'POST' && (pathname === '/api/projects/spawn' || pathname === '/api/projects/import')) {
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
      sendJson(res, result.alreadyRunning ? 200 : 201, {
        ok: true,
        ...result,
        projects: listRunningProjects(),
        recentProjects: listRecentProjects(),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/projects/stop') {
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
          error: `Project registry changed (expected pid ${body.pid}, live pid ${target.pid}).`,
        });
        return;
      }
      const shutRes = await fetch(`${target.url}/api/shutdown`, { method: 'POST' });
      if (!shutRes.ok) {
        sendJson(res, 502, { error: `Remote Hub rejected shutdown (HTTP ${shutRes.status})` });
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
        projects: listRunningProjects(),
        recentProjects: listRecentProjects(),
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/shutdown') {
      sendJson(res, 200, { stopping: true });
      setTimeout(() => this.stop(), 50);
      return;
    }

    sendJson(res, 404, { error: `Unknown Launcher API route: ${method} ${pathname}` });
  }

  async start() {
    const existing = getRunningLauncher();
    if (existing && existing.pid !== process.pid) {
      if (existing.buildId === LAUNCHER_BUILD_ID) {
        this.port = existing.port;
        this.url = existing.url;
        return { url: this.url, port: this.port, reused: true };
      }
      await stopStaleLauncher(existing);
    }

    this.server = http.createServer((req, res) => {
      this._handleRequest(req, res).catch((err) => {
        const code = err.statusCode || 400;
        if (!res.headersSent) sendJson(res, code, { error: err.message || 'Internal Error' });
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
          // If a concurrent launcher just won port 4779, reuse it instead of starting a duplicate
          const raced = getRunningLauncher();
          if (raced && raced.pid !== process.pid) {
            this.server = null;
            this.port = raced.port;
            this.url = raced.url;
            return { url: this.url, port: this.port, reused: true };
          }
        }
      }
      if (!bound) await tryListen(0);
    } else {
      await tryListen(this.port);
    }

    const addr = this.server.address();
    this.port = addr.port;
    this.url = `http://${this.host}:${this.port}`;

    registerLauncher({
      port: this.port,
      url: this.url,
      pid: process.pid,
      buildId: LAUNCHER_BUILD_ID,
      startedAt: new Date().toISOString(),
    });
    if (this.port > 0) warmNativeFolderPicker();
    return { url: this.url, port: this.port };
  }

  async stop() {
    disposeFolderPicker();
    if (this.server) {
      await new Promise((resolve) => this.server.close(() => resolve()));
      this.server = null;
    }
    unregisterLauncher(process.pid);
  }
}

/**
 * Start (or reuse) the detached Welcome Launcher server in background.
 */
export async function spawnDetachedLauncher({ cwd = process.cwd(), port = null, timeoutMs = 8000 } = {}) {
  const existing = getRunningLauncher();
  if (existing) {
    if (existing.buildId === LAUNCHER_BUILD_ID) {
      return { alreadyRunning: true, launcher: existing };
    }
    await stopStaleLauncher(existing);
  }

  const args = [BIN_PATH, 'home', '--foreground', '--no-open'];
  if (port != null && Number(port) > 0) args.push('--port', String(Number(port)));

  const errLogPath = path.join(
    os.tmpdir(),
    `swarm-it-launcher-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.log`
  );
  const errFd = fs.openSync(errLogPath, 'w');
  let child;
  try {
    child = spawn(process.execPath, args, {
      cwd: path.resolve(cwd),
      detached: true,
      stdio: ['ignore', 'ignore', errFd],
      env: { ...process.env },
    });
  } finally {
    try {
      fs.closeSync(errFd);
    } catch {
      // Ignore
    }
  }

  let exitCode = null;
  let spawnErr = null;
  child.once('error', (err) => {
    spawnErr = err;
  });
  child.once('exit', (code) => {
    exitCode = code ?? 1;
  });

  const readErrLog = () => {
    try {
      return fs.existsSync(errLogPath) ? fs.readFileSync(errLogPath, 'utf8').trim() : '';
    } catch {
      return '';
    }
  };

  let started = false;
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      if (spawnErr) throw spawnErr;
      const live = getRunningLauncher();
      if (live) {
        started = true;
        return { alreadyRunning: false, launcher: live };
      }
      if (exitCode !== null) {
        throw new Error(readErrLog() || `Launcher exited with code ${exitCode}`);
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    throw new Error(readErrLog() || 'Timed out waiting for Swarm it Welcome Launcher to start.');
  } finally {
    if (!started && exitCode === null && child?.pid) {
      try {
        process.kill(child.pid, 'SIGTERM');
      } catch {
        // Ignore
      }
    }
    child.removeAllListeners();
    child.unref();
    try {
      fs.unlinkSync(errLogPath);
    } catch {
      // Ignore
    }
  }
}
