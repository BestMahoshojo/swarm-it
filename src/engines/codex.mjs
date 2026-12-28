import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { DEFAULT_TURN_TIMEOUT_MS } from '../constants.mjs';

function killProcessGroup(child, signal) {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already exited
    }
  }
}

function escapeTomlString(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildCodexMcpConfigArg({ binPath, hubUrl, token, turnId }) {
  const argsList = `["${escapeTomlString(binPath)}", "mcp"]`;
  const envEntries = [
    `SWARM_IT_URL="${escapeTomlString(hubUrl)}"`,
    `SWARM_IT_TOKEN="${escapeTomlString(token)}"`,
    `SWARM_IT_TURN_ID="${escapeTomlString(String(turnId ?? ''))}"`,
  ].join(', ');
  return `mcp_servers.swarm_it={command="node", args=${argsList}, env={${envEntries}}}`;
}

export async function runCodexTurn({
  prompt,
  cwd,
  model,
  effort = 'high',
  readonly = false,
  permissions = 'unrestricted',
  allowNativeSubagents = false,
  isolateMemories = false,
  sessionId = null,
  env = {},
  mcpBridge = null,
  timeoutMs = DEFAULT_TURN_TIMEOUT_MS,
  logPath = null,
  signal = null,
  onActivity = () => {},
}) {
  const unrestricted = permissions !== 'restricted';
  const modelFlags = [
    ...(model ? ['-m', model] : []),
    ...(effort ? ['--effort', effort] : []),
  ];
  const mcpFlags =
    !unrestricted && mcpBridge ? ['-c', buildCodexMcpConfigArg(mcpBridge)] : [];

  let args;
  if (sessionId) {
    // `codex exec resume` does NOT accept `-C` or `-s` flags after `resume`;
    // workspace is inherited via cwd/saved thread and sandbox overrides use `-c`.
    const permFlags = unrestricted
      ? ['--dangerously-bypass-approvals-and-sandbox']
      : [
          '-c',
          `sandbox_mode="${readonly ? 'read-only' : 'workspace-write'}"`,
          '-c',
          'approval_policy="never"',
        ];
    args = [
      'exec',
      'resume',
      '--json',
      '--skip-git-repo-check',
      ...permFlags,
      ...modelFlags,
      ...mcpFlags,
      sessionId,
      '-',
    ];
  } else {
    const permFlags = unrestricted
      ? ['--dangerously-bypass-approvals-and-sandbox']
      : ['-s', readonly ? 'read-only' : 'workspace-write', '-c', 'approval_policy="never"'];
    args = [
      'exec',
      '--json',
      '-C',
      cwd,
      '--skip-git-repo-check',
      ...(isolateMemories ? ['--no-read-memories'] : []),
      ...(allowNativeSubagents ? [] : ['--no-subagents']),
      ...permFlags,
      ...modelFlags,
      ...mcpFlags,
      '-',
    ];
  }

  if (signal?.aborted) {
    return { ok: false, aborted: true, error: 'Turn aborted before launch' };
  }

  const logStream = logPath ? fs.createWriteStream(logPath, { flags: 'a' }) : null;

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('codex', args, {
        cwd,
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true,
      });
    } catch (err) {
      logStream?.end();
      resolve({
        ok: false,
        aborted: false,
        error: `Failed to launch codex CLI: ${err.message}`,
      });
      return;
    }

    let capturedSessionId = sessionId || null;
    let lastAgentMessage = '';
    let turnFailedError = null;
    let usage = { input_tokens: 0, output_tokens: 0 };
    let stderrText = '';
    let stdoutBuf = '';
    let aborted = false;
    let timedOut = false;
    let settled = false;

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      logStream?.end();
      resolve(outcome);
    };

    let killTimer = null;
    const terminate = () => {
      killProcessGroup(child, 'SIGTERM');
      killTimer = setTimeout(() => killProcessGroup(child, 'SIGKILL'), 3000);
      killTimer.unref?.();
    };

    const onAbort = () => {
      aborted = true;
      terminate();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    timeoutTimer.unref?.();

    const handleLine = (line) => {
      if (!line.trim()) return;
      logStream?.write(`${line}\n`);
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }

      if (event.type === 'thread.started' && event.thread_id) {
        capturedSessionId = event.thread_id;
        onActivity('Connected (GPT / Codex)');
        return;
      }

      if (event.type === 'turn.completed' && event.usage) {
        usage = event.usage;
        return;
      }

      if (event.type === 'turn.failed') {
        turnFailedError = event.error?.message || 'Codex turn failed';
        return;
      }

      if (
        (event.type === 'item.started' ||
          event.type === 'item.updated' ||
          event.type === 'item.completed') &&
        event.item
      ) {
        const item = event.item;
        if (item.type === 'agent_message' && typeof item.text === 'string') {
          lastAgentMessage = item.text;
          onActivity('Writing response...');
        } else if (item.type === 'command_execution') {
          const cmd = String(item.command || '').slice(0, 72);
          onActivity(`shell: ${cmd}`);
        } else if (item.type === 'file_change') {
          const files = Array.isArray(item.changes)
            ? item.changes.map((c) => c.path).filter(Boolean).slice(0, 3).join(', ')
            : 'files';
          onActivity(`edit: ${files}`);
        } else if (item.type === 'mcp_tool_call') {
          onActivity(`mcp: ${item.server || ''}/${item.tool || 'tool'}`);
        } else if (item.type === 'web_search') {
          onActivity(`search: ${String(item.query || '').slice(0, 60)}`);
        }
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, idx);
        stdoutBuf = stdoutBuf.slice(idx + 1);
        handleLine(line);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderrText += chunk;
      if (stderrText.length > 16000) stderrText = stderrText.slice(-16000);
    });

    child.on('error', (err) => {
      finish({
        ok: false,
        aborted,
        sessionId: capturedSessionId,
        error: `codex process error: ${err.message}`,
      });
    });

    child.on('close', (code, exitSignal) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      const inputTokens = Number(usage?.input_tokens || 0);
      const outputTokens = Number(usage?.output_tokens || 0);

      if (aborted) {
        finish({
          ok: false,
          aborted: true,
          sessionId: capturedSessionId,
          inputTokens,
          outputTokens,
          error: 'Turn aborted by user',
        });
        return;
      }
      if (timedOut) {
        finish({
          ok: false,
          aborted: false,
          sessionId: capturedSessionId,
          inputTokens,
          outputTokens,
          error: `codex timed out after ${Math.round(timeoutMs / 1000)}s`,
        });
        return;
      }
      if (turnFailedError) {
        finish({
          ok: false,
          aborted: false,
          sessionId: capturedSessionId,
          inputTokens,
          outputTokens,
          error: turnFailedError,
        });
        return;
      }
      if (code !== 0) {
        const cleanedStderr = stderrText
          .split(/\r?\n/)
          .filter((l) => l.trim() && !l.startsWith('WARNING: proceeding, even though'))
          .join('\n')
          .slice(-800);
        finish({
          ok: false,
          aborted: false,
          sessionId: capturedSessionId,
          inputTokens,
          outputTokens,
          error:
            cleanedStderr ||
            `codex exited with code ${code}${exitSignal ? ` (${exitSignal})` : ''}`,
        });
        return;
      }

      finish({
        ok: true,
        aborted: false,
        sessionId: capturedSessionId,
        reply: lastAgentMessage,
        inputTokens,
        outputTokens,
      });
    });

    child.stdin.on('error', () => {
      // Ignore EPIPE if child exited before consuming stdin.
    });
    try {
      child.stdin.write(prompt);
      child.stdin.end();
    } catch {
      // Handled on close
    }
  });
}
