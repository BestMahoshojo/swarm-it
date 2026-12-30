import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseMentionsFromText } from '../src/constants.mjs';
import { SwarmStore } from '../src/store.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-store-'));
}

test('parseMentionsFromText ignores code blocks, inline code, blockquotes, and self', () => {
  const known = new Set(['gemini-dev', 'codex-rev', 'coordinator']);
  const text = [
    'Hey @codex-rev please review this.',
    'Ignore inline `@coordinator` and emails foo@codex-rev.com.',
    '> Quoted @coordinator should also be ignored.',
    '```js',
    '// @coordinator in fenced code should be ignored',
    '```',
    'Self @gemini-dev should be excluded.',
  ].join('\n');

  const mentions = parseMentionsFromText(text, { knownNames: known, exclude: 'gemini-dev' });
  assert.deepEqual(mentions, ['codex-rev']);

  // CJK characters immediately before/after @mention should match while dotted emails do not
  const cjk = parseMentionsFromText('请@codex-rev帮我看下，不要误判 a.b@coordinator', { knownNames: known });
  assert.deepEqual(cjk, ['codex-rev']);
});

test('SwarmStore handles durable posts, wake cursors, budget pause, and crash recovery', () => {
  const dir = makeTempDir();
  try {
    const store = new SwarmStore(dir, { maxAutoDispatches: 1 });
    store.addMember({ name: 'gemini-dev', engine: 'agy', role: 'Dev', brief: 'Build' });
    store.addMember({ name: 'codex-rev', engine: 'codex', role: 'Rev', brief: 'Review' });

    // Human mentions gemini-dev -> wakes with fromHuman=true (doesn't charge auto budget)
    const { post: p1, wokeMembers } = store.addPost({
      author: 'human',
      authorEngine: 'human',
      mentions: ['gemini-dev'],
      body: '@gemini-dev build feature X',
      isHuman: true,
    });
    assert.equal(p1.id, 1);
    assert.deepEqual(wokeMembers, ['gemini-dev']);

    const turn1 = store.claimNextTurn();
    assert.equal(turn1.member.name, 'gemini-dev');
    assert.equal(turn1.claimedUpToPostId, 1);
    assert.equal(store.getSwarmState().autoDispatchesUsed, 0);

    // Mid-turn, human sends another message mentioning gemini-dev -> stays queued for next turn
    store.addPost({
      author: 'human',
      authorEngine: 'human',
      mentions: ['gemini-dev'],
      body: '@gemini-dev also add a test',
      isHuman: true,
    });
    assert.equal(store.getMember('gemini-dev').pendingWake, true);

    // gemini-dev explicitly posts to @codex-rev during turn 1
    store.addPost({
      author: 'gemini-dev',
      authorEngine: 'agy',
      mentions: ['codex-rev'],
      body: '@codex-rev ready for review',
      turnId: turn1.turnId,
    });

    store.completeTurn({
      turnId: turn1.turnId,
      memberName: 'gemini-dev',
      claimedUpToPostId: turn1.claimedUpToPostId,
      sharedRevSeen: 1,
      sessionId: 'agy-sess-1',
      ok: true,
      reply: 'Done (should not duplicate auto-post because explicit_posts=1)',
    });

    // Should NOT auto-post a duplicate because turn1 posted explicitly
    assert.equal(store.listPosts().length, 3);
    assert.equal(store.getMember('gemini-dev').sessionId, 'agy-sess-1');
    // gemini-dev still has pendingWake from post #2 (which arrived after claimUpToPostId=1)
    assert.equal(store.getMember('gemini-dev').pendingWake, true);

    // Claim codex-rev (after gemini-dev's human-triggered wake)
    const turn2 = store.claimNextTurn();
    assert.equal(turn2.member.name, 'gemini-dev');
    store.completeTurn({
      turnId: turn2.turnId,
      memberName: 'gemini-dev',
      claimedUpToPostId: turn2.claimedUpToPostId,
      sharedRevSeen: 1,
      sessionId: 'agy-sess-1',
      ok: true,
      reply: '',
    });

    // Now codex-rev's non-human wake runs and uses 1/1 auto-dispatch budget
    const turn3 = store.claimNextTurn();
    assert.equal(turn3.member.name, 'codex-rev');
    assert.equal(store.getSwarmState().autoDispatchesUsed, 1);

    // Simulate crash while codex-rev is active by closing & reopening store + calling recoverInterruptedTurns
    store.close();
    const recovered = new SwarmStore(dir);
    assert.equal(recovered.recoverInterruptedTurns(), 1);
    assert.equal(recovered.getMember('codex-rev').status, 'waiting');
    const turns = recovered.listTurns({ memberName: 'codex-rev' });
    assert.equal(turns[0].status, 'interrupted');

    // Enqueue another non-human wake -> hits maxAutoDispatches=1 and pauses cleanly
    recovered.addPost({
      author: 'codex-rev',
      authorEngine: 'codex',
      mentions: ['gemini-dev'],
      body: '@gemini-dev fix edge case',
    });
    const guarded = recovered.claimNextTurn();
    assert.equal(guarded.budgetPaused, true);
    assert.equal(recovered.getSwarmState().paused, true);
    assert.equal(recovered.getSwarmState().pauseReason, 'budget');
    // Queued wake must still be preserved!
    assert.equal(recovered.getMember('gemini-dev').pendingWake, true);

    recovered.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SwarmStore mirrors shared/private memory to disk and enforces shared revision check', () => {
  const dir = makeTempDir();
  try {
    const store = new SwarmStore(dir);
    store.addMember({ name: 'gemini-dev', engine: 'agy' });

    const s1 = store.writeSharedMemory({
      mode: 'append',
      content: 'Use REST + SSE for live board.',
      author: 'gemini-dev',
    });
    assert.equal(s1.rev, 2);
    assert.match(fs.readFileSync(s1.path, 'utf8'), /Use REST \+ SSE/);

    // Stale expectedRev should fail with REV_CONFLICT
    assert.throws(
      () =>
        store.writeSharedMemory({
          mode: 'replace',
          content: 'Clobber',
          author: 'human',
          expectedRev: 1,
        }),
      (err) => err.code === 'REV_CONFLICT' && err.currentRev === 2
    );

    const p1 = store.writePrivateMemory({
      memberName: 'gemini-dev',
      mode: 'append',
      content: 'Secret hypothesis A',
    });
    assert.equal(p1.rev, 2);
    assert.match(fs.readFileSync(p1.path, 'utf8'), /Secret hypothesis A/);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auto-reply does not skip intervening mid-turn posts and tail pagination returns newest posts', () => {
  const dir = makeTempDir();
  try {
    const store = new SwarmStore(dir);
    store.addMember({ name: 'codex-rev', engine: 'codex' });
    store.addPost({
      author: 'human',
      authorEngine: 'human',
      mentions: ['codex-rev'],
      body: 'initial task',
      isHuman: true,
    });
    const turn1 = store.claimNextTurn();
    // Human posts follow-up while codex-rev is still running
    const { post: midPost } = store.addPost({
      author: 'human',
      authorEngine: 'human',
      mentions: ['codex-rev'],
      body: 'mid-turn follow-up',
      isHuman: true,
    });
    store.completeTurn({
      turnId: turn1.turnId,
      memberName: 'codex-rev',
      claimedUpToPostId: turn1.claimedUpToPostId,
      sharedRevSeen: 1,
      sessionId: 'sess-1',
      ok: true,
      reply: 'auto reply from turn 1',
    });
    // Next turn delta must see midPost and exclude codex-rev's own auto-reply
    const turn2 = store.claimNextTurn();
    const delta = store.listPosts({
      sinceId: turn2.member.lastSeenPostId,
      upToId: turn2.claimedUpToPostId,
      limit: 100,
      tail: true,
      excludeAuthor: 'codex-rev',
    });
    assert.deepEqual(
      delta.map((p) => p.id),
      [midPost.id]
    );

    // Add 50 posts and verify tail=true returns the newest 5
    for (let i = 0; i < 50; i++) {
      store.addPost({ author: 'human', authorEngine: 'human', body: `msg-${i}`, isHuman: true });
    }
    const tail5 = store.listPosts({ sinceId: 0, limit: 5, tail: true });
    assert.equal(tail5.length, 5);
    assert.equal(tail5[4].body, 'msg-49');
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
