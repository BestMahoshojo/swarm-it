import fs from 'node:fs';
import path from 'node:path';
import { RUNTIME_FILE_NAME, STATE_DIR_NAME } from './constants.mjs';
import { findRunningProject, isPidAlive } from './registry.mjs';

export function discoverHubUrl({ project = null, startDir = process.cwd() } = {}) {
  if (project) {
    const match = findRunningProject(project);
    if (match?.url) return match.url;
    // Also check explicit directory's runtime.json directly
    const direct = path.join(path.resolve(project), STATE_DIR_NAME, RUNTIME_FILE_NAME);
    if (fs.existsSync(direct)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(direct, 'utf8'));
        if (parsed?.url && (!parsed.pid || isPidAlive(parsed.pid))) return parsed.url;
      } catch {
        // Ignore
      }
    }
    throw new Error(`No running Swarm it Hub found for project "${project}". Run \`swarmit ls\` to see running projects.`);
  }

  if (process.env.SWARM_IT_URL) return process.env.SWARM_IT_URL;

  let cur = path.resolve(startDir);
  while (true) {
    const candidate = path.join(cur, STATE_DIR_NAME, RUNTIME_FILE_NAME);
    if (fs.existsSync(candidate)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (parsed?.url && (!parsed.pid || isPidAlive(parsed.pid))) return parsed.url;
      } catch {
        // Keep walking up
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

export class SwarmClient {
  constructor({ url, token, turnId, cwd, project } = {}) {
    this.url = (url || discoverHubUrl({ project, startDir: cwd }) || '').replace(/\/+$/, '');
    this.token = token ?? process.env.SWARM_IT_TOKEN ?? null;
    this.turnId = turnId ?? process.env.SWARM_IT_TURN_ID ?? null;
    if (!this.url) {
      throw new Error(
        'Cannot find an active Swarm it Hub. Start one with `swarmit up` (or pass `-P <project>` / set SWARM_IT_URL).'
      );
    }
  }

  async request(method, pathname, body = undefined) {
    const headers = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (this.turnId) headers['X-Swarm-Turn-Id'] = String(this.turnId);
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(`${this.url}${pathname}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();
    let parsed;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text };
    }
    if (!res.ok) {
      const err = new Error(parsed?.error || `HTTP ${res.status}: ${text}`);
      err.statusCode = res.status;
      err.payload = parsed;
      throw err;
    }
    return parsed;
  }

  getState() {
    return this.request('GET', '/api/state');
  }

  updateSwarm(patch) {
    return this.request('PATCH', '/api/swarm', patch);
  }

  readBoard({ since = 0, limit = 100, viewer = null, visibility = null } = {}) {
    const params = new URLSearchParams({
      since: String(Number(since) || 0),
      limit: String(limit),
    });
    if (viewer) params.set('viewer', String(viewer));
    if (visibility) params.set('visibility', String(visibility));
    return this.request('GET', `/api/board?${params.toString()}`);
  }

  postBoard({
    to = [],
    body = '',
    topic = null,
    attachments = [],
    visibility = null,
    visibleTo = null,
    hiddenFrom = null,
    taskId = null,
    blind = false,
  }) {
    return this.request('POST', '/api/board', {
      to,
      body,
      topic,
      attachments,
      visibility,
      visibleTo,
      hiddenFrom,
      taskId,
      blind: Boolean(blind),
    });
  }

  revealBlindRound(roundId) {
    return this.request('POST', `/api/blind/${Number(roundId)}/reveal`, {});
  }

  critiqueBlindRound(roundId) {
    return this.request('POST', `/api/blind/${Number(roundId)}/critique`, {});
  }

  async uploadLocalAttachment(filePath) {
    const resolved = path.resolve(String(filePath));
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`Attachment file not found: ${filePath}`);
    }
    const buf = fs.readFileSync(resolved);
    const headers = { 'Content-Type': 'application/octet-stream' };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (this.turnId) headers['X-Swarm-Turn-Id'] = String(this.turnId);
    const res = await fetch(
      `${this.url}/api/attachments?name=${encodeURIComponent(path.basename(resolved))}`,
      { method: 'POST', headers, body: buf }
    );
    const parsed = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(parsed?.error || `HTTP ${res.status}`);
    return parsed;
  }

  compact({ targets = null } = {}) {
    return this.request('POST', '/api/compact', targets ? { targets } : {});
  }

  readSharedMemory() {
    return this.request('GET', '/api/memory/shared');
  }

  writeSharedMemory({ mode = 'append', content, expectedRev = null }) {
    return this.request('PUT', '/api/memory/shared', { mode, content, expectedRev });
  }

  readPrivateMemory(member = null) {
    const q = member ? `?member=${encodeURIComponent(member)}` : '';
    return this.request('GET', `/api/memory/private${q}`);
  }

  writePrivateMemory({ member = null, mode = 'append', content }) {
    return this.request('PUT', '/api/memory/private', { member, mode, content });
  }

  listMembers({ all = false } = {}) {
    return this.request('GET', `/api/members${all ? '?all=1' : ''}`);
  }

  addMember(payload) {
    return this.request('POST', '/api/members', payload);
  }

  updateMember(name, patch) {
    return this.request('PATCH', `/api/members/${encodeURIComponent(name)}`, patch);
  }

  forkMember(sourceName, payload) {
    return this.request('POST', `/api/members/${encodeURIComponent(sourceName)}/fork`, payload);
  }

  steerMember(name, text) {
    return this.request('POST', `/api/members/${encodeURIComponent(name)}/steer`, { text });
  }

  memberAction(name, action, payload = {}) {
    return this.request('POST', `/api/members/${encodeURIComponent(name)}/${action}`, payload);
  }

  memberDiff(name) {
    return this.request('GET', `/api/members/${encodeURIComponent(name)}/diff`);
  }

  rolloverMember(name, { summary = '', reason = '', wake = false } = {}) {
    return this.request('POST', `/api/members/${encodeURIComponent(name)}/rollover`, {
      summary,
      reason,
      wake: Boolean(wake),
    });
  }

  listTasks({ status = null } = {}) {
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    return this.request('GET', `/api/tasks${q}`);
  }

  createTask(payload) {
    return this.request('POST', '/api/tasks', payload);
  }

  claimTask(taskId, owner = null) {
    return this.request('POST', `/api/tasks/${Number(taskId)}/claim`, owner ? { owner } : {});
  }

  submitTask(taskId, { summary = '', skipVerify = false, by = null } = {}) {
    return this.request('POST', `/api/tasks/${Number(taskId)}/submit`, {
      summary,
      skipVerify: Boolean(skipVerify),
      ...(by ? { by } : {}),
    });
  }

  reviewTask(taskId, { decision = 'approve', note = '', reviewer = null } = {}) {
    return this.request('POST', `/api/tasks/${Number(taskId)}/review`, {
      decision,
      note,
      ...(reviewer ? { reviewer } : {}),
    });
  }

  updateTask(taskId, patch) {
    return this.request('PATCH', `/api/tasks/${Number(taskId)}`, patch);
  }

  readCharter() {
    return this.request('GET', '/api/charter');
  }

  writeCharter({ content = '', location = null } = {}) {
    return this.request('PUT', '/api/charter', { content, location });
  }

  isolateWorktrees({ initGit = false } = {}) {
    return this.request('POST', '/api/worktrees/isolate', { initGit: Boolean(initGit) });
  }

  revealFile(targetPath) {
    return this.request('POST', '/api/reveal-file', { path: targetPath });
  }

  listApprovals({ pendingOnly = false } = {}) {
    return this.request('GET', `/api/approvals${pendingOnly ? '?pending=1' : ''}`);
  }

  resolveApproval(approvalId, payload) {
    return this.request('POST', `/api/approvals/${Number(approvalId)}/resolve`, payload);
  }

  listProjects() {
    return this.request('GET', '/api/projects');
  }

  discoverProjects(source = 'all') {
    return this.request('GET', `/api/projects/discover?source=${encodeURIComponent(source)}`);
  }

  spawnProject(payload) {
    return this.request('POST', '/api/projects/spawn', payload);
  }

  importProject(payload) {
    return this.request('POST', '/api/projects/import', payload);
  }

  stopProject(payload) {
    return this.request('POST', '/api/projects/stop', payload);
  }

  listLinks() {
    return this.request('GET', '/api/links');
  }

  linkProject({ projectPath, path: targetPath, alias = null, mode = 'ro' } = {}) {
    return this.request('POST', '/api/links', { path: projectPath || targetPath, alias, mode });
  }

  unlinkProject(alias) {
    return this.request('DELETE', `/api/links/${encodeURIComponent(alias)}`);
  }

  getDiskUsage() {
    return this.request('GET', '/api/disk');
  }

  pruneWorktrees({ force = false } = {}) {
    return this.request('POST', '/api/worktrees/prune', { force });
  }

  shutdown() {
    return this.request('POST', '/api/shutdown', {});
  }
}
