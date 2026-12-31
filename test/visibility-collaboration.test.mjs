import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  canMemberSeePost,
  normalizeMemberName,
  normalizeVisibility,
  parseMentionsFromText,
  resolveTurnReplyScope,
} from '../src/constants.mjs';
import { SwarmHub } from '../src/hub.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-vis-'));
}

async function waitFor(predicate, timeoutMs = 4000, intervalMs = 25) {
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

test('visibility helpers enforce fail-closed validation and accurate reply scope resolution', () => {
  const known = new Set(['codex-lead', 'gemini-dev', 'gemini-rev']);

  // Fail-closed: empty or conflicting scopes must throw, never silently fall back to public
  assert.throws(() => normalizeVisibility({ visibility: 'only', visibleTo: [], knownNames: known }));
  assert.throws(() => normalizeVisibility({ visibility: 'except', hiddenFrom: [], knownNames: known }));
  assert.throws(() =>
    normalizeVisibility({ visibleTo: ['codex-lead'], hiddenFrom: ['gemini-dev'], knownNames: known })
  );
  assert.throws(() =>
    normalizeVisibility({ visibility: 'only', visibleTo: ['ghost-bot'], knownNames: known })
  );

  // Symmetric AI-to-AI private scope includes member author
  const sym = normalizeVisibility({
    visibility: 'only',
    visibleTo: ['codex-lead'],
    knownNames: known,
    author: 'gemini-rev',
  });
  assert.equal(sym.visibility, 'only');
  assert.deepEqual(sym.visibilityTargets.sort(), ['codex-lead', 'gemini-rev']);

  // canMemberSeePost truth table
  const dmPost = { author: 'human', visibility: 'only', visibilityTargets: ['codex-lead'] };
  assert.equal(canMemberSeePost('human', dmPost), true);
  assert.equal(canMemberSeePost('codex-lead', dmPost), true);
  assert.equal(canMemberSeePost('gemini-dev', dmPost), false);

  const hiddenPost = { author: 'human', visibility: 'except', visibilityTargets: ['gemini-dev'] };
  assert.equal(canMemberSeePost('codex-lead', hiddenPost), true);
  assert.equal(canMemberSeePost('gemini-rev', hiddenPost), true);
  assert.equal(canMemberSeePost('gemini-dev', hiddenPost), false);

  // Unrelated public chatter after a DM must NOT downgrade codex-lead's DM reply to public
  const replyScope = resolveTurnReplyScope({
    memberName: 'codex-lead',
    leaderMemberId: 'codex-lead',
    deltaPosts: [
      { id: 1, author: 'human', authorEngine: 'human', mentions: [], visibility: 'only', visibilityTargets: ['codex-lead'] },
      { id: 2, author: 'gemini-dev', authorEngine: 'agy', mentions: ['gemini-rev'], visibility: 'public', visibilityTargets: [] },
    ],
  });
  assert.equal(replyScope.visibility, 'only');
  assert.deepEqual(replyScope.visibilityTargets, ['codex-lead']);

  // Unified Unicode/CJK member names & mentions work without requiring a separate display name
  assert.equal(normalizeMemberName('主控Codex'), '主控codex');
  assert.equal(normalizeMemberName('前端'), '前端');
  const cjkMentions = parseMentionsFromText('请@主控Codex和@前端帮我看下，忽略 a.b@前端', {
    knownNames: new Set(['主控codex', '前端']),
  });
  assert.deepEqual(cjkMentions.sort(), ['主控codex', '前端'].sort());
});

test('end-to-end visibility isolation across prompt, auto_reply, MCP board_read/post, HTTP API, and SSE', async () => {
  const tmpBase = makeTempDir();
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = path.join(tmpBase, 'home');
  const dir = path.join(tmpBase, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  const capturedPrompts = [];
  const nextReplies = new Map();

  const mockRunner = async ({ member, prompt }) => {
    capturedPrompts.push({ member: member.name, prompt });
    const handler = nextReplies.get(member.name);
    if (typeof handler === 'function') {
      nextReplies.delete(member.name);
      return await handler({ member, prompt });
    }
    return { ok: true, reply: `Ack from @${member.name}`, sessionId: `sess-${member.name}` };
  };

  const hub = new SwarmHub(dir, {
    port: 0,
    customRunners: { agy: mockRunner, codex: mockRunner },
    leaderMemberId: 'codex-lead',
    swarmName: 'vis-test',
  });

  try {
    await hub.start();
    hub.store.addMember({ name: 'codex-lead', engine: 'codex', role: 'Lead', brief: 'Lead' });
    hub.store.addMember({ name: 'gemini-dev', engine: 'agy', role: 'Dev', brief: 'Build' });
    hub.store.addMember({ name: 'gemini-rev', engine: 'agy', role: 'Rev', brief: 'Review' });
    const lead = hub.store.getMember('codex-lead', { includeToken: true });
    const dev = hub.store.getMember('gemini-dev', { includeToken: true });
    const rev = hub.store.getMember('gemini-rev', { includeToken: true });

    // 1. Human sends private DM to @codex-lead (NO @mention in body -> still auto-wakes codex-lead)
    //    codex-lead auto-replies mentioning @gemini-dev -> reply MUST inherit private scope and NOT wake gemini-dev!
    nextReplies.set('codex-lead', async () => ({
      ok: true,
      reply: '私下说：我觉得 @gemini-dev 这个模块需要重构。',
      sessionId: 'sess-codex-lead',
    }));

    const dmRes = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visibility: 'only',
        visibleTo: ['codex-lead'],
        body: '私聊确认一下下一步节奏，先别告诉 @gemini-dev',
      }),
    });
    assert.equal(dmRes.status, 201);
    const dmData = await dmRes.json();
    assert.deepEqual(dmData.wokeMembers, ['codex-lead']);

    await waitFor(() =>
      hub.store.listPosts().some((p) => p.author === 'codex-lead' && p.kind === 'auto_reply')
    );

    const leadAutoReply = hub.store.listPosts().find((p) => p.author === 'codex-lead');
    assert.equal(leadAutoReply.visibility, 'only');
    assert.deepEqual(leadAutoReply.visibilityTargets, ['codex-lead']);

    // Verify prompt injected scope header & reply scope notice
    const leadPrompt1 = capturedPrompts.find((c) => c.member === 'codex-lead')?.prompt || '';
    assert.match(leadPrompt1, /\[PRIVATE: @codex-lead\]/);
    assert.match(leadPrompt1, /Reply Scope: This turn's default reply stays \*\*PRIVATE/);

    // Verify gemini-dev was NEVER woken and sees ZERO private posts via MCP, /api/board (even spoofed), /api/state, /api/events
    assert.equal(hub.store.getMember('gemini-dev').totalTurns, 0);
    assert.equal(hub.store.getMember('gemini-dev').pendingWake, false);

    const mcpDevRead = await callMcp(hub.url, dev.token, 'board_read', { since_id: 0, limit: 50 });
    assert.equal(mcpDevRead.isError, false);
    assert.equal(mcpDevRead.data.posts.length, 0);

    const spoofBoardRes = await fetch(`${hub.url}/api/board?viewer=codex-lead`, {
      headers: { Authorization: `Bearer ${dev.token}` },
    });
    const spoofBoard = await spoofBoardRes.json();
    assert.equal(spoofBoard.posts.length, 0);

    const stateAsDevRes = await fetch(`${hub.url}/api/state`, {
      headers: { Authorization: `Bearer ${dev.token}` },
    });
    const stateAsDev = await stateAsDevRes.json();
    assert.equal(stateAsDev.posts.length, 0);

    const sseAsDevRes = await fetch(`${hub.url}/api/events`, {
      headers: { Authorization: `Bearer ${dev.token}` },
    });
    assert.equal(sseAsDevRes.status, 403);

    // Human god-view sees all posts
    const humanBoard = await (await fetch(`${hub.url}/api/board`)).json();
    assert.equal(humanBoard.posts.length, 2);

    // 2. Human sends hidden-from-dev post mentioning @all -> wakes codex-lead & gemini-rev, NOT gemini-dev
    const hideRes = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visibility: 'except',
        hiddenFrom: ['gemini-dev'],
        body: '@all 先讨论一下评审标准（对 dev 隐藏）',
      }),
    });
    assert.equal(hideRes.status, 201);
    const hideData = await hideRes.json();
    assert.deepEqual(
      [...hideData.wokeMembers, ...(hideData.queuedMembers || [])].sort(),
      ['codex-lead', 'gemini-rev']
    );
    assert.equal(hideData.wokeMembers.length, 1);
    assert.equal((hideData.queuedMembers || []).length, 1);

    await waitFor(
      () =>
        hub.store.getMember('codex-lead').totalTurns >= 2 &&
        hub.store.getMember('gemini-rev').totalTurns >= 1 &&
        hub.store.getMember('codex-lead').status === 'waiting' &&
        hub.store.getMember('gemini-rev').status === 'waiting'
    );

    // gemini-dev STILL sees 0 posts (both hidden post and its inherited auto_replies!)
    const devAfterHide = await callMcp(hub.url, dev.token, 'board_read', { since_id: 0, limit: 50 });
    assert.equal(devAfterHide.data.posts.length, 0);

    // 3. AI-to-AI private DM (gemini-rev -> codex-lead) + symmetric inherited reply via MCP board_post
    nextReplies.set('codex-lead', async () => {
      // Reply via MCP without explicit visibility -> inherits ['codex-lead', 'gemini-rev']
      await callMcp(hub.url, lead.token, 'board_post', {
        body: '收到隐患，我先记下，不打扰 dev。',
      });
      // Then explicitly broadcast public instruction to gemini-dev
      await callMcp(hub.url, lead.token, 'board_post', {
        visibility: 'public',
        to: ['gemini-dev'],
        body: '@gemini-dev 请开始实现 task #1。',
      });
      return { ok: true, reply: '', sessionId: 'sess-codex-lead' };
    });

    const revDm = await callMcp(hub.url, rev.token, 'board_post', {
      to: ['codex-lead'],
      visibility: 'only',
      visible_to: ['codex-lead'],
      body: '@codex-lead 悄悄报告：auth 边界有个隐患',
    });
    assert.equal(revDm.isError, false);
    assert.equal(revDm.data.post.visibility, 'only');
    assert.deepEqual(revDm.data.post.visibilityTargets.sort(), ['codex-lead', 'gemini-rev']);

    await waitFor(
      () =>
        hub.store.getMember('gemini-dev').totalTurns >= 1 &&
        hub.store.getMember('gemini-dev').status === 'waiting' &&
        hub.store.getMember('codex-lead').status === 'waiting'
    );

    // gemini-rev sees codex-lead's symmetric private reply
    const revRead = await callMcp(hub.url, rev.token, 'board_read', { since_id: 0, limit: 50 });
    assert.ok(revRead.data.posts.some((p) => p.body.includes('收到隐患')));

    // gemini-dev sees ONLY the explicitly public broadcast (+ its own auto_reply), ZERO private/hidden posts!
    const devFinalRead = await callMcp(hub.url, dev.token, 'board_read', { since_id: 0, limit: 50 });
    const devBodies = devFinalRead.data.posts.map((p) => p.body).join('\n');
    assert.match(devBodies, /请开始实现 task #1/);
    assert.doesNotMatch(devBodies, /私聊确认/);
    assert.doesNotMatch(devBodies, /私下说/);
    assert.doesNotMatch(devBodies, /对 dev 隐藏/);
    assert.doesNotMatch(devBodies, /auth 边界/);
    assert.doesNotMatch(devBodies, /收到隐患/);

    // 4. Invalid visibility returns HTTP 400 (fail-closed)
    const badVisRes = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visibility: 'only', visibleTo: [], body: 'should fail' }),
    });
    assert.equal(badVisRes.status, 400);

    // 5. Distinct auto-assigned avatarColor + displayName update + clean aborted turns never stick lastError
    const colors = [lead.avatarColor, dev.avatarColor, rev.avatarColor];
    assert.equal(new Set(colors).size, 3);

    const patchRes = await fetch(`${hub.url}/api/members/gemini-dev`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: '前端 Gemini', avatarColor: 'violet' }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()).member;
    assert.equal(patched.displayName, '前端 Gemini');
    assert.equal(patched.avatarColor, 'violet');

    hub.store.updateMember('gemini-dev', { pendingWake: true, wakeReason: 'abort test', wakeFromHuman: true });
    const claimed = hub.store.claimNextTurn();
    hub.store.completeTurn({
      turnId: claimed.turnId,
      memberName: 'gemini-dev',
      claimedUpToPostId: claimed.claimedUpToPostId,
      sharedRevSeen: 1,
      ok: false,
      aborted: true,
      error: 'Turn aborted during setup',
    });
    assert.equal(hub.store.getMember('gemini-dev').lastError, null);
    assert.equal(hub.store.getMember('gemini-dev').status, 'waiting');

    // 6. Auto realistic entity names when user or AI omits `name`
    const autoAdd = await callMcp(hub.url, lead.token, 'member_add', {
      engine: 'agy',
      brief: 'Auto-named specialist',
      wake: false,
    });
    assert.equal(autoAdd.isError, false);
    assert.ok(autoAdd.data.member.name && !/^agent-?\d+$/i.test(autoAdd.data.member.name));

    // 7. All 5 AI reply scopes (`human_only`, `visible_to: ['human']`, subset, hidden) + explicit `to: []` prevents prose ping-pong
    const beforeDevTurns = hub.store.getMember('gemini-dev').totalTurns;
    const humanOnlyPost = await callMcp(hub.url, lead.token, 'board_post', {
      visibility: 'human_only',
      to: [],
      body: '只给用户看：@gemini-dev 名字在正文里也不应该唤醒或让对方看到',
    });
    assert.equal(humanOnlyPost.isError, false);
    assert.equal(humanOnlyPost.data.post.visibility, 'only');
    assert.deepEqual(humanOnlyPost.data.post.visibilityTargets, ['codex-lead']);
    assert.deepEqual(humanOnlyPost.data.wokeMembers, []);

    const viaHumanAlias = await callMcp(hub.url, rev.token, 'board_post', {
      visible_to: ['human'],
      to: [],
      body: '通过 visible_to:["human"] 仅向用户汇报',
    });
    assert.equal(viaHumanAlias.isError, false);
    assert.deepEqual(viaHumanAlias.data.post.visibilityTargets, ['gemini-rev']);

    const devAfterHumanOnly = await callMcp(hub.url, dev.token, 'board_read', { since_id: 0, limit: 100 });
    const devText = devAfterHumanOnly.data.posts.map((p) => p.body).join('\n');
    assert.doesNotMatch(devText, /只给用户看/);
    assert.doesNotMatch(devText, /仅向用户汇报/);

    // Explicit `to: []` in a PUBLIC post prevents accidental ping-pong even when mentioning @gemini-dev in prose
    const publicNoWake = await callMcp(hub.url, lead.token, 'board_post', {
      visibility: 'public',
      to: [],
      body: '公屏同步说明：刚才提到了 @gemini-dev 但不需要对方回复。',
    });
    assert.equal(publicNoWake.isError, false);
    assert.deepEqual(publicNoWake.data.wokeMembers, []);
    assert.equal(hub.store.getMember('gemini-dev').totalTurns, beforeDevTurns);

    // 8. Persistent context metrics + auto-compaction detection + contextOverflowPolicy=allow-self-fork + fresh_session fork
    hub.dispatcher._emitContextUsage('codex-lead', { used: 800000, size: 1000000 });
    assert.equal(hub.store.getMember('codex-lead').contextPct, 80);
    assert.equal(hub.store.getMember('codex-lead').compactCount, 0);
    // Sharp drop from 80% -> 30% automatically counts as a native compaction
    hub.dispatcher._emitContextUsage('codex-lead', { used: 300000, size: 1000000 });
    assert.equal(hub.store.getMember('codex-lead').compactCount, 1);
    hub.dispatcher._emitContextUsage('codex-lead', { used: 820000, size: 1000000 });
    hub.dispatcher._emitContextUsage('codex-lead', { used: 280000, size: 1000000 });
    assert.equal(hub.store.getMember('codex-lead').compactCount, 2);
    hub.dispatcher._emitContextUsage('codex-lead', { used: 680000, size: 1000000 });

    const setPol = await fetch(`${hub.url}/api/swarm`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contextOverflowPolicy: 'allow-self-fork' }),
    });
    assert.equal(setPol.status, 200);
    assert.equal((await setPol.json()).swarm.contextOverflowPolicy, 'allow-self-fork');

    // Fresh-session fork creates clean 0% context successor with realistic auto-name
    const freshFork = await callMcp(hub.url, lead.token, 'member_fork', {
      source_member: 'codex-lead',
      fresh_session: true,
      wake: false,
    });
    assert.equal(freshFork.isError, false);
    assert.equal(freshFork.data.nativeForked, false);
    assert.equal(freshFork.data.member.contextUsed, 0);
    assert.equal(freshFork.data.member.compactCount, 0);
    assert.ok(freshFork.data.member.name && freshFork.data.member.name !== 'codex-lead');

    // 9. Leaderless Peer Mode intuitive auto-wake:
    // - `public` without @mention wakes all ready members (no need to type @all)
    // - `except` without @mention wakes all non-hidden ready members
    // - `public` WITH @mention wakes ONLY the mentioned member while staying visible to all
    hub.dispatcher.setLeader(null);
    hub.dispatcher.pauseMember(autoAdd.data.member.name);
    hub.dispatcher.pauseMember(freshFork.data.member.name);
    const peerPub = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visibility: 'public', body: '平权圆桌开会，大家一起聊聊方案' }),
    });
    assert.equal(peerPub.status, 201);
    const peerPubData = await peerPub.json();
    assert.equal(peerPubData.wokeMembers.length, 1);
    assert.deepEqual(
      [...peerPubData.wokeMembers, ...(peerPubData.queuedMembers || [])].sort(),
      ['codex-lead', 'gemini-dev', 'gemini-rev']
    );

    const peerExcept = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visibility: 'except',
        hiddenFrom: ['gemini-dev'],
        body: '背着 dev 讨论一下方案',
      }),
    });
    assert.equal(peerExcept.status, 201);
    const peerExceptData = await peerExcept.json();
    assert.equal(peerExceptData.wokeMembers.length, 1);
    assert.deepEqual(
      [...peerExceptData.wokeMembers, ...(peerExceptData.queuedMembers || [])].sort(),
      ['codex-lead', 'gemini-rev']
    );

    const peerSingle = await fetch(`${hub.url}/api/board`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visibility: 'public',
        body: '@gemini-rev 公屏点名你先说，其余人旁听即可',
      }),
    });
    assert.equal(peerSingle.status, 201);
    const peerSingleData = await peerSingle.json();
    assert.deepEqual(peerSingleData.wokeMembers, ['gemini-rev']);
    assert.deepEqual(peerSingleData.queuedMembers, []);
  } finally {
    await hub.stop();
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
