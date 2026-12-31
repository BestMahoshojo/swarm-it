import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SwarmHub } from '../src/hub.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-floor-'));
}

async function waitFor(predicate, timeoutMs = 5000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting after ${timeoutMs}ms`);
}

async function callMcp(url, token, name, args = {}) {
  const res = await fetch(`${url}/mcp/${token}`, {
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
  return {
    status: res.status,
    isError: Boolean(parsed?.result?.isError),
    data: JSON.parse(text),
  };
}

test('ordered floor control relays speakers sequentially, board_pass suppresses filler, and Quest rooms isolate discussion', async () => {
  const tmpBase = makeTempDir();
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = path.join(tmpBase, 'home');
  const dir = path.join(tmpBase, 'proj');
  fs.mkdirSync(dir, { recursive: true });

  const executionOrder = [];
  const concurrentCount = { active: 0, maxObserved: 0 };
  const promptsByMember = new Map();
  const handlers = new Map();

  const mockRunner = async ({ member, prompt }) => {
    concurrentCount.active += 1;
    if (concurrentCount.active > concurrentCount.maxObserved) {
      concurrentCount.maxObserved = concurrentCount.active;
    }
    executionOrder.push(member.name);
    const list = promptsByMember.get(member.name) || [];
    list.push(prompt);
    promptsByMember.set(member.name, list);
    try {
      await new Promise((r) => setTimeout(r, 35));
      const fn = handlers.get(member.name);
      if (typeof fn === 'function') {
        handlers.delete(member.name);
        return await fn({ member, prompt });
      }
      return { ok: true, reply: `Reply from @${member.name}`, sessionId: `sess-${member.name}` };
    } finally {
      concurrentCount.active -= 1;
    }
  };

  const hub = new SwarmHub(dir, {
    port: 0,
    customRunners: { agy: mockRunner, codex: mockRunner },
    leaderMemberId: null,
    swarmName: 'floor-test',
  });

  try {
    await hub.start();
    hub.store.addMember({ name: 'sirius', engine: 'codex', role: 'Architect', brief: 'Design architecture' });
    hub.store.addMember({ name: 'vega', engine: 'agy', role: 'Backend', brief: 'Backend APIs' });
    hub.store.addMember({ name: 'turing', engine: 'codex', role: 'QA', brief: 'Testing & edge cases' });
    const sirius = hub.store.getMember('sirius', { includeToken: true });
    const vega = hub.store.getMember('vega', { includeToken: true });
    const turing = hub.store.getMember('turing', { includeToken: true });

    // 1. Ordered Floor Control + Silent Pass (`board_pass`):
    //    - sirius speaks first and posts via board_post (even mentioning @vega shouldn't double-wake vega prematurely!)
    //    - vega speaks second, SEES sirius's post, and calls `board_pass` -> 0 chat bubbles, 1 quiet system notice
    //    - turing speaks third, SEES sirius's post, adds QA angle, and finishes the queue
    handlers.set('sirius', async () => {
      await callMcp(hub.url, sirius.token, 'board_post', {
        body: '架构建议：使用 SQLite WAL 模式，@vega 稍后看下是否需要改表。',
        to: ['vega'],
      });
      return { ok: true, reply: '', sessionId: 'sess-sirius' };
    });

    handlers.set('vega', async () => {
      const passRes = await callMcp(hub.url, vega.token, 'board_pass', {
        reason: '同意 @sirius 方案，后端无需额外改动',
      });
      assert.equal(passRes.isError, false);
      assert.equal(passRes.data.passed, true);
      // Even if model emits stray text after calling board_pass, completeTurn MUST suppress auto_reply!
      return { ok: true, reply: 'This stray text must NOT become an auto_reply bubble!', sessionId: 'sess-vega' };
    });

    handlers.set('turing', async () => ({
      ok: true,
      reply: '补充测试视角：WAL 模式下要补一个并发写入回归用例。',
      sessionId: 'sess-turing',
    }));

    const roundRes = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visibility: 'public',
        body: '大家依次评一下存储层方案',
      }),
    });
    assert.equal(roundRes.status, 201);
    const roundData = await roundRes.json();
    assert.deepEqual(roundData.wokeMembers, ['sirius']);
    assert.deepEqual(roundData.queuedMembers, ['vega', 'turing']);

    await waitFor(
      () =>
        hub.store.getMember('sirius').totalTurns === 1 &&
        hub.store.getMember('vega').totalTurns === 1 &&
        hub.store.getMember('turing').totalTurns === 1 &&
        hub.store.getMember('turing').status === 'waiting' &&
        hub.store.getSwarmState().floorQueue === null
    );

    // Strictly sequential execution: max concurrent speakers = 1, exact order [sirius, vega, turing]
    assert.equal(concurrentCount.maxObserved, 1);
    assert.deepEqual(executionOrder, ['sirius', 'vega', 'turing']);

    // Speaker 1 got floor queue guidance; Speaker 2 & 3 ACTUALLY SAW sirius's reply before speaking!
    const siriusP1 = promptsByMember.get('sirius')[0];
    const vegaP1 = promptsByMember.get('vega')[0];
    const turingP1 = promptsByMember.get('turing')[0];
    assert.match(siriusP1, /Ordered Floor Queue: You currently hold the floor; @vega, @turing/);
    assert.match(vegaP1, /使用 SQLite WAL 模式/);
    assert.match(turingP1, /使用 SQLite WAL 模式/);
    assert.match(turingP1, /Ordered Floor Queue: You are the final speaker/);

    // vega's board_pass suppressed auto_reply (0 chat/auto_reply posts from vega) and logged 1 quiet pass notice!
    const allPosts1 = hub.store.listPosts();
    assert.equal(allPosts1.filter((p) => p.author === 'vega' && p.kind !== 'system').length, 0);
    const passNotice = allPosts1.find((p) => p.kind === 'system' && p.topic === 'pass');
    assert.ok(passNotice);
    assert.match(passNotice.body, /@vega.*同意 @sirius 方案/);

    // 2. Blind Independent Round MUST still wake all participants concurrently (not queued!)
    concurrentCount.maxObserved = 0;
    const blindRes = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visibility: 'public',
        blind: true,
        body: '盲审：各自独立给出数据库选型打分',
      }),
    });
    assert.equal(blindRes.status, 201);
    const blindData = await blindRes.json();
    assert.equal(blindData.wokeMembers.length, 3);
    assert.deepEqual(blindData.queuedMembers, []);
    assert.equal(hub.store.getSwarmState().floorQueue, null);

    await waitFor(
      () =>
        hub.store.getMember('sirius').totalTurns === 2 &&
        hub.store.getMember('vega').totalTurns === 2 &&
        hub.store.getMember('turing').totalTurns === 2 &&
        hub.store.getMember('sirius').status === 'waiting' &&
        hub.store.getMember('vega').status === 'waiting' &&
        hub.store.getMember('turing').status === 'waiting'
    );
    assert.ok(concurrentCount.maxObserved >= 2, 'Blind round must run participants concurrently');

    // 3. Quest Discussion Room (`taskId` isolation + ordered floor inside room):
    //    Quest #1 involves sirius (assignee) and vega (reviewer); turing is NOT part of Quest #1!
    const createQuestRes = await fetch(`${hub.url}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Implement OAuth PKCE',
        assignees: ['sirius'],
        reviewers: ['vega'],
        acceptanceCriteria: 'PKCE verifier verified',
      }),
    });
    assert.equal(createQuestRes.status, 201);
    const quest = (await createQuestRes.json()).task;
    assert.equal(quest.id, 1);

    // Wait for initial Quest creation wake on sirius to settle
    await waitFor(
      () =>
        hub.store.getMember('sirius').totalTurns >= 3 &&
        hub.store.getMember('sirius').status === 'waiting'
    );

    const turingTurnsBeforeQuest = hub.store.getMember('turing').totalTurns;
    const siriusTurnsBeforeRoom = hub.store.getMember('sirius').totalTurns;
    const vegaTurnsBeforeRoom = hub.store.getMember('vega').totalTurns;
    executionOrder.length = 0;
    concurrentCount.maxObserved = 0;

    handlers.set('sirius', async () => ({
      ok: true,
      reply: 'Quest #1 实现草案：采用 S256 challenge。',
      sessionId: 'sess-sirius',
    }));
    handlers.set('vega', async () => ({
      ok: true,
      reply: 'Quest #1 验收视角：S256 可以，记得校验 state 防 CSRF。',
      sessionId: 'sess-vega',
    }));

    const qRoomRes = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: quest.id,
        body: '你们俩在悬赏单 #1 房间里对齐下 PKCE 细节',
      }),
    });
    assert.equal(qRoomRes.status, 201);
    const qRoomData = await qRoomRes.json();
    assert.equal(qRoomData.post.taskId, quest.id);
    assert.equal(qRoomData.post.visibility, 'only');
    assert.deepEqual(qRoomData.post.visibilityTargets.sort(), ['sirius', 'vega']);
    assert.deepEqual(qRoomData.wokeMembers, ['sirius']);
    assert.deepEqual(qRoomData.queuedMembers, ['vega']);

    await waitFor(
      () =>
        hub.store.getMember('sirius').totalTurns === siriusTurnsBeforeRoom + 1 &&
        hub.store.getMember('vega').totalTurns === vegaTurnsBeforeRoom + 1 &&
        hub.store.getMember('vega').status === 'waiting' &&
        hub.store.getSwarmState().floorQueue === null
    );

    // Ordered inside Quest Room + replies inherit taskId & private scope + turing never woken & never sees Quest Room posts!
    assert.deepEqual(executionOrder, ['sirius', 'vega']);
    assert.equal(concurrentCount.maxObserved, 1);
    assert.equal(hub.store.getMember('turing').totalTurns, turingTurnsBeforeQuest);

    const questPosts = hub.store.listPosts().filter((p) => p.taskId === quest.id);
    assert.equal(questPosts.length, 3); // human prompt + sirius reply + vega reply
    for (const qp of questPosts) {
      assert.equal(qp.visibility, 'only');
      assert.deepEqual([...qp.visibilityTargets].sort(), ['sirius', 'vega']);
    }

    const turingRead = await callMcp(hub.url, turing.token, 'board_read', { since_id: 0, limit: 100 });
    const turingText = turingRead.data.posts.map((p) => p.body).join('\n');
    assert.doesNotMatch(turingText, /房间里对齐/);
    assert.doesNotMatch(turingText, /S256/);
    assert.doesNotMatch(turingText, /CSRF/);

    // 4. Aborting active floor speaker clears floorQueue cleanly (no stuck banner)
    hub.store.addPost({
      author: 'human',
      authorEngine: 'human',
      body: '临时测试中止清理',
      visibility: 'public',
      isHuman: true,
    });
    assert.ok(hub.store.getSwarmState().floorQueue?.current);
    const activeClaim = hub.store.claimNextTurn();
    hub.store.completeTurn({
      turnId: activeClaim.turnId,
      memberName: activeClaim.member.name,
      claimedUpToPostId: activeClaim.claimedUpToPostId,
      sharedRevSeen: 1,
      ok: false,
      aborted: true,
      error: 'Stopped by user',
    });
    assert.equal(hub.store.getSwarmState().floorQueue, null);
  } finally {
    await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
