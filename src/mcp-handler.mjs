import { parseMentionsFromText } from './constants.mjs';

export const SWARM_MCP_TOOLS = [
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
          description:
            'Optional list of teammate names (e.g. ["gemini-dev", "codex-rev"] or ["all"]).',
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
    description:
      'List active Swarm team members, engines (agy/codex), leader designation, workspaces, and statuses.',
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
  {
    name: 'member_fork',
    description:
      'Fork an existing teammate (native AGY session/fork or Codex thread/fork) into a new specialist inheriting its full conversation context.',
    inputSchema: {
      type: 'object',
      required: ['source_member', 'name'],
      properties: {
        source_member: { type: 'string', description: 'Existing teammate name to fork from.' },
        name: { type: 'string', description: 'New teammate handle.' },
        role: { type: 'string', description: 'Optional new role title.' },
        brief: { type: 'string', description: 'Optional assignment brief for the forked member.' },
        workspace: { type: 'string', enum: ['inherit', 'worktree'], default: 'inherit' },
        model: { type: 'string', description: 'Optional model override.' },
        effort: { type: 'string', description: 'Optional effort override.' },
        wake: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'task_list',
    description: 'List shared Swarm tasks and their owners/statuses.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'blocked'] },
      },
    },
  },
  {
    name: 'task_create',
    description: 'Create a shared task on the Swarm task board.',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        owner: { type: 'string', description: 'Optional pre-assigned member name.' },
        depends_on: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Optional list of dependency task IDs.',
        },
      },
    },
  },
  {
    name: 'task_claim',
    description:
      'Atomically claim an unclaimed pending task so no two peers work on the same task.',
    inputSchema: {
      type: 'object',
      required: ['task_id'],
      properties: {
        task_id: { type: 'integer' },
      },
    },
  },
  {
    name: 'task_update',
    description: 'Update the status or result summary of a shared task.',
    inputSchema: {
      type: 'object',
      required: ['task_id', 'status'],
      properties: {
        task_id: { type: 'integer' },
        status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'blocked'] },
        result: { type: 'string', description: 'Concise outcome or blocker reason.' },
      },
    },
  },
];

/**
 * Execute an MCP JSON-RPC request directly against the Hub's store & dispatcher.
 * Used by Streamable HTTP `/mcp/:token` so both AGY ACP and Codex App Server
 * get <2ms native tool execution with server-enforced member identity.
 */
export async function handleHubMcpRpc({ rpc, identity, store, dispatcher }) {
  const { id, method, params } = rpc || {};
  // JSON-RPC notifications have no id
  if (id === undefined) return { notification: true };

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'swarm-it', version: '2.0.0' },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: SWARM_MCP_TOOLS } };
  }

  if (method !== 'tools/call') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  const toolName = params?.name;
  const args = params?.arguments || {};
  const actorName = identity.kind === 'member' ? identity.name : 'human';
  const actorEngine = identity.kind === 'member' ? identity.member.engine : 'human';

  try {
    let data;
    switch (toolName) {
      case 'board_read':
        data = {
          posts: store.listPosts({
            sinceId: Number(args.since_id || 0),
            limit: Math.min(200, Math.max(1, Number(args.limit || 50))),
            tail: true,
          }),
          latestPostId: store.getLatestPostId(),
        };
        break;

      case 'board_post': {
        const knownNames = new Set(
          store.listMembers({ includeKilled: false }).map((m) => m.name)
        );
        const explicitTo = Array.isArray(args.to) ? args.to : [];
        const parsedFromBody = parseMentionsFromText(args.body || '', {
          knownNames,
          exclude: identity.kind === 'member' ? identity.name : null,
        });
        const mentions =
          explicitTo.length > 0
            ? [...new Set([...explicitTo, ...parsedFromBody])]
            : parsedFromBody;
        const activeTurnId =
          identity.kind === 'member' ? dispatcher.getActiveTurnId(identity.name) : null;

        data = store.addPost({
          author: actorName,
          authorEngine: actorEngine,
          mentions,
          body: args.body,
          topic: args.topic || null,
          turnId: activeTurnId,
          kind: 'chat',
          isHuman: identity.kind === 'human',
        });
        dispatcher.schedule();
        break;
      }

      case 'memory_read':
        if (args.scope === 'shared') {
          data = store.getSharedMemory();
        } else {
          if (identity.kind !== 'member') {
            throw new Error('Private memory_read via MCP requires a member token.');
          }
          data = store.getPrivateMemory(identity.name);
        }
        break;

      case 'memory_write':
        if (args.scope === 'shared') {
          data = store.writeSharedMemory({
            mode: args.mode || 'append',
            content: args.content,
            author: actorName,
            expectedRev: args.expected_rev ?? null,
          });
        } else {
          if (identity.kind !== 'member') {
            throw new Error('Private memory_write via MCP requires a member token.');
          }
          data = store.writePrivateMemory({
            memberName: identity.name,
            mode: args.mode || 'append',
            content: args.content,
          });
        }
        break;

      case 'member_list':
        data = {
          leaderMemberId: store.getSwarmState().leaderMemberId,
          members: store.listMembers({ includeKilled: Boolean(args.include_killed) }),
        };
        break;

      case 'member_add':
        data = dispatcher.provisionAndAddMember({
          name: args.name,
          engine: args.engine || 'agy',
          model: args.model,
          effort: args.effort,
          role: args.role || '',
          brief: args.brief || '',
          workspaceMode: args.workspace || 'inherit',
          readonly: Boolean(args.readonly),
          createdBy: actorName,
          wakeImmediately: args.wake !== false,
          wakeFromHuman: identity.kind === 'human',
          postBrief: true,
        });
        break;

      case 'member_fork':
        data = await dispatcher.forkMember({
          sourceName: args.source_member,
          name: args.name,
          role: args.role,
          brief: args.brief,
          workspaceMode: args.workspace || 'inherit',
          model: args.model,
          effort: args.effort,
          createdBy: actorName,
          wakeImmediately: args.wake !== false,
          wakeFromHuman: identity.kind === 'human',
        });
        break;

      case 'task_list':
        data = { tasks: store.listTasks({ status: args.status || null }) };
        break;

      case 'task_create':
        data = {
          task: store.createTask({
            title: args.title,
            description: args.description || '',
            owner: args.owner || null,
            dependsOn: args.depends_on || [],
            createdBy: actorName,
          }),
        };
        break;

      case 'task_claim':
        data = store.claimTask(args.task_id, actorName);
        break;

      case 'task_update':
        data = {
          task: store.updateTask(args.task_id, {
            status: args.status,
            result: args.result,
          }),
        };
        break;

      default:
        throw new Error(`Unknown Swarm It MCP tool: ${toolName}`);
    }

    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err.message || 'Tool execution failed' }],
      },
    };
  }
}
