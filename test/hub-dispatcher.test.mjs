import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SwarmClient } from '../src/client.mjs';
import { SwarmHub } from '../src/hub.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'swarm-it');

if (!process.env.SWARM_IT_HOME) {
  process.env.SWARM_IT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-hub-home-'));
}

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('Timed out waiting for condition');
}

test('Hub + Dispatcher + API scoping + dynamic spawn + auto-post fallback + MCP bridge', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-hub-'));
  let hub;
  try {
    hub = new SwarmHub(dir, {
      port: 0,
      maxAutoDispatches: 6,
      customRunners: {
        // Mock Gemini (agy) member: writes private + shared memory, spawns a new codex tester, posts to @codex-rev
        agy: async ({ member, env }) => {
          const client = new SwarmClient({
            url: env.SWARM_IT_URL,
            token: env.SWARM_IT_TOKEN,
            turnId: env.SWARM_IT_TURN_ID,
          });
          await client.writePrivateMemory({ mode: 'append', content: 'Gemini private note 1' });
          await client.writeSharedMemory({ mode: 'append', content: 'Decision: ship v0.1' });

          // Attempt to peek at codex-rev's private memory -> Hub must ignore ?member and return gemini-dev's own private memory!
          const ownPrivate = await client.readPrivateMemory('codex-rev');
          assert.equal(ownPrivate.memberName, member.name);

          // Dynamically spawn a new member on first turn
          if (member.name === 'gemini-dev' && member.totalTurns === 0) {
            await client.addMember({
              name: 'codex-tester',
              engine: 'codex',
              role: 'Ad-hoc Tester',
              brief: 'Run smoke tests',
              wakeImmediately: false,
            });
          }

          await client.postBoard({
            to: ['codex-rev'],
            body: '@codex-rev I wrote the plan to shared memory and added @codex-tester.',
          });

          return {
            ok: true,
            sessionId: 'mock-agy-1',
            reply: 'Finished explicit post.',
            inputTokens: 120,
            outputTokens: 45,
          };
        },
        // Mock Codex member: relies on auto-post fallback (does not call board_post explicitly)
        codex: async ({ member, env }) => {
          const client = new SwarmClient({
            url: env.SWARM_IT_URL,
            token: env.SWARM_IT_TOKEN,
            turnId: env.SWARM_IT_TURN_ID,
          });
          const shared = await client.readSharedMemory();
          assert.match(shared.content, /Decision: ship v0\.1/);
          await client.writePrivateMemory({ mode: 'append', content: 'Codex private check OK' });
          return {
            ok: true,
            sessionId: `mock-codex-${member.name}`,
            reply: `Verified shared memory (rev ${shared.rev}). Looks solid!`,
            inputTokens: 90,
            outputTokens: 30,
          };
        },
      },
    });

    const { url } = await hub.start();
    const human = new SwarmClient({ url });

    await human.addMember({
      name: 'gemini-dev',
      engine: 'agy',
      role: 'Gemini Dev',
      brief: 'Implement',
      postBrief: false,
    });
    await human.addMember({
      name: 'codex-rev',
      engine: 'codex',
      role: 'Codex Reviewer',
      brief: 'Review',
      postBrief: false,
    });

    // Human kicks off the swarm
    await human.postBoard({ to: ['gemini-dev'], body: '@gemini-dev start the task' });

    // Wait until both gemini-dev and codex-rev finish and return to waiting
    await waitFor(async () => {
      const st = await human.getState();
      const g = st.members.find((m) => m.name === 'gemini-dev');
      const c = st.members.find((m) => m.name === 'codex-rev');
      return g?.totalTurns === 1 && g.status === 'waiting' && c?.totalTurns === 1 && c.status === 'waiting';
    });

    const finalState = await human.getState();
    assert.ok(finalState.members.some((m) => m.name === 'codex-tester'));
    assert.ok(finalState.posts.some((p) => p.author === 'codex-rev' && p.kind === 'auto_reply'));

    // Verify private memories are strictly separated
    const gPriv = await human.readPrivateMemory('gemini-dev');
    const cPriv = await human.readPrivateMemory('codex-rev');
    assert.match(gPriv.content, /Gemini private note 1/);
    assert.doesNotMatch(gPriv.content, /Codex private check OK/);
    assert.match(cPriv.content, /Codex private check OK/);
    assert.doesNotMatch(cPriv.content, /Gemini private note 1/);

    // Verify MCP stdio bridge against the live Hub
    const codexToken = hub.store.getMember('codex-rev', { includeToken: true }).token;
    const mcpResponses = await new Promise((resolve, reject) => {
      const child = spawn('node', [BIN_PATH, 'mcp'], {
        env: { ...process.env, SWARM_IT_URL: url, SWARM_IT_TOKEN: codexToken },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const out = [];
      let buf = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) out.push(JSON.parse(line));
          if (out.length === 3) {
            child.kill();
            resolve(out);
          }
        }
      });
      child.on('error', reject);
      const reqs = [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'memory_read', arguments: { scope: 'private' } },
        },
      ];
      for (const r of reqs) child.stdin.write(`${JSON.stringify(r)}\n`);
    });

    assert.equal(mcpResponses[0].result.serverInfo.name, 'swarm-it');
    assert.ok(mcpResponses[1].result.tools.some((t) => t.name === 'board_post'));
    const memPayload = JSON.parse(mcpResponses[2].result.content[0].text);
    assert.equal(memPayload.memberName, 'codex-rev');
    assert.match(memPayload.content, /Codex private check OK/);

    // Verify CLI boolean flags (--shared --append "text" and --replace "text") do not swallow text
    const cliOut = await new Promise((resolve, reject) => {
      const child = spawn(
        'node',
        [BIN_PATH, 'mem', 'write', '--shared', '--append', 'CLI boolean flag ok'],
        { env: { ...process.env, SWARM_IT_URL: url, SWARM_IT_TOKEN: codexToken }, encoding: 'utf8' }
      );
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      child.on('close', (code) =>
        code === 0 ? resolve(stdout) : reject(new Error(`CLI failed (${code}): ${stderr}`))
      );
    });
    assert.match(cliOut, /Updated shared memory/);
    assert.match((await human.readSharedMemory()).content, /CLI boolean flag ok/);

    // Verify a second Hub cannot hijack a live Hub in the same project
    assert.throws(() => new SwarmHub(dir, { port: 0 }), /already running/);
  } finally {
    await hub?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pause + immediate wake does not launch overlapping turns and stop() waits cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-race-'));
  let hub;
  try {
    let concurrent = 0;
    let maxConcurrent = 0;
    let firstTurnStarted;
    const startedPromise = new Promise((r) => (firstTurnStarted = r));

    hub = new SwarmHub(dir, {
      port: 0,
      customRunners: {
        codex: async ({ signal }) => {
          concurrent++;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          firstTurnStarted?.();
          await new Promise((r) => {
            const t = setTimeout(r, 150);
            signal?.addEventListener('abort', () => {
              clearTimeout(t);
              setTimeout(r, 80); // simulate slow shutdown after abort
            });
          });
          concurrent--;
          return { ok: !signal?.aborted, aborted: Boolean(signal?.aborted), reply: 'ok' };
        },
      },
    });
    const { url } = await hub.start();
    const human = new SwarmClient({ url });
    await human.addMember({ name: 'codex-rev', engine: 'codex', postBrief: false });
    await human.postBoard({ to: ['codex-rev'], body: 'turn 1' });
    await startedPromise;

    // Pause then immediately wake while turn 1 is still shutting down
    await human.memberAction('codex-rev', 'pause');
    await human.memberAction('codex-rev', 'wake');

    await waitFor(async () => {
      const st = await human.getState();
      const m = st.members.find((x) => x.name === 'codex-rev');
      return m.totalTurns >= 2 && m.status === 'waiting';
    });
    assert.equal(maxConcurrent, 1);

    // Stop while a turn is active must not throw database-is-not-open
    await human.postBoard({ to: ['codex-rev'], body: 'turn 3' });
    await new Promise((r) => setTimeout(r, 20));
    await hub.stop();
    hub = null;
  } finally {
    await hub?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
