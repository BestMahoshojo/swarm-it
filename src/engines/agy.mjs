import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { AGY_STARTUP_GATE_TIMEOUT_MS, DEFAULT_TURN_TIMEOUT_MS } from '../constants.mjs';

// Serialize macOS `agy` process startup until `init` (or exit/error/timeout)
// so concurrent expired-token refreshes do not collide in Keychain.
let startupTail = Promise.resolve();

function acquireAgyStartupGate() {
  let releaseGate;
  const gateReleased = new Promise((resolve) => {
    releaseGate = resolve;
  });
  const previous = startupTail;
  startupTail = previous.then(() => gateReleased, () => gateReleased);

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
      await previous;
      timer = setTimeout(release, AGY_STARTUP_GATE_TIMEOUT_MS);
      timer.unref?.();
    },
    release,
  };
}

function modelHasEffortSuffix(model) {
  return /-(low|medium|high|xhigh|max)$/i.test(String(model || '')) ||
    /^gemini-pro-orchestrator/i.test(String(model || ''));
}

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

export async function runAgyTurn({
  prompt,
  cwd,
  model,
  effort,
  readonly = false,
  permissions = 'unrestricted',
  sessionId = null,
  env = {},
  timeoutMs = DEFAULT_TURN_TIMEOUT_MS,
  logPath = null,
  signal = null,
  onActivity = () => {},
}) {
  const args = ['--output-format', 'stream-json', '--add-dir', cwd];
  if (model) args.push('--model', model);
  if (effort && !modelHasEffortSuffix(model)) args.push('--effort', effort);
  if (sessionId) args.push('--conversation', sessionId);
  if (readonly) args.push('--mode', 'plan');
  args.push(permissions === 'restricted' ? '--sandbox' : '--dangerously-skip-permissions');

  const timeoutSecs = Math.max(30, Math.ceil(timeoutMs / 1000));
  args.push('--print-timeout', `${timeoutSecs}s`);

  const gate = acquireAgyStartupGate();
  await gate.waitTurn();

  if (signal?.aborted) {
    gate.release();
    return { ok: false, aborted: true, error: 'Turn aborted before launch' };
  }

  const logStream = logPath ? fs.createWriteStream(logPath, { flags: 'a' }) : null;

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('agy', args, {
        cwd,
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true,
      });
    } catch (err) {
      gate.release();
      logStream?.end();
      resolve({
        ok: false,
        aborted: false,
        error: `Failed to launch agy CLI: ${err.message}`,
      });
      return;
    }

    let capturedSessionId = sessionId || null;
    let accumulatedText = '';
    let resultPayload = null;
    let stderrText = '';
    let stdoutBuf = '';
    let aborted = false;
    let timedOut = false;
    let settled = false;

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      gate.release();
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

      const body = event?.[event.event] || event;
      if (body?.conversation_id) capturedSessionId = body.conversation_id;

      if (event.event === 'init') {
        gate.release();
        onActivity('Connected (Gemini / AGY)');
        return;
      }

      if (event.event === 'step_update' && event.step_update) {
        const step = event.step_update;
        if (step.step_type === 'tool') {
          const toolName = step.tool_name || step.tool_info?.name || 'tool';
          const state = step.state === 'ACTIVE' ? 'running' : 'done';
          onActivity(`tool(${state}): ${toolName}`);
        } else if (step.step_type === 'agent_response') {
          if (typeof step.text_delta === 'string') {
            accumulatedText += step.text_delta;
            onActivity('Writing response...');
          }
        }
        return;
      }

      if (event.event === 'result' && event.result) {
        resultPayload = event.result;
        if (resultPayload.conversation_id) capturedSessionId = resultPayload.conversation_id;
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
        error: `agy process error: ${err.message}`,
      });
    });

    child.on('close', (code, exitSignal) => {
      if (stdoutBuf.trim()) handleLine(stdoutBuf);
      const usage = resultPayload?.usage || resultPayload?.stats || {};
      const inputTokens = Number(usage.input_tokens || 0);
      const outputTokens = Number(usage.output_tokens || 0);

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
          error: `agy timed out after ${Math.round(timeoutMs / 1000)}s`,
        });
        return;
      }
      if (resultPayload?.status === 'ERROR' || resultPayload?.error) {
        finish({
          ok: false,
          aborted: false,
          sessionId: capturedSessionId,
          inputTokens,
          outputTokens,
          error: resultPayload.error || `agy returned status ${resultPayload.status}`,
        });
        return;
      }
      if (code !== 0) {
        finish({
          ok: false,
          aborted: false,
          sessionId: capturedSessionId,
          inputTokens,
          outputTokens,
          error:
            stderrText.trim().slice(-800) ||
            `agy exited with code ${code}${exitSignal ? ` (${exitSignal})` : ''}`,
        });
        return;
      }

      const reply =
        typeof resultPayload?.response === 'string' && resultPayload.response.trim()
          ? resultPayload.response
          : accumulatedText;

      finish({
        ok: true,
        aborted: false,
        sessionId: capturedSessionId,
        reply,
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
      // Child may have exited early; close handler will report it.
    }
  });
}
