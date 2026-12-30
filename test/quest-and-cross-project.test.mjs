import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SwarmHub } from '../src/hub.mjs';

function makeGitRepo(prefix = 'swarm-it-quest-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'test@swarm-it.local'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Swarm Test'], { cwd: dir, stdio: 'pipe' });
  fs.writeFileSync(path.join(dir, 'index.js'), 'export const ok = true;\n');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'pipe' });
  return dir;
}

async function mcpCall(hubUrl, token, toolName, args = {}) {
  const res = await fetch(`${hubUrl}/mcp/${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: toolName, arguments: args },
    }),
  });
  const payload = await res.json();
  if (payload.error) throw new Error(payload.error.message || 'MCP error');
  const text = payload.result?.content?.[0]?.text || '{}';
  if (payload.result?.isError) {
    throw new Error(text);
  }
  return JSON.parse(text);
}

test('RPG Quest lifecycle: Issuer -> Assignees -> auto-verify fail-fast -> Reviewers reject loop -> consensus sign-off', async () => {
  const dir = makeGitRepo('swarm-it-quest-flow-');
  const hub = new SwarmHub(dir, {
    port: 0,
    autoPort: false,
    preset: 'empty',
    runtimeMode: 'batch',
    verifyCommand: 'node -e "process.exit(1)"',
    customRunners: {
      codex: async () => ({ ok: true, sessionId: 'c1', reply: '' }),
      agy: async () => ({ ok: true, sessionId: 'a1', reply: '' }),
    },
  });

  try {
    await hub.start();
    const mExec = hub.store.addMember({
      name: '格拉多斯',
      engine: 'codex',
      role: '实施工程师',
      brief: 'Execute quests.',
      workspaceMode: 'inherit',
      workspacePath: dir,
      wakeImmediately: false,
      postBrief: false,
    });
    const mRev = hub.store.addMember({
      name: '哈基米',
      engine: 'agy',
      role: '架构工程师',
      brief: 'Review quests.',
      workspaceMode: 'inherit',
      workspacePath: dir,
      readonly: true,
      wakeImmediately: false,
      postBrief: false,
    });
    const execToken = hub.store.getMember('格拉多斯', { includeToken: true }).token;
    const revToken = hub.store.getMember('哈基米', { includeToken: true }).token;

    // 1. Human posts a Quest with Assignee + AI Reviewer + Human final sign-off
    const createRes = await fetch(`${hub.url}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '实现 JWT 吊销接口',
        acceptanceCriteria: '单元测试全绿且无竞态漏洞',
        assignees: ['格拉多斯'],
        reviewers: ['哈基米', 'human'],
        wake: false,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    const qid = created.task.id;
    assert.equal(created.task.createdBy, 'human');
    assert.deepEqual(created.task.assignees, ['格拉多斯']);
    assert.deepEqual(created.task.reviewers, ['哈基米', 'human']);
    assert.equal(created.task.acceptanceCriteria, '单元测试全绿且无竞态漏洞');

    // System notice logged for Notifications tab, NOT a chat bubble
    const sysNotices = hub.store.listPosts({ limit: 20 }).filter((p) => p.kind === 'system');
    assert.ok(sysNotices.some((p) => p.body.includes(`新悬赏 #${qid}`)));

    // 2. Submit fails fast when project verifyCommand fails — does NOT wake reviewers!
    const failSub = await mcpCall(hub.url, execToken, 'task_submit', {
      task_id: qid,
      summary: 'Attempt 1',
    });
    assert.equal(failSub.ok, false);
    assert.equal(failSub.submitted, false);
    assert.equal(hub.store.getTask(qid).status, 'pending');

    // 3. Fix verifyCommand so verification passes, submit again -> transitions to in_review!
    hub.store.updateSwarmSettings({ verifyCommand: 'node -e "console.log(\'ok\')"' });
    const passSub = await mcpCall(hub.url, execToken, 'task_submit', {
      task_id: qid,
      summary: 'JWT revoke endpoint + unit tests implemented.',
    });
    assert.equal(passSub.ok, true);
    assert.equal(passSub.outcome, 'in_review');
    assert.equal(hub.store.getTask(qid).status, 'in_review');
    assert.ok(passSub.verify.ok);

    // 4. AI reviewer rejects -> Quest returns to in_progress, revisionCount increments!
    const rej = await mcpCall(hub.url, revToken, 'task_review', {
      task_id: qid,
      decision: 'reject',
      note: 'Missing Redis TTL expiry on revoked key.',
    });
    assert.equal(rej.outcome, 'rejected');
    const afterRej = hub.store.getTask(qid);
    assert.equal(afterRej.status, 'in_progress');
    assert.equal(afterRej.revisionCount, 1);

    // 5. Assignee resubmits & AI reviewer approves -> ai_consensus_human_pending + executive council summary!
    await mcpCall(hub.url, execToken, 'task_submit', {
      task_id: qid,
      summary: 'Added Redis TTL matching token exp.',
    });
    const aiApp = await mcpCall(hub.url, revToken, 'task_review', {
      task_id: qid,
      decision: 'approve',
      note: 'TTL & concurrency look clean.',
    });
    assert.equal(aiApp.outcome, 'ai_consensus_human_pending');
    assert.equal(aiApp.task.status, 'in_review');
    assert.equal(aiApp.task.approvals['哈基米'].decision, 'approve');
    assert.ok(aiApp.councilPost && aiApp.councilPost.body.includes('AI 验收已全票通过'));

    // 6. Human signs off via HTTP API -> Quest reaches consensus_done!
    const humanRes = await fetch(`${hub.url}/api/tasks/${qid}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approve', note: 'LGTM' }),
    });
    assert.equal(humanRes.status, 200);
    const humanApp = await humanRes.json();
    assert.equal(humanApp.outcome, 'consensus_done');
    assert.equal(humanApp.task.status, 'done');
    assert.equal(humanApp.task.approvals.human.decision, 'approve');

    // 7. 2-round rejection circuit breaker: 2nd rejection escalates to blocked + council post with 0 assignee wakeups
    const q2Res = await fetch(`${hub.url}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '缓存穿透策略对齐',
        assignees: ['格拉多斯'],
        reviewers: ['哈基米'],
        wake: false,
      }),
    });
    const q2Id = (await q2Res.json()).task.id;
    await mcpCall(hub.url, execToken, 'task_submit', { task_id: q2Id, summary: 'Use null-value cache' });
    const r1 = await mcpCall(hub.url, revToken, 'task_review', {
      task_id: q2Id,
      decision: 'reject',
      note: 'Prefer bloom filter',
    });
    assert.equal(r1.outcome, 'rejected');
    assert.equal(r1.task.status, 'in_progress');
    assert.equal(r1.task.revisionCount, 1);

    await mcpCall(hub.url, execToken, 'task_submit', { task_id: q2Id, summary: 'Still prefer short null cache' });
    const r2 = await mcpCall(hub.url, revToken, 'task_review', {
      task_id: q2Id,
      decision: 'reject',
      note: 'Disagree on memory bound',
    });
    assert.equal(r2.outcome, 'escalated_blocked');
    assert.equal(r2.task.status, 'blocked');
    assert.equal(r2.task.revisionCount, 2);
    assert.deepEqual(r2.wokeMembers, []);
    assert.ok(r2.councilPost && r2.councilPost.body.includes('已熔断待裁决'));

    assert.ok(mExec && mRev);
  } finally {
    await hub.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Settings crossProjectAccess switch (off / ro / rw) auto-authorizes sibling Swarm projects without manual linking', async () => {
  const dirA = makeGitRepo('swarm-it-xproj-a-');
  const dirB = makeGitRepo('swarm-it-xproj-b-');
  fs.writeFileSync(path.join(dirB, 'contract.txt'), 'v1-contract\n');

  const hubA = new SwarmHub(dirA, { port: 0, autoPort: false, preset: 'empty', swarmName: 'proj-alpha' });
  const hubB = new SwarmHub(dirB, { port: 0, autoPort: false, preset: 'empty', swarmName: 'proj-beta' });

  try {
    await hubA.start();
    await hubB.start();
    hubA.store.addMember({
      name: '天狼星',
      engine: 'codex',
      role: '后端工程师',
      brief: 'Read/write sibling.',
      workspaceMode: 'inherit',
      workspacePath: dirA,
      wakeImmediately: false,
      postBrief: false,
    });
    const tokenA = hubA.store.getMember('天狼星', { includeToken: true }).token;

    // Default crossProjectAccess = 'off': denied
    assert.equal(hubA.store.getSwarmState().crossProjectAccess, 'off');
    await assert.rejects(
      () => mcpCall(hubA.url, tokenA, 'project_read', { project: 'proj-beta', target: 'file', path: 'contract.txt' }),
      /denied/i
    );

    // Toggle to 'ro' via PATCH /api/swarm: auto-discovers proj-beta, allows read, denies write
    const roRes = await fetch(`${hubA.url}/api/swarm`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ crossProjectAccess: 'ro' }),
    });
    assert.equal(roRes.status, 200);
    const listedRo = await mcpCall(hubA.url, tokenA, 'project_list', {});
    assert.equal(listedRo.crossProjectAccess, 'ro');
    assert.ok(listedRo.linkedProjects.some((p) => p.alias === 'proj-beta' && p.mode === 'ro'));

    const readOk = await mcpCall(hubA.url, tokenA, 'project_read', {
      project: 'proj-beta',
      target: 'file',
      path: 'contract.txt',
    });
    assert.match(readOk.content, /v1-contract/);

    await assert.rejects(
      () =>
        mcpCall(hubA.url, tokenA, 'project_write', {
          project: 'proj-beta',
          target: 'file',
          path: 'new.txt',
          content: 'hello',
        }),
      /read-only/i
    );

    // Toggle to 'rw': write succeeds without manual swarmit link!
    await fetch(`${hubA.url}/api/swarm`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ crossProjectAccess: 'rw' }),
    });
    const writeOk = await mcpCall(hubA.url, tokenA, 'project_write', {
      project: 'proj-beta',
      target: 'file',
      path: 'new.txt',
      content: 'cross-write-ok',
    });
    assert.equal(writeOk.ok, true);
    assert.equal(fs.readFileSync(path.join(dirB, 'new.txt'), 'utf8'), 'cross-write-ok');
  } finally {
    await hubA.stop();
    await hubB.stop();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});
