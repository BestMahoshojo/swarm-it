import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getGlobalHomeDir() {
  return process.env.SWARM_IT_HOME
    ? path.resolve(process.env.SWARM_IT_HOME)
    : path.join(os.homedir(), '.swarm-it');
}

export function getProjectsRegistryDir() {
  return path.join(getGlobalHomeDir(), 'projects');
}

export function getLauncherFilePath() {
  return path.join(getGlobalHomeDir(), 'launcher.json');
}

export function getRecentDir() {
  return path.join(getGlobalHomeDir(), 'recent');
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function canonicalPath(p) {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function entryFilePath(projectRoot) {
  const root = canonicalPath(projectRoot);
  const hash = crypto.createHash('sha256').update(root).digest('hex').slice(0, 20);
  return path.join(getProjectsRegistryDir(), `${hash}.json`);
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

/**
 * List all live Swarm it Hubs across projects.
 * Each project owns its own file under ~/.swarm-it/projects/<hash>.json,
 * avoiding concurrent read-modify-write races when multiple Hubs start/stop together.
 */
export function listRunningProjects() {
  const dir = getProjectsRegistryDir();
  if (!fs.existsSync(dir)) return [];

  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }

  const live = [];
  for (const file of files) {
    const full = path.join(dir, file);
    let entry = null;
    try {
      entry = JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch {
      try {
        fs.unlinkSync(full);
      } catch {
        // Ignore concurrent delete
      }
      continue;
    }

    if (entry?.pid && isPidAlive(entry.pid) && entry.projectRoot && entry.url) {
      live.push(entry);
    } else {
      try {
        fs.unlinkSync(full);
      } catch {
        // Ignore concurrent delete
      }
    }
  }

  live.sort((a, b) => String(a.startedAt || '').localeCompare(String(b.startedAt || '')));
  return live;
}

export function registerProject({ name, projectRoot, port, url, pid, startedAt }) {
  const root = canonicalPath(projectRoot);
  const entry = {
    name: name || path.basename(root),
    projectRoot: root,
    port: Number(port),
    url,
    pid: Number(pid),
    startedAt: startedAt || new Date().toISOString(),
  };
  atomicWriteJson(entryFilePath(root), entry);
  recordRecentProject({ name: entry.name, projectRoot: root, lastOpenedAt: entry.startedAt });
  return entry;
}

export function recordRecentProject({ name, projectRoot, lastOpenedAt } = {}) {
  if (!projectRoot) return;
  const root = canonicalPath(projectRoot);
  const hash = crypto.createHash('sha256').update(root).digest('hex').slice(0, 20);
  const file = path.join(getRecentDir(), `${hash}.json`);
  try {
    atomicWriteJson(file, {
      name: name || path.basename(root),
      projectRoot: root,
      lastOpenedAt: lastOpenedAt || new Date().toISOString(),
    });
  } catch {
    // Non-fatal
  }
}

export function listRecentProjects() {
  const dir = getRecentDir();
  if (!fs.existsSync(dir)) return [];
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const running = listRunningProjects();
  const out = [];
  for (const f of files) {
    const full = path.join(dir, f);
    let item;
    try {
      item = JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch {
      continue;
    }
    if (!item?.projectRoot) continue;
    try {
      if (!fs.existsSync(item.projectRoot) || !fs.statSync(item.projectRoot).isDirectory()) {
        fs.unlinkSync(full);
        continue;
      }
    } catch {
      continue;
    }
    const root = canonicalPath(item.projectRoot);
    const live = running.find((r) => canonicalPath(r.projectRoot) === root);
    out.push({
      name: item.name || path.basename(root),
      projectRoot: root,
      lastOpenedAt: item.lastOpenedAt || '',
      alreadyRunning: Boolean(live),
      liveUrl: live?.url || null,
    });
  }
  out.sort((a, b) => String(b.lastOpenedAt || '').localeCompare(String(a.lastOpenedAt || '')));
  return out.slice(0, 30);
}

export function removeRecentProject(projectRoot) {
  if (!projectRoot) return;
  const root = canonicalPath(projectRoot);
  const hash = crypto.createHash('sha256').update(root).digest('hex').slice(0, 20);
  const file = path.join(getRecentDir(), `${hash}.json`);
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {
    // Ignore
  }
}

export function registerLauncher({ port, url, pid, startedAt, buildId = null }) {
  const entry = {
    port: Number(port),
    url,
    pid: Number(pid),
    buildId: buildId || null,
    startedAt: startedAt || new Date().toISOString(),
  };
  atomicWriteJson(getLauncherFilePath(), entry);
  return entry;
}

export function getRunningLauncher() {
  const file = getLauncherFilePath();
  if (!fs.existsSync(file)) return null;
  try {
    const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (entry?.pid && isPidAlive(entry.pid) && entry.url) return entry;
    fs.unlinkSync(file);
  } catch {
    try {
      fs.unlinkSync(file);
    } catch {
      // Ignore
    }
  }
  return null;
}

export function unregisterLauncher(pid = process.pid) {
  const file = getLauncherFilePath();
  try {
    if (!fs.existsSync(file)) return;
    const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (pid != null && existing?.pid && existing.pid !== pid) return;
    fs.unlinkSync(file);
  } catch {
    // Ignore
  }
}

export function unregisterProject(projectRoot, pid = process.pid) {
  const file = entryFilePath(projectRoot);
  try {
    if (!fs.existsSync(file)) return;
    if (pid != null) {
      const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (existing?.pid && existing.pid !== pid) return;
    }
    fs.unlinkSync(file);
  } catch {
    // Ignore cleanup errors
  }
}

export function findRunningProject(selector) {
  if (!selector) return null;
  const live = listRunningProjects();
  const trimmed = String(selector).trim();

  // 1. Exact path match
  const asPath = canonicalPath(trimmed);
  const byPath = live.find((p) => canonicalPath(p.projectRoot) === asPath);
  if (byPath) return byPath;

  // 2. Exact name match (case-insensitive)
  const lower = trimmed.toLowerCase();
  const byExactName = live.filter((p) => p.name.toLowerCase() === lower);
  if (byExactName.length === 1) return byExactName[0];
  if (byExactName.length > 1) {
    throw new Error(
      `Multiple running Swarm projects share name "${trimmed}". Specify full path instead:\n${byExactName.map((p) => `  - ${p.projectRoot} (${p.url})`).join('\n')}`
    );
  }

  // 3. Unique prefix match on name
  const byPrefix = live.filter((p) => p.name.toLowerCase().startsWith(lower));
  if (byPrefix.length === 1) return byPrefix[0];
  return null;
}
