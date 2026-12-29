import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SwarmHub } from '../src/hub.mjs';
import { renderTuiFrame } from '../src/tui.mjs';

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function reqJson(baseUrl, method, pathname, body = undefined) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test('v1.0 native approval default, file/image attachments, live SSE streaming, context usage, and /compact', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-v1-'));
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = path.join(tmpBase, 'home');
  const projectDir = path.join(tmpBase, 'proj');
  fs.mkdirSync(projectDir, { recursive: true });

  const seenTurnAttachments = [];
  const compactCalls = [];
  let releaseTurn;
  const turnGate = new Promise((r) => (releaseTurn = r));
  let turnStartedResolve;
  const turnStarted = new Promise((r) => (turnStartedResolve = r));

  const hub = new SwarmHub(projectDir, {
    port: 0,
    customRunners: {
      agy: async (params) => {
        seenTurnAttachments.push(params.attachments || []);
        params.onStream?.({ kind: 'tool', label: 'tool(running): read_file' });
        params.onStream?.({ kind: 'thought', delta: 'Inspecting attached image...' });
        params.onStream?.({ kind: 'text', delta: 'Hello ' });
        params.onStream?.({ kind: 'text', delta: 'streamed world!' });
        params.onContextUsage?.({ used: 120000, size: 1000000 });
        turnStartedResolve?.();
        await turnGate;
        return { ok: true, reply: 'Hello streamed world!', sessionId: 'agy-sess-1', inputTokens: 100, outputTokens: 25 };
      },
      'agy:compact': async ({ member }) => {
        compactCalls.push(member.name);
        return { ok: true, engine: 'agy', native: true, summary: 'Native AGY compacted' };
      },
    },
  });

  try {
    await hub.start();

    // 1. Default approvalMode is 'native'
    const st0 = await reqJson(hub.url, 'GET', '/api/state');
    assert.equal(st0.status, 200);
    assert.equal(st0.json.swarm.approvalMode, 'native');

    // Add member
    const addRes = await reqJson(hub.url, 'POST', '/api/members', {
      name: 'gemini-dev',
      engine: 'agy',
      role: 'Engineer',
      brief: 'Test streaming and attachments',
      wake: false,
    });
    assert.equal(addRes.status, 201);

    // 2. Upload image attachment (raw binary) + text file attachment (base64 JSON)
    const pngBuf = Buffer.from(TINY_PNG_B64, 'base64');
    const upImg = await fetch(`${hub.url}/api/attachments?name=screenshot.png`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: pngBuf,
    });
    assert.equal(upImg.status, 201);
    const imgAtt = (await upImg.json()).attachment;
    assert.equal(imgAtt.kind, 'image');
    assert.equal(imgAtt.mimeType, 'image/png');
    assert.ok(fs.existsSync(imgAtt.path));

    const upTxt = await reqJson(hub.url, 'POST', '/api/attachments', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      dataBase64: Buffer.from('hello attachment text').toString('base64'),
    });
    assert.equal(upTxt.status, 201);
    const txtAtt = upTxt.json.attachment;
    assert.equal(txtAtt.kind, 'file');

    // Serve attachment back via GET
    const getImg = await fetch(`${hub.url}${imgAtt.url}`);
    assert.equal(getImg.status, 200);
    assert.equal(getImg.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await getImg.arrayBuffer()).length, pngBuf.length);

    // Regression: raw .json upload via ?name= must NOT be hijacked by JSON metadata parser (M1)
    const rawJsonPayload = JSON.stringify({ hello: 'world', nested: [1, 2, 3] });
    const upJson = await fetch(`${hub.url}/api/attachments?name=config.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawJsonPayload,
    });
    assert.equal(upJson.status, 201);
    const jsonAtt = (await upJson.json()).attachment;
    const dlJson = await fetch(`${hub.url}${jsonAtt.url}`);
    assert.equal(dlJson.status, 200);
    assert.equal(await dlJson.text(), rawJsonPayload);

    // Regression: CJK filename download must use RFC 5987 Content-Disposition without ERR_INVALID_CHAR (M2)
    const upCjk = await fetch(`${hub.url}/api/attachments?name=${encodeURIComponent('截图.png')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: pngBuf,
    });
    assert.equal(upCjk.status, 201);
    const cjkAtt = (await upCjk.json()).attachment;
    const dlCjk = await fetch(`${hub.url}${cjkAtt.url}`);
    assert.equal(dlCjk.status, 200);
    assert.match(dlCjk.headers.get('content-disposition') || '', /filename\*=UTF-8''/);

    // Regression: arbitrary server-local path injection rejected on /api/attachments (H1)
    const pathAttempt = await reqJson(hub.url, 'POST', '/api/attachments', { path: '/etc/hosts' });
    assert.equal(pathAttempt.status, 400);

    // 3. Connect SSE to observe member.stream & member.context in real time
    const ac = new AbortController();
    const sseEvents = [];
    const ssePromise = fetch(`${hub.url}/api/events`, { signal: ac.signal }).then(async (res) => {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let evName = '';
      let dataLines = [];
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop();
          for (const raw of lines) {
            const l = raw.replace(/\r$/, '');
            if (l.startsWith('event:')) evName = l.slice(6).trim();
            else if (l.startsWith('data:')) dataLines.push(l.slice(5).trim());
            else if (l === '' && dataLines.length) {
              try {
                sseEvents.push({ event: evName, data: JSON.parse(dataLines.join('\n')) });
              } catch {}
              evName = '';
              dataLines = [];
            }
          }
        }
      } catch {
        // Expected on abort
      }
    });

    // Post message with both attachments -> triggers turn
    const postRes = await reqJson(hub.url, 'POST', '/api/board', {
      body: '@gemini-dev inspect these files',
      attachments: [imgAtt.id, txtAtt.id],
    });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.json.post.attachments.length, 2);

    await turnStarted;
    // Wait briefly for throttled stream flush
    await new Promise((r) => setTimeout(r, 140));

    // Verify liveStreams & contextUsages appear in /api/state mid-turn
    const midState = await reqJson(hub.url, 'GET', '/api/state');
    assert.ok(midState.json.liveStreams['gemini-dev']);
    assert.equal(midState.json.liveStreams['gemini-dev'].text, 'Hello streamed world!');
    assert.equal(midState.json.contextUsages['gemini-dev'].pct, 12);

    // Compact while busy should safely report busy without crashing
    const busyCompact = await reqJson(hub.url, 'POST', '/api/board', { body: '/compact @gemini-dev' });
    assert.equal(busyCompact.status, 200);
    assert.equal(busyCompact.json.compacted, true);
    assert.equal(busyCompact.json.results[0].ok, false);
    assert.match(busyCompact.json.results[0].error, /busy/i);

    // Finish turn
    releaseTurn();
    for (let i = 0; i < 40; i++) {
      const st = await reqJson(hub.url, 'GET', '/api/state');
      if (st.json.members.find((m) => m.name === 'gemini-dev')?.status === 'waiting') break;
      await new Promise((r) => setTimeout(r, 30));
    }

    // Verify attachments were forwarded to runner & stream cleared cleanly
    assert.equal(seenTurnAttachments.length, 1);
    assert.equal(seenTurnAttachments[0].length, 2);
    assert.equal(seenTurnAttachments[0][0].id, imgAtt.id);
    const afterState = await reqJson(hub.url, 'GET', '/api/state');
    assert.equal(afterState.json.liveStreams['gemini-dev'], undefined);
    assert.ok(sseEvents.some((e) => e.event === 'member.stream' && e.data.text?.includes('Hello')));
    assert.ok(sseEvents.some((e) => e.event === 'member.context' && e.data.pct === 12));

    // Regression: /compact @unknown must return 400 instead of silently compacting everyone (M3)
    const unknownCompact = await reqJson(hub.url, 'POST', '/api/board', { body: '/compact @nobody' });
    assert.equal(unknownCompact.status, 400);
    assert.equal(compactCalls.length, 0);

    // 4. Native /compact when idle via composer slash command AND direct endpoint
    const cmp1 = await reqJson(hub.url, 'POST', '/api/board', { body: '/compact @gemini-dev' });
    assert.equal(cmp1.status, 200);
    assert.equal(cmp1.json.compacted, true);
    assert.equal(cmp1.json.results[0].ok, true);
    assert.deepEqual(compactCalls, ['gemini-dev']);

    const cmp2 = await reqJson(hub.url, 'POST', '/api/members/gemini-dev/compact', {});
    assert.equal(cmp2.status, 200);
    assert.equal(cmp2.json.result.ok, true);
    assert.equal(compactCalls.length, 2);

    // 5. Per-member native security policy, project rename, and /fork + /pause + /resume slash commands
    const polPatch = await reqJson(hub.url, 'PATCH', '/api/members/gemini-dev', { nativePolicy: 'auto' });
    assert.equal(polPatch.status, 200);
    assert.equal(polPatch.json.member.nativePolicy, 'auto');

    const codexAdd = await reqJson(hub.url, 'POST', '/api/members', {
      name: 'codex-dev',
      engine: 'codex',
      role: 'Coder',
      brief: 'Code',
      nativePolicy: 'codex:full-access',
      wake: false,
    });
    assert.equal(codexAdd.status, 201);
    assert.equal(codexAdd.json.member.nativePolicy, 'codex:full-access');

    // Rename project via PATCH /api/swarm -> updates runningProjects immediately
    const renProj = await reqJson(hub.url, 'PATCH', '/api/swarm', { swarmName: 'renamed-proj' });
    assert.equal(renProj.status, 200);
    assert.equal(renProj.json.swarm.swarmName, 'renamed-proj');
    assert.ok(renProj.json.runningProjects.some((p) => p.name === 'renamed-proj'));

    // Slash commands: /fork, /pause, /resume
    const forkCmd = await reqJson(hub.url, 'POST', '/api/board', {
      body: '/fork @codex-dev codex-alt explore alternative',
    });
    assert.equal(forkCmd.status, 201);
    assert.equal(forkCmd.json.forked, true);
    assert.equal(forkCmd.json.member.name, 'codex-alt');
    assert.equal(forkCmd.json.member.nativePolicy, 'codex:full-access');

    const pauseCmd = await reqJson(hub.url, 'POST', '/api/board', { body: '/pause @codex-alt' });
    assert.equal(pauseCmd.status, 200);
    assert.equal(pauseCmd.json.member.status, 'paused');

    const resumeCmd = await reqJson(hub.url, 'POST', '/api/board', { body: '/resume @codex-alt' });
    assert.equal(resumeCmd.status, 200);
    assert.equal(resumeCmd.json.member.status, 'waiting');

    // 6. TUI renders live stream & attachments cleanly
    const frame = renderTuiFrame(
      {
        panes: [
          {
            swarm: afterState.json.swarm,
            members: afterState.json.members,
            posts: afterState.json.posts,
            tasks: [],
            pendingApprovals: [],
            activities: {},
            liveStreams: {
              'gemini-dev': { memberName: 'gemini-dev', engine: 'agy', text: 'Streaming line', tool: 'tool: read', done: false },
            },
            connected: true,
            sidePane: 'roster',
            scrollOffset: 0,
            currentUrl: hub.url,
          },
        ],
        focusedIdx: 0,
        layout: 'even-h',
        zoomed: false,
        runningProjects: [{ name: 'proj', url: hub.url }],
      },
      { width: 100, height: 26 }
    );
    const joinedFrame = frame.join('\n');
    assert.match(joinedFrame, /screenshot\.png/);
    assert.match(joinedFrame, /Streaming line/);

    ac.abort();
    await ssePromise;
  } finally {
    await hub.stop().catch(() => {});
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
