import fs from 'node:fs';
import { AGY_STARTUP_GATE_TIMEOUT_MS, DEFAULT_TURN_TIMEOUT_MS } from '../constants.mjs';
import { JsonRpcProcess } from './jsonrpc.mjs';

// Serialize macOS `agy acp` initialize calls so concurrent token refreshes never collide in Keychain.
let acpStartupTail = Promise.resolve();

function acquireAgyGate() {
  let releaseGate;
  const done = new Promise((r) => (releaseGate = r));
  const prev = acpStartupTail;
  acpStartupTail = prev.then(() => done, () => done);

  let released = false;
  let timer = null;
  const release = () => {
    if (released) return;
    released = true;
    if (timer) clearTimeout(timer);
    releaseGate();
  };
  return {
    async waitTurn() {
      await prev;
      timer = setTimeout(release, AGY_STARTUP_GATE_TIMEOUT_MS);
      timer.unref?.();
    },
    release,
  };
}

function buildAgyMcpServers(hubUrl, memberToken) {
  if (!hubUrl || !memberToken) return [];
  return [
    {
      type: 'http',
      name: 'swarm_it',
      url: `${hubUrl}/mcp/${encodeURIComponent(memberToken)}`,
      headers: [],
    },
  ];
}

function findAcpOption(options, predicate) {
  if (!Array.isArray(options) || options.length === 0) return null;
  return options.find(predicate) || null;
}

function isSwarmMcpToolCall(toolCall) {
  if (!toolCall || typeof toolCall !== 'object') return false;
  const name = String(toolCall.name || '');
  const server = String(toolCall.args?.ServerName || toolCall.rawInput?.ServerName || '');
  if (server === 'swarm_it') return true;
  if (/^swarm_it[:/.]/i.test(name)) return true;
  const title = String(toolCall.title || '');
  if (/swarm_it/i.test(title)) return true;
  return false;
}

function isSafeAgyTool(toolCall) {
  const kind = String(toolCall?.kind || '').toLowerCase();
  const name = String(toolCall?.name || '').toLowerCase();
  return kind === 'read' || kind === 'search' || /^(read_file|list_dir|find_by_name|grep_search|view_file)/.test(name);
}

function normalizeModeKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[-_\s]/g, '');
}

/**
 * Persistent Antigravity ACP v1 runtime for a single Swarm member.
 * Preserves all native AGY capabilities (skills, plugins, MCPs, browser, subagents,
 * fork, live permissions, hot model switching).
 */
export class AgyAcpRuntime {
  constructor({ cwd, env = {}, approvalMode = 'auto-safe', readonly = false, additionalDirs = [] } = {}) {
    this.engine = 'agy';
    this.cwd = cwd;
    this.env = env;
    this.approvalMode = approvalMode;
    this.readonly = readonly;
    this.additionalDirs = [...new Set(additionalDirs)].sort();

    this.rpc = null;
    this.sessionId = null;
    this.currentModel = null;
    this.currentMode = null;
    this.availableModes = [];
    this.turnActive = false;
    this._turnCallbacks = null;
  }

  get isAlive() {
    return Boolean(this.rpc && !this.rpc.closed);
  }

  async _ensureProcess() {
    if (this.isAlive) return;
    // Never pass process-wide --dangerously-skip-permissions so live switches between
    // auto-all / auto-safe / ask-human always work on warm AGY sessions.
    const args = ['acp', '--stdio'];
    for (const dir of this.additionalDirs) {
      args.push('--add-dir', dir);
    }

    const gate = acquireAgyGate();
    await gate.waitTurn();
    try {
      this.rpc = new JsonRpcProcess('agy', args, {
        cwd: this.cwd,
        env: this.env,
        onServerRequest: (msg) => this._handleServerRequest(msg),
        onNotification: (msg) => this._handleNotification(msg),
        onExit: () => {
          this.turnActive = false;
        },
      });
      await this.rpc.request(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'swarm-it', version: '2.0.0' },
        },
        30000
      );
    } finally {
      gate.release();
    }
  }

  async _handleServerRequest(msg) {
    if (msg.method !== 'session/request_permission') return {};
    const params = msg.params || {};
    const toolCall = params.toolCall || {};
    const options = Array.isArray(params.options) ? params.options : [];

    const allowOnce =
      findAcpOption(options, (o) => /allow_once|allow/i.test(o.kind || o.optionId || o.name || '')) ||
      options[0] ||
      null;
    const allowAlways = findAcpOption(options, (o) => /allow_always/i.test(o.kind || o.optionId || ''));
    const rejectOnce = findAcpOption(options, (o) => /reject_once|reject|deny/i.test(o.kind || o.optionId || o.name || ''));

    // Swarm's own MCP tools always execute seamlessly
    if (isSwarmMcpToolCall(toolCall) && (allowAlways || allowOnce)) {
      return {
        outcome: {
          outcome: 'selected',
          optionId: (allowAlways || allowOnce).optionId,
        },
      };
    }

    const mode = this._turnCallbacks?.approvalMode || this.approvalMode;
    if (
      (mode === 'auto-all' || (mode === 'auto-safe' && (!this.readonly || isSafeAgyTool(toolCall)))) &&
      allowOnce
    ) {
      return {
        outcome: {
          outcome: 'selected',
          optionId: allowOnce.optionId,
        },
      };
    }

    if (this._turnCallbacks?.onApprovalRequest) {
      const response = await this._turnCallbacks.onApprovalRequest({
        externalRequestId: String(msg.id),
        kind: 'permission',
        title: toolCall.title || toolCall.name || 'AGY permission request',
        detail: {
          toolName: toolCall.name,
          kind: toolCall.kind,
          args: toolCall.args || toolCall.rawInput || null,
        },
        options: options.map((o) => ({
          id: o.optionId,
          label: o.name || o.optionId,
          kind: o.kind || '',
        })),
      });

      if (response?.decision === 'cancel') {
        return { outcome: { outcome: 'cancelled' } };
      }
      if (response?.optionId) {
        return { outcome: { outcome: 'selected', optionId: response.optionId } };
      }
      if (response?.decision === 'acceptForSession' && (allowAlways || allowOnce)) {
        return { outcome: { outcome: 'selected', optionId: (allowAlways || allowOnce).optionId } };
      }
      if (response?.decision === 'accept' && allowOnce) {
        return { outcome: { outcome: 'selected', optionId: allowOnce.optionId } };
      }
      if (rejectOnce) {
        return { outcome: { outcome: 'selected', optionId: rejectOnce.optionId } };
      }
      return { outcome: { outcome: 'cancelled' } };
    }

    return allowOnce
      ? { outcome: { outcome: 'selected', optionId: allowOnce.optionId } }
      : { outcome: { outcome: 'cancelled' } };
  }

  _handleNotification(msg) {
    if (msg.method !== 'session/update') return;
    const cb = this._turnCallbacks;
    if (!cb) return;
    if (msg.params?.sessionId && this.sessionId && msg.params.sessionId !== this.sessionId) return;
    const u = msg.params?.update || msg.params || {};
    const kind = u.sessionUpdate || u.type;

    if (kind === 'agent_message_chunk') {
      const text =
        typeof u.content?.text === 'string'
          ? u.content.text
          : typeof u.text === 'string'
            ? u.text
            : '';
      if (text) {
        cb.textChunks.push(text);
        cb.onActivity?.('Writing response...');
      }
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const label = u.title || u.name || 'tool';
      const st = u.status ? `(${u.status})` : '';
      cb.onActivity?.(`tool${st}: ${String(label).slice(0, 72)}`);
      return;
    }

    if (kind === 'usage_update') {
      const usage = u.usage || u;
      if (usage.inputTokens != null) cb.usage.inputTokens = Number(usage.inputTokens);
      if (usage.outputTokens != null) cb.usage.outputTokens = Number(usage.outputTokens);
    }
  }

  async _syncModelAndMode({ model, readonly, approvalMode }) {
    if (model && model !== this.currentModel) {
      try {
        await this.rpc.request('session/set_model', {
          sessionId: this.sessionId,
          modelId: model,
        });
        this.currentModel = model;
      } catch {
        // Keep active model if server rejects optional override
      }
    }

    const desiredMode = readonly ? 'plan' : approvalMode === 'ask-human' ? 'default' : 'accept-edits';
    const desiredNorm = normalizeModeKey(desiredMode);
    if (desiredNorm !== normalizeModeKey(this.currentMode)) {
      const match = this.availableModes.find((m) => {
        const norm = normalizeModeKey(m.id);
        return norm === desiredNorm || norm.includes(desiredNorm);
      });
      if (match?.id) {
        try {
          await this.rpc.request('session/set_mode', {
            sessionId: this.sessionId,
            modeId: match.id,
          });
          this.currentMode = match.id;
        } catch {
          // Ignore unsupported mode
        }
      }
    }
  }

  async ensureSession({ member, hubUrl, systemPromptAppend, approvalMode, additionalDirs = [], onSessionOpen }) {
    this.approvalMode = approvalMode || this.approvalMode;
    this.readonly = Boolean(member.readonly);
    const nextDirs = [...new Set(additionalDirs)].sort();
    // If linked project directories changed while idle, recycle process cleanly and resume sessionId
    if (this.isAlive && !this.turnActive && JSON.stringify(nextDirs) !== JSON.stringify(this.additionalDirs)) {
      const savedSession = this.sessionId || member.sessionId;
      await this.close();
      this.additionalDirs = nextDirs;
      member = { ...member, sessionId: savedSession };
    } else {
      this.additionalDirs = nextDirs;
    }
    await this._ensureProcess();

    if (this.sessionId) {
      await this._syncModelAndMode({
        model: member.model,
        readonly: member.readonly,
        approvalMode: this.approvalMode,
      });
      return this.sessionId;
    }

    const mcpServers = buildAgyMcpServers(hubUrl, member.token);
    let res = null;

    if (member.sessionId) {
      try {
        res = await this.rpc.request(
          'session/resume',
          {
            sessionId: member.sessionId,
            cwd: member.workspacePath,
            mcpServers,
          },
          30000
        );
        this.sessionId = res?.sessionId || member.sessionId;
      } catch {
        try {
          res = await this.rpc.request(
            'session/load',
            {
              sessionId: member.sessionId,
              cwd: member.workspacePath,
              mcpServers,
            },
            30000
          );
          this.sessionId = res?.sessionId || member.sessionId;
        } catch {
          res = null;
        }
      }
    }

    if (!this.sessionId) {
      res = await this.rpc.request(
        'session/new',
        {
          cwd: member.workspacePath,
          mcpServers,
          _meta: systemPromptAppend
            ? { antigravity: { systemPrompt: { append: systemPromptAppend } } }
            : undefined,
        },
        30000
      );
      this.sessionId = res.sessionId;
    }

    if (this.sessionId) onSessionOpen?.(this.sessionId);

    this.availableModes = res?.modes?.availableModes || [];
    this.currentModel = res?.models?.currentModelId || null;
    this.currentMode = res?.modes?.currentModeId || null;
    await this._syncModelAndMode({
      model: member.model,
      readonly: member.readonly,
      approvalMode: this.approvalMode,
    });
    return this.sessionId;
  }

  async forkSession({ sourceSessionId, cwd, targetToken, hubUrl }) {
    await this._ensureProcess();
    const mcpServers = buildAgyMcpServers(hubUrl, targetToken);
    const res = await this.rpc.request(
      'session/fork',
      {
        sessionId: sourceSessionId,
        cwd,
        mcpServers,
      },
      30000
    );
    return res?.sessionId || null;
  }

  async runTurn({
    member,
    hubUrl,
    systemPromptAppend,
    prompt,
    approvalMode = 'auto-safe',
    additionalDirs = [],
    timeoutMs = DEFAULT_TURN_TIMEOUT_MS,
    logPath = null,
    signal = null,
    onSessionOpen = null,
    onActivity = () => {},
    onApprovalRequest = null,
  }) {
    if (signal?.aborted) {
      return { ok: false, aborted: true, sessionId: this.sessionId, error: 'Turn aborted before start' };
    }

    const logStream = logPath ? fs.createWriteStream(logPath, { flags: 'a' }) : null;
    try {
      await this.ensureSession({
        member,
        hubUrl,
        systemPromptAppend,
        approvalMode,
        additionalDirs,
        onSessionOpen,
      });
      if (signal?.aborted) {
        return { ok: false, aborted: true, sessionId: this.sessionId, error: 'Turn aborted during setup' };
      }

      this.rpc.setLogStream(logStream);

      const cb = {
        textChunks: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        approvalMode,
        onActivity,
        onApprovalRequest,
      };
      this._turnCallbacks = cb;
      this.turnActive = true;

      let aborted = false;
      const onAbort = () => {
        aborted = true;
        this.interrupt();
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        onActivity('Connected (Gemini / AGY ACP)');
        const res = await this.rpc.request(
          'session/prompt',
          {
            sessionId: this.sessionId,
            prompt: [{ type: 'text', text: prompt }],
          },
          timeoutMs
        );
        const usage = res?.usage || res?._meta?.antigravity?.turnUsage || cb.usage;
        const inputTokens = Number(usage?.inputTokens || usage?.input_tokens || cb.usage.inputTokens || 0);
        const outputTokens = Number(usage?.outputTokens || usage?.output_tokens || cb.usage.outputTokens || 0);

        if (aborted || res?.stopReason === 'cancelled') {
          return {
            ok: false,
            aborted: true,
            sessionId: this.sessionId,
            inputTokens,
            outputTokens,
            error: 'Turn cancelled',
          };
        }

        return {
          ok: true,
          aborted: false,
          sessionId: this.sessionId,
          reply: cb.textChunks.join('').trim(),
          inputTokens,
          outputTokens,
        };
      } finally {
        signal?.removeEventListener('abort', onAbort);
        this.turnActive = false;
        this._turnCallbacks = null;
        this.rpc?.setLogStream(null);
      }
    } catch (err) {
      return {
        ok: false,
        aborted: Boolean(signal?.aborted),
        sessionId: this.sessionId,
        error: err.message || 'AGY ACP turn failed',
      };
    } finally {
      logStream?.end();
    }
  }

  async steer(text) {
    if (!this.isAlive || !this.sessionId || !this.turnActive) {
      throw new Error('AGY member has no active ACP turn to steer.');
    }
    // ACP requires a JSON-RPC request (with id) for session/prompt; fire and confirm acceptance or error.
    const reqPromise = this.rpc.request(
      'session/prompt',
      {
        sessionId: this.sessionId,
        prompt: [{ type: 'text', text: String(text) }],
      },
      DEFAULT_TURN_TIMEOUT_MS
    );
    // Do not block the steer HTTP response for the entire turn, but catch immediate RPC rejections (e.g. -32601/-32602).
    const earlyCheck = await Promise.race([
      reqPromise.then(() => ({ settled: true })).catch((err) => ({ error: err })),
      new Promise((r) => setTimeout(() => r({ accepted: true }), 250)),
    ]);
    if (earlyCheck.error) throw earlyCheck.error;
    reqPromise.catch(() => {});
    return { steered: true, engine: 'agy', sessionId: this.sessionId };
  }

  interrupt() {
    if (!this.isAlive || !this.sessionId) return false;
    this.rpc.notify('session/cancel', { sessionId: this.sessionId });
    return true;
  }

  async close() {
    if (this.isAlive && this.sessionId) {
      try {
        await this.rpc.request('session/close', { sessionId: this.sessionId }, 2000);
      } catch {
        // Ignore close errors
      }
    }
    this.sessionId = null;
    this.turnActive = false;
    await this.rpc?.close();
    this.rpc = null;
  }
}
