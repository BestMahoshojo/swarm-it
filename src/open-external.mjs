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

/**
 * Detect installed official desktop apps / IDEs so users can inspect Git diffs & worktrees
 * directly inside VS Code, Antigravity, Codex, Cursor, or OS file manager instead of a cramped modal.
 */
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

export function openInExternalApp(targetPath, appId = 'auto') {
  const resolved = path.resolve(String(targetPath || ''));
  if (!resolved || !fs.existsSync(resolved)) {
    throw new Error(`Workspace path does not exist: ${resolved}`);
  }
  const available = detectExternalApps();
  const requested = String(appId || 'auto').trim().toLowerCase();
  const chosen =
    requested === 'auto'
      ? available[0]
      : available.find((a) => a.id === requested) || available[0];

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
    } else if (chosen.id === 'vscode' && hasBinary('code')) {
      spawnDetached('code', [resolved]);
    } else if (chosen.id === 'agy' && hasBinary('agy')) {
      spawnDetached('agy', [resolved]);
    } else if (chosen.id === 'cursor' && hasBinary('cursor')) {
      spawnDetached('cursor', [resolved]);
    } else {
      spawnDetached('open', [resolved]);
    }
  } else if (process.platform === 'win32') {
    if (chosen.id === 'vscode' && hasBinary('code')) spawnDetached('code', [resolved]);
    else if (chosen.id === 'cursor' && hasBinary('cursor')) spawnDetached('cursor', [resolved]);
    else spawnDetached('explorer', [resolved]);
  } else {
    if (chosen.id === 'vscode' && hasBinary('code')) spawnDetached('code', [resolved]);
    else if (chosen.id === 'agy' && hasBinary('agy')) spawnDetached('agy', [resolved]);
    else if (chosen.id === 'cursor' && hasBinary('cursor')) spawnDetached('cursor', [resolved]);
    else spawnDetached('xdg-open', [resolved]);
  }

  return {
    opened: true,
    app: chosen.id,
    label: chosen.label,
    path: resolved,
  };
}
