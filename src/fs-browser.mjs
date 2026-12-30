import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_STAT_PROBES = 300;

function expandHome(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s) return '';
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    return path.join(os.homedir(), s.slice(2));
  }
  return s;
}

function resolveStartDir(rawPath, fallbackPath = null) {
  const candidates = [expandHome(rawPath), expandHome(fallbackPath), os.homedir(), '/'];
  for (const cand of candidates) {
    if (!cand) continue;
    const abs = path.resolve(cand);
    try {
      const st = fs.statSync(abs);
      if (st.isDirectory()) return abs;
      if (st.isFile()) {
        const parent = path.dirname(abs);
        if (fs.existsSync(parent)) return parent;
      }
    } catch {
      // Try next candidate
    }
  }
  return os.homedir();
}

function buildBreadcrumbs(dirPath) {
  const parsed = path.parse(dirPath);
  const root = parsed.root || '/';
  const rest = dirPath.slice(root.length).split(path.sep).filter(Boolean);
  const crumbs = [{ name: root === '/' ? '/' : root.replace(/\\+$/, ''), path: root }];
  let acc = root;
  for (const seg of rest) {
    acc = path.join(acc, seg);
    crumbs.push({ name: seg, path: acc });
  }
  return crumbs;
}

function buildShortcuts({ defaultPath = null } = {}) {
  const home = os.homedir();
  const candidates = [
    { id: 'home', label: 'Home', labelZh: '主目录', path: home, icon: 'home' },
    { id: 'desktop', label: 'Desktop', labelZh: '桌面', path: path.join(home, 'Desktop'), icon: 'desktop' },
    { id: 'documents', label: 'Documents', labelZh: '文稿', path: path.join(home, 'Documents'), icon: 'docs' },
    { id: 'downloads', label: 'Downloads', labelZh: '下载', path: path.join(home, 'Downloads'), icon: 'downloads' },
  ];
  if (defaultPath) {
    const abs = path.resolve(expandHome(defaultPath));
    if (abs !== home && !candidates.some((c) => c.path === abs)) {
      candidates.splice(1, 0, {
        id: 'workspace',
        label: path.basename(abs) || abs,
        labelZh: path.basename(abs) || abs,
        path: abs,
        icon: 'folder',
      });
    }
  }
  if (process.platform === 'darwin') {
    candidates.push({ id: 'volumes', label: 'Volumes', labelZh: '磁盘卷宗', path: '/Volumes', icon: 'drive' });
  }
  candidates.push({ id: 'root', label: 'Root (/)', labelZh: '根目录 (/)', path: path.parse(home).root || '/', icon: 'drive' });

  const seen = new Set();
  const out = [];
  for (const item of candidates) {
    if (!item.path || seen.has(item.path)) continue;
    try {
      if (fs.statSync(item.path).isDirectory()) {
        seen.add(item.path);
        out.push(item);
      }
    } catch {
      // Skip inaccessible shortcut
    }
  }
  return out;
}

/**
 * Fast, synchronous local folder listing for the in-app Finder-style directory picker.
 * Typically completes in 1-8ms with zero OS focus jump or XPC cold-start delay.
 */
export function listDirectoryForPicker(
  rawPath = null,
  { defaultPath = null, showHidden = false, recentProjects = [] } = {}
) {
  const dirPath = resolveStartDir(rawPath, defaultPath);
  const parent = path.dirname(dirPath);
  const parentPath = parent !== dirPath ? parent : null;

  let dirents;
  try {
    dirents = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (err) {
    const e = new Error(`Cannot open "${dirPath}": ${err.code || err.message}`);
    e.statusCode = err.code === 'EACCES' || err.code === 'EPERM' ? 403 : 400;
    throw e;
  }

  const dirs = [];
  for (const d of dirents) {
    if (!showHidden && d.name.startsWith('.')) continue;
    let isDir = d.isDirectory();
    if (!isDir && d.isSymbolicLink()) {
      try {
        isDir = fs.statSync(path.join(dirPath, d.name)).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    dirs.push(d.name);
  }

  dirs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  const probeBadges = dirs.length <= MAX_STAT_PROBES;
  const entries = dirs.map((name) => {
    const fullPath = path.join(dirPath, name);
    let isGit = false;
    let hasSwarm = false;
    if (probeBadges) {
      try {
        isGit = fs.existsSync(path.join(fullPath, '.git'));
        hasSwarm = fs.existsSync(path.join(fullPath, '.swarm-it'));
      } catch {
        // Ignore badge probe errors
      }
    }
    return { name, path: fullPath, isGit, hasSwarm };
  });

  const recent = [];
  const seenRecent = new Set();
  for (const item of recentProjects || []) {
    const p = item?.projectRoot ? path.resolve(String(item.projectRoot)) : null;
    if (!p || seenRecent.has(p)) continue;
    try {
      if (fs.statSync(p).isDirectory()) {
        seenRecent.add(p);
        recent.push({ name: item.name || path.basename(p), path: p });
        if (recent.length >= 6) break;
      }
    } catch {
      // Skip removed dirs
    }
  }

  return {
    path: dirPath,
    name: path.basename(dirPath) || dirPath,
    parentPath,
    homePath: os.homedir(),
    isGit: fs.existsSync(path.join(dirPath, '.git')),
    hasSwarm: fs.existsSync(path.join(dirPath, '.swarm-it')),
    breadcrumbs: buildBreadcrumbs(dirPath),
    shortcuts: buildShortcuts({ defaultPath }),
    recent,
    entries,
  };
}

/**
 * Create a single-level folder inside `parentPath` from the in-app folder picker.
 */
export function createDirectoryForPicker(parentPath, folderName) {
  const cleanParent = resolveStartDir(parentPath);
  const cleanName = String(folderName || '').trim();
  if (!cleanName) {
    const err = new Error('Folder name cannot be empty.');
    err.statusCode = 400;
    throw err;
  }
  if (
    cleanName === '.' ||
    cleanName === '..' ||
    cleanName.includes('/') ||
    cleanName.includes('\\') ||
    cleanName.includes('\0')
  ) {
    const err = new Error('Folder name must be a single valid directory name without path separators.');
    err.statusCode = 400;
    throw err;
  }

  const targetPath = path.join(cleanParent, cleanName);
  if (fs.existsSync(targetPath)) {
    const err = new Error(`"${cleanName}" already exists in this folder.`);
    err.statusCode = 409;
    throw err;
  }

  fs.mkdirSync(targetPath, { recursive: false });
  return { name: cleanName, path: targetPath, parentPath: cleanParent };
}
