import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  REALISTIC_MEMBER_NAMES_EN,
  REALISTIC_MEMBER_NAMES_ZH,
  normalizeMemberName,
  pickRandomMemberName,
} from '../src/constants.mjs';
import { SwarmHub } from '../src/hub.mjs';
import { SwarmLauncherServer } from '../src/launcher-server.mjs';

test('Themed random member name pools are valid, unique, and avoid generic person names', () => {
  assert.ok(REALISTIC_MEMBER_NAMES_ZH.length >= 24);
  assert.ok(REALISTIC_MEMBER_NAMES_EN.length >= 24);

  const bannedOld = new Set(['林舟', '苏晴', '陈墨', '周野', '沈微', '顾远', '许安', '陆明']);
  const seenZh = new Set();
  for (const name of REALISTIC_MEMBER_NAMES_ZH) {
    assert.equal(bannedOld.has(name), false, `old person name "${name}" should be removed`);
    const norm = normalizeMemberName(name);
    assert.equal(seenZh.has(norm), false, `duplicate ZH name "${name}"`);
    seenZh.add(norm);
  }

  const seenEn = new Set();
  for (const name of REALISTIC_MEMBER_NAMES_EN) {
    const norm = normalizeMemberName(name);
    assert.equal(seenEn.has(norm), false, `duplicate EN name "${name}"`);
    seenEn.add(norm);
  }

  const taken = REALISTIC_MEMBER_NAMES_ZH.slice(0, -1);
  const picked = pickRandomMemberName(taken, { lang: 'zh' });
  assert.equal(picked, REALISTIC_MEMBER_NAMES_ZH[REALISTIC_MEMBER_NAMES_ZH.length - 1]);
});

test('Instant folder browser API (/api/fs/list & /api/fs/mkdir) works on Launcher and Hub', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-fb-'));
  const gitSub = path.join(root, 'alpha-repo');
  const swarmSub = path.join(root, 'beta-swarm');
  const hiddenSub = path.join(root, '.secret-dir');
  fs.mkdirSync(path.join(gitSub, '.git'), { recursive: true });
  fs.mkdirSync(path.join(swarmSub, '.swarm-it'), { recursive: true });
  fs.mkdirSync(hiddenSub, { recursive: true });
  fs.writeFileSync(path.join(root, 'plain-file.txt'), 'ignore me');

  const launcher = new SwarmLauncherServer({ port: 0, autoPort: false, cwd: root });
  const hub = new SwarmHub(gitSub, {
    port: 0,
    autoPort: false,
    preset: 'empty',
  });

  try {
    await launcher.start();
    await hub.start();

    for (const baseUrl of [launcher.url, hub.url]) {
      const t0 = Date.now();
      const listRes = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(root)}`);
      const elapsedMs = Date.now() - t0;
      assert.equal(listRes.status, 200);
      assert.ok(elapsedMs < 500, `expected fast listing, took ${elapsedMs}ms`);
      const listed = await listRes.json();

      assert.equal(listed.path, fs.realpathSync(root).startsWith('/private') ? path.resolve(root) : listed.path);
      assert.ok(Array.isArray(listed.breadcrumbs) && listed.breadcrumbs.length >= 2);
      assert.ok(Array.isArray(listed.shortcuts) && listed.shortcuts.length >= 2);

      const names = listed.entries.map((e) => e.name);
      assert.deepEqual(names, ['alpha-repo', 'beta-swarm']);
      assert.equal(listed.entries.find((e) => e.name === 'alpha-repo').isGit, true);
      assert.equal(listed.entries.find((e) => e.name === 'beta-swarm').hasSwarm, true);

      // Hidden directories only appear when hidden=1
      const hiddenRes = await fetch(`${baseUrl}/api/fs/list?path=${encodeURIComponent(root)}&hidden=1`);
      const hiddenData = await hiddenRes.json();
      assert.ok(hiddenData.entries.some((e) => e.name === '.secret-dir'));
    }

    // Create new folder via API
    const mkRes = await fetch(`${launcher.url}/api/fs/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentPath: root, name: 'gamma-new' }),
    });
    assert.equal(mkRes.status, 201);
    const created = await mkRes.json();
    assert.equal(created.name, 'gamma-new');
    assert.equal(fs.existsSync(path.join(root, 'gamma-new')), true);

    // Duplicate returns 409
    const dupRes = await fetch(`${launcher.url}/api/fs/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentPath: root, name: 'gamma-new' }),
    });
    assert.equal(dupRes.status, 409);

    // Path traversal / separators rejected with 400
    for (const bad of ['../escape', 'nested/dir', '..', '.']) {
      const badRes = await fetch(`${hub.url}/api/fs/mkdir`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentPath: root, name: bad }),
      });
      assert.equal(badRes.status, 400, `expected 400 for "${bad}"`);
    }
  } finally {
    await hub.stop();
    await launcher.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
