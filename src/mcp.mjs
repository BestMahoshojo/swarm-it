import readline from 'node:readline';
import { SwarmClient } from './client.mjs';

const TOOLS = [
  {
    name: 'board_read',
    description: 'Read posts from the shared Swarm message board.',
    inputSchema: {
      type: 'object',
      properties: {
        since_id: { type: 'integer', description: 'Return posts with id > since_id (default 0).' },
        limit: { type: 'integer', description: 'Max posts to return (default 50).' },
      },
    },
  },
  {
    name: 'board_post',
    description:
      'Post a message to the shared Swarm message board and wake @mentioned teammates.',
    inputSchema: {
      type: 'object',
      required: ['body'],
      properties: {
        to: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of teammate names (e.g. ["codex-rev", "coordinator"] or ["all"]).',
        },
        body: { type: 'string', description: 'Concise message body (Markdown supported).' },
        topic: { type: 'string', description: 'Optional short topic tag.' },
      },
    },
  },
  {
    name: 'memory_read',
    description:
      'Read project shared memory (agreed decisions/facts) or your own isolated private scratchpad.',
    inputSchema: {
      type: 'object',
      required: ['scope'],
      properties: {
        scope: { type: 'string', enum: ['shared', 'private'] },
      },
    },
  },
  {
    name: 'memory_write',
    description:
      'Write to project shared memory (append or optimistic-rev replace) or your own private scratchpad.',
    inputSchema: {
      type: 'object',
      required: ['scope', 'content'],
      properties: {
        scope: { type: 'string', enum: ['shared', 'private'] },
        mode: { type: 'string', enum: ['append', 'replace'], default: 'append' },
        content: { type: 'string' },
        expected_rev: {
          type: 'integer',
          description: 'Optional revision guard when replacing shared memory.',
        },
      },
    },
  },
  {
    name: 'member_list',
    description: 'List active Swarm team members, engines (agy/codex), workspaces, and statuses.',
    inputSchema: {
      type: 'object',
      properties: {
        include_killed: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'member_add',
    description:
      'Dynamically spawn and invite a new Gemini (agy) or GPT (codex) specialist into this project Swarm.',
    inputSchema: {
      type: 'object',
      required: ['name', 'engine', 'brief'],
      properties: {
        name: { type: 'string', description: 'Short lowercase handle (e.g. "test-writer").' },
        engine: { type: 'string', enum: ['agy', 'codex'] },
        model: { type: 'string', description: 'Optional model override.' },
        effort: { type: 'string', description: 'Optional reasoning effort.' },
        role: { type: 'string', description: 'Short job title.' },
        brief: { type: 'string', description: 'Clear ownership and definition of done.' },
        workspace: { type: 'string', enum: ['inherit', 'worktree'], default: 'inherit' },
        readonly: { type: 'boolean', default: false },
        wake: { type: 'boolean', default: true },
      },
    },
  },
];

function writeJsonRpc(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function executeTool(client, name, args = {}) {
  switch (name) {
    case 'board_read':
      return client.readBoard({ since: args.since_id || 0, limit: args.limit || 50 });
    case 'board_post':
      return client.postBoard({ to: args.to || [], body: args.body, topic: args.topic || null });
    case 'memory_read':
      return args.scope === 'shared' ? client.readSharedMemory() : client.readPrivateMemory();
    case 'memory_write':
      return args.scope === 'shared'
        ? client.writeSharedMemory({
            mode: args.mode || 'append',
            content: args.content,
            expectedRev: args.expected_rev ?? null,
          })
        : client.writePrivateMemory({
            mode: args.mode || 'append',
            content: args.content,
          });
    case 'member_list':
      return client.listMembers({ all: Boolean(args.include_killed) });
    case 'member_add':
      return client.addMember({
        name: args.name,
        engine: args.engine,
        model: args.model,
        effort: args.effort,
        role: args.role || '',
        brief: args.brief,
        workspaceMode: args.workspace || 'inherit',
        readonly: Boolean(args.readonly),
        wakeImmediately: args.wake !== false,
      });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export function runMcpStdioServer() {
  const client = new SwarmClient();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      return;
    }

    const { id, method, params } = req;
    // Ignore notifications without id
    if (id === undefined) return;

    try {
      if (method === 'initialize') {
        writeJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'swarm-it', version: '0.1.0' },
          },
        });
        return;
      }

      if (method === 'ping') {
        writeJsonRpc({ jsonrpc: '2.0', id, result: {} });
        return;
      }

      if (method === 'tools/list') {
        writeJsonRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        return;
      }

      if (method === 'tools/call') {
        const data = await executeTool(client, params?.name, params?.arguments || {});
        writeJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          },
        });
        return;
      }

      writeJsonRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    } catch (err) {
      writeJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err.message || 'Tool call failed' }],
        },
      });
    }
  });
}
