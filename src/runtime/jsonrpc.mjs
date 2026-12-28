import { spawn } from 'node:child_process';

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

/**
 * Lightweight bidirectional newline-delimited JSON-RPC 2.0 client over stdio.
 */
export class JsonRpcProcess {
  constructor(command, args, { cwd, env = {}, onServerRequest, onNotification, onExit } = {}) {
    this.command = command;
    this.args = args;
    this.cwd = cwd;
    this.onServerRequest = onServerRequest || (() => ({}));
    this.onNotification = onNotification || (() => {});
    this.onExit = onExit || (() => {});

    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.stderrText = '';
    this.logStream = null;
    this._buf = '';

    this.child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });

    this.child.stdin.on('error', () => {
      // Swallow EPIPE if child closes early
    });

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this._onStdoutData(chunk));

    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => {
      this.stderrText += chunk;
      if (this.stderrText.length > 16000) {
        this.stderrText = this.stderrText.slice(-16000);
      }
    });

    this.child.on('error', (err) => {
      this._failAllPending(new Error(`${command} process error: ${err.message}`));
    });

    this.child.on('close', (code, signal) => {
      if (this._buf.trim()) this._handleLine(this._buf);
      this.closed = true;
      const reason =
        this.stderrText.trim().slice(-500) ||
        `${command} exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})`;
      this._failAllPending(new Error(reason));
      this.onExit({ code, signal, stderr: this.stderrText });
    });
  }

  setLogStream(stream) {
    this.logStream = stream;
  }

  _failAllPending(err) {
    for (const { reject, timer } of this.pending.values()) {
      if (timer) clearTimeout(timer);
      reject(err);
    }
    this.pending.clear();
  }

  _onStdoutData(chunk) {
    this._buf += chunk;
    let idx;
    while ((idx = this._buf.indexOf('\n')) !== -1) {
      const line = this._buf.slice(0, idx);
      this._buf = this._buf.slice(idx + 1);
      this._handleLine(line);
    }
  }

  _handleLine(rawLine) {
    const line = rawLine.trim();
    if (!line) return;
    try {
      this.logStream?.write(`${line}\n`);
    } catch {
      // Ignore log write errors
    }

    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    // Response to our client request
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (entry) {
        this.pending.delete(msg.id);
        if (entry.timer) clearTimeout(entry.timer);
        if (msg.error) {
          const err = new Error(msg.error.message || `JSON-RPC error ${msg.error.code}`);
          err.rpcCode = msg.error.code;
          err.rpcData = msg.error.data;
          entry.reject(err);
        } else {
          entry.resolve(msg.result);
        }
      }
      return;
    }

    // Server -> Client request expecting a reply
    if (msg.id !== undefined && msg.method !== undefined) {
      Promise.resolve()
        .then(() => this.onServerRequest(msg))
        .then((result) => {
          this._write({ jsonrpc: '2.0', id: msg.id, result: result ?? {} });
        })
        .catch((err) => {
          this._write({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32000, message: err?.message || 'Handler failed' },
          });
        });
      return;
    }

    // Server -> Client notification
    if (msg.method !== undefined) {
      try {
        this.onNotification(msg);
      } catch {
        // Ignore notification handler exceptions
      }
    }
  }

  _write(obj) {
    if (this.closed) return false;
    try {
      this.child.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  request(method, params = {}, timeoutMs = 60000) {
    if (this.closed) {
      return Promise.reject(new Error(`${this.command} runtime is closed.`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`${this.command} RPC "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
      }
      this.pending.set(id, { resolve, reject, timer });
      const sent = this._write({ jsonrpc: '2.0', id, method, params });
      if (!sent) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(new Error(`Failed to write RPC "${method}" to ${this.command}`));
      }
    });
  }

  notify(method, params = {}) {
    return this._write({ jsonrpc: '2.0', method, params });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this._failAllPending(new Error(`${this.command} runtime closed`));
    killProcessGroup(this.child, 'SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        killProcessGroup(this.child, 'SIGKILL');
        resolve();
      }, 2500);
      t.unref?.();
      this.child.once('close', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}
