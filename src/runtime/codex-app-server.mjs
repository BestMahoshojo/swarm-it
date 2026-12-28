import fs from 'node:fs';
import { DEFAULT_TURN_TIMEOUT_MS } from '../constants.mjs';
import { JsonRpcProcess } from './jsonrpc.mjs';

function buildCodexThreadConfig({ hubUrl, memberToken, isolateMemories }) {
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
  return cfg;
}

function mapCodexSandbox(readonly, approvalMode) {
  if (readonly) return 'read-only';
  if (approvalMode === 'auto-all') return 'danger-full-access';
  return 'workspace-write';
}

function mapCodexSandboxPolicy(readonly, approvalMode, cwd, rwLinkedPaths = []) {
  if (readonly) return { type: 'readOnly', networkAccess: false };
  if (approvalMode === 'auto-all') return { type: 'dangerFullAccess' };
  const roots = [...new Set([cwd, ...(Array.isArray(rwLinkedPaths) ? rwLinkedPaths : [])].filter(Boolean))];
  return { type: 'workspaceWrite', writableRoots: roots, networkAccess: false };
}

function mapCodexApprovalPolicy(approvalMode) {
  return approvalMode === 'auto-all' ? 'never' : 'on-request';
}

/**
 * Persistent OpenAI Codex App Server (v2 JSON-RPC) runtime for a single Swarm member.
 * Preserves all native Codex capabilities (skills, plugins, configured MCPs, OS sandbox,
 * interactive command/file/MCP approvals, native `thread/fork`, native `turn/steer`, and
 * `turn/interrupt`).
 */
export class CodexAppServerRuntime {
  constructor({ cwd, env = {}, approvalMode = 'auto-safe', isolateMemories = false } = {}) {
    this.engine = 'codex';
    this.cwd = cwd;
    this.env = env;
    this.approvalMode = approvalMode;
    this.isolateMemories = isolateMemories;

    this.rpc = null;
    this.threadId = null;
    this.activeTurnId = null;
    this._turnState = null;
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
        clientInfo: { name: 'swarm-it', version: '2.0.0' },
        capabilities: { experimentalApi: true },
      },
      30000
    );
    this.rpc.notify('initialized', {});
  }

  async _handleServerRequest(msg) {
    const method = msg.method;
    const params = msg.params || {};
    const mode = this._turnState?.approvalMode || this.approvalMode;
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

    // 2. Shell command execution approval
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

    // 5. Interactive question to human supervisor (supports multi-question responses)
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
          // Normalize either { [qid]: "str" } or { [qid]: { answers: ["str"] } }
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

    const st = this._turnState;
    if (!st) return;

    // Filter notifications by active threadId (and turnId when known)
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
      st.onActivity?.('Writing response...');
      return;
    }

    if (method === 'item/started' || method === 'item/completed') {
      const item = params.item || {};
      if (item.type === 'agentMessage' && typeof item.text === 'string' && method === 'item/completed') {
        st.finalAgentMessage = item.text;
      } else if (item.type === 'commandExecution') {
        const cmd = Array.isArray(item.command) ? item.command.join(' ') : item.command || 'shell';
        st.onActivity?.(`shell: ${String(cmd).slice(0, 72)}`);
      } else if (item.type === 'fileChange') {
        st.onActivity?.('edit: applying file changes');
      } else if (item.type === 'mcpToolCall') {
        st.onActivity?.(`mcp: ${item.server || ''}/${item.tool || 'tool'}`);
      } else if (item.type === 'webSearch') {
        st.onActivity?.(`search: ${String(item.query || '').slice(0, 60)}`);
      }
      return;
    }

    if (method === 'thread/tokenUsage/updated' && params.tokenUsage) {
      const u = params.tokenUsage.last || params.tokenUsage.total || params.tokenUsage;
      if (u?.inputTokens != null) st.usage.inputTokens = Number(u.inputTokens);
      if (u?.outputTokens != null) st.usage.outputTokens = Number(u.outputTokens);
      return;
    }

    if (method === 'turn/completed') {
      const turn = params.turn || {};
      // Never let a stale turn/completed settle a turn before turnId is bound (unless turn.id matches)
      if (!st.turnId && st.awaitingStart) return;
      if (st.turnId && turn.id && turn.id !== st.turnId) return;
      const resolved = this._turnState;
      this._turnState = null;
      this.activeTurnId = null;
      resolved.resolve(turn);
    }
  }

  async ensureSession({ member, hubUrl, developerInstructions, approvalMode, isolateMemories, onSessionOpen }) {
    this.approvalMode = approvalMode || this.approvalMode;
    const nextIsolate = isolateMemories ?? this.isolateMemories;
    if (this.threadId && nextIsolate !== this.isolateMemories) {
      // Live isolateCodexMemories change: re-resume thread with updated memory config
      this.threadId = null;
    }
    this.isolateMemories = nextIsolate;
    await this._ensureProcess();

    if (this.threadId) return this.threadId;

    const config = buildCodexThreadConfig({
      hubUrl,
      memberToken: member.token,
      isolateMemories: this.isolateMemories,
    });
    const sandbox = mapCodexSandbox(member.readonly, this.approvalMode);
    const approvalPolicy = mapCodexApprovalPolicy(this.approvalMode);

    if (member.sessionId) {
      try {
        const res = await this.rpc.request(
          'thread/resume',
          {
            threadId: member.sessionId,
            cwd: member.workspacePath,
            model: member.model,
            sandbox,
            approvalPolicy,
            developerInstructions,
            config,
          },
          30000
        );
        this.threadId = res?.thread?.id || member.sessionId;
        if (this.threadId) onSessionOpen?.(this.threadId);
        return this.threadId;
      } catch {
        // Fall through to start fresh thread if resume fails
      }
    }

    const res = await this.rpc.request(
      'thread/start',
      {
        cwd: member.workspacePath,
        model: member.model,
        sandbox,
        approvalPolicy,
        developerInstructions,
        config,
      },
      30000
    );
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

  async runTurn({
    member,
    hubUrl,
    developerInstructions,
    prompt,
    approvalMode = 'auto-safe',
    isolateMemories = false,
    rwLinkedPaths = [],
    timeoutMs = DEFAULT_TURN_TIMEOUT_MS,
    logPath = null,
    signal = null,
    onSessionOpen = null,
    onActivity = () => {},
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
        const startRes = await this.rpc.request(
          'turn/start',
          {
            threadId: this.threadId,
            cwd: member.workspacePath,
            model: member.model,
            effort: member.effort,
            approvalPolicy: mapCodexApprovalPolicy(approvalMode),
            sandboxPolicy: mapCodexSandboxPolicy(
              member.readonly,
              approvalMode,
              member.workspacePath,
              rwLinkedPaths
            ),
            input: [{ type: 'text', text: prompt }],
          },
          30000
        );
        const turnId = startRes?.turn?.id || null;
        this.activeTurnId = turnId;
        localTurnState.turnId = turnId;
        localTurnState.awaitingStart = false;

        // If abort fired while turn/start was in flight, immediately interrupt now that we have turnId!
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
