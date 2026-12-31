import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { SwarmClient } from '../src/client.mjs';
import { SwarmHub } from '../src/hub.mjs';
import { discoverImportableProjects } from '../src/importer.mjs';
import { findRunningProject } from '../src/registry.mjs';
import { displayWidth, renderTuiFrame, stripAnsi } from '../src/tui.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'swarm-it');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function postMcp(url, token, body) {
  const res = await fetch(`${url}/mcp/${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: res.status === 200 ? await res.json() : null };
}

async function runCli(args, { cwd, envExtra = {} }) {
  const { stdout } = await execFileAsync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    env: { ...process.env, ...envExtra },
    encoding: 'utf8',
    timeout: 15000,
  });
  return stdout;
}

test('v2.3 member rename, role switching, AI self-management via MCP, and tunable Swarm settings', async () => {
  const regHome = makeTempDir('swarm-it-v23-home-');
  const dir = makeTempDir('swarm-it-v23-proj-');
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = regHome;

  let hub;
  try {
    hub = new SwarmHub(dir, {
      port: 0,
      swarmName: 'alpha',
      customRunners: {
        codex: async () => ({ ok: true, sessionId: 'c-1', reply: 'ok' }),
        agy: async () => ({ ok: true, sessionId: 'g-1', reply: 'ok' }),
      },
    });
    const { url } = await hub.start();
    const human = new SwarmClient({ url });

    // Default peer preset has NO leader and uses randomized themed names!
    await human.request('POST', '/api/preset', {});
    let st = await human.getState();
    assert.equal(st.swarm.leaderMemberId, null);
    assert.equal(st.members.length, 2);
    const agyPeer = st.members.find((m) => m.engine === 'agy');
    const codexPeer = st.members.find((m) => m.engine === 'codex');
    assert.ok(agyPeer && codexPeer);
    assert.notEqual(agyPeer.name, 'gemini-dev');
    assert.notEqual(codexPeer.name, 'codex-dev');

    // Seed a task owned by agyPeer and elect agyPeer as leader temporarily to test FK/leader rename preservation
    await human.createTask({ title: 'Design schema', owner: agyPeer.name });
    await human.updateSwarm({ leaderMemberId: agyPeer.name });

    const codexToken = hub.store.getMember(codexPeer.name, { includeToken: true }).token;

    // 1. AI spawns a new specialist via MCP
    const addRes = await postMcp(url, codexToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'member_add',
        arguments: { name: 'qa-bot', engine: 'agy', role: 'QA', brief: 'Test things', wake: false },
      },
    });
    assert.equal(addRes.json.result.isError, undefined);

    // 2. AI renames agyPeer -> @chief-arch and switches its role identity via MCP!
    const updRes = await postMcp(url, codexToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'member_update',
        arguments: {
          name: agyPeer.name,
          new_name: 'chief-arch',
          role: 'System Architect',
          brief: 'Own architecture',
          readonly: true,
        },
      },
    });
    assert.equal(updRes.json.result.isError, undefined);
    const updData = JSON.parse(updRes.json.result.content[0].text);
    assert.equal(updData.member.name, 'chief-arch');
    assert.equal(updData.member.role, 'System Architect');
    assert.equal(updData.member.readonly, true);

    // Verify leader & task owner migrated atomically to @chief-arch!
    st = await human.getState();
    assert.equal(st.swarm.leaderMemberId, 'chief-arch');
    assert.equal(st.tasks[0].owner, 'chief-arch');

    // 3. AI switches back to leaderless Peer mode via MCP leader_set
    const leadRes = await postMcp(url, codexToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'leader_set', arguments: { member: null } },
    });
    assert.equal(leadRes.json.result.isError, undefined);
    assert.equal((await human.getState()).swarm.leaderMemberId, null);

    // 4. AI retires @qa-bot via MCP member_remove
    const rmRes = await postMcp(url, codexToken, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'member_remove', arguments: { name: 'qa-bot' } },
    });
    assert.equal(rmRes.json.result.isError, undefined);
    assert.equal(hub.store.getMember('qa-bot').status, 'killed');

    // 5. Tune Swarm parameters (maxAutoDispatches, maxMembers, turnTimeoutSec, swarmName, swarmGoal) via API & CLI
    await human.updateSwarm({
      swarmName: 'alpha-renamed',
      maxAutoDispatches: 36,
      maxMembers: 16,
      turnTimeoutSec: 900,
      swarmGoal: 'Ship v2.3 cleanly',
    });
    st = await human.getState();
    assert.equal(st.swarm.swarmName, 'alpha-renamed');
    assert.equal(st.swarm.maxAutoDispatches, 36);
    assert.equal(st.swarm.maxMembers, 16);
    assert.equal(st.swarm.turnTimeoutSec, 900);
    assert.equal(st.swarm.swarmGoal, 'Ship v2.3 cleanly');
    assert.equal(findRunningProject(dir)?.name, 'alpha-renamed');

    // CLI `set max-turns 42` + `rename` + `role`
    await runCli(['set', 'max-turns', '42'], { cwd: dir, envExtra: { SWARM_IT_HOME: regHome } });
    assert.equal(hub.store.getSwarmState().maxAutoDispatches, 42);
    await runCli(['rename', codexPeer.name, 'gpt-eng'], { cwd: dir, envExtra: { SWARM_IT_HOME: regHome } });
    assert.ok(hub.store.getMember('gpt-eng'));
    await runCli(['role', 'gpt-eng', 'Backend Lead', '-ro'], { cwd: dir, envExtra: { SWARM_IT_HOME: regHome } });
    assert.equal(hub.store.getMember('gpt-eng').role, 'Backend Lead');
    assert.equal(hub.store.getMember('gpt-eng').readonly, true);
  } finally {
    if (hub) await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(regHome, { recursive: true, force: true });
  }
});

test('v2.3 default peer mode vs Codex & AGY project discovery/import (original AI becomes default Leader)', async () => {
  const regHome = makeTempDir('swarm-it-v23-imp-home-');
  const mockCodexHome = makeTempDir('swarm-it-mock-codex-');
  const mockAgyHome = makeTempDir('swarm-it-mock-agy-');
  const hostDir = makeTempDir('swarm-it-host-');
  const freshDir = makeTempDir('swarm-it-fresh-peer-');
  const codexProj = makeTempDir('swarm-it-codex-repo-');
  const agyProj = makeTempDir('swarm-it-agy-repo-');

  const prevHome = process.env.SWARM_IT_HOME;
  const prevCodex = process.env.SWARM_IT_CODEX_HOME;
  const prevAgy = process.env.SWARM_IT_AGY_HOME;
  process.env.SWARM_IT_HOME = regHome;
  process.env.SWARM_IT_CODEX_HOME = mockCodexHome;
  process.env.SWARM_IT_AGY_HOME = mockAgyHome;

  // Populate mock Codex session (>24KB first JSONL line, matching real Codex rollouts!) + config.toml
  const sessDay = path.join(mockCodexHome, 'sessions', '2026', '12', '28');
  fs.mkdirSync(sessDay, { recursive: true });
  fs.writeFileSync(
    path.join(sessDay, 'rollout-2026-12-28T10-00-00-codex-sess-1234.jsonl'),
    `${JSON.stringify({
      timestamp: '2026-12-28T10:00:00Z',
      type: 'session_meta',
      payload: {
        id: 'codex-sess-1234',
        cwd: codexProj,
        timestamp: '2026-12-28T10:00:00Z',
        base_instructions: { text: 'X'.repeat(24000) },
      },
    })}\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(mockCodexHome, 'config.toml'),
    `[projects."${codexProj}"]\ntrust_level = "trusted"\n`,
    'utf8'
  );

  // Populate mock AGY conversation_summaries.db
  const agyDb = new DatabaseSync(path.join(mockAgyHome, 'conversation_summaries.db'));
  agyDb.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      workspace_uris TEXT NOT NULL,
      last_modified_time TEXT NOT NULL,
      step_count INTEGER NOT NULL DEFAULT 0,
      non_top_level NUMERIC NOT NULL DEFAULT 0
    );
  `);
  agyDb
    .prepare(
      'INSERT INTO conversation_summaries (conversation_id, title, workspace_uris, last_modified_time, step_count, non_top_level) VALUES (?, ?, ?, ?, 12, 0)'
    )
    .run('agy-conv-5678', 'Build AGY Feature', JSON.stringify([pathToFileURL(agyProj).href]), '2026-12-28 11:00:00Z');
  agyDb.close();

  let hostHub;
  try {
    // 1. Discover finds both mock projects with includeTemp: true
    const disc = discoverImportableProjects({ includeTemp: true });
    assert.ok(disc.codex.some((p) => p.projectRoot === fs.realpathSync(codexProj) && p.sessionId === 'codex-sess-1234'));
    assert.ok(disc.agy.some((p) => p.projectRoot === fs.realpathSync(agyProj) && p.sessionId === 'agy-conv-5678'));

    hostHub = new SwarmHub(hostDir, { port: 0, swarmName: 'host' });
    const { url: hostUrl } = await hostHub.start();
    const hostClient = new SwarmClient({ url: hostUrl });

    // 2. Normal spawned project defaults to Blank & Leaderless (no forced roles, no leader)!
    const freshRes = await hostClient.spawnProject({ projectPath: freshDir });
    const freshState = await new SwarmClient({ url: freshRes.project.url }).getState();
    assert.equal(freshState.swarm.leaderMemberId, null);
    assert.equal(freshState.members.length, 0);

    // 3. Imported from Codex -> randomized Codex member is default Leader with native sessionId attached!
    const codexImp = await hostClient.importProject({
      projectPath: codexProj,
      importFrom: 'codex',
      importSession: 'codex-sess-1234',
      importTitle: 'Codex Session',
    });
    const codexState = await new SwarmClient({ url: codexImp.project.url }).getState();
    const codexLeader = codexState.members.find((m) => m.name === codexState.swarm.leaderMemberId);
    assert.ok(codexLeader && codexLeader.engine === 'codex');
    assert.notEqual(codexLeader.name, 'codex-lead');
    assert.equal(codexLeader.sessionId, 'codex-sess-1234');
    assert.ok(codexState.members.some((m) => m.engine === 'agy' && m.name !== 'gemini-dev'));

    // 4. Imported from AGY -> randomized AGY member is default Leader with native conversation_id attached!
    const agyImp = await hostClient.importProject({
      projectPath: agyProj,
      importFrom: 'agy',
      importSession: 'agy-conv-5678',
      importTitle: 'Build AGY Feature',
    });
    const agyState = await new SwarmClient({ url: agyImp.project.url }).getState();
    const agyLeader = agyState.members.find((m) => m.name === agyState.swarm.leaderMemberId);
    assert.ok(agyLeader && agyLeader.engine === 'agy');
    assert.notEqual(agyLeader.name, 'agy-lead');
    assert.equal(agyLeader.sessionId, 'agy-conv-5678');
    assert.ok(agyState.members.some((m) => m.engine === 'codex' && m.name !== 'codex-dev'));

    // Cleanly stop all spawned Hubs
    for (const r of [freshRes, codexImp, agyImp]) {
      await hostClient.stopProject({ projectRoot: r.project.projectRoot, url: r.project.url, pid: r.project.pid });
    }
  } finally {
    for (const d of [freshDir, codexProj, agyProj]) {
      const live = findRunningProject(d);
      if (live) await fetch(`${live.url}/api/shutdown`, { method: 'POST' }).catch(() => {});
    }
    if (hostHub) await hostHub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    if (prevCodex === undefined) delete process.env.SWARM_IT_CODEX_HOME;
    else process.env.SWARM_IT_CODEX_HOME = prevCodex;
    if (prevAgy === undefined) delete process.env.SWARM_IT_AGY_HOME;
    else process.env.SWARM_IT_AGY_HOME = prevAgy;
    for (const d of [regHome, mockCodexHome, mockAgyHome, hostDir, freshDir, codexProj, agyProj]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
});

test('v2.3 tmux multi-pane TUI renderer aligns 2-pane even-h, even-v, 3-pane, 4-pane tiled grid and import overlay', () => {
  const mkPane = (name, url, leader = null) => ({
    currentUrl: url,
    connected: true,
    swarm: {
      swarmName: name,
      projectRoot: `/tmp/${name}`,
      leaderMemberId: leader,
      approvalMode: 'auto-safe',
      autoDispatchesUsed: 1,
      maxAutoDispatches: 20,
      paused: false,
    },
    members: [
      { name: 'gemini-dev', engine: 'agy', model: 'gemini-4-neon-high', status: 'waiting', totalTurns: 1 },
      { name: 'codex-dev', engine: 'codex', model: 'gpt-6.3-astra', status: 'active', totalTurns: 2, currentActivity: '编写单测中' },
    ],
    posts: [
      { id: 1, author: 'human', authorEngine: 'human', mentions: ['all'], body: `项目 ${name} 协同开发进度`, createdAt: '2026-12-28T08:00:00Z' },
    ],
    tasks: [],
    pendingApprovals: [],
    linkedProjects: [],
    sharedMemory: { rev: 1, content: '' },
    git: { isGitRepo: true, currentBranch: 'main' },
    activities: {},
    sidePane: 'roster',
    scrollOffset: 0,
  });

  const panes = [
    mkPane('后端API', 'http://127.0.0.1:4780', 'codex-dev'),
    mkPane('前端Web', 'http://127.0.0.1:4781', null),
    mkPane('算法服务', 'http://127.0.0.1:4782', 'gemini-dev'),
    mkPane('文档站', 'http://127.0.0.1:4783', null),
  ];

  for (const [count, layout] of [
    [2, 'even-h'],
    [2, 'even-v'],
    [3, 'tiled'],
    [4, 'tiled'],
  ]) {
    const frame = renderTuiFrame(
      {
        panes: panes.slice(0, count),
        focusedIdx: 1,
        layout,
        zoomed: false,
        runningProjects: panes.slice(0, count).map((p) => ({ name: p.swarm.swarmName, url: p.currentUrl, projectRoot: p.swarm.projectRoot })),
        input: '测试分屏中文输入',
        commandMode: false,
        prefixActive: false,
        overlay: null,
        overlayIndex: 0,
        flash: '',
      },
      { cols: 110, rows: 28 }
    );
    assert.equal(frame.length, 28);
    for (const row of frame) {
      assert.equal(displayWidth(row), 110, `Layout ${layout} (${count}p) width mismatch: ${stripAnsi(row)}`);
    }
    const text = frame.map(stripAnsi).join('\n');
    assert.match(text, /\[0:后端API\]/);
    assert.match(text, /\[1:前端Web\]/);
  }

  // Test import overlay width
  const impFrame = renderTuiFrame(
    {
      panes: [panes[0]],
      focusedIdx: 0,
      layout: 'even-h',
      zoomed: false,
      runningProjects: [],
      importItems: [{ source: 'codex', name: 'my-codex-app', projectRoot: '/tmp/my-codex-app', sessionId: 'abc12345' }],
      input: '',
      commandMode: false,
      prefixActive: false,
      overlay: 'import',
      overlayIndex: 0,
      flash: '',
    },
    { cols: 90, rows: 24 }
  );
  for (const row of impFrame) {
    assert.equal(displayWidth(row), 90);
  }
  assert.match(impFrame.map(stripAnsi).join('\n'), /Import Project from Codex \/ AGY/);
});
