import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let activePickerPromise = null;
let warmMacHelper = null;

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

const PERSISTENT_MAC_JXA = [
  "ObjC.import('AppKit');",
  "ObjC.import('Foundation');",
  'const app = $.NSApplication.sharedApplication;',
  'app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);',
  'const panel = $.NSOpenPanel.openPanel;',
  'panel.canChooseDirectories = true;',
  'panel.canChooseFiles = false;',
  'panel.canCreateDirectories = true;',
  'panel.allowsMultipleSelection = false;',
  'const stdin = $.NSFileHandle.fileHandleWithStandardInput;',
  'const stdout = $.NSFileHandle.fileHandleWithStandardOutput;',
  'function send(obj) {',
  '  const line = JSON.stringify(obj) + "\\n";',
  '  stdout.writeData($(line).dataUsingEncoding($.NSUTF8StringEncoding));',
  '}',
  'send({ ready: true });',
  'let buf = "";',
  'while (true) {',
  '  const data = stdin.availableData;',
  '  if (!data || Number(data.length) === 0) break;',
  '  const chunk = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));',
  '  if (!chunk) continue;',
  '  buf += chunk;',
  '  let nl;',
  '  while ((nl = buf.indexOf("\\n")) !== -1) {',
  '    const line = buf.slice(0, nl).trim();',
  '    buf = buf.slice(nl + 1);',
  '    if (!line) continue;',
  '    let req;',
  '    try { req = JSON.parse(line); } catch { continue; }',
  '    if (req.quit) break;',
  '    try {',
  '      if (req.prompt) panel.message = $(String(req.prompt));',
  '      if (req.defaultPath) panel.directoryURL = $.NSURL.fileURLWithPath($(String(req.defaultPath)));',
  '      app.activateIgnoringOtherApps(true);',
  '      panel.orderFrontRegardless();',
  '      const resp = Number(panel.runModal);',
  '      panel.orderOut(null);',
  '      if (resp === 1 && panel.URL) {',
  '        send({ ok: true, cancelled: false, path: ObjC.unwrap(panel.URL.path) });',
  '      } else {',
  '        send({ ok: true, cancelled: true, path: null });',
  '      }',
  '    } catch (e) {',
  '      try { panel.orderOut(null); } catch {}',
  '      send({ ok: false, error: String(e) });',
  '    }',
  '  }',
  '}',
].join('\n');

function ensureWarmMacHelper() {
  if (process.platform !== 'darwin') return null;
  if (warmMacHelper && !warmMacHelper.dead) return warmMacHelper;

  const child = spawn('osascript', ['-l', 'JavaScript', '-e', PERSISTENT_MAC_JXA], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.unref?.();

  let resolveReady;
  let rejectReady;
  const readyPromise = new Promise((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });

  const helper = {
    child,
    dead: false,
    ready: false,
    readyPromise,
    pending: null,
    buf: '',
  };
  warmMacHelper = helper;

  const failHelper = (reason) => {
    if (helper.dead) return;
    helper.dead = true;
    if (warmMacHelper === helper) warmMacHelper = null;
    if (!helper.ready) rejectReady?.(new Error(reason));
    if (helper.pending) {
      const p = helper.pending;
      helper.pending = null;
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    helper.buf += chunk;
    let nl;
    while ((nl = helper.buf.indexOf('\n')) !== -1) {
      const line = helper.buf.slice(0, nl).trim();
      helper.buf = helper.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.ready) {
        helper.ready = true;
        resolveReady?.();
        continue;
      }
      if (helper.pending) {
        const p = helper.pending;
        helper.pending = null;
        clearTimeout(p.timer);
        if (msg.ok) {
          p.resolve({
            cancelled: Boolean(msg.cancelled),
            path: msg.path ? path.resolve(String(msg.path)) : null,
          });
        } else {
          p.reject(new Error(msg.error || 'NSOpenPanel failed'));
        }
      }
    }
  });

  child.on('error', (err) => failHelper(err.message || 'Helper error'));
  child.on('exit', () => failHelper('Helper exited'));

  return helper;
}

/**
 * Pre-warm macOS NSOpenPanel XPC connection in background (Accessory policy: no Dock icon, ~0% CPU)
 * so subsequent folder picker clicks open instantaneously (~2ms dispatch instead of ~1s cold start).
 */
export function warmNativeFolderPicker() {
  if (process.platform !== 'darwin') return;
  if (process.env.NODE_TEST_CONTEXT || process.execArgv.includes('--test')) return;
  try {
    const helper = ensureWarmMacHelper();
    helper?.readyPromise?.catch(() => {});
  } catch {
    // Ignore warm-up errors; fallback path handles picker calls on demand
  }
}

export function disposeFolderPicker() {
  const helper = warmMacHelper;
  warmMacHelper = null;
  if (!helper || helper.dead) return;
  helper.dead = true;
  try {
    helper.child.stdin.end();
  } catch {
    // Ignore
  }
  try {
    helper.child.kill('SIGTERM');
  } catch {
    // Ignore
  }
}

process.once('exit', disposeFolderPicker);

async function pickFolderMacWarm({ prompt, defaultPath }) {
  const helper = ensureWarmMacHelper();
  if (!helper) throw new Error('Warm helper unavailable');
  await Promise.race([
    helper.readyPromise,
    new Promise((_, rej) => setTimeout(() => rej(new Error('Warm helper timed out')), 4000)),
  ]);
  if (helper.dead) throw new Error('Warm helper exited');

  const resolvedDefault = defaultPath && fs.existsSync(defaultPath) ? path.resolve(defaultPath) : os.homedir();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (helper.pending) helper.pending = null;
      disposeFolderPicker();
      reject(new Error('Folder picker timed out'));
    }, 180000);
    helper.pending = { resolve, reject, timer };
    try {
      helper.child.stdin.write(
        `${JSON.stringify({
          prompt: String(prompt || 'Select Project Folder'),
          defaultPath: resolvedDefault,
        })}\n`
      );
    } catch (err) {
      clearTimeout(timer);
      helper.pending = null;
      reject(err);
    }
  });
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
    return await pickFolderMacWarm({ prompt, defaultPath });
  } catch {
    try {
      return await pickFolderMacJxa({ prompt, defaultPath });
    } catch {
      return await pickFolderMacAppleScript({ prompt, defaultPath });
    }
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
 * Open the operating system's native folder chooser dialog (macOS NSOpenPanel, Linux zenity/kdialog, Windows).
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
