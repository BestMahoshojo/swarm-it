import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SwarmClient } from '../src/client.mjs';
import { ROLE_PRESETS } from '../src/constants.mjs';
import {
  findRunningProject,
  getRunningLauncher,
  listRecentProjects,
} from '../src/registry.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'swarm-it');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function runCli(args, { cwd, homeDir }) {
  const { stdout } = await execFileAsync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    env: { ...process.env, SWARM_IT_HOME: homeDir, SWARM_IT_NO_OPEN: '1' },
    encoding: 'utf8',
    timeout: 15000,
  });
  return stdout;
}

test('v2.4 bare `swarmit up` launches VS Code-style Welcome Launcher without polluting cwd, records recent, and exposes assistant preset', async () => {
  const regHome = makeTempDir('swarm-it-v24-home-');
  const fakeHomeCwd = makeTempDir('swarm-it-v24-cwd-');
  const targetProj = makeTempDir('swarm-it-v24-proj-');
  const prevHome = process.env.SWARM_IT_HOME;
  process.env.SWARM_IT_HOME = regHome;

  // Verify optional assistant role preset exists and is read-only
  const assistant = ROLE_PRESETS.find((p) => p.id === 'assistant');
  assert.ok(assistant);
  assert.equal(assistant.readonly, true);

  try {
    // 1. Bare `swarmit up` starts Welcome Launcher and does NOT create `.swarm-it` inside cwd!
    const upOut = await runCli(['up', '--port', '48779'], { cwd: fakeHomeCwd, homeDir: regHome });
    assert.match(upOut, /Welcome Home/i);
    assert.equal(fs.existsSync(path.join(fakeHomeCwd, '.swarm-it')), false);

    const launcher = getRunningLauncher();
    assert.ok(launcher, 'Welcome Launcher should register in ~/.swarm-it/launcher.json');

    // Verify welcome.html and /api/launcher/state work cleanly
    const htmlRes = await fetch(`${launcher.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /welcome\.js/);

    const stRes = await fetch(`${launcher.url}/api/launcher/state`);
    assert.equal(stRes.status, 200);
    const stJson = await stRes.json();
    assert.equal(stJson.runningProjects.length, 0);

    // 2. Spawn a blank project via Launcher API -> starts with 0 members (no forced roles) and no Leader!
    const spawnRes = await fetch(`${launcher.url}/api/projects/spawn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectPath: targetProj }),
    });
    assert.equal(spawnRes.status, 201);
    const spawned = await spawnRes.json();
    assert.ok(spawned.project?.url);

    const projClient = new SwarmClient({ url: spawned.project.url });
    const projState = await projClient.getState();
    assert.equal(projState.swarm.leaderMemberId, null);
    assert.equal(projState.members.length, 0);
    assert.equal(projState.launcherUrl, launcher.url);

    // 2b. Verify reopening a stopped project preserves its stored approvalMode (ask-human)!
    await projClient.updateSwarm({ approvalMode: 'ask-human' });
    await projClient.shutdown();
    const stopDeadline = Date.now() + 3000;
    while (Date.now() < stopDeadline && findRunningProject(targetProj)) {
      await new Promise((r) => setTimeout(r, 80));
    }
    const reopenRes = await fetch(`${launcher.url}/api/projects/spawn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectPath: targetProj, approvalMode: null }),
    });
    assert.equal(reopenRes.status, 201);
    const reopened = await reopenRes.json();
    const reopenedState = await new SwarmClient({ url: reopened.project.url }).getState();
    assert.equal(reopenedState.swarm.approvalMode, 'ask-human');

    // 3. Recent projects records the opened project cleanly
    const recents = listRecentProjects();
    assert.ok(recents.some((r) => r.projectRoot === fs.realpathSync(targetProj) && r.alreadyRunning));

    // 4. `swarmit down all` cleanly stops BOTH the project Hub AND the Welcome Launcher!
    const downOut = await runCli(['down', 'all'], { cwd: fakeHomeCwd, homeDir: regHome });
    assert.match(downOut, /Stopped Welcome Launcher/);

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && (getRunningLauncher() || findRunningProject(targetProj))) {
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.equal(getRunningLauncher(), null);
    assert.equal(findRunningProject(targetProj), null);
  } finally {
    const l = getRunningLauncher();
    if (l) await fetch(`${l.url}/api/shutdown`, { method: 'POST' }).catch(() => {});
    const p = findRunningProject(targetProj);
    if (p) await fetch(`${p.url}/api/shutdown`, { method: 'POST' }).catch(() => {});
    if (prevHome === undefined) delete process.env.SWARM_IT_HOME;
    else process.env.SWARM_IT_HOME = prevHome;
    fs.rmSync(fakeHomeCwd, { recursive: true, force: true });
    fs.rmSync(targetProj, { recursive: true, force: true });
    fs.rmSync(regHome, { recursive: true, force: true });
  }
});
