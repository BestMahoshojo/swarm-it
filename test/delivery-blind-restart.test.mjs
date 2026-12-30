import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SwarmHub } from '../src/hub.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'swarm-it');

function runGit(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function initTempGitRepo(baseDir) {
  const dir = path.join(baseDir, 'repo');
  fs.mkdirSync(dir, { recursive: true });
  runGit(dir, ['init', '-b', 'main']);
  runGit(dir, ['config', 'user.email', 'test@swarm-it.local']);
  runGit(dir, ['config', 'user.name', 'Swarm Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\n', 'utf8');
  runGit(dir, ['add', '.']);
  runGit(dir, ['commit', '-m', 'init']);
  return dir;
}

async function waitFor(predicate, timeoutMs = 5000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

async function callMcp(url, token, name, args = {}) {
  const res = await fetch(`${url}/mcp/${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const parsed = await res.json();
  const text = parsed?.result?.content?.[0]?.text || '{}';
  return { status: res.status, isError: Boolean(parsed?.result?.isError), data: JSON.parse(text) };
}

function runCli(args, env = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [BIN_PATH, ...args],
      { env: { ...process.env, SWARM_IT_NO_OPEN: '1', ...env }, timeout: 15000 },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
  });
}

test('Worktree Delivery Card auto-attaches on diff, verifies command, dispatches cross-engine review, and marks merged', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-delivery-'));
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = path.join(tmpBase, 'home');
  const repoDir = initTempGitRepo(tmpBase);

  const reviewPrompts = [];
  const hub = new SwarmHub(repoDir, {
    port: 0,
    swarmName: 'delivery-test',
    verifyCommand: 'node -e "process.exit(0)"',
    customRunners: {
      codex: async ({ member, cwd }) => {
        // Edit and commit inside isolated worktree
        fs.writeFileSync(path.join(cwd, 'feature.js'), 'export const answer = 42;\nexport const ok = true;\n', 'utf8');
        runGit(cwd, ['add', 'feature.js']);
        runGit(cwd, ['commit', '-m', 'Add feature.js']);
        return { ok: true, reply: '已完成 feature.js 实现与提交。', sessionId: `s-${member.name}` };
      },
      agy: async ({ member, prompt }) => {
        reviewPrompts.push({ member: member.name, prompt });
        return { ok: true, reply: '已只读审查 feature.js，无阻断问题。', sessionId: `s-${member.name}` };
      },
    },
  });

  try {
    await hub.start();
    const builder = hub.dispatcher.provisionAndAddMember({
      name: '江川',
      engine: 'codex',
      role: 'Builder',
      brief: 'Implement features',
      workspaceMode: 'worktree',
      postBrief: false,
    }).member;
    hub.dispatcher.provisionAndAddMember({
      name: '谢语',
      engine: 'agy',
      role: 'Readonly Reviewer',
      brief: 'Review code',
      workspaceMode: 'inherit',
      readonly: true,
      postBrief: false,
    });
    hub.dispatcher.provisionAndAddMember({
      name: '陈墨',
      engine: 'codex',
      role: 'Same-Engine Peer',
      brief: 'Same engine',
      workspaceMode: 'inherit',
      postBrief: false,
    });

    // Wake builder in worktree -> edits & commits feature.js -> Delivery Card auto-attaches!
    await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: '@江川 请实现 feature.js' }),
    });

    await waitFor(() =>
      hub.store.listPosts().some((p) => p.author === '江川' && p.meta?.delivery?.fileCount >= 1)
    );

    const deliveryPost = hub.store.listPosts().find((p) => p.author === '江川' && p.meta?.delivery);
    assert.ok(deliveryPost);
    assert.equal(deliveryPost.meta.delivery.memberName, '江川');
    assert.equal(deliveryPost.meta.delivery.fileCount, 1);
    assert.equal(deliveryPost.meta.delivery.additions, 2);
    assert.equal(deliveryPost.meta.delivery.branch, builder.branchName);
    assert.equal(deliveryPost.meta.delivery.merged, false);

    // Run passing verification command via API
    const verPass = await (
      await fetch(`${hub.url}/api/members/${encodeURIComponent('江川')}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ postId: deliveryPost.id }),
      })
    ).json();
    assert.equal(verPass.verify.ok, true);
    assert.equal(verPass.verify.exitCode, 0);
    assert.equal(hub.store.getPost(deliveryPost.id).meta.delivery.verify.ok, true);

    // Run failing verification command override
    const verFail = await (
      await fetch(`${hub.url}/api/members/${encodeURIComponent('江川')}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'node -e "console.error(\'boom\'); process.exit(2)"', postId: deliveryPost.id }),
      })
    ).json();
    assert.equal(verFail.verify.ok, false);
    assert.equal(verFail.verify.exitCode, 2);
    assert.match(verFail.verify.outputTail, /boom/);

    // Cross-engine review automatically selects AGY readonly reviewer (`谢语`), NOT same-engine `陈墨`
    const revRes = await (
      await fetch(`${hub.url}/api/members/${encodeURIComponent('江川')}/cross-review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ postId: deliveryPost.id }),
      })
    ).json();
    assert.equal(revRes.reviewer, '谢语');
    await waitFor(() => reviewPrompts.some((r) => r.member === '谢语'));
    assert.match(reviewPrompts[0].prompt, /feature\.js/);
    assert.equal(hub.store.getPost(deliveryPost.id).meta.delivery.reviewer, '谢语');

    // Merge updates main workspace AND stamps delivery.merged = true on the Delivery Card post
    const mergeRes = await (
      await fetch(`${hub.url}/api/members/${encodeURIComponent('江川')}/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ postId: deliveryPost.id }),
      })
    ).json();
    assert.equal(mergeRes.merged, true);
    assert.equal(fs.existsSync(path.join(repoDir, 'feature.js')), true);
    assert.equal(hub.store.getPost(deliveryPost.id).meta.delivery.merged, true);
  } finally {
    await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('Blind Independent Round isolates peer drafts until all submit, then auto-reveals and supports 1-round critique', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-blind-'));
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = path.join(tmpBase, 'home');
  const dir = path.join(tmpBase, 'proj');
  fs.mkdirSync(dir, { recursive: true });

  let releaseSecond;
  const secondGate = new Promise((r) => (releaseSecond = r));
  let firstDoneResolve;
  const firstDone = new Promise((r) => (firstDoneResolve = r));
  const seenPrompts = {};
  let critiqueTurns = 0;

  const hub = new SwarmHub(dir, {
    port: 0,
    swarmName: 'blind-test',
    customRunners: {
      codex: async ({ member, prompt }) => {
        seenPrompts[member.name] = prompt;
        if (prompt.includes('互相挑刺')) {
          critiqueTurns += 1;
          return { ok: true, reply: 'Codex 挑刺完成。', sessionId: 's-codex' };
        }
        const reply = 'SECRET_CODEX_PLAN_ALPHA: 建议采用方案 A（SQLite + WAL）。';
        setTimeout(() => firstDoneResolve(), 20);
        return { ok: true, reply, sessionId: 's-codex' };
      },
      agy: async ({ member, prompt }) => {
        seenPrompts[member.name] = prompt;
        if (prompt.includes('互相挑刺')) {
          critiqueTurns += 1;
          return { ok: true, reply: 'Gemini 挑刺完成。', sessionId: 's-agy' };
        }
        await secondGate;
        return { ok: true, reply: 'SECRET_GEMINI_PLAN_BETA: 建议采用方案 B（事件溯源）。', sessionId: 's-agy' };
      },
    },
  });

  try {
    await hub.start();
    hub.store.addMember({ name: '江川', engine: 'codex', role: 'Architect', brief: 'Design' });
    hub.store.addMember({ name: '谢语', engine: 'agy', role: 'Architect', brief: 'Design' });
    const tokenA = hub.store.getMember('江川', { includeToken: true }).token;
    const tokenB = hub.store.getMember('谢语', { includeToken: true }).token;

    // Start Blind Independent Round
    const res = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        blind: true,
        body: '存储选型：SQLite WAL 还是事件溯源？请独立分析。',
      }),
    });
    assert.equal(res.status, 201);
    const created = await res.json();
    assert.ok(created.blindRound);
    assert.equal(created.blindRound.status, 'open');
    assert.deepEqual(created.wokeMembers.sort(), ['江川', '谢语'].sort());

    // Wait until 江川 submits while 谢语 is still gated mid-turn
    await firstDone;
    await waitFor(() => hub.store.getBlindRound(created.blindRound.id).submitted.includes('江川'));

    const midRound = hub.store.getBlindRound(created.blindRound.id);
    assert.equal(midRound.status, 'open');
    assert.deepEqual(midRound.submitted, ['江川']);

    // CRITICAL ANTI-LEAK CHECK: While round is open, 谢语 MUST NOT see 江川's secret plan via MCP board_read!
    const bReadWhileOpen = await callMcp(hub.url, tokenB, 'board_read', { since_id: 0, limit: 50 });
    const bTextWhileOpen = bReadWhileOpen.data.posts.map((p) => p.body).join('\n');
    assert.doesNotMatch(bTextWhileOpen, /SECRET_CODEX_PLAN_ALPHA/);
    assert.match(seenPrompts['江川'] || '', /Blind Independent Round/);
    assert.match(seenPrompts['谢语'] || '', /Blind Independent Round/);
    assert.doesNotMatch(seenPrompts['谢语'] || '', /SECRET_CODEX_PLAN_ALPHA/);

    // Release 谢语 -> submits -> round AUTO-REVEALS both answers to public!
    releaseSecond();
    await waitFor(() => hub.store.getBlindRound(created.blindRound.id).status === 'revealed');

    const aReadAfter = await callMcp(hub.url, tokenA, 'board_read', { since_id: 0, limit: 50 });
    const bReadAfter = await callMcp(hub.url, tokenB, 'board_read', { since_id: 0, limit: 50 });
    assert.match(aReadAfter.data.posts.map((p) => p.body).join('\n'), /SECRET_GEMINI_PLAN_BETA/);
    assert.match(bReadAfter.data.posts.map((p) => p.body).join('\n'), /SECRET_CODEX_PLAN_ALPHA/);

    // Trigger 1-round cross-critique
    const critRes = await fetch(`${hub.url}/api/blind/${created.blindRound.id}/critique`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(critRes.status, 201);
    await waitFor(() => critiqueTurns === 2);

    // Pause one member so < 2 ready -> blind round rejects cleanly with HTTP 400
    hub.dispatcher.pauseMember('谢语');
    const badBlind = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blind: true, body: 'Should reject with <2 ready' }),
    });
    assert.equal(badBlind.status, 400);
  } finally {
    await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('CLI `swarmit restart` gracefully stops, waits for exit, and restarts on the same port', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-restart-'));
  const homeDir = path.join(tmpBase, 'home');
  const projDir = path.join(tmpBase, 'demo-restart');
  fs.mkdirSync(projDir, { recursive: true });
  const env = { SWARM_IT_HOME: homeDir };

  try {
    const upOut = await runCli(['up', projDir, '--port', '4872', '--no-open'], env);
    const pid1Match = /pid (\d+)/.exec(upOut.stdout);
    assert.ok(pid1Match, `Expected pid in up output: ${upOut.stdout}`);
    const pid1 = Number(pid1Match[1]);

    const restartOut = await runCli(['restart', 'demo-restart'], env);
    const pid2Match = /pid (\d+)/.exec(restartOut.stdout);
    assert.ok(pid2Match, `Expected pid in restart output: ${restartOut.stdout}`);
    const pid2 = Number(pid2Match[1]);
    assert.notEqual(pid2, pid1);
    assert.match(restartOut.stdout, /http:\/\/127\.0\.0\.1:4872/);

    // Verify restarted Hub is healthy on the exact same port 4872
    const state = await (await fetch('http://127.0.0.1:4872/api/state')).json();
    assert.equal(state.swarm.swarmName, 'demo-restart');
  } finally {
    await runCli(['down', 'all'], env).catch(() => {});
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
