import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SwarmClient } from '../src/client.mjs';
import { SwarmHub } from '../src/hub.mjs';
import { findRunningProject, listRunningProjects } from '../src/registry.mjs';
import { displayWidth, renderTuiFrame, stripAnsi, wrapPlainText } from '../src/tui.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'swarm-it');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function runCli(args, { cwd, homeDir }) {
  const { stdout } = await execFileAsync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    env: { ...process.env, SWARM_IT_HOME: homeDir, SWARM_IT_NO_OPEN: '1' },
    encoding: 'utf8',
    timeout: 15000,
  });
  return stdout;
}

test('v2.2 CLI -help and per-command -help + detached daemon launch (`up -d`)', async () => {
  const regHome = makeTempDir('swarm-it-v22-cli-home-');
  const projDir = makeTempDir('swarm-it-v22-daemon-');
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = regHome;

  try {
    const mainHelp = await runCli(['-help'], { cwd: projDir, homeDir: regHome });
    assert.match(mainHelp, /Welcome Home & Multi-Pane Console/);
    assert.match(mainHelp, /swarmit attach/);
    assert.match(mainHelp, /swarmit up\s+Open VS Code-style Welcome Home/);

    const attachHelp = await runCli(['attach', '-help'], { cwd: projDir, homeDir: regHome });
    assert.match(attachHelp, /Ctrl\+B w/);
    assert.match(attachHelp, /Ctrl\+B d/);

    const upHelp = await runCli(['up', '-help'], { cwd: projDir, homeDir: regHome });
    assert.match(upHelp, /-A, --attach/);
    assert.match(upHelp, /-f, --foreground/);
    assert.match(upHelp, /--no-open/);

    // Bare `swarmit up` defaults to background daemon launch (no `-d` needed!)
    const upOut = await runCli(['up', projDir, '-p', 'empty'], { cwd: projDir, homeDir: regHome });
    assert.match(upOut, /started in background/i);
    assert.match(upOut, /Web UI:/);

    const live = findRunningProject(projDir);
    assert.ok(live, 'Detached Hub should register in global registry');
    assert.match(live.url, /^http:\/\/127\.0\.0\.1:\d+$/);

    const downOut = await runCli(['down', projDir], { cwd: projDir, homeDir: regHome });
    assert.match(downOut, /Stopped Swarm it Hub/);

    // Wait briefly for clean shutdown unregister
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && findRunningProject(projDir)) {
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.equal(findRunningProject(projDir), null);
  } finally {
    const remaining = findRunningProject(projDir);
    if (remaining) {
      await fetch(`${remaining.url}/api/shutdown`, { method: 'POST' }).catch(() => {});
    }
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(regHome, { recursive: true, force: true });
  }
});

test('v2.2 POST /api/projects/spawn creates folder, git repo, spawns parallel Hub, links rw, and stops cleanly', async () => {
  const regHome = makeTempDir('swarm-it-v22-spawn-home-');
  const dirA = makeTempDir('swarm-it-v22-main-');
  const parentNew = makeTempDir('swarm-it-v22-newparent-');
  const newProjPath = path.join(parentNew, 'brand-new-app');
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = regHome;

  let hubA;
  try {
    hubA = new SwarmHub(dirA, { port: 0, swarmName: 'main-app' });
    const { url: urlA } = await hubA.start();
    const clientA = new SwarmClient({ url: urlA });

    // Missing dir without createDir is rejected cleanly
    await assert.rejects(
      () => clientA.spawnProject({ projectPath: newProjPath, createDir: false }),
      /Directory does not exist/i
    );

    // Spawn with createDir + initGit + rw link
    const created = await clientA.spawnProject({
      projectPath: newProjPath,
      createDir: true,
      initGit: true,
      preset: 'empty',
      linkMode: 'rw',
    });
    assert.equal(created.ok, true);
    assert.equal(created.alreadyRunning, false);
    assert.equal(created.project.name, 'brand-new-app');
    assert.ok(fs.existsSync(path.join(newProjPath, '.git')));
    assert.equal(listRunningProjects().length, 2);
    assert.ok(created.links.some((l) => l.alias === 'brand-new-app' && l.mode === 'rw'));

    // Second spawn for same path reuses running Hub instead of duplicating
    const reused = await clientA.spawnProject({
      projectPath: newProjPath,
      createDir: false,
      preset: 'empty',
    });
    assert.equal(reused.alreadyRunning, true);
    assert.equal(reused.project.url, created.project.url);

    // Chinese-only folder name creates a valid Unicode alias instead of failing!
    const zhProjPath = path.join(parentNew, '前端项目');
    const zhCreated = await clientA.spawnProject({
      projectPath: zhProjPath,
      createDir: true,
      preset: 'empty',
      linkMode: 'ro',
    });
    assert.equal(zhCreated.ok, true);
    assert.equal(zhCreated.linkError, null);
    assert.ok(zhCreated.links.some((l) => l.alias === '前端项目' && l.mode === 'ro'));

    // Stale PID mismatch on stop MUST return 409 instead of killing a replacement Hub
    await assert.rejects(
      () =>
        clientA.stopProject({
          projectRoot: zhCreated.project.projectRoot,
          url: zhCreated.project.url,
          pid: 9999999,
        }),
      /registry changed/i
    );
    await clientA.stopProject({
      projectRoot: zhCreated.project.projectRoot,
      url: zhCreated.project.url,
      pid: zhCreated.project.pid,
    });
    assert.equal(findRunningProject(zhProjPath), null);

    // Stop spawned project cleanly via POST /api/projects/stop
    const stopped = await clientA.stopProject({
      projectRoot: created.project.projectRoot,
      url: created.project.url,
      pid: created.project.pid,
    });
    assert.equal(stopped.stopped, true);
    assert.equal(findRunningProject(newProjPath), null);
  } finally {
    for (const p of [newProjPath, path.join(parentNew, '前端项目')]) {
      const leftover = findRunningProject(p);
      if (leftover) {
        await fetch(`${leftover.url}/api/shutdown`, { method: 'POST' }).catch(() => {});
      }
    }
    if (hubA) await hubA.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(parentNew, { recursive: true, force: true });
    fs.rmSync(regHome, { recursive: true, force: true });
  }
});

test('v2.2 tmux-style TUI frame renderer aligns CJK, panes, prefix bar, and overlays cleanly', () => {
  assert.equal(displayWidth('abc'), 3);
  assert.equal(displayWidth('中文测试'), 8);
  assert.equal(displayWidth('\x1b[32m你好AI\x1b[0m'), 6);
  const wrapped = wrapPlainText('你好世界HelloWorld', 8);
  assert.ok(wrapped.every((ln) => displayWidth(ln) <= 8));

  const mockState = {
    currentUrl: 'http://127.0.0.1:4780',
    connected: true,
    swarm: {
      swarmName: 'api-core',
      projectRoot: '/tmp/api-core',
      leaderMemberId: 'codex-lead',
      approvalMode: 'auto-safe',
      autoDispatchesUsed: 2,
      maxAutoDispatches: 12,
      paused: false,
    },
    members: [
      { name: 'codex-lead', engine: 'codex', model: 'gpt-6.3-astra', status: 'active', totalTurns: 2, currentActivity: '正在检查接口契约' },
      { name: 'gemini-dev', engine: 'agy', model: 'gemini-4-neon-high', status: 'waiting', totalTurns: 1 },
    ],
    posts: [
      {
        id: 1,
        author: 'human',
        authorEngine: 'human',
        mentions: ['codex-lead'],
        body: '请和 @gemini-dev 一起完成中文界面与主题切换测试。',
        createdAt: '2026-12-28T07:00:00.000Z',
      },
    ],
    tasks: [{ id: 1, title: '新增白天黑夜主题', status: 'in_progress', owner: 'gemini-dev' }],
    pendingApprovals: [{ id: 5, memberName: 'gemini-dev', engine: 'agy', kind: 'command', title: 'npm test', status: 'pending' }],
    linkedProjects: [{ alias: 'web', path: '/tmp/web', mode: 'rw' }],
    runningProjects: [
      { name: 'api-core', url: 'http://127.0.0.1:4780', projectRoot: '/tmp/api-core' },
      { name: 'web', url: 'http://127.0.0.1:4781', projectRoot: '/tmp/web' },
    ],
    sharedMemory: { rev: 3, content: '# Shared\n支持中英文与三态主题。' },
    git: { isGitRepo: true, currentBranch: 'main' },
    activities: {},
    sidePane: 'roster',
    scrollOffset: 0,
    input: '测试中文输入',
    commandMode: false,
    prefixActive: false,
    overlay: null,
    overlayIndex: 0,
    flash: '',
  };

  const baseFrame = renderTuiFrame(mockState, { cols: 100, rows: 26 });
  assert.equal(baseFrame.length, 26);
  for (const row of baseFrame) {
    assert.equal(displayWidth(row), 100, `Row width mismatch: ${stripAnsi(row)}`);
  }
  const plainAll = baseFrame.map(stripAnsi).join('\n');
  assert.match(plainAll, /\[0:api-core\*\]/);
  assert.match(plainAll, /1:web/);
  assert.match(plainAll, /正在检查接口契约/);
  assert.match(plainAll, /Approval #5/);

  // Test prefix bar + help/projects/approvals overlays
  const helpFrame = renderTuiFrame(
    { ...mockState, prefixActive: true, overlay: 'help', flash: '超长提示消息'.repeat(20) },
    { cols: 80, rows: 24 }
  );
  for (const row of helpFrame) {
    assert.equal(displayWidth(row), 80, `Overlay/flash row width mismatch: ${stripAnsi(row)}`);
  }
  assert.match(helpFrame.map(stripAnsi).join('\n'), /\[PREFIX \^B\]/);
  assert.match(helpFrame.map(stripAnsi).join('\n'), /tmux Multi-Pane Shortcuts/);

  const projFrame = renderTuiFrame({ ...mockState, overlay: 'projects', overlayIndex: 1 }, { cols: 100, rows: 26 });
  assert.match(projFrame.map(stripAnsi).join('\n'), /Projects — Switch \/ Split \/ Create/);

  const appFrame = renderTuiFrame({ ...mockState, overlay: 'approvals' }, { cols: 100, rows: 26 });
  assert.match(appFrame.map(stripAnsi).join('\n'), /\[a\] Approve/);
});
