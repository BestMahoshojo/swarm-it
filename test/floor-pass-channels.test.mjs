import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SwarmHub } from '../src/hub.mjs';
import { detectExternalApps, resolveLocalFilePath } from '../src/open-external.mjs';
import { buildSystemInstructions, buildTurnPrompt } from '../src/prompt.mjs';
import { ensureGitWorktreeReady, inspectGitRepo } from '../src/worktree.mjs';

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

test('cold-lurk folding summarizes old long unmentioned Hall posts while keeping mentions, Quest posts, and recent context full', () => {
  const longA = `UNMENTIONED_OLD_DETAIL ${'x'.repeat(360)} END_MARKER_OLD`;
  const longMention = `MENTIONED_DETAIL ${'y'.repeat(360)} END_MARKER_MENTION`;
  const longQuest = `QUEST_DETAIL ${'z'.repeat(360)} END_MARKER_QUEST`;
  const longRecent = `RECENT_UNMENTIONED_DETAIL ${'w'.repeat(360)} END_MARKER_RECENT`;

  const deltaPosts = [
    { id: 1, author: 'sirius', authorEngine: 'codex', mentions: [], visibility: 'public', visibilityTargets: [], body: longA, createdAt: '2026-01-01T00:00:00Z' },
    { id: 2, author: 'sirius', authorEngine: 'codex', mentions: ['turing'], visibility: 'public', visibilityTargets: [], body: longMention, createdAt: '2026-01-01T00:01:00Z' },
    { id: 3, author: 'vega', authorEngine: 'agy', mentions: [], visibility: 'public', visibilityTargets: [], taskId: 1, body: longQuest, createdAt: '2026-01-01T00:02:00Z' },
    { id: 4, author: 'vega', authorEngine: 'agy', mentions: [], visibility: 'public', visibilityTargets: [], body: 'short post 4', createdAt: '2026-01-01T00:03:00Z' },
    { id: 5, author: 'vega', authorEngine: 'agy', mentions: [], visibility: 'public', visibilityTargets: [], body: longRecent, createdAt: '2026-01-01T00:04:00Z' },
    { id: 6, author: 'human', authorEngine: 'human', mentions: [], visibility: 'public', visibilityTargets: [], body: 'msg 6', createdAt: '2026-01-01T00:05:00Z' },
    { id: 7, author: 'human', authorEngine: 'human', mentions: [], visibility: 'public', visibilityTargets: [], body: 'msg 7', createdAt: '2026-01-01T00:06:00Z' },
    { id: 8, author: 'human', authorEngine: 'human', mentions: [], visibility: 'public', visibilityTargets: [], body: 'msg 8', createdAt: '2026-01-01T00:07:00Z' },
    { id: 9, author: 'human', authorEngine: 'human', mentions: [], visibility: 'public', visibilityTargets: [], body: 'msg 9', createdAt: '2026-01-01T00:08:00Z' },
    { id: 10, author: 'human', authorEngine: 'human', mentions: ['turing'], visibility: 'public', visibilityTargets: [], body: '@turing please weigh in', createdAt: '2026-01-01T00:09:00Z' },
  ];

  const prompt = buildTurnPrompt({
    member: { name: 'turing', engine: 'codex', model: 'gpt-6.3-astra', role: 'QA', brief: 'QA', lastSeenSharedRev: 1 },
    swarmState: { swarmName: 'test', leaderMemberId: null, autoDispatchesUsed: 0, maxAutoDispatches: 12 },
    roster: [],
    tasks: [],
    deltaPosts,
    sharedMemory: { rev: 1, content: '', updatedBy: 'system' },
    isFirstTurn: false,
  });

  // Post #1 folded cleanly with board_read pull hint (tail marker stripped!)
  assert.match(prompt, /\[Folded earlier unmentioned Hall post/);
  assert.match(prompt, /board_read\(\{ since_id: 0, limit: 3 \}\)/);
  assert.doesNotMatch(prompt, /END_MARKER_OLD/);

  // Direct mention (#2), Quest post (#3), and recent window post (#5) all remain FULL
  assert.match(prompt, /END_MARKER_MENTION/);
  assert.match(prompt, /END_MARKER_QUEST/);
  assert.match(prompt, /END_MARKER_RECENT/);
});

test('multi-model Git worktree discipline: ensureGitWorktreeReady, POST /api/worktrees/isolate, and auto-worktree on MCP member_add', async () => {
  const tmpBase = makeTempDir();
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = path.join(tmpBase, 'home');
  const dir = path.join(tmpBase, 'non-git-proj');
  fs.mkdirSync(dir, { recursive: true });

  const mockRunner = async ({ member }) => ({ ok: true, reply: `ok @${member.name}`, sessionId: `s-${member.name}` });
  const hub = new SwarmHub(dir, {
    port: 0,
    customRunners: { agy: mockRunner, codex: mockRunner },
    leaderMemberId: null,
    swarmName: 'wt-isolate-test',
  });

  try {
    await hub.start();
    // Start with 2 writable inherit peers in a non-Git folder
    hub.store.addMember({ name: 'sirius', engine: 'codex', role: 'Dev A', brief: 'A', workspaceMode: 'inherit' });
    hub.store.addMember({ name: 'vega', engine: 'agy', role: 'Dev B', brief: 'B', workspaceMode: 'inherit' });
    assert.equal(inspectGitRepo(dir).isGitRepo, false);

    // 1-click isolate with initGit=true initializes Git + initial commit and moves both peers into worktrees
    const isoRes = await fetch(`${hub.url}/api/worktrees/isolate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initGit: true }),
    });
    assert.equal(isoRes.status, 200);
    const isoData = await isoRes.json();
    assert.equal(isoData.ok, true);
    assert.equal(isoData.git.isGitRepo, true);
    assert.equal(isoData.git.hasCommits, true);
    assert.equal(isoData.isolated.length, 2);

    const mA = hub.store.getMember('sirius', { includeToken: true });
    const mB = hub.store.getMember('vega');
    assert.equal(mA.workspaceMode, 'worktree');
    assert.equal(mB.workspaceMode, 'worktree');
    assert.notEqual(mA.workspacePath, mB.workspacePath);
    assert.ok(mA.branchName && mB.branchName);

    // Repeat call is a clean no-op
    const isoRes2 = await fetch(`${hub.url}/api/worktrees/isolate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initGit: false }),
    });
    assert.equal(isoRes2.status, 200);
    assert.equal((await isoRes2.json()).isolated.length, 0);

    // ensureGitWorktreeReady on another fresh dir creates an initial commit directly
    const dir2 = path.join(tmpBase, 'fresh-git-dir');
    fs.mkdirSync(dir2, { recursive: true });
    const info2 = ensureGitWorktreeReady(dir2);
    assert.equal(info2.isGitRepo, true);
    assert.ok(info2.headCommit);

    // Adding a new writable member on top of an existing inherit writer via MCP `member_add` auto-uses worktree
    hub.store.addMember({ name: 'lead-inherit', engine: 'codex', role: 'Lead', brief: 'Lead', workspaceMode: 'inherit' });
    const autoWtRes = await callMcp(hub.url, mA.token, 'member_add', {
      name: 'turing',
      engine: 'agy',
      brief: 'Auto-isolated writer',
      wake: false,
    });
    assert.equal(autoWtRes.isError, false);
    assert.equal(autoWtRes.data.member.workspaceMode, 'worktree');
  } finally {
    await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('project charter SWARM.md discovery, API editing, system injection, and mid-session hot-update', async () => {
  const tmpBase = makeTempDir();
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = path.join(tmpBase, 'home');
  const dir = path.join(tmpBase, 'charter-proj');
  fs.mkdirSync(dir, { recursive: true });

  const captured = [];
  const mockRunner = async ({ member, prompt }) => {
    captured.push({ member: member.name, prompt });
    return { ok: true, reply: `ack @${member.name}`, sessionId: `sess-${member.name}` };
  };

  const hub = new SwarmHub(dir, {
    port: 0,
    customRunners: { agy: mockRunner, codex: mockRunner },
    leaderMemberId: 'sirius',
    swarmName: 'charter-test',
  });

  try {
    await hub.start();
    hub.store.addMember({ name: 'sirius', engine: 'codex', role: 'Lead', brief: 'Lead' });

    // Initially no SWARM.md created on disk (zero repo pollution)
    const get1 = await (await fetch(`${hub.url}/api/charter`)).json();
    assert.equal(get1.charter.exists, false);
    assert.ok(get1.defaultTemplate.includes('SWARM.md'));

    // Save SWARM.md via API -> writes project root SWARM.md
    const put1 = await fetch(`${hub.url}/api/charter`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '# SWARM.md\n- RULE_ALPHA: Never use var.\n' }),
    });
    assert.equal(put1.status, 200);
    const put1Data = await put1.json();
    assert.equal(put1Data.charter.exists, true);
    assert.equal(put1Data.charter.relativePath, 'SWARM.md');
    assert.equal(fs.existsSync(path.join(dir, 'SWARM.md')), true);

    // First turn injects RULE_ALPHA via buildSystemInstructions (inlined in customRunner mode)
    await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Turn 1 check' }),
    });
    await waitFor(() => hub.store.getMember('sirius').totalTurns >= 1 && hub.store.getMember('sirius').status === 'waiting');
    assert.match(captured[0].prompt, /Project Charter \(`SWARM\.md`/);
    assert.match(captured[0].prompt, /RULE_ALPHA/);

    // Edit SWARM.md mid-session -> second turn hot-injects RULE_BETA automatically!
    await fetch(`${hub.url}/api/charter`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '# SWARM.md\n- RULE_BETA: Always write unit tests.\n' }),
    });
    await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'Turn 2 check' }),
    });
    await waitFor(() => hub.store.getMember('sirius').totalTurns >= 2 && hub.store.getMember('sirius').status === 'waiting');
    assert.match(captured[1].prompt, /RULE_BETA/);
  } finally {
    await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('dogfood regression fixes: speaker identity/anti-sycophancy, roster branch names, task_create wake:false, settled auto_reply suppression, non-stale delivery cards, and branch merge sync', async () => {
  const tmpBase = makeTempDir();
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = path.join(tmpBase, 'home');
  const dir = path.join(tmpBase, 'dogfood-reg');
  fs.mkdirSync(dir, { recursive: true });
  ensureGitWorktreeReady(dir);

  // 1. Prompt speaker identity, anti-sycophancy discipline & worktree branch visibility
  const roster = [
    { name: 'sirius', engine: 'agy', model: 'gemini-4-neon-high', role: 'Architect', workspaceMode: 'worktree', branchName: 'swarm-it/m-sirius', status: 'waiting', readonly: false },
    { name: 'vega', engine: 'agy', model: 'claude-sonnet-5-5-high', role: 'Backend', workspaceMode: 'worktree', branchName: 'swarm-it/m-vega', status: 'waiting', readonly: false },
  ];
  const sysPrompt = buildSystemInstructions({
    member: roster[0],
    swarmState: { swarmName: 'reg', leaderMemberId: 'vega' },
    useMcpTools: true,
  });
  assert.match(sysPrompt, /no sycophancy/i);
  assert.match(sysPrompt, /HUMAN \[PROJECT OWNER\]/);
  assert.match(sysPrompt, /NOT the human user/);
  assert.match(sysPrompt, /wake: false/);

  const turnPrompt = buildTurnPrompt({
    member: { ...roster[0], lastSeenSharedRev: 1 },
    swarmState: { swarmName: 'reg', leaderMemberId: 'vega', autoDispatchesUsed: 0, maxAutoDispatches: 12 },
    roster,
    tasks: [],
    deltaPosts: [
      { id: 1, author: 'human', authorEngine: 'human', mentions: [], visibility: 'public', visibilityTargets: [], body: 'Human instruction', createdAt: '2026-01-01T00:00:00Z' },
      { id: 2, author: 'vega', authorEngine: 'agy', mentions: ['sirius'], visibility: 'public', visibilityTargets: [], body: 'Peer proposal', createdAt: '2026-01-01T00:01:00Z' },
    ],
    sharedMemory: { rev: 1, content: '', updatedBy: 'system' },
    isFirstTurn: false,
  });
  assert.match(turnPrompt, /worktree:swarm-it\/m-sirius/);
  assert.match(turnPrompt, /worktree:swarm-it\/m-vega/);
  assert.match(turnPrompt, /\[#1\] HUMAN \[PROJECT OWNER\]/);
  assert.match(turnPrompt, /\[#2\] @vega \[AI LEADER · Backend, AGY\/claude-sonnet-5-5-high\]/);

  // 2. End-to-end: wake:false, non-stale delivery card, settled auto_reply suppression, and branch merge sync
  const turnActions = new Map();
  const mockRunner = async ({ member }) => {
    const fn = turnActions.get(member.name);
    if (typeof fn === 'function') {
      turnActions.delete(member.name);
      return await fn({ member });
    }
    return { ok: true, reply: `Default @${member.name}`, sessionId: `s-${member.name}` };
  };

  const hub = new SwarmHub(dir, {
    port: 0,
    customRunners: { agy: mockRunner, codex: mockRunner },
    leaderMemberId: null,
    swarmName: 'reg-hub',
  });

  try {
    await hub.start();
    hub.dispatcher.provisionAndAddMember({ name: 'sirius', engine: 'agy', role: 'Arch', brief: 'A', workspaceMode: 'worktree', postBrief: false });
    hub.dispatcher.provisionAndAddMember({ name: 'vega', engine: 'codex', role: 'Dev', brief: 'B', workspaceMode: 'worktree', postBrief: false });
    const sirius = hub.store.getMember('sirius', { includeToken: true });
    const vega = hub.store.getMember('vega', { includeToken: true });

    // task_create with wake:false creates Quest without waking assignee
    const draftQ = await callMcp(hub.url, sirius.token, 'task_create', {
      title: 'Draft Quest awaiting sign-off',
      assignees: ['vega'],
      reviewers: ['sirius'],
      wake: false,
    });
    assert.equal(draftQ.isError, false);
    assert.deepEqual(draftQ.data.wokeMembers, []);
    assert.equal(hub.store.getMember('vega').pendingWake, false);
    assert.equal(hub.store.getMember('vega').totalTurns, 0);

    // Turn 1: sirius edits and commits a real file in its worktree -> Delivery Card MUST attach to Turn 1 post
    turnActions.set('sirius', async ({ member }) => {
      fs.writeFileSync(path.join(member.workspacePath, 'feature.txt'), 'hello world\n', 'utf8');
      execFileSync('git', ['add', 'feature.txt'], { cwd: member.workspacePath, stdio: 'pipe' });
      execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@local', 'commit', '-m', 'feat: feature.txt'], {
        cwd: member.workspacePath,
        stdio: 'pipe',
      });
      return { ok: true, reply: 'Implemented feature.txt on my worktree.', sessionId: 's-sirius' };
    });
    await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: '@sirius create feature.txt' }),
    });
    await waitFor(() => hub.store.getMember('sirius').totalTurns === 1 && hub.store.getMember('sirius').status === 'waiting');
    const post1 = hub.store.listPosts().find((p) => p.author === 'sirius' && p.body.includes('feature.txt'));
    assert.ok(post1?.meta?.delivery, 'Delivery card must attach when turn actually edited worktree');
    assert.equal(post1.meta.delivery.merged, false);

    // Turn 2: sirius replies WITHOUT modifying its worktree -> MUST NOT attach stale Delivery Card!
    turnActions.set('sirius', async () => ({
      ok: true,
      reply: 'Just a discussion comment, no code edits this turn.',
      sessionId: 's-sirius',
    }));
    await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: '@sirius quick question only' }),
    });
    await waitFor(() => hub.store.getMember('sirius').totalTurns === 2 && hub.store.getMember('sirius').status === 'waiting');
    const post2 = hub.store.listPosts().find((p) => p.author === 'sirius' && p.body.includes('no code edits'));
    assert.ok(post2);
    assert.equal(post2.meta?.delivery, undefined, 'Stale Delivery Card must NOT attach on non-editing turns');

    // Turn 3: vega submits Draft Quest #1 -> sirius wakes to review and calls task_review ->
    // MUST suppress duplicate auto_reply even if sirius returns non-empty stdout text!
    turnActions.set('sirius', async () => {
      const rev = await callMcp(hub.url, sirius.token, 'task_review', {
        task_id: draftQ.data.task.id,
        decision: 'approve',
        note: 'Looks solid.',
      });
      assert.equal(rev.isError, false);
      return { ok: true, reply: 'STRAY_DUPLICATE_AUTOREPLY_MUST_BE_SUPPRESSED', sessionId: 's-sirius' };
    });
    await callMcp(hub.url, vega.token, 'task_submit', {
      task_id: draftQ.data.task.id,
      summary: 'Done',
    });
    await waitFor(() => hub.store.getMember('sirius').totalTurns === 3 && hub.store.getMember('sirius').status === 'waiting');
    const allPosts = hub.store.listPosts();
    assert.equal(
      allPosts.some((p) => p.body.includes('STRAY_DUPLICATE_AUTOREPLY_MUST_BE_SUPPRESSED')),
      false,
      'auto_reply must be suppressed when turn settled via task_review'
    );

    // Merging sirius branch WITHOUT passing postId still marks post1's Delivery Card as merged=true!
    const mergeRes = await fetch(`${hub.url}/api/members/sirius/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(mergeRes.status, 200);
    const refreshedPost1 = hub.store.getPost(post1.id);
    assert.equal(refreshedPost1.meta?.delivery?.merged, true, 'All delivery cards on merged branch must sync to merged=true');
  } finally {
    await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('detectExternalApps, resolveLocalFilePath, and human self-assigned Quests work cleanly', async () => {
  const apps = detectExternalApps();
  assert.ok(Array.isArray(apps) && apps.length >= 1);
  assert.ok(apps.some((a) => a.id === 'finder'));

  const tmpBase = makeTempDir();
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = path.join(tmpBase, 'home');
  const dir = path.join(tmpBase, 'proj');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const sampleFile = path.join(dir, 'src', 'demo.mjs');
  fs.writeFileSync(sampleFile, 'export const x = 1;\n', 'utf8');

  const wtDir = path.join(tmpBase, 'wt');
  fs.mkdirSync(wtDir, { recursive: true });
  const wtOnlyFile = path.join(wtDir, 'only-in-wt.md');
  fs.writeFileSync(wtOnlyFile, '# hi\n', 'utf8');

  // Resolves relative path, file:// URI with line anchor, and worktree fallback
  const r1 = resolveLocalFilePath('src/demo.mjs', { projectRoot: dir, memberPaths: [wtDir] });
  assert.equal(r1.exists, true);
  assert.equal(r1.resolvedPath, sampleFile);

  const r2 = resolveLocalFilePath(`file://${sampleFile}#L1-L5`, { projectRoot: dir });
  assert.equal(r2.exists, true);
  assert.equal(r2.resolvedPath, sampleFile);

  const r3 = resolveLocalFilePath('only-in-wt.md', { projectRoot: dir, memberPaths: [wtDir] });
  assert.equal(r3.exists, true);
  assert.equal(r3.resolvedPath, wtOnlyFile);

  const hub = new SwarmHub(dir, {
    port: 0,
    customRunners: { agy: async () => ({ ok: true, reply: 'ok' }) },
    swarmName: 'human-assignee-test',
  });
  try {
    await hub.start();
    hub.store.addMember({ name: 'sirius', engine: 'agy', role: 'Rev', brief: 'Rev' });
    const res = await fetch(`${hub.url}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Human handles deployment',
        description: 'Manual prod push',
        assignees: ['human'],
        reviewers: ['sirius', 'human'],
        wake: true,
      }),
    });
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.deepEqual(data.task.assignees, ['human']);
    assert.deepEqual(data.task.reviewers, ['sirius', 'human']);
    assert.deepEqual(data.wokeMembers, []);
    assert.equal(hub.store.getMember('sirius').pendingWake, false);
  } finally {
    await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
