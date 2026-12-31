import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR_NAME, getStatePaths } from './constants.mjs';

function runGit(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function inspectGitRepo(projectRoot) {
  try {
    const topLevel = runGit(projectRoot, ['rev-parse', '--show-toplevel']);
    const gitDir = runGit(projectRoot, ['rev-parse', '--git-dir']);
    let headCommit = null;
    try {
      headCommit = runGit(projectRoot, ['rev-parse', 'HEAD']);
    } catch {
      headCommit = null;
    }
    let currentBranch = null;
    try {
      currentBranch = runGit(projectRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    } catch {
      currentBranch = null;
    }
    return {
      isGitRepo: true,
      topLevel,
      gitDir: path.isAbsolute(gitDir) ? gitDir : path.resolve(projectRoot, gitDir),
      headCommit,
      currentBranch,
    };
  } catch {
    return {
      isGitRepo: false,
      topLevel: null,
      gitDir: null,
      headCommit: null,
      currentBranch: null,
    };
  }
}

/**
 * Add `.swarm-it/` to `.git/info/exclude` so Swarm It never pollutes git status or `.gitignore`.
 */
export function ensureGitExclude(projectRoot) {
  const info = inspectGitRepo(projectRoot);
  if (!info.isGitRepo || !info.gitDir) return false;
  const excludePath = path.join(info.gitDir, 'info', 'exclude');
  try {
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
    const entry = `${STATE_DIR_NAME}/`;
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    if (!lines.includes(entry) && !lines.includes(STATE_DIR_NAME)) {
      const suffix = existing.endsWith('\n') || existing === '' ? '' : '\n';
      fs.writeFileSync(excludePath, `${existing}${suffix}${entry}\n`, 'utf8');
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensure `projectRoot` is a Git repository with at least one commit and `.swarm-it/` excluded,
 * so multi-model isolated `git worktree` branches work immediately out of the box.
 */
export function ensureGitWorktreeReady(projectRoot) {
  let info = inspectGitRepo(projectRoot);
  if (!info.isGitRepo) {
    try {
      runGit(projectRoot, ['init', '-b', 'main']);
    } catch {
      runGit(projectRoot, ['init']);
    }
    info = inspectGitRepo(projectRoot);
  }
  ensureGitExclude(projectRoot);
  if (info.isGitRepo && !info.headCommit) {
    try {
      runGit(projectRoot, ['commit', '--allow-empty', '-m', 'chore: initial commit']);
    } catch {
      runGit(projectRoot, [
        '-c',
        'user.name=Swarm it',
        '-c',
        'user.email=swarm-it@local',
        'commit',
        '--allow-empty',
        '-m',
        'chore: initial commit',
      ]);
    }
    info = inspectGitRepo(projectRoot);
  }
  return info;
}

function toSafeWorktreeSlug(memberName) {
  const raw = String(memberName || 'member').trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9_-]{0,31}$/.test(raw)) return raw;
  const ascii = raw.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16);
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 6);
  return ascii ? `${ascii}-${hash}` : `m-${hash}`;
}

export function createMemberWorktree(projectRoot, memberName, { occupiedPaths = [] } = {}) {
  const info = inspectGitRepo(projectRoot);
  if (!info.isGitRepo) {
    throw new Error('Cannot create isolated worktree: project directory is not a Git repository.');
  }
  if (!info.headCommit) {
    throw new Error('Cannot create isolated worktree: repository has no commits yet. Make an initial commit or use workspace="inherit".');
  }

  const paths = getStatePaths(projectRoot);
  fs.mkdirSync(paths.worktreesDir, { recursive: true });

  const baseSlug = toSafeWorktreeSlug(memberName);
  const occupied = new Set(occupiedPaths.map((p) => path.resolve(p)));
  let dirLabel = baseSlug;
  let worktreePath = path.join(paths.worktreesDir, dirLabel);
  let suffix = 2;
  while (occupied.has(path.resolve(worktreePath))) {
    dirLabel = `${baseSlug}-${suffix++}`;
    worktreePath = path.join(paths.worktreesDir, dirLabel);
  }

  const shortId = info.headCommit.slice(0, 7);
  const branchName = `swarm-it/${dirLabel}-${shortId}`;

  // Reuse if already provisioned at the expected path
  if (fs.existsSync(worktreePath)) {
    const existingHead = runGit(worktreePath, ['rev-parse', 'HEAD']);
    const existingBranch = runGit(worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return {
      workspacePath: worktreePath,
      branchName: existingBranch,
      baseCommit: existingHead,
    };
  }

  // Delete stale branch name if it exists without a worktree
  try {
    runGit(projectRoot, ['rev-parse', '--verify', `refs/heads/${branchName}`]);
    // Branch exists; add suffix to avoid clobbering existing commits
    const uniqueBranch = `swarm-it/${baseSlug}-${Date.now().toString(36)}`;
    runGit(projectRoot, ['worktree', 'add', '-b', uniqueBranch, worktreePath, 'HEAD']);
    return { workspacePath: worktreePath, branchName: uniqueBranch, baseCommit: info.headCommit };
  } catch {
    // Branch does not exist yet
  }

  runGit(projectRoot, ['worktree', 'add', '-b', branchName, worktreePath, 'HEAD']);
  return {
    workspacePath: worktreePath,
    branchName,
    baseCommit: info.headCommit,
  };
}

export function getWorktreeStatusAndDiff(workspacePath, baseCommit = null) {
  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return { exists: false, dirty: false, status: '', diffStat: '', diff: '' };
  }
  const info = inspectGitRepo(workspacePath);
  if (!info.isGitRepo) {
    return { exists: true, dirty: false, status: '(not a git repo)', diffStat: '', diff: '' };
  }
  const status = runGit(workspacePath, ['status', '--short']);
  const compareRef = baseCommit || 'HEAD';
  let diffStat = '';
  let diff = '';
  try {
    diffStat = runGit(workspacePath, ['diff', '--stat', compareRef]);
    diff = runGit(workspacePath, ['diff', compareRef]);
  } catch {
    diffStat = runGit(workspacePath, ['diff', '--stat']);
    diff = runGit(workspacePath, ['diff']);
  }
  return {
    exists: true,
    dirty: status.length > 0,
    headCommit: info.headCommit,
    branch: info.currentBranch,
    status,
    diffStat,
    diff: diff.slice(0, 120_000),
  };
}

/**
 * Lightweight fingerprint of a worktree's current state (HEAD + porcelain status + numstat).
 * Used before/after a turn so Delivery Cards only attach when THAT turn actually produced changes.
 */
export function getWorktreeFingerprint(workspacePath) {
  if (!workspacePath || !fs.existsSync(workspacePath)) return '';
  const info = inspectGitRepo(workspacePath);
  if (!info.isGitRepo) return '';
  let porcelain = '';
  let numstat = '';
  try {
    porcelain = runGit(workspacePath, ['status', '--porcelain']);
  } catch {
    porcelain = '';
  }
  try {
    numstat = runGit(workspacePath, ['diff', '--numstat']);
  } catch {
    numstat = '';
  }
  return `${info.headCommit || ''}\n---\n${porcelain}\n---\n${numstat}`;
}

/**
 * Compute a concise, structured summary of changes in a member's worktree
 * (both committed changes since baseCommit and uncommitted/untracked files)
 * for inline Delivery Cards in the chat stream.
 */
export function summarizeWorktreeChanges(workspacePath, baseCommit = null) {
  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return { exists: false, hasChanges: false, fileCount: 0, additions: 0, deletions: 0, files: [] };
  }
  const info = inspectGitRepo(workspacePath);
  if (!info.isGitRepo) {
    return { exists: true, hasChanges: false, fileCount: 0, additions: 0, deletions: 0, files: [] };
  }

  const compareRef = baseCommit || 'HEAD';
  let commitsAhead = 0;
  if (baseCommit) {
    try {
      commitsAhead = Number(runGit(workspacePath, ['rev-list', '--count', `${baseCommit}..HEAD`]) || 0);
    } catch {
      commitsAhead = 0;
    }
  }

  const fileMap = new Map();
  let numstatRaw = '';
  try {
    numstatRaw = runGit(workspacePath, ['diff', '--numstat', compareRef]);
  } catch {
    try {
      numstatRaw = runGit(workspacePath, ['diff', '--numstat']);
    } catch {
      numstatRaw = '';
    }
  }

  for (const line of numstatRaw.split(/\r?\n/).filter(Boolean)) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const add = parts[0] === '-' ? 0 : Number(parts[0]) || 0;
    const del = parts[1] === '-' ? 0 : Number(parts[1]) || 0;
    const filePath = parts.slice(2).join('\t').trim();
    if (!filePath) continue;
    fileMap.set(filePath, { path: filePath, status: 'M', additions: add, deletions: del });
  }

  const porcelain = runGit(workspacePath, ['status', '--porcelain']);
  const dirty = porcelain.length > 0;
  for (const line of porcelain.split(/\r?\n/).filter(Boolean)) {
    const code = line.slice(0, 2);
    const filePath = line.slice(3).trim();
    if (!filePath) continue;
    if (code === '??') {
      let lineCount = 0;
      try {
        const full = path.join(workspacePath, filePath);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          const content = fs.readFileSync(full, 'utf8');
          lineCount = content ? content.split(/\r?\n/).length : 0;
        }
      } catch {
        lineCount = 0;
      }
      if (!fileMap.has(filePath)) {
        fileMap.set(filePath, { path: filePath, status: 'A', additions: lineCount, deletions: 0 });
      }
    } else if (fileMap.has(filePath)) {
      const existing = fileMap.get(filePath);
      existing.status = code.trim() || existing.status;
    } else {
      fileMap.set(filePath, { path: filePath, status: code.trim() || 'M', additions: 0, deletions: 0 });
    }
  }

  const files = [...fileMap.values()];
  const additions = files.reduce((s, f) => s + (f.additions || 0), 0);
  const deletions = files.reduce((s, f) => s + (f.deletions || 0), 0);
  const hasChanges = files.length > 0 || commitsAhead > 0 || dirty;

  return {
    exists: true,
    hasChanges,
    branch: info.currentBranch,
    dirty,
    commitsAhead,
    fileCount: files.length,
    additions,
    deletions,
    files: files.slice(0, 12),
  };
}

/**
 * Run a deterministic project verification command (e.g. `npm test`, `pytest`)
 * inside the target workspace/worktree and return structured pass/fail evidence.
 */
export function runWorktreeVerification(workspacePath, command, { timeoutMs = 120000 } = {}) {
  const cmd = String(command || '').trim();
  if (!cmd) throw new Error('No verification command configured.');
  if (!workspacePath || !fs.existsSync(workspacePath)) {
    throw new Error(`Workspace directory does not exist: ${workspacePath}`);
  }

  const started = Date.now();
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const child = spawn(isWin ? 'cmd' : '/bin/sh', isWin ? ['/c', cmd] : ['-lc', cmd], {
      cwd: workspacePath,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let output = '';
    let timedOut = false;
    const append = (chunk) => {
      output += String(chunk || '');
      if (output.length > 16000) output = output.slice(-16000);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }, 1500).unref?.();
    }, timeoutMs);
    timer.unref?.();

    const finish = (exitCode) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      const tail = output.trim().slice(-2400);
      resolve({
        ok: !timedOut && exitCode === 0,
        exitCode: exitCode ?? (timedOut ? 124 : 1),
        durationMs,
        command: cmd,
        outputTail: tail,
        timedOut,
        ranAt: new Date().toISOString(),
      });
    };

    child.on('error', (err) => {
      append(`\n${err.message}`);
      finish(1);
    });
    child.on('close', (code) => finish(code));
  });
}

export function removeMemberWorktree(projectRoot, workspacePath, { force = false } = {}) {
  if (!workspacePath || !fs.existsSync(workspacePath)) return { removed: false, reason: 'missing' };
  const status = getWorktreeStatusAndDiff(workspacePath);
  if (status.dirty && !force) {
    return {
      removed: false,
      preservedDirty: true,
      reason: 'Worktree has uncommitted changes; preserved on disk. Pass force=true to discard.',
    };
  }
  const args = ['worktree', 'remove'];
  if (force) args.push('--force');
  args.push(workspacePath);
  runGit(projectRoot, args);
  return { removed: true };
}

export function mergeMemberWorktree(projectRoot, member) {
  if (!member || member.workspaceMode !== 'worktree' || !member.branchName) {
    throw new Error('Member does not have an isolated worktree branch to merge.');
  }
  const wtStatus = getWorktreeStatusAndDiff(member.workspacePath, member.baseCommit);
  if (wtStatus.dirty) {
    throw new Error(
      `Worktree for @${member.name} has uncommitted changes. Ask @${member.name} to commit (or commit inside ${member.workspacePath}) before merging.`
    );
  }
  const mainStatus = runGit(projectRoot, ['status', '--short']);
  if (mainStatus) {
    throw new Error('Main workspace has uncommitted changes. Commit or stash them before merging a worktree branch.');
  }
  const output = runGit(projectRoot, [
    'merge',
    '--no-ff',
    member.branchName,
    '-m',
    `Merge swarm-it member @${member.name} (${member.branchName})`,
  ]);
  return { merged: true, branchName: member.branchName, output };
}

function directorySizeBytes(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      try {
        if (ent.isSymbolicLink()) continue;
        if (ent.isDirectory()) stack.push(full);
        else total += fs.statSync(full).size;
      } catch {
        // Ignore transient files
      }
    }
  }
  return total;
}

export function measureStateDiskUsage(projectRoot) {
  const paths = getStatePaths(projectRoot);
  const worktrees = [];
  if (fs.existsSync(paths.worktreesDir)) {
    for (const name of fs.readdirSync(paths.worktreesDir)) {
      const full = path.join(paths.worktreesDir, name);
      if (fs.statSync(full).isDirectory()) {
        worktrees.push({ name, path: full, bytes: directorySizeBytes(full) });
      }
    }
  }
  return {
    stateDir: paths.stateDir,
    totalBytes: directorySizeBytes(paths.stateDir),
    logsBytes: directorySizeBytes(paths.logsDir),
    worktrees,
  };
}

export function pruneCleanWorktrees(projectRoot, members = [], { force = false } = {}) {
  const paths = getStatePaths(projectRoot);
  const activeNames = new Set(
    members.filter((m) => m.status !== 'killed').map((m) => m.name)
  );
  const removed = [];
  const skipped = [];

  if (fs.existsSync(paths.worktreesDir)) {
    for (const name of fs.readdirSync(paths.worktreesDir)) {
      const full = path.join(paths.worktreesDir, name);
      if (!fs.statSync(full).isDirectory()) continue;
      if (activeNames.has(name)) {
        skipped.push({ name, reason: 'member still active/waiting' });
        continue;
      }
      try {
        const res = removeMemberWorktree(projectRoot, full, { force });
        if (res.removed) removed.push(name);
        else skipped.push({ name, reason: res.reason });
      } catch (err) {
        skipped.push({ name, reason: err.message });
      }
    }
  }

  try {
    runGit(projectRoot, ['worktree', 'prune']);
  } catch {
    // Non-git or nothing to prune
  }
  return { removed, skipped };
}
