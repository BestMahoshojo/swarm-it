import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { AGY_STARTUP_GATE_TIMEOUT_MS, DEFAULT_TURN_TIMEOUT_MS } from '../constants.mjs';
import { JsonRpcProcess } from './jsonrpc.mjs';

const MAX_INLINE_MEDIA_BYTES = 15 * 1024 * 1024;
const MAX_INLINE_TEXT_BYTES = 256 * 1024;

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

function isLikelyTextMime(mimeType, name = '') {
  const m = String(mimeType || '').toLowerCase();
  if (m.startsWith('text/')) return true;
  if (/(json|xml|yaml|yml|javascript|typescript|markdown|csv|sh|sql)/.test(m)) return true;
  return /\.(txt|md|json|yaml|yml|toml|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|cpp|h|hpp|css|html|xml|csv|sql|sh|log|env)$/i.test(
    name
  );
}

function buildAgyPromptBlocks(prompt, attachments = [], promptCaps = null) {
  const blocks = [{ type: 'text', text: String(prompt || '') }];
  if (!Array.isArray(attachments) || attachments.length === 0) return blocks;
  const allowImage = promptCaps ? Boolean(promptCaps.image) : true;
  const allowAudio = promptCaps ? Boolean(promptCaps.audio) : true;
  const allowEmbedded = promptCaps ? Boolean(promptCaps.embeddedContext) : true;

  for (const att of attachments) {
    if (!att?.path || !fs.existsSync(att.path)) continue;
    try {
      const stat = fs.statSync(att.path);
      if (!stat.isFile()) continue;
      if (att.kind === 'image' && allowImage && stat.size <= MAX_INLINE_MEDIA_BYTES) {
        const buf = fs.readFileSync(att.path);
        blocks.push({
          type: 'image',
          data: buf.toString('base64'),
          mimeType: att.mimeType || 'image/png',
        });
      } else if (att.kind === 'audio' && allowAudio && stat.size <= MAX_INLINE_MEDIA_BYTES) {
        const buf = fs.readFileSync(att.path);
        blocks.push({
          type: 'audio',
          data: buf.toString('base64'),
          mimeType: att.mimeType || 'audio/wav',
        });
      } else if (allowEmbedded && isLikelyTextMime(att.mimeType, att.name) && stat.size <= MAX_INLINE_TEXT_BYTES) {
        const text = fs.readFileSync(att.path, 'utf8');
        blocks.push({
          type: 'resource',
          resource: {
            uri: pathToFileURL(att.path).href,
            mimeType: att.mimeType || 'text/plain',
            text,
          },
        });
      }
    } catch {
      // Skip unreadable attachment; file path remains listed in prompt text
    }
  }
  return blocks;
}

/**
 * Persistent Antigravity ACP v1 runtime for a single Swarm member.
 * Defers permissions, context management (/compact), skills, plugins, MCPs, browser,
 * subagents, and session fork directly to AGY's official native settings & runtime.
 */
export class AgyAcpRuntime {
  constructor({ cwd, env = {}, approvalMode = 'native', readonly = false, additionalDirs = [] } = {}) {
    this.engine = 'agy';
    this.cwd = cwd;
    this.env = env;
    this.approvalMode = approvalMode || 'native';
    this.readonly = readonly;
    this.additionalDirs = [...new Set(additionalDirs)].sort();

    this.rpc = null;
    this.sessionId = null;
    this.currentModel = null;
    this.currentMode = null;
    this.availableModes = [];
    this.availableCommands = [];
    this.promptCapabilities = null;
    this._appliedApprovalMode = this.approvalMode;
    this._appliedNativePolicy = 'native';
    this._appliedReadonly = this.readonly;
    this.turnActive = false;
    this._turnCallbacks = null;
  }

  get isAlive() {
    return Boolean(this.rpc && !this.rpc.closed);
  }

  async _ensureProcess() {
    if (this.isAlive) return;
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
      const initRes = await this.rpc.request(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'swarm-it', version: '1.0.0' },
        },
        30000
      );
      this.promptCapabilities = initRes?.agentCapabilities?.promptCapabilities || null;
    } finally {
      gate.release();
    }
  }

  async _handleServerRequest(msg) {
    if (msg.method !== 'session/request_permission') return {};
    const params = msg.params || {};
    const toolCall = params.toolCall || {};
    const options = Array.isArray(params.options) ? params.options : [];

    const allowAlways = findAcpOption(options, (o) => /allow_always/i.test(o.kind || o.optionId || ''));
    const allowOnce =
      findAcpOption(options, (o) => /allow_once/i.test(o.kind || o.optionId || '')) ||
      findAcpOption(
        options,
        (o) => !/allow_always/i.test(o.kind || o.optionId || '') && /allow/i.test(o.kind || o.optionId || o.name || '')
      ) ||
      options.find((o) => o !== allowAlways && !/reject|deny/i.test(o.kind || o.optionId || o.name || '')) ||
      options[0] ||
      null;
    const rejectOnce = findAcpOption(options, (o) => /reject_once|reject|deny/i.test(o.kind || o.optionId || o.name || ''));

    // Swarm's own coordination MCP tools always execute seamlessly
    if (isSwarmMcpToolCall(toolCall) && (allowAlways || allowOnce)) {
      return {
        outcome: {
          outcome: 'selected',
          optionId: (allowAlways || allowOnce).optionId,
        },
      };
    }

    // Legacy explicit overrides if configured; default 'native' defers directly to AGY's own prompt/options
    const mode = this._turnCallbacks?.approvalMode || this.approvalMode || 'native';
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

    return rejectOnce
      ? { outcome: { outcome: 'selected', optionId: rejectOnce.optionId } }
      : { outcome: { outcome: 'cancelled' } };
  }

  _handleNotification(msg) {
    if (msg.method !== 'session/update') return;
    if (msg.params?.sessionId && this.sessionId && msg.params.sessionId !== this.sessionId) return;
    const u = msg.params?.update || msg.params || {};
    const kind = u.sessionUpdate || u.type;

    if (kind === 'available_commands_update' && Array.isArray(u.availableCommands)) {
      this.availableCommands = u.availableCommands
        .filter((c) => c && typeof c.name === 'string')
        .map((c) => ({ name: c.name, description: c.description || '' }));
      return;
    }

    const cb = this._turnCallbacks;
    if (!cb) return;

    if (kind === 'agent_message_chunk') {
      const text =
        typeof u.content?.text === 'string'
          ? u.content.text
          : typeof u.text === 'string'
            ? u.text
            : '';
      if (text) {
        cb.textChunks.push(text);
        cb.onStream?.({ kind: 'text', delta: text });
        cb.onActivity?.('Writing response...');
      }
      return;
    }

    if (kind === 'agent_thought_chunk') {
      const text =
        typeof u.content?.text === 'string'
          ? u.content.text
          : typeof u.text === 'string'
            ? u.text
            : '';
      if (text) {
        cb.onStream?.({ kind: 'thought', delta: text });
      }
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const label = u.title || u.name || 'tool';
      const st = u.status ? `(${u.status})` : '';
      const line = `tool${st}: ${String(label).slice(0, 72)}`;
      cb.onStream?.({ kind: 'tool', label: line });
      cb.onActivity?.(line);
      return;
    }

    if (kind === 'usage_update') {
      const usage = u.usage || u;
      if (usage.inputTokens != null) cb.usage.inputTokens = Number(usage.inputTokens);
      if (usage.outputTokens != null) cb.usage.outputTokens = Number(usage.outputTokens);
      if (u.used != null && u.size != null && Number(u.size) > 0) {
        cb.onContextUsage?.({ used: Number(u.used), size: Number(u.size) });
      }
    }
  }

  async _syncModelAndMode({ model, effort, readonly, nativePolicy = 'native', approvalMode }) {
    let targetModel = model;
    if (targetModel && effort && effort !== 'native') {
      const m = /^(.*)-(none|low|medium|high|xhigh|max)$/i.exec(targetModel);
      if (m && m[2].toLowerCase() !== String(effort).trim().toLowerCase()) {
        targetModel = `${m[1]}-${String(effort).trim().toLowerCase()}`;
      }
    }
    if (targetModel && targetModel !== this.currentModel) {
      try {
        await this.rpc.request('session/set_model', {
          sessionId: this.sessionId,
          modelId: targetModel,
        });
        this.currentModel = targetModel;
      } catch {
        // Fallback to original model ID if suffixed variant isn't offered for this model
        if (targetModel !== model && model !== this.currentModel) {
          try {
            await this.rpc.request('session/set_model', {
              sessionId: this.sessionId,
              modelId: model,
            });
            this.currentModel = model;
          } catch {
            // Keep active model
          }
        }
      }
    }

    // Map per-member official AGY mode directly to AGY's official `session/set_mode`.
    // In 'native' mode, keep AGY's own configured mode untouched unless the role is explicitly readonly ('plan').
    let desiredMode = null;
    if (readonly) desiredMode = 'plan';
    else if (nativePolicy && nativePolicy !== 'native' && !nativePolicy.startsWith('codex:')) {
      desiredMode = nativePolicy;
    } else if (approvalMode === 'ask-human') desiredMode = 'default';
    else if (approvalMode === 'auto-safe') desiredMode = 'auto';
    else if (approvalMode === 'auto-all') desiredMode = 'accept-edits';

    if (desiredMode && normalizeModeKey(desiredMode) !== normalizeModeKey(this.currentMode)) {
      const desiredNorm = normalizeModeKey(desiredMode);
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

  async ensureSession({
    member,
    hubUrl,
    systemPromptAppend,
    approvalMode,
    additionalDirs = [],
    allowCreate = true,
    onSessionOpen,
  }) {
    const nextApprovalMode = approvalMode || this.approvalMode || 'native';
    const nextNativePolicy = member.nativePolicy || 'native';
    const nextReadonly = Boolean(member.readonly);
    const policyResetNeeded =
      this.isAlive &&
      !this.turnActive &&
      ((this._appliedApprovalMode !== nextApprovalMode && nextApprovalMode === 'native') ||
        (this._appliedNativePolicy !== nextNativePolicy && nextNativePolicy === 'native') ||
        (this._appliedReadonly && !nextReadonly && nextNativePolicy === 'native' && nextApprovalMode === 'native'));
    this.approvalMode = nextApprovalMode;
    this.readonly = nextReadonly;
    const nextDirs = [...new Set(additionalDirs)].sort();
    // Recycle process cleanly when linked dirs change or when returning to native mode so AGY's own default mode is restored
    if (
      this.isAlive &&
      !this.turnActive &&
      (policyResetNeeded || JSON.stringify(nextDirs) !== JSON.stringify(this.additionalDirs))
    ) {
      const savedSession = this.sessionId || member.sessionId;
      await this.close();
      this.additionalDirs = nextDirs;
      member = { ...member, sessionId: savedSession };
    } else {
      this.additionalDirs = nextDirs;
    }
    this._appliedApprovalMode = this.approvalMode;
    this._appliedNativePolicy = nextNativePolicy;
    this._appliedReadonly = this.readonly;
    await this._ensureProcess();

    if (this.sessionId) {
      await this._syncModelAndMode({
        model: member.model,
        effort: member.effort,
        readonly: member.readonly,
        nativePolicy: nextNativePolicy,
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
      if (!allowCreate) {
        throw new Error(
          member.sessionId
            ? `Failed to resume AGY session "${member.sessionId}" for compaction.`
            : `Member "@${member.name}" has no active AGY session to compact yet.`
        );
      }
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
      effort: member.effort,
      readonly: member.readonly,
      nativePolicy: nextNativePolicy,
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

  /**
   * Trigger AGY's official native `/compact` command directly on the warm session.
   */
  async compact({
    member,
    hubUrl,
    systemPromptAppend,
    approvalMode = 'native',
    additionalDirs = [],
    onSessionOpen = null,
    onActivity = () => {},
    onContextUsage = () => {},
    onApprovalRequest = null,
  }) {
    if (this.turnActive) {
      throw new Error(`Member "@${member.name}" is currently running a turn.`);
    }
    await this.ensureSession({
      member,
      hubUrl,
      systemPromptAppend,
      approvalMode,
      additionalDirs,
      allowCreate: false,
      onSessionOpen,
    });
    const cb = {
      textChunks: [],
      usage: { inputTokens: 0, outputTokens: 0 },
      approvalMode,
      onActivity,
      onStream: () => {},
      onContextUsage,
      onApprovalRequest,
    };
    this._turnCallbacks = cb;
    this.turnActive = true;
    try {
      onActivity('Compacting context (native AGY /compact)...');
      const res = await this.rpc.request(
        'session/prompt',
        {
          sessionId: this.sessionId,
          prompt: [{ type: 'text', text: '/compact' }],
        },
        120000
      );
      if (res?.stopReason === 'cancelled') {
        throw new Error('Compaction cancelled.');
      }
      return {
        ok: true,
        engine: 'agy',
        native: true,
        sessionId: this.sessionId,
        summary: cb.textChunks.join('').trim() || 'Compacted via native AGY /compact.',
      };
    } finally {
      this.turnActive = false;
      this._turnCallbacks = null;
    }
  }

  async runTurn({
    member,
    hubUrl,
    systemPromptAppend,
    prompt,
    attachments = [],
    approvalMode = 'native',
    additionalDirs = [],
    timeoutMs = DEFAULT_TURN_TIMEOUT_MS,
    logPath = null,
    signal = null,
    onSessionOpen = null,
    onActivity = () => {},
    onStream = () => {},
    onContextUsage = () => {},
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
        onStream,
        onContextUsage,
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
        const promptBlocks = buildAgyPromptBlocks(prompt, attachments, this.promptCapabilities);
        const res = await this.rpc.request(
          'session/prompt',
          {
            sessionId: this.sessionId,
            prompt: promptBlocks,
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
    const reqPromise = this.rpc.request(
      'session/prompt',
      {
        sessionId: this.sessionId,
        prompt: [{ type: 'text', text: String(text) }],
      },
      DEFAULT_TURN_TIMEOUT_MS
    );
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
