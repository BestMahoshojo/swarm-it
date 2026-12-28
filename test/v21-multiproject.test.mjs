import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SwarmClient } from '../src/client.mjs';
import { SwarmHub } from '../src/hub.mjs';
import { listRunningProjects } from '../src/registry.mjs';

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

async function runCli(args, { cwd, homeDir }) {
  const { stdout } = await execFileAsync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    env: { ...process.env, SWARM_IT_HOME: homeDir },
    encoding: 'utf8',
    timeout: 10000,
  });
  return stdout;
}

test('v2.1 parallel multi-project Hubs (autoPort + global registry + CLI -P targeting) and native memory default', async () => {
  const prevHome = process.env.SWARM_IT_HOME;
  const regHome = makeTempDir('swarm-it-v21-home-');
  process.env.SWARM_IT_HOME = regHome;

  const dirA = makeTempDir('swarm-it-proj-api-');
  const dirB = makeTempDir('swarm-it-proj-web-');
  let hubA;
  let hubB;

  try {
    const basePort = 49100 + Math.floor(Math.random() * 500);
    hubA = new SwarmHub(dirA, {
      port: basePort,
      autoPort: true,
      swarmName: 'repo-api',
      customRunners: {
        codex: async () => ({ ok: true, sessionId: 'c-a', reply: 'ok' }),
        agy: async () => ({ ok: true, sessionId: 'g-a', reply: 'ok' }),
      },
    });
    hubB = new SwarmHub(dirB, {
      port: basePort,
      autoPort: true,
      swarmName: 'repo-web',
      isolateCodexMemories: true,
      customRunners: {
        codex: async () => ({ ok: true, sessionId: 'c-b', reply: 'ok' }),
        agy: async () => ({ ok: true, sessionId: 'g-b', reply: 'ok' }),
      },
    });

    const startA = await hubA.start();
    const startB = await hubB.start();

    assert.equal(startA.port, basePort);
    assert.equal(startB.port, basePort + 1);

    // Default isolateCodexMemories is false (native Codex memories enabled); explicit opt-in works
    assert.equal(hubA.store.getSwarmState().isolateCodexMemories, false);
    assert.equal(hubB.store.getSwarmState().isolateCodexMemories, true);

    // Both projects appear in global registry and /api/projects
    const running = listRunningProjects();
    assert.equal(running.length, 2);
    assert.ok(running.some((p) => p.name === 'repo-api' && p.url === startA.url));
    assert.ok(running.some((p) => p.name === 'repo-web' && p.url === startB.url));

    // CLI `ls` lists both running projects
    const lsOut = await runCli(['ls'], { cwd: dirA, homeDir: regHome });
    assert.match(lsOut, /repo-api/);
    assert.match(lsOut, /repo-web/);

    // CLI `-P repo-web` targets Project B even when cwd is Project A!
    await runCli(['-P', 'repo-web', 'mem', 'Web uses React 19'], { cwd: dirA, homeDir: regHome });
    const webMemOut = await runCli(['-P', 'repo-web', 'mem'], { cwd: dirA, homeDir: regHome });
    assert.match(webMemOut, /Web uses React 19/);
    // Ensure Project A's shared memory was NOT touched
    const apiMemOut = await runCli(['mem'], { cwd: dirA, homeDir: regHome });
    assert.doesNotMatch(apiMemOut, /Web uses React 19/);

    // CLI link / links / unlink commands
    await runCli(['link', dirB, '--ro', '--as', 'web'], { cwd: dirA, homeDir: regHome });
    const linksOut = await runCli(['links'], { cwd: dirA, homeDir: regHome });
    assert.match(linksOut, /web/);
    assert.match(linksOut, /RO/);
    assert.match(linksOut, /live: http:/);

    await runCli(['unlink', 'web'], { cwd: dirA, homeDir: regHome });
    const linksAfter = await runCli(['links'], { cwd: dirA, homeDir: regHome });
    assert.match(linksAfter, /No linked projects/);

    // Incomplete `-P` MUST reject instead of falling back to current Hub!
    await assert.rejects(
      () => runCli(['status', '-P'], { cwd: dirA, homeDir: regHome }),
      /Missing value for -P/
    );

    // Legacy `member add` keeps wakeImmediately: false default and forwards positional brief
    await runCli(['member', 'add', 'lazy-bot', 'agy', 'Stay idle until mentioned'], {
      cwd: dirA,
      homeDir: regHome,
    });
    const lazy = hubA.store.getMember('lazy-bot');
    assert.equal(lazy.brief, 'Stay idle until mentioned');
    assert.equal(lazy.pendingWake, false);
  } finally {
    if (hubB) await hubB.stop();
    if (hubA) await hubA.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
    fs.rmSync(regHome, { recursive: true, force: true });
  }
});

test('v2.1 cross-project MCP access control (unlinked denied, ro vs rw, live + offline writes, symlink escape & readonly member blocked)', async () => {
  const prevHome = process.env.SWARM_IT_HOME;
  const regHome = makeTempDir('swarm-it-v21-mcp-home-');
  process.env.SWARM_IT_HOME = regHome;

  const dirA = makeTempDir('swarm-it-mcp-a-');
  const dirB = makeTempDir('swarm-it-mcp-b-');
  const outsideDir = makeTempDir('swarm-it-outside-');
  fs.writeFileSync(path.join(dirB, 'contract.json'), '{"version":1}\n', 'utf8');
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET\n', 'utf8');
  fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(dirB, 'escape-file.txt'));
  fs.symlinkSync(outsideDir, path.join(dirB, 'escape-dir'));
  fs.symlinkSync(path.join(outsideDir, 'dangling-target.txt'), path.join(dirB, 'escape-dangling.txt'));

  let hubA;
  let hubB;

  try {
    hubA = new SwarmHub(dirA, { port: 0, swarmName: 'proj-a' });
    hubB = new SwarmHub(dirB, { port: 0, swarmName: 'proj-b' });
    const { url: urlA } = await hubA.start();
    await hubB.start();

    const humanA = new SwarmClient({ url: urlA });
    const humanB = new SwarmClient({ url: hubB.url });

    await humanA.addMember({
      name: 'dev-a',
      engine: 'codex',
      brief: 'Work in A',
      postBrief: false,
    });
    await humanA.addMember({
      name: 'ro-reviewer',
      engine: 'agy',
      brief: 'Read-only reviewer',
      readonly: true,
      postBrief: false,
    });
    await humanB.writeSharedMemory({ mode: 'append', content: 'Project B API contract v1' });

    const devToken = hubA.store.getMember('dev-a', { includeToken: true }).token;
    const roToken = hubA.store.getMember('ro-reviewer', { includeToken: true }).token;

    // 1. Unlinked project is denied
    const unlinkedRead = await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'project_read', arguments: { project: 'web', target: 'ls' } },
    });
    assert.equal(unlinkedRead.json.result.isError, true);
    assert.match(unlinkedRead.json.result.content[0].text, /not linked/i);

    // 2. Link Project B as RO -> reads work, writes denied
    await humanA.linkProject({ path: dirB, alias: 'web', mode: 'ro' });

    const listRes = await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'project_list', arguments: {} },
    });
    const listData = JSON.parse(listRes.json.result.content[0].text);
    assert.equal(listData.linkedProjects.length, 1);
    assert.equal(listData.linkedProjects[0].alias, 'web');
    assert.equal(listData.linkedProjects[0].mode, 'ro');
    assert.equal(listData.linkedProjects[0].liveSwarm?.url, hubB.url);

    const readFileRes = await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'project_read', arguments: { project: 'web', target: 'file', path: 'contract.json' } },
    });
    assert.equal(readFileRes.json.result.isError, undefined);
    assert.match(JSON.parse(readFileRes.json.result.content[0].text).content, /"version":1/);

    const readMemRes = await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'project_read', arguments: { project: 'web', target: 'shared_memory' } },
    });
    assert.match(JSON.parse(readMemRes.json.result.content[0].text).content, /API contract v1/);

    const writeRoDenied = await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'project_write',
        arguments: { project: 'web', target: 'file', path: 'note.txt', content: 'nope' },
      },
    });
    assert.equal(writeRoDenied.json.result.isError, true);
    assert.match(writeRoDenied.json.result.content[0].text, /read-only \(ro\)/i);

    // 3. Path traversal & symlink escapes blocked
    for (const badPath of ['../secret.txt', 'escape-file.txt']) {
      const esc = await postMcp(urlA, devToken, {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'project_read', arguments: { project: 'web', target: 'file', path: badPath } },
      });
      assert.equal(esc.json.result.isError, true, `Expected escape read blocked for ${badPath}`);
    }

    // 4. Upgrade link to RW -> file, shared_memory, board, task writes succeed on live Project B
    await humanA.linkProject({ path: dirB, alias: 'web', mode: 'rw' });

    // New file inside escaping symlink dir MUST still be blocked
    const symlinkDirWrite = await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'project_write',
        arguments: { project: 'web', target: 'file', path: 'escape-dir/pwn.txt', content: 'bad' },
      },
    });
    assert.equal(symlinkDirWrite.json.result.isError, true);
    assert.equal(fs.existsSync(path.join(outsideDir, 'pwn.txt')), false);

    // Dangling symlink pointing outside root MUST be blocked before writeFileSync follows it
    const danglingWrite = await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 71,
      method: 'tools/call',
      params: {
        name: 'project_write',
        arguments: { project: 'web', target: 'file', path: 'escape-dangling.txt', content: 'escaped' },
      },
    });
    assert.equal(danglingWrite.json.result.isError, true);
    assert.equal(fs.existsSync(path.join(outsideDir, 'dangling-target.txt')), false);

    // Missing content parameter MUST be rejected and NOT truncate existing files
    const missingContentWrite = await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 72,
      method: 'tools/call',
      params: {
        name: 'project_write',
        arguments: { project: 'web', target: 'file', path: 'contract.json' },
      },
    });
    assert.equal(missingContentWrite.json.result.isError, true);
    assert.match(fs.readFileSync(path.join(dirB, 'contract.json'), 'utf8'), /"version":1/);

    // Readonly member cannot write files even to an RW linked project
    const roMemberFileWrite = await postMcp(urlA, roToken, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'project_write',
        arguments: { project: 'web', target: 'file', path: 'from-ro.txt', content: 'denied' },
      },
    });
    assert.equal(roMemberFileWrite.json.result.isError, true);
    assert.match(roMemberFileWrite.json.result.content[0].text, /read-only/i);

    // Authorized RW dev-a writes file, shared_memory, board, and task into live Project B
    const writeFileRes = await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: {
        name: 'project_write',
        arguments: { project: 'web', target: 'file', path: 'generated/types.ts', content: 'export type Id = string;\n' },
      },
    });
    assert.equal(writeFileRes.json.result.isError, undefined);
    assert.equal(
      fs.readFileSync(path.join(dirB, 'generated/types.ts'), 'utf8'),
      'export type Id = string;\n'
    );

    await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'project_write',
        arguments: { project: 'web', target: 'shared_memory', content: 'Synced DTO from proj-a' },
      },
    });
    // Simulate Project B already having consumed auto-dispatch budget; cross-project board post MUST NOT reset it!
    hubB.store.setMeta('auto_dispatches_used', '5');
    await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'project_write',
        arguments: { project: 'web', target: 'board', body: 'Updated generated/types.ts for you' },
      },
    });
    assert.equal(hubB.store.getSwarmState().autoDispatchesUsed, 5);
    await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'project_write',
        arguments: { project: 'web', target: 'task', title: 'Adopt new Id type' },
      },
    });

    const stateB = await humanB.getState();
    assert.match(stateB.sharedMemory.content, /\[from proj-a\/@dev-a\] Synced DTO from proj-a/);
    assert.ok(stateB.posts.some((p) => p.body.includes('Updated generated/types.ts for you')));
    assert.ok(stateB.tasks.some((t) => t.title === 'Adopt new Id type'));

    // 5. Offline Project B shared_memory write persists cleanly into its swarm.db across restart!
    await hubB.stop();
    hubB = null;

    await postMcp(urlA, devToken, {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'project_write',
        arguments: { project: 'web', target: 'shared_memory', content: 'Offline sync note' },
      },
    });

    hubB = new SwarmHub(dirB, { port: 0, swarmName: 'proj-b' });
    await hubB.start();
    const restartedMem = hubB.store.getSharedMemory();
    assert.match(restartedMem.content, /Offline sync note/);
  } finally {
    if (hubB) await hubB.stop();
    if (hubA) await hubA.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
    fs.rmSync(regHome, { recursive: true, force: true });
  }
});

test('v2.1 disk usage and clean worktree prune API', async () => {
  const prevHome = process.env.SWARM_IT_HOME;
  const regHome = makeTempDir('swarm-it-v21-prune-home-');
  process.env.SWARM_IT_HOME = regHome;
  const repo = makeTempDir('swarm-it-prune-repo-');
  let hub;

  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(repo, 'README.md'), '# hello\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

    hub = new SwarmHub(repo, { port: 0 });
    const { url } = await hub.start();
    const human = new SwarmClient({ url });

    await human.addMember({
      name: 'wt-clean',
      engine: 'agy',
      brief: 'Clean worktree',
      workspace: 'worktree',
      postBrief: false,
    });
    const m = hub.store.getMember('wt-clean');
    assert.ok(fs.existsSync(m.workspacePath));

    // Kill member -> clean worktree removed by kill; create an orphan clean worktree dir inside .swarm-it/worktrees
    const wtRoot = path.join(repo, '.swarm-it', 'worktrees', 'orphan-clean');
    execFileSync('git', ['worktree', 'add', '-b', 'swarm-it/orphan-clean', wtRoot, 'HEAD'], {
      cwd: repo,
      stdio: 'ignore',
    });
    assert.ok(fs.existsSync(wtRoot));

    const diskBefore = await human.getDiskUsage();
    assert.ok(diskBefore.totalBytes > 0);
    assert.equal(diskBefore.worktrees.length >= 2, true);

    const pruned = await human.pruneWorktrees({ force: false });
    assert.ok(pruned.removed.includes('orphan-clean'));
    assert.equal(fs.existsSync(wtRoot), false);
    // Active member's worktree is NOT pruned — even when force: true!
    const prunedForce = await human.pruneWorktrees({ force: true });
    assert.equal(prunedForce.removed.includes('wt-clean'), false);
    assert.equal(fs.existsSync(m.workspacePath), true);
  } finally {
    if (hub) await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(regHome, { recursive: true, force: true });
  }
});
