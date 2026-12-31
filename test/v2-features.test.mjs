import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SwarmClient } from '../src/client.mjs';
import { SwarmHub } from '../src/hub.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-v2-'));
}

if (!process.env.SWARM_IT_HOME) {
  process.env.SWARM_IT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-v2-home-'));
}

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition');
}

async function postMcp(url, token, body) {
  const res = await fetch(`${url}/mcp/${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: res.status === 200 ? await res.json() : null };
}

test('v2 Streamable HTTP MCP, atomic Task Board claims, leader hot-switch, hot model switch, and fork', async () => {
  const dir = makeTempDir();
  let hub;
  try {
    hub = new SwarmHub(dir, {
      port: 0,
      customRunners: {
        codex: async ({ member }) => ({
          ok: true,
          sessionId: `codex-thread-${member.name}`,
          reply: `Codex @${member.name} ran on ${member.model}`,
        }),
        agy: async ({ member }) => ({
          ok: true,
          sessionId: `agy-sess-${member.name}`,
          reply: `AGY @${member.name} ran on ${member.model}`,
        }),
      },
    });
    const { url } = await hub.start();
    const human = new SwarmClient({ url });

    // Apply Codex Lead preset -> should assign randomized themed names (never hardcoded codex-lead/gemini-dev)
    await human.request('POST', '/api/preset', { preset: 'codex-lead' });
    let st = await human.getState();
    assert.equal(st.members.length, 3);
    const leadMember = st.members.find((m) => m.name === st.swarm.leaderMemberId);
    const agyMember = st.members.find((m) => m.engine === 'agy');
    const codexPeer = st.members.find((m) => m.engine === 'codex' && m.name !== leadMember?.name);
    assert.ok(leadMember && leadMember.engine === 'codex');
    assert.ok(agyMember);
    assert.ok(codexPeer);
    assert.notEqual(leadMember.name, 'codex-lead');
    assert.notEqual(agyMember.name, 'gemini-dev');
    assert.notEqual(codexPeer.name, 'codex-dev');

    // Human message with NO @mention auto-routes to active Leader
    const { wokeMembers } = await human.postBoard({ body: 'Plan the sprint please.' });
    assert.deepEqual(wokeMembers, [leadMember.name]);

    await waitFor(async () => {
      const s = await human.getState();
      const lead = s.members.find((m) => m.name === leadMember.name);
      return lead.totalTurns === 1 && lead.status === 'waiting';
    });

    // Hot-switch Leader to AGY member -> native session IDs retained!
    await human.updateSwarm({ leaderMemberId: agyMember.name });
    st = await human.getState();
    assert.equal(st.swarm.leaderMemberId, agyMember.name);
    assert.equal(
      st.members.find((m) => m.name === leadMember.name).sessionId,
      `codex-thread-${leadMember.name}`
    );

    // Switch to Leaderless Peer Mode (null)
    await human.updateSwarm({ leaderMemberId: null });
    st = await human.getState();
    assert.equal(st.swarm.leaderMemberId, null);

    // Hot-swap model on leadMember without losing sessionId
    const swapped = await human.updateMember(leadMember.name, { model: 'gpt-6.2-luna', effort: 'low' });
    assert.equal(swapped.member.model, 'gpt-6.2-luna');
    assert.equal(swapped.member.sessionId, `codex-thread-${leadMember.name}`);

    // Fork leadMember into @codex-specialist
    const forked = await human.forkMember(leadMember.name, {
      name: 'codex-specialist',
      brief: 'Handle benchmarks',
      wakeImmediately: false,
    });
    assert.equal(forked.member.forkedFrom, leadMember.name);
    assert.equal(forked.member.engine, 'codex');

    // Test Streamable HTTP MCP `/mcp/:token` directly for AGY & Codex teammates
    const gToken = hub.store.getMember(agyMember.name, { includeToken: true }).token;
    const cToken = hub.store.getMember(codexPeer.name, { includeToken: true }).token;

    const initRes = await postMcp(url, gToken, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.json.result.serverInfo.version, '1.0.0');

    // Notification returns 202
    const notifRes = await postMcp(url, gToken, { jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(notifRes.status, 202);

    // Create 2 tasks (task #2 depends on task #1)
    const t1Res = await postMcp(url, gToken, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'task_create', arguments: { title: 'Build API' } },
    });
    const t1 = JSON.parse(t1Res.json.result.content[0].text).task;

    const t2Res = await postMcp(url, gToken, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'task_create', arguments: { title: 'Write Integration Tests', depends_on: [t1.id] } },
    });
    const t2 = JSON.parse(t2Res.json.result.content[0].text).task;

    // @codex-dev tries to claim blocked task #2 -> rejected cleanly!
    const blockedClaim = await postMcp(url, cToken, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'task_claim', arguments: { task_id: t2.id } },
    });
    assert.equal(JSON.parse(blockedClaim.json.result.content[0].text).claimed, false);

    // @gemini-dev claims task #1 -> succeeds; @codex-dev racing for task #1 -> fails atomically!
    const claimA = await postMcp(url, gToken, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'task_claim', arguments: { task_id: t1.id } },
    });
    assert.equal(JSON.parse(claimA.json.result.content[0].text).claimed, true);

    const claimB = await postMcp(url, cToken, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'task_claim', arguments: { task_id: t1.id } },
    });
    assert.equal(JSON.parse(claimB.json.result.content[0].text).claimed, false);

    // Complete task #1 -> now @codex-dev can claim task #2!
    await postMcp(url, gToken, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'task_update', arguments: { task_id: t1.id, status: 'done', result: 'API ready' } },
    });
    const unblockedClaim = await postMcp(url, cToken, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'task_claim', arguments: { task_id: t2.id } },
    });
    assert.equal(JSON.parse(unblockedClaim.json.result.content[0].text).claimed, true);
  } finally {
    await hub?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2 interactive approval queue resolves waiting runner turn', async () => {
  const dir = makeTempDir();
  let hub;
  try {
    let observedDecision = null;
    hub = new SwarmHub(dir, {
      port: 0,
      approvalMode: 'ask-human',
      customRunners: {
        codex: async ({ onApprovalRequest }) => {
          observedDecision = await onApprovalRequest({
            kind: 'command',
            title: 'Run npm test',
            detail: { command: 'npm test' },
            options: [
              { id: 'accept', label: 'Approve' },
              { id: 'decline', label: 'Decline' },
            ],
          });
          return { ok: true, sessionId: 'c1', reply: `Decision was ${observedDecision.decision}` };
        },
      },
    });
    const { url } = await hub.start();
    const human = new SwarmClient({ url });
    await human.addMember({ name: 'codex-rev', engine: 'codex', postBrief: false });
    await human.postBoard({ to: ['codex-rev'], body: '@codex-rev run check' });

    const pending = await waitFor(async () => {
      const res = await human.listApprovals({ pendingOnly: true });
      return res.approvals.length > 0 ? res.approvals[0] : null;
    });
    assert.equal(pending.memberName, 'codex-rev');
    assert.equal(pending.kind, 'command');

    await human.resolveApproval(pending.id, { decision: 'accept' });

    // A second resolve attempt must fail with 409 and NOT overwrite the first decision
    await assert.rejects(
      () => human.resolveApproval(pending.id, { decision: 'decline' }),
      (err) => err.statusCode === 409
    );

    await waitFor(async () => {
      const st = await human.getState();
      return st.members.find((m) => m.name === 'codex-rev').totalTurns === 1;
    });
    assert.equal(observedDecision?.decision, 'accept');

    // An open GET /mcp/:token SSE stream must NOT block hub.stop()
    const token = hub.store.getMember('codex-rev', { includeToken: true }).token;
    const ac = new AbortController();
    const ssePromise = fetch(`${url}/mcp/${encodeURIComponent(token)}`, { signal: ac.signal }).catch(() => {});
    await new Promise((r) => setTimeout(r, 40));
    const stopStart = Date.now();
    await hub.stop();
    hub = null;
    ac.abort();
    await ssePromise;
    assert.ok(Date.now() - stopStart < 2000, 'hub.stop() should drain open MCP SSE streams promptly');
  } finally {
    await hub?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
