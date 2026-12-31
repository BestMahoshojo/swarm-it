import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SwarmHub } from '../src/hub.mjs';
import { getRunningLauncher } from '../src/registry.mjs';
import { displayWidth, renderTuiFrame, stripAnsi } from '../src/tui.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'swarm-it');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initGitRepo(dir) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'cli-test@swarm.it'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'CLI Test'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# CLI Parity Test\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

async function runCli(args, { cwd, homeDir, url = null }) {
  const env = {
    ...process.env,
    SWARM_IT_HOME: homeDir,
    SWARM_IT_NO_OPEN: '1',
  };
  if (url) env.SWARM_IT_URL = url;
  else delete env.SWARM_IT_URL;
  const { stdout } = await execFileAsync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
  return stdout;
}

test('CLI v1.0.0 full end-to-end parity: Quests, Blind, Channels, Rollover, Charter, Config, Auto-Worktree', async () => {
  const regHome = makeTempDir('swarm-it-cli-v1-home-');
  const projDir = makeTempDir('swarm-it-cli-v1-proj-');
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = regHome;

  let hub;
  try {
    initGitRepo(projDir);
    hub = new SwarmHub(projDir, {
      port: 0,
      swarmName: 'cli-e2e',
      runnerFactory: (member) => ({
        runTurn: async () => ({
          reply: `@${member.name} mock reply`,
          usedBoardPost: false,
        }),
        compact: async () => ({ ok: true }),
        stop: async () => {},
      }),
    });
    const { url } = await hub.start();
    const cli = (args) => runCli(args, { cwd: projDir, homeDir: regHome, url });

    // 1. Help & Doctor
    const helpMain = await cli(['-help']);
    assert.match(helpMain, /swarmit blind/);
    assert.match(helpMain, /charter \[show\|init\|set/);
    assert.match(helpMain, /rollover/);
    const helpTask = await cli(['task', '-help']);
    assert.match(helpTask, /task submit/);
    assert.match(helpTask, /task approve/);
    assert.match(helpTask, /task reject/);
    const doctorOut = await cli(['doctor']);
    assert.match(doctorOut, /Swarm it v1\.0 Doctor/);

    // 2. Spawn members (auto worktree isolation for 2nd writable member + --policy!)
    const sp1 = await cli([
      'spawn', 'alpha', 'agy', 'Storage engineer', '--no-wake', '--policy', 'auto', '--role', 'Architect',
    ]);
    assert.match(sp1, /Spawned @alpha/);
    const sp2 = await cli([
      'spawn', 'beta', 'codex', 'QA reviewer', '--no-wake', '--role', 'Reviewer',
    ]);
    assert.match(sp2, /Spawned @beta.*\(worktree\)/);

    const membersOut = await cli(['members']);
    assert.match(membersOut, /@alpha/);
    assert.match(membersOut, /@beta/);

    // 3. Lead, Rename, Role (--policy), Pause/Resume, Rollover
    const leadSet = await cli(['lead', 'alpha']);
    assert.match(leadSet, /@alpha/);
    const leadNone = await cli(['lead', 'none']);
    assert.match(leadNone, /Peer|none|None/i);

    const roleOut = await cli(['role', 'beta', 'Adversarial QA', '--policy', 'native']);
    assert.match(roleOut, /Adversarial QA/);

    await cli(['member', 'pause', 'beta']);
    let statusOut = await cli(['status']);
    assert.match(statusOut, /@beta.*paused/);
    await cli(['member', 'resume', 'beta']);

    const rollOut = await cli(['rollover', 'alpha', 'Handoff note from CLI']);
    assert.match(rollOut, /Rolled over @alpha.*archived #1/);

    // 4. Config / Set (cross-project, verify-cmd, context-policy, goal)
    await cli(['set', 'cross-project', 'ro']);
    await cli(['set', 'verify-cmd', 'node -e "process.exit(0)"']);
    await cli(['set', 'context-policy', 'allow-self-fork']);
    await cli(['set', 'goal', 'Ship v1.0.0']);
    const cfgOut = await cli(['config']);
    assert.match(cfgOut, /cross-project:\s+ro/);
    assert.match(cfgOut, /verify-cmd:\s+node -e/);
    assert.match(cfgOut, /context-policy:\s+allow-self-fork/);
    assert.match(cfgOut, /goal:\s+Ship v1\.0\.0/);

    // 5. SWARM.md Charter (show -> init -> set -> show)
    const chEmpty = await cli(['charter']);
    assert.match(chEmpty, /No SWARM\.md yet/);
    const chInit = await cli(['charter', 'init']);
    assert.match(chInit, /Initialized SWARM\.md/);
    assert.ok(fs.existsSync(path.join(projDir, 'SWARM.md')));
    await cli(['charter', 'set', '# Project Rules\n- Zero deps only.']);
    const chShow = await cli(['charter', 'show']);
    assert.match(chShow, /Zero deps only/);

    // 6. RPG Quest Board full lifecycle via CLI
    const qAdd = await cli([
      'task', 'add', 'Implement WAL parser',
      '--assignees', 'alpha,human',
      '--reviewers', 'human',
      '--criteria', 'All CLI tests pass',
      '--no-wake',
    ]);
    assert.match(qAdd, /Created task #1: Implement WAL parser/);

    const qList1 = await cli(['tasks']);
    assert.match(qList1, /#1\s+\[pending\]/);
    assert.match(qList1, /assign=@alpha,human/);
    assert.match(qList1, /review=human⏳/);

    const qSub1 = await cli(['task', 'submit', '1', 'Initial parser implementation']);
    assert.match(qSub1, /Submitted task #1 -> \[in_review\]/);

    const qRej = await cli(['task', 'reject', '1', 'Add empty-line test']);
    assert.match(qRej, /Task #1 rejected -> \[in_progress\]/);

    const qSub2 = await cli(['task', 'submit', '1', 'Added empty-line test']);
    assert.match(qSub2, /Submitted task #1 -> \[in_review\]/);

    const qApp = await cli(['task', 'approve', '1', 'Clean and verified']);
    assert.match(qApp, /Task #1 approved -> \[done\]/);

    const qListDone = await cli(['tasks']);
    assert.match(qListDone, /#1\s+\[done\].*human✓/);

    // 7. Channels (--task, --only DM) & Board filtering (--task, --dm, --no-sys)
    // Pause members briefly so posts don't mutate state asynchronously during filter checks
    await cli(['member', 'pause', 'alpha']);
    await cli(['member', 'pause', 'beta']);

    const sayQuest = await cli(['say', '--task', '1', 'Quest #1 scoped message']);
    assert.match(sayQuest, /Posted #/);
    const sayDm = await cli(['say', '--only', 'alpha', 'Private 1v1 note for alpha']);
    assert.match(sayDm, /Posted #/);

    const qRoomOut = await cli(['board', 'read', '--task', '1']);
    assert.match(qRoomOut, /Quest #1 scoped message/);
    assert.doesNotMatch(qRoomOut, /Private 1v1 note for alpha/);

    const dmOut = await cli(['board', 'read', '--dm', 'alpha']);
    assert.match(dmOut, /Private 1v1 note for alpha/);
    assert.doesNotMatch(dmOut, /Quest #1 scoped message/);

    // 8. Blind Independent Round via CLI (start -> reveal -> critique)
    await cli(['member', 'resume', 'alpha']);
    await cli(['member', 'resume', 'beta']);
    const blindJson = await cli(['blind', 'Compare architecture A vs B', '--json']);
    const blindParsed = JSON.parse(blindJson);
    assert.ok(blindParsed.blindRound?.id > 0, 'Blind round should be created via CLI');
    const roundId = String(blindParsed.blindRound.id);

    const revOut = await cli(['blind', 'reveal', roundId]);
    assert.match(revOut, new RegExp(`Revealed blind round #${roundId}`));
    const critOut = await cli(['blind', 'critique', roundId]);
    assert.match(critOut, new RegExp(`cross-critique for blind round #${roundId}`));

    // 9. Worktree diff, prune, ls, mem, kill
    const diffOut = await cli(['diff', 'beta']);
    assert.match(diffOut, /Branch: swarm-it\//);
    const lsOut = await cli(['ls']);
    assert.match(lsOut, /cli-e2e/);
    assert.match(lsOut, /cross=ro/);
    const memOut = await cli(['mem', 'CLI decision recorded']);
    assert.match(memOut, /Updated shared memory/);
    assert.match(await cli(['mem']), /CLI decision recorded/);

    await cli(['member', 'kill', 'beta']);
    const pruneOut = await cli(['prune']);
    assert.match(pruneOut, /Pruned worktrees:/);
  } finally {
    if (hub) await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(regHome, { recursive: true, force: true });
  }
});

test('CLI `swarmit restart home` cleanly restarts Welcome Launcher with valid url and pid', async () => {
  const regHome = makeTempDir('swarm-it-cli-restart-home-');
  const cwdDir = makeTempDir('swarm-it-cli-restart-cwd-');
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = regHome;

  try {
    const upOut = await runCli(['home', '--port', '48791'], { cwd: cwdDir, homeDir: regHome });
    assert.match(upOut, /http:\/\/127\.0\.0\.1:48791/);
    const before = getRunningLauncher();
    assert.ok(before?.pid);

    const restartOut = await runCli(['restart', 'home'], { cwd: cwdDir, homeDir: regHome });
    assert.match(restartOut, /Restarted Welcome Home at http:\/\/127\.0\.0\.1:48791 \(pid \d+\)/);
    assert.doesNotMatch(restartOut, /undefined/);

    const after = getRunningLauncher();
    assert.ok(after?.pid);
    assert.notEqual(after.pid, before.pid);

    const downOut = await runCli(['down', 'home'], { cwd: cwdDir, homeDir: regHome });
    assert.match(downOut, /Stopped Welcome Launcher/);
  } finally {
    const leftover = getRunningLauncher();
    if (leftover) {
      await fetch(`${leftover.url}/api/shutdown`, { method: 'POST' }).catch(() => {});
    }
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(cwdDir, { recursive: true, force: true });
    fs.rmSync(regHome, { recursive: true, force: true });
  }
});

test('TUI v1.0.0 renders Quests (review sign-offs), Notices tab, Floor Queue, and hides system posts on board', () => {
  const baseState = {
    currentUrl: 'http://127.0.0.1:4780',
    connected: true,
    swarm: {
      swarmName: 'council-v1',
      projectRoot: '/tmp/council-v1',
      leaderMemberId: null,
      crossProjectAccess: 'ro',
      autoDispatchesUsed: 1,
      maxAutoDispatches: 24,
      paused: false,
      floorQueue: { current: 'alpha', remaining: ['beta'] },
    },
    members: [
      { name: 'alpha', engine: 'agy', model: 'gemini-4-neon', status: 'active', totalTurns: 2 },
      { name: 'beta', engine: 'codex', model: 'gpt-6.3-astra', status: 'waiting', totalTurns: 1 },
    ],
    posts: [
      { id: 1, author: 'system', authorEngine: 'system', kind: 'system', topic: 'quest', body: 'Quest #1 created', createdAt: '2026-12-31T08:00:00Z' },
      { id: 2, author: 'human', authorEngine: 'human', kind: 'chat', taskId: 1, body: 'Discuss parser edge case', createdAt: '2026-12-31T08:01:00Z' },
    ],
    tasks: [
      {
        id: 1,
        title: 'Parser WAL',
        status: 'in_review',
        assignees: ['alpha'],
        reviewers: ['beta', 'human'],
        approvals: { beta: { decision: 'approve' } },
      },
    ],
    pendingApprovals: [],
    linkedProjects: [],
    runningProjects: [{ name: 'council-v1', url: 'http://127.0.0.1:4780', projectRoot: '/tmp/council-v1' }],
    sharedMemory: { rev: 1, content: '# Shared' },
    git: { isGitRepo: true, currentBranch: 'main' },
    activities: {},
    sidePane: 'tasks',
    scrollOffset: 0,
    input: '',
    commandMode: false,
    prefixActive: false,
    overlay: null,
    overlayIndex: 0,
    flash: '',
  };

  const questsFrame = renderTuiFrame(baseState, { cols: 100, rows: 24 });
  for (const row of questsFrame) assert.equal(displayWidth(row), 100);
  const questsPlain = questsFrame.map(stripAnsi).join('\n');
  assert.match(questsPlain, /2:Quests/);
  assert.match(questsPlain, /#1 Parser WAL/);
  assert.match(questsPlain, /@beta✓/);
  assert.match(questsPlain, /\[Q#1\]/);
  assert.match(questsPlain, /next: @beta/);
  assert.doesNotMatch(questsPlain, /Quest #1 created/);

  const noticesFrame = renderTuiFrame({ ...baseState, sidePane: 'notices' }, { cols: 100, rows: 24 });
  for (const row of noticesFrame) assert.equal(displayWidth(row), 100);
  const noticesPlain = noticesFrame.map(stripAnsi).join('\n');
  assert.match(noticesPlain, /3:Notices/);
  assert.match(noticesPlain, /\[quest\]/);
  assert.match(noticesPlain, /Quest #1 created/);
});
