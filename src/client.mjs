import fs from 'node:fs';
import path from 'node:path';
import { RUNTIME_FILE_NAME, STATE_DIR_NAME } from './constants.mjs';

export function discoverHubUrl(startDir = process.cwd()) {
  if (process.env.SWARM_IT_URL) return process.env.SWARM_IT_URL;

  let cur = path.resolve(startDir);
  while (true) {
    const candidate = path.join(cur, STATE_DIR_NAME, RUNTIME_FILE_NAME);
    if (fs.existsSync(candidate)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (parsed?.url) return parsed.url;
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
  constructor({ url, token, turnId, cwd } = {}) {
    this.url = (url || discoverHubUrl(cwd) || '').replace(/\/+$/, '');
    this.token = token ?? process.env.SWARM_IT_TOKEN ?? null;
    this.turnId = turnId ?? process.env.SWARM_IT_TURN_ID ?? null;
    if (!this.url) {
      throw new Error(
        'Cannot find an active Swarm It Hub. Start one with `swarm-it start` or set SWARM_IT_URL.'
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

  readBoard({ since = 0, limit = 100 } = {}) {
    return this.request('GET', `/api/board?since=${Number(since) || 0}&limit=${limit}`);
  }

  postBoard({ to = [], body, topic = null }) {
    return this.request('POST', '/api/board', { to, body, topic });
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

  updateTask(taskId, patch) {
    return this.request('PATCH', `/api/tasks/${Number(taskId)}`, patch);
  }

  listApprovals({ pendingOnly = false } = {}) {
    return this.request('GET', `/api/approvals${pendingOnly ? '?pending=1' : ''}`);
  }

  resolveApproval(approvalId, payload) {
    return this.request('POST', `/api/approvals/${Number(approvalId)}/resolve`, payload);
  }

  shutdown() {
    return this.request('POST', '/api/shutdown', {});
  }
}
