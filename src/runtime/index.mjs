import { runAgyTurn } from '../engines/agy.mjs';
import { runCodexTurn } from '../engines/codex.mjs';
import { AgyAcpRuntime } from './agy-acp.mjs';
import { CodexAppServerRuntime } from './codex-app-server.mjs';

/**
 * Manages warm persistent runtimes (AGY ACP + Codex App Server) per member,
 * while retaining optional batch CLI & custom mock runner compatibility.
 */
export class RuntimeManager {
  constructor({ runtimeMode = 'persistent', customRunners = {} } = {}) {
    this.runtimeMode = runtimeMode;
    this.customRunners = customRunners;
    this.runtimes = new Map(); // memberName -> AgyAcpRuntime | CodexAppServerRuntime
  }

  usesPersistent(engine) {
    if (typeof this.customRunners[engine] === 'function') return false;
    return this.runtimeMode === 'persistent' && (engine === 'agy' || engine === 'codex');
  }

  getRuntime(memberName) {
    return this.runtimes.get(memberName) || null;
  }

  renameMember(oldName, newName) {
    if (!oldName || !newName || oldName === newName) return;
    const rt = this.runtimes.get(oldName);
    if (rt) {
      this.runtimes.delete(oldName);
      this.runtimes.set(newName, rt);
    }
  }

  _getOrCreatePersistentRuntime(member, { env, approvalMode, isolateMemories, additionalDirs = [] }) {
    let rt = this.runtimes.get(member.name);
    if (rt && rt.isAlive) return rt;

    if (member.engine === 'agy') {
      rt = new AgyAcpRuntime({
        cwd: member.workspacePath,
        env,
        approvalMode,
        readonly: member.readonly,
        additionalDirs,
      });
    } else if (member.engine === 'codex') {
      rt = new CodexAppServerRuntime({
        cwd: member.workspacePath,
        env,
        approvalMode,
        isolateMemories,
      });
    } else {
      throw new Error(`No persistent runtime for engine "${member.engine}".`);
    }
    this.runtimes.set(member.name, rt);
    return rt;
  }

  async runTurn(params) {
    const { member } = params;
    if (typeof this.customRunners[member.engine] === 'function') {
      return this.customRunners[member.engine](params);
    }

    if (this.usesPersistent(member.engine)) {
      const rt = this._getOrCreatePersistentRuntime(member, {
        env: params.env,
        approvalMode: params.approvalMode,
        isolateMemories: params.isolateMemories,
        additionalDirs: params.additionalDirs || [],
      });
      return rt.runTurn(params);
    }

    // Legacy batch CLI fallback (`--runtime batch`)
    if (member.engine === 'agy') return runAgyTurn(params);
    if (member.engine === 'codex') return runCodexTurn(params);
    throw new Error(`No runner registered for engine "${member.engine}".`);
  }

  async forkNativeSession({
    sourceMember,
    newMemberToken,
    cwd,
    model,
    developerInstructions,
    hubUrl,
    approvalMode,
    isolateMemories,
  }) {
    if (!sourceMember.sessionId) return null;
    if (!this.usesPersistent(sourceMember.engine)) return null;

    let rt = this.runtimes.get(sourceMember.name);
    let ephemeral = false;
    if (!rt || !rt.isAlive) {
      ephemeral = true;
      rt =
        sourceMember.engine === 'agy'
          ? new AgyAcpRuntime({ cwd: sourceMember.workspacePath, approvalMode })
          : new CodexAppServerRuntime({ cwd: sourceMember.workspacePath, approvalMode, isolateMemories });
    }

    try {
      return await rt.forkSession({
        sourceSessionId: sourceMember.sessionId,
        cwd,
        model,
        developerInstructions,
        targetToken: newMemberToken,
        hubUrl,
        isolateMemories,
      });
    } finally {
      if (ephemeral) {
        await rt.close().catch(() => {});
      }
    }
  }

  async compactMember({
    member,
    hubUrl,
    systemPromptAppend,
    developerInstructions,
    approvalMode,
    isolateMemories,
    additionalDirs = [],
    rwLinkedPaths = [],
    env = {},
    onSessionOpen = null,
    onActivity = () => {},
    onContextUsage = () => {},
    onApprovalRequest = null,
  }) {
    if (typeof this.customRunners[`${member.engine}:compact`] === 'function') {
      return this.customRunners[`${member.engine}:compact`]({ member });
    }
    if (typeof this.customRunners[member.engine] === 'function') {
      return {
        ok: true,
        engine: member.engine,
        native: false,
        summary: `Compacted @${member.name} (mock runner).`,
      };
    }
    if (!this.usesPersistent(member.engine)) {
      throw new Error(`Native /compact requires persistent runtime mode (got ${this.runtimeMode}).`);
    }
    const rt = this._getOrCreatePersistentRuntime(member, {
      env,
      approvalMode,
      isolateMemories,
      additionalDirs,
    });
    return rt.compact({
      member,
      hubUrl,
      systemPromptAppend,
      developerInstructions,
      approvalMode,
      isolateMemories,
      additionalDirs,
      rwLinkedPaths,
      onSessionOpen,
      onActivity,
      onContextUsage,
      onApprovalRequest,
    });
  }

  async steer(memberName, text) {
    const rt = this.runtimes.get(memberName);
    if (!rt || !rt.isAlive) {
      throw new Error(`Member "@${memberName}" does not have a live persistent runtime to steer.`);
    }
    return rt.steer(text);
  }

  interrupt(memberName) {
    const rt = this.runtimes.get(memberName);
    return rt ? rt.interrupt() : false;
  }

  async closeMember(memberName) {
    const rt = this.runtimes.get(memberName);
    if (!rt) return;
    this.runtimes.delete(memberName);
    await rt.close().catch(() => {});
  }

  async closeAll() {
    const all = [...this.runtimes.values()];
    this.runtimes.clear();
    await Promise.allSettled(all.map((rt) => rt.close()));
  }
}
