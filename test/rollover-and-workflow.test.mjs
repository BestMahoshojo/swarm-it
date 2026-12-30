import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REALISTIC_MEMBER_NAMES_EN, REALISTIC_MEMBER_NAMES_ZH, normalizeMemberName } from '../src/constants.mjs';
import { SwarmHub } from '../src/hub.mjs';

function makeGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-rollover-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'test@swarm-it.local'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Swarm Test'], { cwd: dir, stdio: 'pipe' });
  fs.writeFileSync(path.join(dir, 'app.js'), 'export const v = 1;\n');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'pipe' });
  return dir;
}

test('Expanded random name pools include games/anime/memes/AI nicknames and validate cleanly', () => {
  assert.ok(REALISTIC_MEMBER_NAMES_ZH.length >= 60);
  assert.ok(REALISTIC_MEMBER_NAMES_EN.length >= 60);
  for (const expected of ['哈基米', '双子星', '克总', '格拉多斯', '空洞骑士', '三体', '橡皮鸭']) {
    assert.ok(REALISTIC_MEMBER_NAMES_ZH.includes(expected), `expected ZH name ${expected}`);
  }
  for (const expected of ['glados', 'hakimi', 'rubber-duck', 'hollow-knight', 'hal9000']) {
    assert.ok(REALISTIC_MEMBER_NAMES_EN.includes(expected), `expected EN name ${expected}`);
  }
  for (const name of [...REALISTIC_MEMBER_NAMES_ZH, ...REALISTIC_MEMBER_NAMES_EN]) {
    assert.ok(normalizeMemberName(name));
  }
});

test('In-place session rollover preserves identity/Leader/worktree, archives history, injects handoff once, and supports tunable thresholds', async () => {
  const dir = makeGitRepo();
  const seenPrompts = [];

  const hub = new SwarmHub(dir, {
    port: 0,
    autoPort: false,
    preset: 'empty',
    runtimeMode: 'batch',
    customRunners: {
      codex: async ({ prompt, member, sessionId }) => {
        seenPrompts.push({ member: member.name, sessionId, prompt });
        return {
          ok: true,
          sessionId: sessionId || `sess-${seenPrompts.length}`,
          reply: `Reply #${seenPrompts.length} from @${member.name}`,
          inputTokens: 100,
          outputTokens: 50,
        };
      },
    },
  });

  try {
    await hub.start();

    // Tune context thresholds via PATCH /api/swarm
    const patchRes = await fetch(`${hub.url}/api/swarm`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contextOverflowPolicy: 'allow-self-fork',
        contextWarnPct: 80,
        contextRepeatCompactCount: 3,
        contextRepeatCompactPct: 65,
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.swarm.contextWarnPct, 80);
    assert.equal(patched.swarm.contextRepeatCompactCount, 3);
    assert.equal(patched.swarm.contextRepeatCompactPct, 65);

    const stateRes = await fetch(`${hub.url}/api/state`);
    const st = await stateRes.json();
    assert.deepEqual(st.contextThresholds, { warnPct: 80, repeatCompactCount: 3, repeatCompactPct: 65 });

    // Spawn a worktree member and make them Leader
    const spawnRes = await fetch(`${hub.url}/api/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '天狼星',
        engine: 'codex',
        workspaceMode: 'worktree',
        role: 'Lead Engineer',
        brief: 'Own architecture and implementation.',
        wakeImmediately: false,
      }),
    });
    assert.equal(spawnRes.status, 201);
    const spawned = await spawnRes.json();
    const origBranch = spawned.member.branchName;
    const origPath = spawned.member.workspacePath;

    hub.dispatcher.setLeader('天狼星');
    hub.store.updateMember('天狼星', { sessionId: 'old-session-xyz' });
    hub.store.recordMemberContextUsage('天狼星', { used: 85000, size: 100000 });
    hub.store.incrementMemberCompactCount('天狼星');
    hub.store.incrementMemberCompactCount('天狼星');

    // Roll over in-place via HTTP API
    const rollRes = await fetch(`${hub.url}/api/members/${encodeURIComponent('天狼星')}/rollover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary: 'Auth refactor 90% done; only token refresh test left.',
        wake: true,
      }),
    });
    assert.equal(rollRes.status, 200);
    const rolled = await rollRes.json();
    assert.equal(rolled.rolledOver, true);
    assert.equal(rolled.member.name, '天狼星');
    assert.equal(rolled.member.branchName, origBranch);
    assert.equal(rolled.member.workspacePath, origPath);
    assert.equal(rolled.member.sessionId, null);
    assert.equal(rolled.member.contextUsed, 0);
    assert.equal(rolled.member.compactCount, 0);
    assert.equal(rolled.member.sessionHistory.length, 1);
    assert.equal(rolled.member.sessionHistory[0].sessionId, 'old-session-xyz');
    assert.equal(rolled.member.sessionHistory[0].contextPct, 85);
    assert.equal(rolled.member.sessionHistory[0].compactCount, 2);

    // Still exactly 1 member (no duplicate!) and still Leader
    assert.equal(hub.store.listMembers({ includeKilled: false }).length, 1);
    assert.equal(hub.store.getSwarmState().leaderMemberId, '天狼星');

    // Wait for woken fresh session turn to complete and verify handoff prompt injection
    const deadline = Date.now() + 4000;
    while (seenPrompts.length < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(seenPrompts.length, 1);
    assert.equal(seenPrompts[0].sessionId, null);
    assert.match(seenPrompts[0].prompt, /Session Handoff From Previous Context/);
    assert.match(seenPrompts[0].prompt, /Auth refactor 90% done/);

    // After fresh turn completes, handoffSummary is cleared so it isn't repeated forever
    const afterWait = Date.now() + 3000;
    while (hub.store.getMember('天狼星').handoffSummary !== null && Date.now() < afterWait) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(hub.store.getMember('天狼星').handoffSummary, null);

    // Create an in_progress task owned by 天狼星, edit file in worktree, verify Delivery Card links task and merge marks it done
    const task = hub.store.createTask({ title: 'Finish token refresh', owner: '天狼星', createdBy: 'human' });
    hub.store.updateTask(task.id, { status: 'in_progress', actor: '天狼星' });
    fs.writeFileSync(path.join(origPath, 'app.js'), 'export const v = 2;\n');
    execFileSync('git', ['add', 'app.js'], { cwd: origPath, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'update app.js'], { cwd: origPath, stdio: 'pipe' });

    await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: '@天狼星 finish up' }),
    });
    const d2 = Date.now() + 4000;
    let deliveryPost = null;
    while (!deliveryPost && Date.now() < d2) {
      const posts = hub.store.listPosts({ limit: 50 });
      deliveryPost = posts.find((p) => p.meta?.delivery?.branch === origBranch) || null;
      if (!deliveryPost) await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(deliveryPost, 'expected worktree Delivery Card');
    assert.equal(deliveryPost.meta.delivery.taskId, task.id);

    const mergeRes = await fetch(`${hub.url}/api/members/${encodeURIComponent('天狼星')}/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postId: deliveryPost.id }),
    });
    assert.equal(mergeRes.status, 200);
    const merged = await mergeRes.json();
    assert.equal(merged.completedTaskId, task.id);
    const doneTask = hub.store.listTasks().find((t) => t.id === task.id);
    assert.equal(doneTask.status, 'done');
  } finally {
    await hub.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
