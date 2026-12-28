import readline from 'node:readline';
import { SwarmClient } from './client.mjs';
import { SWARM_MCP_TOOLS } from './mcp-handler.mjs';

const STDIO_MCP_TOOLS = SWARM_MCP_TOOLS.filter(
  (t) => t.name !== 'project_read' && t.name !== 'project_write'
);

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
      return args.scope === 'private' ? client.readPrivateMemory() : client.readSharedMemory();
    case 'memory_write':
      return args.scope === 'private'
        ? client.writePrivateMemory({ mode: args.mode || 'append', content: args.content })
        : client.writeSharedMemory({
            mode: args.mode || 'append',
            content: args.content,
            expectedRev: args.expected_rev ?? null,
          });
    case 'project_list':
      return client.listLinks();
    case 'project_read':
    case 'project_write':
      throw new Error(
        `Tool "${name}" is served directly over the Hub's Streamable HTTP MCP endpoint (/mcp/:token).`
      );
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
    case 'member_fork':
      return client.forkMember(args.source_member, {
        name: args.name,
        role: args.role,
        brief: args.brief,
        workspaceMode: args.workspace || 'inherit',
        model: args.model,
        effort: args.effort,
        wakeImmediately: args.wake !== false,
      });
    case 'member_update':
      return client.updateMember(args.name, {
        newName: args.new_name,
        role: args.role,
        brief: args.brief,
        engine: args.engine,
        model: args.model,
        effort: args.effort,
        readonly: args.readonly,
      });
    case 'member_remove':
      return client.memberAction(args.name, 'kill', {
        removeWorktree: Boolean(args.remove_worktree),
      });
    case 'leader_set':
      return client.updateSwarm({ leaderMemberId: args.member || null });
    case 'task_list':
      return client.listTasks({ status: args.status || null });
    case 'task_create':
      return client.createTask({
        title: args.title,
        description: args.description || '',
        owner: args.owner || null,
        dependsOn: args.depends_on || [],
      });
    case 'task_claim':
      return client.claimTask(args.task_id);
    case 'task_update':
      return client.updateTask(args.task_id, {
        status: args.status,
        result: args.result,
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
    if (id === undefined) return;

    try {
      if (method === 'initialize') {
        writeJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'swarm-it', version: '2.5.0' },
          },
        });
        return;
      }

      if (method === 'ping') {
        writeJsonRpc({ jsonrpc: '2.0', id, result: {} });
        return;
      }

      if (method === 'tools/list') {
        writeJsonRpc({ jsonrpc: '2.0', id, result: { tools: STDIO_MCP_TOOLS } });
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
