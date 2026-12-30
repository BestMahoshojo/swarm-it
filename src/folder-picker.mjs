import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let activePickerPromise = null;

function runExecFile(bin, args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function escapeAppleScriptString(str) {
  return String(str || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function pickFolderMacJxa({ prompt, defaultPath }) {
  const resolvedDefault = defaultPath && fs.existsSync(defaultPath) ? path.resolve(defaultPath) : os.homedir();
  const safePrompt = JSON.stringify(String(prompt || 'Select Project Folder'));
  const safeDefault = JSON.stringify(resolvedDefault);
  const jxa = `
ObjC.import('AppKit');
const app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
app.activateIgnoringOtherApps(true);
const panel = $.NSOpenPanel.openPanel;
panel.canChooseDirectories = true;
panel.canChooseFiles = false;
panel.canCreateDirectories = true;
panel.allowsMultipleSelection = false;
panel.message = $(${safePrompt});
panel.directoryURL = $.NSURL.fileURLWithPath($(${safeDefault}));
panel.orderFrontRegardless();
const resp = Number(panel.runModal);
resp === 1 && panel.URL ? ObjC.unwrap(panel.URL.path) : '';
`;
  const { stdout } = await runExecFile('osascript', ['-l', 'JavaScript', '-e', jxa]);
  const picked = stdout.trim();
  if (!picked) return { cancelled: true, path: null };
  return { cancelled: false, path: path.resolve(picked) };
}

async function pickFolderMacAppleScript({ prompt, defaultPath }) {
  const safePrompt = escapeAppleScriptString(prompt || 'Select Project Folder');
  const resolvedDefault = defaultPath && fs.existsSync(defaultPath) ? path.resolve(defaultPath) : os.homedir();
  const safeDefault = escapeAppleScriptString(resolvedDefault);
  const script = [
    'activate',
    `POSIX path of (choose folder with prompt "${safePrompt}" default location (POSIX file "${safeDefault}"))`,
  ];
  try {
    const { stdout } = await runExecFile('osascript', ['-e', script[0], '-e', script[1]]);
    const picked = stdout.trim();
    if (!picked) return { cancelled: true, path: null };
    return { cancelled: false, path: path.resolve(picked) };
  } catch (err) {
    const stderr = String(err?.stderr || err?.message || '');
    if (/-128|User canceled/i.test(stderr)) {
      return { cancelled: true, path: null };
    }
    throw new Error(`Failed to open macOS folder picker: ${stderr.trim() || err.message}`);
  }
}

async function pickFolderMac({ prompt, defaultPath }) {
  try {
    return await pickFolderMacJxa({ prompt, defaultPath });
  } catch {
    return await pickFolderMacAppleScript({ prompt, defaultPath });
  }
}

async function pickFolderLinux({ prompt, defaultPath }) {
  const startDir = defaultPath && fs.existsSync(defaultPath) ? path.resolve(defaultPath) : os.homedir();
  try {
    const { stdout } = await runExecFile('zenity', [
      '--file-selection',
      '--directory',
      '--title',
      prompt || 'Select Project Folder',
      '--filename',
      `${startDir}/`,
    ]);
    const picked = stdout.trim();
    return picked ? { cancelled: false, path: path.resolve(picked) } : { cancelled: true, path: null };
  } catch (err) {
    if (err?.code === 1) return { cancelled: true, path: null };
    try {
      const { stdout } = await runExecFile('kdialog', ['--getexistingdirectory', startDir]);
      const picked = stdout.trim();
      return picked ? { cancelled: false, path: path.resolve(picked) } : { cancelled: true, path: null };
    } catch (kErr) {
      if (kErr?.code === 1) return { cancelled: true, path: null };
      throw new Error('Native folder picker requires zenity or kdialog on Linux.');
    }
  }
}

async function pickFolderWindows({ prompt, defaultPath }) {
  const startDir = (defaultPath && fs.existsSync(defaultPath) ? path.resolve(defaultPath) : os.homedir()).replace(/'/g, "''");
  const safePrompt = String(prompt || 'Select Project Folder').replace(/'/g, "''");
  const ps = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$f = New-Object System.Windows.Forms.FolderBrowserDialog',
    `$f.Description = '${safePrompt}'`,
    `$f.SelectedPath = '${startDir}'`,
    'if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $f.SelectedPath }',
  ].join('; ');
  const { stdout } = await runExecFile('powershell', ['-NoProfile', '-STA', '-Command', ps]);
  const picked = stdout.trim();
  return picked ? { cancelled: false, path: path.resolve(picked) } : { cancelled: true, path: null };
}

/**
 * Open the operating system's native folder chooser dialog (macOS Finder, Linux zenity/kdialog, Windows).
 * Serialized so rapid double-clicks never spawn duplicate OS dialogs.
 */
export async function pickNativeFolder({ prompt = 'Select Project Folder', defaultPath = null } = {}) {
  if (activePickerPromise) return activePickerPromise;
  activePickerPromise = (async () => {
    if (process.platform === 'darwin') return pickFolderMac({ prompt, defaultPath });
    if (process.platform === 'win32') return pickFolderWindows({ prompt, defaultPath });
    return pickFolderLinux({ prompt, defaultPath });
  })();
  try {
    return await activePickerPromise;
  } finally {
    activePickerPromise = null;
  }
}
