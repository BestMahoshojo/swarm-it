import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createMemberWorktree,
  ensureGitExclude,
  getWorktreeStatusAndDiff,
  mergeMemberWorktree,
  removeMemberWorktree,
} from '../src/worktree.mjs';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

test('worktree lifecycle: exclude, create, edit/diff, preserve dirty on remove, merge', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-it-wt-'));
  try {
    git(dir, ['init', '-b', 'main']);
    git(dir, ['config', 'user.email', 'test@swarm-it.local']);
    git(dir, ['config', 'user.name', 'Swarm Test']);
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'v1\n', 'utf8');
    git(dir, ['add', 'hello.txt']);
    git(dir, ['commit', '-m', 'init']);

    assert.equal(ensureGitExclude(dir), true);
    const excludeContent = fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8');
    assert.match(excludeContent, /\.swarm-it\//);

    const wt = createMemberWorktree(dir, 'gemini-dev');
    assert.ok(fs.existsSync(wt.workspacePath));
    assert.match(wt.branchName, /^swarm-it\/gemini-dev-/);

    // Edit in isolated worktree — main checkout must remain clean!
    fs.writeFileSync(path.join(wt.workspacePath, 'hello.txt'), 'v2 from gemini-dev\n', 'utf8');
    assert.equal(fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8'), 'v1\n');

    const dirtyInfo = getWorktreeStatusAndDiff(wt.workspacePath, wt.baseCommit);
    assert.equal(dirtyInfo.dirty, true);
    assert.match(dirtyInfo.diff, /v2 from gemini-dev/);

    // Removing without force preserves dirty worktree
    const keepRes = removeMemberWorktree(dir, wt.workspacePath, { force: false });
    assert.equal(keepRes.removed, false);
    assert.equal(keepRes.preservedDirty, true);

    // Commit in worktree and merge into main
    git(wt.workspacePath, ['add', 'hello.txt']);
    git(wt.workspacePath, ['commit', '-m', 'update hello']);
    const merged = mergeMemberWorktree(dir, {
      name: 'gemini-dev',
      workspaceMode: 'worktree',
      workspacePath: wt.workspacePath,
      branchName: wt.branchName,
      baseCommit: wt.baseCommit,
    });
    assert.equal(merged.merged, true);
    assert.equal(fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8'), 'v2 from gemini-dev\n');

    const cleanRemove = removeMemberWorktree(dir, wt.workspacePath, { force: false });
    assert.equal(cleanRemove.removed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
