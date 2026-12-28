import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveApprovalMode, resolvePresetName } from './constants.mjs';
import { findRunningProject } from './registry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'swarm-it');

export function expandHomePath(rawPath) {
  const str = String(rawPath || '').trim();
  if (!str) return '';
  if (str === '~') return os.homedir();
  if (str.startsWith('~/') || str.startsWith('~\\')) {
    return path.join(os.homedir(), str.slice(2));
  }
  return str;
}

/**
 * Start a Swarm it Hub for `projectPath` as a detached background process,
 * wait until it registers in the global project registry, and return its live entry.
 * Reuses an already-running Hub for the same directory if one exists.
 */
export async function spawnDetachedProjectHub({
  projectPath,
  createDir = false,
  initGit = false,
  preset = 'empty',
  approvalMode = null,
  port = null,
  leader = null,
  importFrom = null,
  importSession = null,
  importTitle = '',
  allow = [],
  maxAutoDispatches = null,
  maxMembers = null,
  turnTimeoutSec = null,
  swarmGoal = '',
  isolateMemories = false,
  restricted = false,
  runtime = 'persistent',
  timeoutMs = 10000,
} = {}) {
  const expanded = expandHomePath(projectPath);
  if (!expanded) {
    const err = new Error('Project directory path is required.');
    err.statusCode = 400;
    throw err;
  }

  const resolved = path.resolve(expanded);
  if (!fs.existsSync(resolved)) {
    if (!createDir) {
      const err = new Error(
        `Directory does not exist: ${resolved} (enable "Create folder" to create it automatically).`
      );
      err.statusCode = 400;
      throw err;
    }
    fs.mkdirSync(resolved, { recursive: true });
  }

  if (!fs.statSync(resolved).isDirectory()) {
    const err = new Error(`Target path is not a directory: ${resolved}`);
    err.statusCode = 400;
    throw err;
  }

  const canonical = fs.realpathSync(resolved);

  if (initGit && !fs.existsSync(path.join(canonical, '.git'))) {
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: canonical, stdio: 'ignore' });
    } catch {
      try {
        execFileSync('git', ['init'], { cwd: canonical, stdio: 'ignore' });
      } catch {
        // Non-fatal when git is unavailable
      }
    }
  }

  const existing = findRunningProject(canonical);
  if (existing) {
    return { alreadyRunning: true, project: existing };
  }

  const normalizedPreset = resolvePresetName(preset || 'empty');
  const normalizedApproval = approvalMode ? resolveApprovalMode(approvalMode) : null;

  const args = [
    BIN_PATH,
    'up',
    canonical,
    '--foreground',
    '--no-open',
    '--preset',
    normalizedPreset,
    '--runtime',
    runtime || 'persistent',
  ];
  if (normalizedApproval) {
    args.push('--approval-mode', normalizedApproval);
  }
  if (importFrom === 'codex' || importFrom === 'agy') {
    args.push('--import-from', importFrom);
    if (importSession) args.push('--import-session', String(importSession));
    if (importTitle) args.push('--import-title', String(importTitle));
  }
  if (port != null && Number(port) > 0) {
    args.push('--port', String(Number(port)));
  }
  if (leader) {
    args.push('--leader', String(leader));
  }
  if (Array.isArray(allow)) {
    for (const spec of allow) {
      if (!spec) continue;
      const str = String(spec).trim();
      const modeMatch = /:((?:ro|rw))$/i.exec(str);
      const rawDir = modeMatch ? str.slice(0, -modeMatch[0].length) : str;
      const absDir = path.resolve(expandHomePath(rawDir));
      args.push('--allow', modeMatch ? `${absDir}${modeMatch[0].toLowerCase()}` : absDir);
    }
  }
  if (Number.isInteger(maxAutoDispatches) && maxAutoDispatches >= 1) {
    args.push('--max-hops', String(maxAutoDispatches));
  }
  if (Number.isInteger(maxMembers) && maxMembers >= 1) {
    args.push('--max-members', String(maxMembers));
  }
  if (Number.isInteger(turnTimeoutSec) && turnTimeoutSec >= 15) {
    args.push('--turn-timeout', String(turnTimeoutSec));
  }
  if (swarmGoal) {
    args.push('--goal', String(swarmGoal));
  }
  if (isolateMemories) args.push('--isolate-memories');
  if (restricted) args.push('--restricted');

  const errLogPath = path.join(
    os.tmpdir(),
    `swarm-it-spawn-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.log`
  );
  const errFd = fs.openSync(errLogPath, 'w');
  let child;
  try {
    child = spawn(process.execPath, args, {
      cwd: canonical,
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
      const live = findRunningProject(canonical);
      if (live) {
        started = true;
        return { alreadyRunning: false, project: live };
      }
      if (exitCode !== null) {
        const detail = readErrLog() || `Hub process exited with code ${exitCode}`;
        throw new Error(detail);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    const detail = readErrLog();
    throw new Error(
      detail
        ? `Timed out starting Swarm Hub: ${detail}`
        : `Timed out waiting for Swarm Hub to start for ${canonical}`
    );
  } finally {
    if (!started && exitCode === null && child?.pid) {
      try {
        process.kill(child.pid, 'SIGTERM');
      } catch {
        // Ignore if already exited
      }
    }
    child.removeAllListeners();
    child.unref();
    try {
      fs.unlinkSync(errLogPath);
    } catch {
      // Ignore cleanup errors
    }
  }
}
