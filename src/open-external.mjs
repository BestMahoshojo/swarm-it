import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function hasBinary(cmd) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function hasMacApp(appName) {
  if (process.platform !== 'darwin') return false;
  return (
    fs.existsSync(path.join('/Applications', `${appName}.app`)) ||
    fs.existsSync(path.join(os.homedir(), 'Applications', `${appName}.app`))
  );
}

export function detectExternalApps() {
  const apps = [];
  if (hasMacApp('Visual Studio Code') || hasBinary('code')) {
    apps.push({ id: 'vscode', label: 'VS Code' });
  }
  if (hasMacApp('Antigravity') || hasBinary('agy')) {
    apps.push({ id: 'agy', label: 'Antigravity' });
  }
  if (hasMacApp('Codex')) {
    apps.push({ id: 'codex', label: 'Codex' });
  }
  if (hasMacApp('Cursor') || hasBinary('cursor')) {
    apps.push({ id: 'cursor', label: 'Cursor' });
  }
  apps.push({
    id: 'finder',
    label: process.platform === 'darwin' ? 'Finder' : process.platform === 'win32' ? 'Explorer' : 'Files',
  });
  return apps;
}

function spawnDetached(cmd, args) {
  const child = spawn(cmd, args, {
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', () => {});
  child.unref();
}

export function openInExternalApp(targetPath, appId = 'finder') {
  const resolved = path.resolve(String(targetPath || ''));
  if (!resolved || !fs.existsSync(resolved)) {
    throw new Error(`Workspace path does not exist: ${resolved}`);
  }
  const available = detectExternalApps();
  const requested = String(appId || 'finder').trim().toLowerCase();
  const chosen =
    requested === 'auto'
      ? available[0]
      : available.find((a) => a.id === requested) || available[available.length - 1];

  if (process.platform === 'darwin') {
    const macAppNames = {
      vscode: 'Visual Studio Code',
      agy: 'Antigravity',
      codex: 'Codex',
      cursor: 'Cursor',
    };
    const appName = macAppNames[chosen.id];
    if (appName && hasMacApp(appName)) {
      spawnDetached('open', ['-a', appName, resolved]);
    } else {
      spawnDetached('open', [resolved]);
    }
  } else if (process.platform === 'win32') {
    spawnDetached('explorer', [resolved]);
  } else {
    spawnDetached('xdg-open', [resolved]);
  }

  return {
    opened: true,
    app: chosen.id,
    label: chosen.label,
    path: resolved,
  };
}

/**
 * Resolve a clicked chat file link (`file:///...`, absolute path, `~/...`, or project/worktree-relative path)
 * into a concrete existing local filesystem path so Finder can reveal it directly.
 */
export function resolveLocalFilePath(rawPath, { projectRoot = null, memberPaths = [] } = {}) {
  let clean = String(rawPath || '').trim();
  if (!clean) return { exists: false, resolvedPath: null, isDirectory: false };
  if (/^file:\/\//i.test(clean)) {
    clean = clean.replace(/^file:\/\//i, '');
    try {
      clean = decodeURIComponent(clean);
    } catch {
      // Keep raw decoded fallback
    }
  }
  // Strip optional line/column anchor like `#L10-L20` or `:42:10`
  clean = clean.replace(/#L?\d+(?:-L?\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '').trim();
  if (!clean) return { exists: false, resolvedPath: null, isDirectory: false };

  if (clean === '~') clean = os.homedir();
  else if (clean.startsWith('~/') || clean.startsWith('~\\')) {
    clean = path.join(os.homedir(), clean.slice(2));
  }

  const candidates = [];
  if (path.isAbsolute(clean)) {
    candidates.push(path.resolve(clean));
  } else {
    if (projectRoot) {
      candidates.push(path.resolve(projectRoot, clean));
      candidates.push(path.resolve(projectRoot, '.swarm-it', 'memory', clean));
      candidates.push(path.resolve(projectRoot, '.swarm-it', clean));
    }
    for (const mp of memberPaths || []) {
      if (mp) candidates.push(path.resolve(mp, clean));
    }
  }

  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand)) {
        const stat = fs.statSync(cand);
        return { exists: true, resolvedPath: cand, isDirectory: stat.isDirectory() };
      }
    } catch {
      // Try next candidate
    }
  }
  return { exists: false, resolvedPath: candidates[0] || clean, isDirectory: false };
}

/**
 * Reveal a file directly inside OS Finder (`open -R` on macOS, `explorer /select,` on Windows)
 * or open the folder if the target is a directory.
 */
export function revealInFinder(rawPath, { projectRoot = null, memberPaths = [] } = {}) {
  const { exists, resolvedPath, isDirectory } = resolveLocalFilePath(rawPath, {
    projectRoot,
    memberPaths,
  });
  if (!exists || !resolvedPath) {
    const err = new Error(`File not found on disk: ${rawPath}`);
    err.statusCode = 404;
    throw err;
  }
  if (process.platform === 'darwin') {
    spawnDetached('open', isDirectory ? [resolvedPath] : ['-R', resolvedPath]);
  } else if (process.platform === 'win32') {
    spawnDetached('explorer', isDirectory ? [resolvedPath] : [`/select,${resolvedPath}`]);
  } else {
    spawnDetached('xdg-open', [isDirectory ? resolvedPath : path.dirname(resolvedPath)]);
  }
  return {
    revealed: true,
    path: resolvedPath,
    isDirectory,
  };
}
