import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let activePickerPromise = null;
let warmMacHelper = null;
let compilePromise = null;

const COCOA_HELPER_VERSION = 'v1';
const COCOA_BIN_DIR = path.join(os.homedir(), '.swarm-it', 'bin');
const COCOA_BIN_PATH = path.join(COCOA_BIN_DIR, `swarm-it-folder-picker-${COCOA_HELPER_VERSION}`);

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

/**
 * Tiny native Cocoa helper running a true NSApplication + NSRunLoop event loop.
 * Reads JSON lines from stdin on a background GCD thread so the main AppKit thread
 * stays responsive and keeps NSOpenPanel's XPC view service warm between invocations.
 */
const MAC_OBJC_SOURCE = `
#import <Cocoa/Cocoa.h>
#include <stdio.h>

static void sendJson(NSDictionary *dict) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:nil];
  if (!data) return;
  fwrite(data.bytes, 1, data.length, stdout);
  fputc('\\n', stdout);
  fflush(stdout);
}

@interface PickerDelegate : NSObject <NSApplicationDelegate>
@property (strong) NSOpenPanel *panel;
@end

@implementation PickerDelegate

- (void)applicationDidFinishLaunching:(NSNotification *)note {
  self.panel = [NSOpenPanel openPanel];
  self.panel.canChooseDirectories = YES;
  self.panel.canChooseFiles = NO;
  self.panel.canCreateDirectories = YES;
  self.panel.allowsMultipleSelection = NO;
  sendJson(@{ @"ready": @YES });

  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    char buf[16384];
    while (fgets(buf, sizeof(buf), stdin) != NULL) {
      NSData *lineData = [NSData dataWithBytes:buf length:strlen(buf)];
      NSDictionary *req = [NSJSONSerialization JSONObjectWithData:lineData options:0 error:nil];
      if (![req isKindOfClass:[NSDictionary class]]) continue;
      if ([req[@"quit"] boolValue]) break;

      dispatch_semaphore_t sem = dispatch_semaphore_create(0);
      dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
          NSString *prompt = [req[@"prompt"] isKindOfClass:[NSString class]] ? req[@"prompt"] : nil;
          NSString *defaultPath = [req[@"defaultPath"] isKindOfClass:[NSString class]] ? req[@"defaultPath"] : nil;
          if (prompt.length > 0) self.panel.message = prompt;
          if (defaultPath.length > 0) {
            self.panel.directoryURL = [NSURL fileURLWithPath:defaultPath isDirectory:YES];
          }
          [NSApp activateIgnoringOtherApps:YES];
          [self.panel orderFrontRegardless];
          NSModalResponse resp = [self.panel runModal];
          [self.panel orderOut:nil];
          if (resp == NSModalResponseOK && self.panel.URL.path.length > 0) {
            sendJson(@{ @"ok": @YES, @"cancelled": @NO, @"path": self.panel.URL.path });
          } else {
            sendJson(@{ @"ok": @YES, @"cancelled": @YES, @"path": [NSNull null] });
          }
        }
        dispatch_semaphore_signal(sem);
      });
      dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
    }
    dispatch_async(dispatch_get_main_queue(), ^{
      [NSApp terminate:nil];
    });
  });
}

@end

int main(int argc, const char * argv[]) {
  @autoreleasepool {
    NSApplication *app = [NSApplication sharedApplication];
    [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
    PickerDelegate *delegate = [PickerDelegate new];
    app.delegate = delegate;
    [app run];
  }
  return 0;
}
`;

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

/**
 * Compile (once) and cache the native Cocoa NSRunLoop helper binary if Apple clang is present.
 * Returns the binary path or null if clang/CLT is unavailable.
 */
export async function ensureCompiledCocoaPicker() {
  if (process.platform !== 'darwin') return null;
  try {
    if (fs.existsSync(COCOA_BIN_PATH)) {
      fs.accessSync(COCOA_BIN_PATH, fs.constants.X_OK);
      return COCOA_BIN_PATH;
    }
  } catch {
    // Recompile below
  }
  if (compilePromise) return compilePromise;

  compilePromise = (async () => {
    try {
      // Check CLT is actually installed so clang never pops an Xcode install prompt
      const { stdout: cltOut } = await runExecFile('xcode-select', ['-p'], 3000);
      const cltDir = cltOut.trim();
      const macSdk = cltDir ? path.join(cltDir, 'SDKs', 'MacOSX.sdk') : '';
      fs.mkdirSync(COCOA_BIN_DIR, { recursive: true });
      const srcPath = path.join(COCOA_BIN_DIR, `swarm-it-folder-picker-${COCOA_HELPER_VERSION}.m`);
      const tmpOut = `${COCOA_BIN_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(srcPath, MAC_OBJC_SOURCE, 'utf8');
      try {
        const sdkArgs = macSdk && fs.existsSync(macSdk) ? ['-isysroot', macSdk] : [];
        try {
          await runExecFile(
            'clang',
            [...sdkArgs, '-fobjc-arc', '-O2', '-framework', 'Cocoa', srcPath, '-o', tmpOut],
            15000
          );
        } catch {
          if (!sdkArgs.length) throw new Error('clang failed');
          await runExecFile(
            'clang',
            ['-fobjc-arc', '-O2', '-framework', 'Cocoa', srcPath, '-o', tmpOut],
            15000
          );
        }
        fs.renameSync(tmpOut, COCOA_BIN_PATH);
        fs.chmodSync(COCOA_BIN_PATH, 0o755);
        return COCOA_BIN_PATH;
      } finally {
        try {
          if (fs.existsSync(srcPath)) fs.unlinkSync(srcPath);
          if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
        } catch {
          // Ignore cleanup errors
        }
      }
    } catch {
      return null;
    } finally {
      compilePromise = null;
    }
  })();
  return compilePromise;
}

function spawnMacHelperProcess(cocoaBinPath) {
  if (cocoaBinPath) {
    return spawn(cocoaBinPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  }
  return spawn('osascript', ['-l', 'JavaScript', '-e', PERSISTENT_MAC_JXA], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

async function ensureWarmMacHelper() {
  if (process.platform !== 'darwin') return null;
  if (warmMacHelper && !warmMacHelper.dead) return warmMacHelper;

  const cocoaBin = await ensureCompiledCocoaPicker();
  if (warmMacHelper && !warmMacHelper.dead) return warmMacHelper;

  const child = spawnMacHelperProcess(cocoaBin);
  child.unref?.();

  let resolveReady;
  let rejectReady;
  const readyPromise = new Promise((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });

  const helper = {
    child,
    mode: cocoaBin ? 'cocoa' : 'jxa',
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
 * Pre-warm the native macOS Cocoa NSApplication helper in background (Accessory policy: no Dock icon, ~0% CPU)
 * so calling the native OS Finder dialog responds immediately without spawning osascript.
 */
export function warmNativeFolderPicker() {
  if (process.platform !== 'darwin') return;
  if (process.env.NODE_TEST_CONTEXT || process.execArgv.includes('--test')) return;
  ensureWarmMacHelper()
    .then((helper) => helper?.readyPromise?.catch(() => {}))
    .catch(() => {});
}

export function disposeFolderPicker() {
  const helper = warmMacHelper;
  warmMacHelper = null;
  if (!helper || helper.dead) return;
  helper.dead = true;
  try {
    helper.child.stdin.write('{"quit":true}\n');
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
  const helper = await ensureWarmMacHelper();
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
 * Open the operating system's native folder chooser dialog (macOS Cocoa NSOpenPanel, Linux zenity/kdialog, Windows).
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
