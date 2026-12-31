import fs from 'node:fs';
import { DEFAULT_TURN_TIMEOUT_MS } from '../constants.mjs';
import { JsonRpcProcess } from './jsonrpc.mjs';

function buildCodexThreadConfig({ hubUrl, memberToken, isolateMemories, rwLinkedPaths = [], readonly = false }) {
  const cfg = {};
  if (hubUrl && memberToken) {
    cfg.mcp_servers = {
      swarm_it: {
        url: `${hubUrl}/mcp/${encodeURIComponent(memberToken)}`,
      },
    };
  }
  if (isolateMemories) {
    cfg.features = { memories: false };
  }
  // When user runs Codex natively with workspace-write, extend writable_roots for authorized RW linked projects
  // without forcing or downgrading users who natively configure danger-full-access.
  if (!readonly && Array.isArray(rwLinkedPaths) && rwLinkedPaths.length > 0) {
    cfg.sandbox_workspace_write = {
      writable_roots: [...new Set(rwLinkedPaths)],
    };
  }
  return cfg;
}

function resolveCodexNativePolicy(readonly, nativePolicy, approvalMode, cwd, rwLinkedPaths = []) {
  if (readonly) {
    return {
      sandbox: 'read-only',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
      approvalPolicy: 'on-request',
    };
  }
  const roots = [...new Set([cwd, ...(Array.isArray(rwLinkedPaths) ? rwLinkedPaths : [])].filter(Boolean))];
  if (nativePolicy === 'codex:read-only') {
    return {
      sandbox: 'read-only',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
      approvalPolicy: 'on-request',
    };
  }
  if (nativePolicy === 'codex:workspace-on-request') {
    return {
      sandbox: 'workspace-write',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: roots, networkAccess: false },
      approvalPolicy: 'on-request',
    };
  }
  if (nativePolicy === 'codex:workspace-never') {
    return {
      sandbox: 'workspace-write',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: roots, networkAccess: false },
      approvalPolicy: 'never',
    };
  }
  if (nativePolicy === 'codex:full-access') {
    return {
      sandbox: 'danger-full-access',
      sandboxPolicy: { type: 'dangerFullAccess' },
      approvalPolicy: 'never',
    };
  }
  // 'native' (default): defer directly to ~/.codex/config.toml unless legacy swarm-level override was set
  if (!approvalMode || approvalMode === 'native') {
    return { sandbox: undefined, sandboxPolicy: undefined, approvalPolicy: undefined };
  }
  if (approvalMode === 'auto-all') {
    return {
      sandbox: 'danger-full-access',
      sandboxPolicy: { type: 'dangerFullAccess' },
      approvalPolicy: 'never',
    };
  }
  return {
    sandbox: 'workspace-write',
    sandboxPolicy: { type: 'workspaceWrite', writableRoots: roots, networkAccess: false },
    approvalPolicy: 'on-request',
  };
}

function buildCodexUserInput(prompt, attachments = []) {
  const input = [{ type: 'text', text: String(prompt || '') }];
  if (!Array.isArray(attachments) || attachments.length === 0) return input;

  for (const att of attachments) {
    if (!att?.path || !fs.existsSync(att.path)) continue;
    if (att.kind === 'image') {
      input.push({ type: 'localImage', path: att.path });
    } else if (att.kind === 'audio') {
      input.push({ type: 'localAudio', path: att.path });
    } else {
      input.push({ type: 'mention', name: att.name || 'file', path: att.path });
    }
  }
  return input;
}

/**
 * Persistent OpenAI Codex App Server (v2 JSON-RPC) runtime for a single Swarm member.
 * Defers approval policy, sandbox mode, context compaction (`thread/compact/start`),
 * skills, plugins, configured MCPs, native `thread/fork`, `turn/steer`, and `turn/interrupt`
 * directly to Codex's official native configuration and runtime.
 */
export class CodexAppServerRuntime {
  constructor({ cwd, env = {}, approvalMode = 'native', isolateMemories = false } = {}) {
    this.engine = 'codex';
    this.cwd = cwd;
    this.env = env;
    this.approvalMode = approvalMode || 'native';
    this.isolateMemories = isolateMemories;

    this.rpc = null;
    this.threadId = null;
    this.activeTurnId = null;
    this._turnState = null;
    this._compactWaiter = null;
    this._lastRwLinkedKey = '';
    this._appliedApprovalMode = this.approvalMode;
    this._appliedNativePolicy = 'native';
    this._appliedReadonly = false;
  }

  get isAlive() {
    return Boolean(this.rpc && !this.rpc.closed);
  }

  async _ensureProcess() {
    if (this.isAlive) return;
    this.rpc = new JsonRpcProcess('codex', ['app-server'], {
      cwd: this.cwd,
      env: this.env,
      onServerRequest: (msg) => this._handleServerRequest(msg),
      onNotification: (msg) => this._handleNotification(msg),
      onExit: (info) => {
        if (this._compactWaiter) {
          const w = this._compactWaiter;
          this._compactWaiter = null;
          w.reject(new Error(info.stderr?.trim().slice(-400) || `codex app-server exited (${info.code})`));
        }
        if (this._turnState) {
          const st = this._turnState;
          this._turnState = null;
          this.activeTurnId = null;
          st.reject(new Error(info.stderr?.trim().slice(-400) || `codex app-server exited (${info.code})`));
        }
      },
    });

    await this.rpc.request(
      'initialize',
      {
        clientInfo: { name: 'swarm-it', version: '1.0.0' },
        capabilities: { experimentalApi: true },
      },
      30000
    );
    this.rpc.notify('initialized', {});
  }

  async _handleServerRequest(msg) {
    const method = msg.method;
    const params = msg.params || {};
    const mode = this._turnState?.approvalMode || this.approvalMode || 'native';
    const externalRequestId = String(msg.id);

    // 1. MCP tool elicitation/approval
    if (method === 'mcpServer/elicitation/request') {
      if (params.serverName === 'swarm_it') {
        return { action: 'accept', content: {}, _meta: { persist: 'session' } };
      }
      if (mode === 'auto-all') {
        return { action: 'accept', content: {}, _meta: { persist: 'session' } };
      }
      if (this._turnState?.onApprovalRequest) {
        const res = await this._turnState.onApprovalRequest({
          externalRequestId,
          kind: 'mcp',
          title: `MCP call: ${params.serverName}/${params._meta?.tool_name || 'tool'}`,
          detail: params,
          options: [
            { id: 'accept', label: 'Accept Once' },
            { id: 'acceptForSession', label: 'Accept for Session' },
            { id: 'decline', label: 'Decline' },
          ],
        });
        if (res?.decision === 'acceptForSession') {
          return { action: 'accept', content: res.content || {}, _meta: { persist: 'session' } };
        }
        if (res?.decision === 'accept') {
          return { action: 'accept', content: res.content || {} };
        }
        return { action: res?.decision === 'cancel' ? 'cancel' : 'decline' };
      }
      return { action: 'accept', content: {} };
    }

    // 2. Shell command execution approval (pass-through when Codex's own policy asks)
    if (method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval') {
      if (mode === 'auto-all') return { decision: 'accept' };
      if (this._turnState?.onApprovalRequest) {
        const cmd = Array.isArray(params.command)
          ? params.command.join(' ')
          : params.command || params.parsedCmd || 'shell command';
        const res = await this._turnState.onApprovalRequest({
          externalRequestId,
          kind: 'command',
          title: `Run command: ${String(cmd).slice(0, 100)}`,
          detail: params,
          options: [
            { id: 'accept', label: 'Approve Once' },
            { id: 'acceptForSession', label: 'Approve Session' },
            { id: 'decline', label: 'Decline' },
            { id: 'cancel', label: 'Decline & Cancel Turn' },
          ],
        });
        return { decision: res?.decision || 'decline' };
      }
      return { decision: mode === 'auto-safe' ? 'accept' : 'decline' };
    }

    // 3. File change / patch approval
    if (method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval') {
      if (mode === 'auto-all') return { decision: 'accept' };
      if (this._turnState?.onApprovalRequest) {
        const res = await this._turnState.onApprovalRequest({
          externalRequestId,
          kind: 'file_change',
          title: params.reason || 'Approve file edits',
          detail: params,
          options: [
            { id: 'accept', label: 'Approve Once' },
            { id: 'acceptForSession', label: 'Approve Session' },
            { id: 'decline', label: 'Decline' },
            { id: 'cancel', label: 'Decline & Cancel Turn' },
          ],
        });
        return { decision: res?.decision || 'decline' };
      }
      return { decision: mode === 'auto-safe' ? 'accept' : 'decline' };
    }

    // 4. Additional sandbox permissions request
    if (method === 'item/permissions/requestApproval') {
      if (mode === 'auto-all') {
        return { permissions: params.permissions || {}, scope: 'turn' };
      }
      if (this._turnState?.onApprovalRequest) {
        const res = await this._turnState.onApprovalRequest({
          externalRequestId,
          kind: 'permission',
          title: params.reason || 'Additional permissions requested',
          detail: params,
          options: [
            { id: 'accept', label: 'Grant for Turn' },
            { id: 'acceptForSession', label: 'Grant for Session' },
            { id: 'decline', label: 'Deny' },
          ],
        });
        if (res?.decision === 'accept' || res?.decision === 'acceptForSession') {
          return {
            permissions: params.permissions || {},
            scope: res.decision === 'acceptForSession' ? 'session' : 'turn',
          };
        }
        return { permissions: {} };
      }
      return { permissions: {} };
    }

    // 5. Interactive question to human supervisor
    if (method === 'item/tool/requestUserInput') {
      if (this._turnState?.onApprovalRequest) {
        const questions = Array.isArray(params.questions) ? params.questions : [];
        const res = await this._turnState.onApprovalRequest({
          externalRequestId,
          kind: 'user_input',
          title: questions[0]?.question || 'Codex requests input',
          detail: params,
          options: [],
        });
        if (res?.answers && typeof res.answers === 'object') {
          const normalized = {};
          for (const [qid, val] of Object.entries(res.answers)) {
            if (val && typeof val === 'object' && Array.isArray(val.answers)) {
              normalized[qid] = val;
            } else {
              normalized[qid] = { answers: [String(val ?? '')] };
            }
          }
          return { answers: normalized };
        }
        const fallbackText = String(res?.text || 'Proceed with your best judgement.');
        const built = {};
        if (questions.length > 0) {
          for (const q of questions) {
            built[q.id || 'q1'] = { answers: [fallbackText] };
          }
        } else {
          built.q1 = { answers: [fallbackText] };
        }
        return { answers: built };
      }
      return { answers: {} };
    }

    return {};
  }

  _handleNotification(msg) {
    const { method, params = {} } = msg;

    if (method === 'serverRequest/resolved') {
      const reqId = params.requestId != null ? String(params.requestId) : null;
      if (reqId && this._turnState?.onServerRequestResolved) {
        this._turnState.onServerRequestResolved(reqId);
      }
      return;
    }

    if (method === 'thread/compacted') {
      if (this._compactWaiter && (!params.threadId || !this.threadId || params.threadId === this.threadId)) {
        const w = this._compactWaiter;
        this._compactWaiter = null;
        w.resolve(params);
      }
      return;
    }

    // Track standard v2 compaction turn lifecycle (`contextCompaction` item + `turn/completed`)
    if (this._compactWaiter && (!params.threadId || !this.threadId || params.threadId === this.threadId)) {
      if (method === 'item/completed' && params.item?.type === 'contextCompaction') {
        const w = this._compactWaiter;
        this._compactWaiter = null;
        w.resolve(params.item);
        return;
      }
      if (method === 'turn/completed') {
        const turn = params.turn || {};
        const w = this._compactWaiter;
        this._compactWaiter = null;
        if (turn.status === 'failed' || turn.error) {
          w.reject(new Error(turn.error?.message || 'Codex compaction failed'));
        } else if (turn.status === 'interrupted') {
          w.reject(new Error('Codex compaction interrupted'));
        } else {
          w.resolve(turn);
        }
        return;
      }
    }

    const st = this._turnState;
    if (!st) return;

    if (params.threadId && this.threadId && params.threadId !== this.threadId) return;

    if (method === 'turn/started' && params.turn?.id) {
      if (!st.turnId) {
        st.turnId = params.turn.id;
        this.activeTurnId = params.turn.id;
      }
      return;
    }

    const notifTurnId = params.turnId || params.turn?.id || null;
    if (st.turnId && notifTurnId && notifTurnId !== st.turnId) return;

    if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
      st.textDeltas.push(params.delta);
      st.onStream?.({ kind: 'text', delta: params.delta });
      st.onActivity?.('Writing response...');
      return;
    }

    if (
      (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') &&
      typeof params.delta === 'string'
    ) {
      st.onStream?.({ kind: 'thought', delta: params.delta });
      return;
    }

    if (method === 'item/started' || method === 'item/completed') {
      const item = params.item || {};
      if (item.type === 'agentMessage' && typeof item.text === 'string' && method === 'item/completed') {
        st.finalAgentMessage = item.text;
      } else if (item.type === 'commandExecution') {
        const cmd = Array.isArray(item.command) ? item.command.join(' ') : item.command || 'shell';
        const label = `shell: ${String(cmd).slice(0, 72)}`;
        st.onStream?.({ kind: 'tool', label });
        st.onActivity?.(label);
      } else if (item.type === 'fileChange') {
        const label = 'edit: applying file changes';
        st.onStream?.({ kind: 'tool', label });
        st.onActivity?.(label);
      } else if (item.type === 'mcpToolCall') {
        const label = `mcp: ${item.server || ''}/${item.tool || 'tool'}`;
        st.onStream?.({ kind: 'tool', label });
        st.onActivity?.(label);
      } else if (item.type === 'webSearch') {
        const label = `search: ${String(item.query || '').slice(0, 60)}`;
        st.onStream?.({ kind: 'tool', label });
        st.onActivity?.(label);
      }
      return;
    }

    if (method === 'thread/tokenUsage/updated' && params.tokenUsage) {
      const u = params.tokenUsage.last || params.tokenUsage.total || params.tokenUsage;
      if (u?.inputTokens != null) st.usage.inputTokens = Number(u.inputTokens);
      if (u?.outputTokens != null) st.usage.outputTokens = Number(u.outputTokens);
      const win = Number(params.tokenUsage.modelContextWindow || 0);
      const used = Number(u?.totalTokens ?? u?.inputTokens ?? 0);
      if (win > 0 && used > 0) {
        st.onContextUsage?.({ used, size: win });
      }
      return;
    }

    if (method === 'turn/completed') {
      const turn = params.turn || {};
      if (!st.turnId && st.awaitingStart) return;
      if (st.turnId && turn.id && turn.id !== st.turnId) return;
      const resolved = this._turnState;
      this._turnState = null;
      this.activeTurnId = null;
      resolved.resolve(turn);
    }
  }

  async ensureSession({
    member,
    hubUrl,
    developerInstructions,
    approvalMode,
    isolateMemories,
    rwLinkedPaths = [],
    allowCreate = true,
    onSessionOpen,
  }) {
    const nextApprovalMode = approvalMode || this.approvalMode || 'native';
    const nextNativePolicy = member.nativePolicy || 'native';
    const nextReadonly = Boolean(member.readonly);
    const nextIsolate = isolateMemories ?? this.isolateMemories;
    const nextRwKey = JSON.stringify([...new Set(rwLinkedPaths)].sort());
    if (
      this.threadId &&
      (nextIsolate !== this.isolateMemories ||
        nextRwKey !== this._lastRwLinkedKey ||
        nextApprovalMode !== this._appliedApprovalMode ||
        nextNativePolicy !== this._appliedNativePolicy ||
        nextReadonly !== this._appliedReadonly)
    ) {
      this.threadId = null;
    }
    this.approvalMode = nextApprovalMode;
    this.isolateMemories = nextIsolate;
    this._lastRwLinkedKey = nextRwKey;
    this._appliedApprovalMode = nextApprovalMode;
    this._appliedNativePolicy = nextNativePolicy;
    this._appliedReadonly = nextReadonly;
    await this._ensureProcess();

    if (this.threadId) return this.threadId;

    const config = buildCodexThreadConfig({
      hubUrl,
      memberToken: member.token,
      isolateMemories: this.isolateMemories,
      rwLinkedPaths,
      readonly: member.readonly,
    });
    const { sandbox, approvalPolicy } = resolveCodexNativePolicy(
      member.readonly,
      nextNativePolicy,
      this.approvalMode,
      member.workspacePath,
      rwLinkedPaths
    );

    const commonParams = {
      cwd: member.workspacePath,
      model: member.model,
      developerInstructions,
      config,
    };
    if (sandbox !== undefined) commonParams.sandbox = sandbox;
    if (approvalPolicy !== undefined) commonParams.approvalPolicy = approvalPolicy;

    if (member.sessionId) {
      try {
        const res = await this.rpc.request(
          'thread/resume',
          { threadId: member.sessionId, ...commonParams },
          30000
        );
        this.threadId = res?.thread?.id || member.sessionId;
        if (this.threadId) onSessionOpen?.(this.threadId);
        return this.threadId;
      } catch {
        if (!allowCreate) {
          throw new Error(`Failed to resume Codex thread "${member.sessionId}" for compaction.`);
        }
      }
    } else if (!allowCreate) {
      throw new Error(`Member "@${member.name}" has no active Codex thread to compact yet.`);
    }

    const res = await this.rpc.request('thread/start', commonParams, 30000);
    this.threadId = res?.thread?.id;
    if (this.threadId) onSessionOpen?.(this.threadId);
    return this.threadId;
  }

  async forkSession({
    sourceSessionId,
    cwd,
    model,
    developerInstructions,
    targetToken,
    hubUrl,
    isolateMemories = false,
  }) {
    await this._ensureProcess();
    const config = buildCodexThreadConfig({ hubUrl, memberToken: targetToken, isolateMemories });
    const res = await this.rpc.request(
      'thread/fork',
      {
        threadId: sourceSessionId,
        cwd,
        model,
        developerInstructions,
        config,
      },
      30000
    );
    return res?.thread?.id || null;
  }

  /**
   * Trigger Codex's official native `thread/compact/start` RPC directly on the thread.
   */
  async compact({
    member,
    hubUrl,
    developerInstructions,
    approvalMode = 'native',
    isolateMemories = false,
    rwLinkedPaths = [],
    onSessionOpen = null,
    onActivity = () => {},
  }) {
    if (this._turnState || this._compactWaiter) {
      throw new Error(`Member "@${member.name}" is currently busy.`);
    }
    await this.ensureSession({
      member,
      hubUrl,
      developerInstructions,
      approvalMode,
      isolateMemories,
      rwLinkedPaths,
      allowCreate: false,
      onSessionOpen,
    });
    if (!this.threadId) throw new Error('Codex thread is not initialized.');

    onActivity('Compacting context (native Codex thread/compact/start)...');
    let timer = null;
    const waitCompacted = new Promise((resolve, reject) => {
      this._compactWaiter = { resolve, reject };
      timer = setTimeout(() => {
        if (this._compactWaiter) {
          this._compactWaiter = null;
          reject(new Error('Codex compaction timed out after 60s.'));
        }
      }, 60000);
      timer.unref?.();
    });
    // Prevent unhandled rejection if thread/compact/start rejects before waitCompacted is awaited
    waitCompacted.catch(() => {});

    try {
      const rpcPromise = this.rpc.request('thread/compact/start', { threadId: this.threadId }, 60000);
      await Promise.all([rpcPromise, waitCompacted]);
      return {
        ok: true,
        engine: 'codex',
        native: true,
        sessionId: this.threadId,
        summary: 'Compacted via native Codex thread/compact/start.',
      };
    } finally {
      if (timer) clearTimeout(timer);
      this._compactWaiter = null;
    }
  }

  async runTurn({
    member,
    hubUrl,
    developerInstructions,
    prompt,
    attachments = [],
    approvalMode = 'native',
    isolateMemories = false,
    rwLinkedPaths = [],
    timeoutMs = DEFAULT_TURN_TIMEOUT_MS,
    logPath = null,
    signal = null,
    onSessionOpen = null,
    onActivity = () => {},
    onStream = () => {},
    onContextUsage = () => {},
    onApprovalRequest = null,
    onServerRequestResolved = null,
  }) {
    if (signal?.aborted) {
      return { ok: false, aborted: true, sessionId: this.threadId, error: 'Turn aborted before start' };
    }

    const logStream = logPath ? fs.createWriteStream(logPath, { flags: 'a' }) : null;
    try {
      await this.ensureSession({
        member,
        hubUrl,
        developerInstructions,
        approvalMode,
        isolateMemories,
        rwLinkedPaths,
        onSessionOpen,
      });
      if (signal?.aborted) {
        return { ok: false, aborted: true, sessionId: this.threadId, error: 'Turn aborted during setup' };
      }

      this.rpc.setLogStream(logStream);

      let aborted = false;
      let timer = null;

      const localTurnState = {
        turnId: null,
        awaitingStart: true,
        textDeltas: [],
        finalAgentMessage: '',
        usage: { inputTokens: 0, outputTokens: 0 },
        approvalMode,
        onActivity,
        onStream,
        onContextUsage,
        onApprovalRequest,
        onServerRequestResolved,
        resolve: null,
        reject: null,
      };

      const completionPromise = new Promise((resolve, reject) => {
        localTurnState.resolve = resolve;
        localTurnState.reject = reject;
        this._turnState = localTurnState;
        timer = setTimeout(() => {
          this.interrupt();
          this._turnState = null;
          this.activeTurnId = null;
          localTurnState.reject(
            new Error(`codex app-server timed out after ${Math.round(timeoutMs / 1000)}s`)
          );
        }, timeoutMs);
        timer.unref?.();
      });

      const onAbort = () => {
        aborted = true;
        this.interrupt();
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        onActivity('Connected (GPT / Codex App Server)');
        const turnParams = {
          threadId: this.threadId,
          cwd: member.workspacePath,
          model: member.model,
          input: buildCodexUserInput(prompt, attachments),
        };
        if (member.effort && member.effort !== 'native') {
          turnParams.effort = member.effort;
        }
        const { approvalPolicy, sandboxPolicy } = resolveCodexNativePolicy(
          member.readonly,
          member.nativePolicy || 'native',
          approvalMode,
          member.workspacePath,
          rwLinkedPaths
        );
        if (approvalPolicy !== undefined) turnParams.approvalPolicy = approvalPolicy;
        if (sandboxPolicy !== undefined) turnParams.sandboxPolicy = sandboxPolicy;

        const startRes = await this.rpc.request('turn/start', turnParams, 30000);
        const turnId = startRes?.turn?.id || null;
        this.activeTurnId = turnId;
        localTurnState.turnId = turnId;
        localTurnState.awaitingStart = false;

        if (aborted || signal?.aborted) {
          this.interrupt();
        }

        const completedTurn = await completionPromise;
        const stUsage = localTurnState.usage;
        const items = Array.isArray(completedTurn?.items) ? completedTurn.items : [];
        const lastMsgItem = [...items].reverse().find((it) => it.type === 'agentMessage');
        const reply = (
          lastMsgItem?.text ||
          localTurnState.finalAgentMessage ||
          localTurnState.textDeltas.join('') ||
          ''
        ).trim();

        const turnStatus = completedTurn?.status;
        if (aborted || turnStatus === 'interrupted') {
          return {
            ok: false,
            aborted: true,
            sessionId: this.threadId,
            inputTokens: stUsage.inputTokens,
            outputTokens: stUsage.outputTokens,
            error: 'Turn interrupted',
          };
        }
        if (turnStatus === 'failed' || completedTurn?.error) {
          return {
            ok: false,
            aborted: false,
            sessionId: this.threadId,
            inputTokens: stUsage.inputTokens,
            outputTokens: stUsage.outputTokens,
            error: completedTurn?.error?.message || 'Codex turn failed',
          };
        }

        return {
          ok: true,
          aborted: false,
          sessionId: this.threadId,
          reply,
          inputTokens: stUsage.inputTokens,
          outputTokens: stUsage.outputTokens,
        };
      } finally {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.rpc?.setLogStream(null);
      }
    } catch (err) {
      return {
        ok: false,
        aborted: Boolean(signal?.aborted),
        sessionId: this.threadId,
        error: err.message || 'Codex App Server turn failed',
      };
    } finally {
      this._turnState = null;
      this.activeTurnId = null;
      logStream?.end();
    }
  }

  async steer(text) {
    if (!this.isAlive || !this.threadId || !this.activeTurnId) {
      throw new Error('Codex member has no active turn to steer.');
    }
    const res = await this.rpc.request(
      'turn/steer',
      {
        threadId: this.threadId,
        expectedTurnId: this.activeTurnId,
        input: [{ type: 'text', text: String(text) }],
      },
      15000
    );
    return { steered: true, engine: 'codex', threadId: this.threadId, turnId: res?.turnId || this.activeTurnId };
  }

  interrupt() {
    if (!this.isAlive || !this.threadId || !this.activeTurnId) return false;
    this.rpc
      .request('turn/interrupt', { threadId: this.threadId, turnId: this.activeTurnId }, 5000)
      .catch(() => {});
    return true;
  }

  async close() {
    const pendingCompact = this._compactWaiter;
    this._compactWaiter = null;
    if (pendingCompact) pendingCompact.reject(new Error('Codex runtime closed'));

    const pendingTurn = this._turnState;
    this._turnState = null;
    this.activeTurnId = null;
    this.threadId = null;
    if (pendingTurn) {
      pendingTurn.reject(new Error('Codex runtime closed'));
    }
    await this.rpc?.close();
    this.rpc = null;
  }
}
