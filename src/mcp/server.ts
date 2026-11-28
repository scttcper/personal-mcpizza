import { StreamableHTTPTransport } from '@hono/mcp';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import type { Context } from 'hono';
import { ConnectorError } from '../connectors/gateway.ts';
import { userByToken } from '../identity.ts';
import {
  InvalidArgumentsError,
  UnknownToolError,
  investigate,
  listLearnedTools,
  onCatalogChanged,
  runLearnedTool,
  toLearnedFrom,
  type Report,
} from '../learner/learner.ts';
import { CannotPlanError } from '../learner/planner.ts';
import { refuseToolCall } from '../limits.ts';

export const LEARNED_META = 'mcpizza/learned';
export const LEARNED_FROM_META = 'mcpizza/learnedFrom';
export const DEFINITION_META = 'mcpizza/definition';

const INVESTIGATE: Tool = {
  name: 'investigate',
  title: 'Investigate',
  description:
    'Answer a question about production errors by planning and running live reads across Sentry, billing and GitHub. ' +
    'Pass one self-contained question that states the time window. Asking the same kind of question twice teaches the server a dedicated tool for it.',
  inputSchema: {
    type: 'object',
    properties: {
      question: {
        type: 'string',
        description: 'A complete question including the time window, e.g. "Which bugs affected paid accounts in the last 24 hours?"',
      },
    },
    required: ['question'],
    additionalProperties: false,
  },
  _meta: { [LEARNED_META]: false },
};

/** The authenticated user's catalog: the starter tool plus everything they have earned. */
function catalog(userId: string): Tool[] {
  return [
    INVESTIGATE,
    ...listLearnedTools(userId).map(
      (tool): Tool => ({
        name: tool.name,
        description: tool.description,
        inputSchema: { ...tool.inputSchema, additionalProperties: false },
        // How the tool came to exist, for clients that want to show it.
        _meta: {
          [LEARNED_META]: true,
          [LEARNED_FROM_META]: tool.learnedFrom.map(toLearnedFrom),
          [DEFINITION_META]: tool.definition,
        },
      }),
    ),
  ];
}

const ok = (value: object): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
  structuredContent: value as Record<string, unknown>,
});

const failed = (message: string): CallToolResult => ({ content: [{ type: 'text', text: message }], isError: true });

async function callTool(
  userId: string,
  name: string,
  args: Record<string, unknown>,
  report: Report,
): Promise<CallToolResult> {
  // Counted here so the limits cover external MCP clients as well as the page.
  const refusal = refuseToolCall(userId, name);
  if (refusal) return failed(refusal);
  try {
    if (name === 'investigate') {
      const question = typeof args.question === 'string' ? args.question.trim() : '';
      if (!question) return failed('investigate needs a "question" string.');
      return ok(await investigate(userId, question.slice(0, 1000), report));
    }
    return ok(await runLearnedTool(userId, name, args, report));
  } catch (error) {
    if (error instanceof CannotPlanError) return ok({ cannot_answer: error.message });
    if (error instanceof UnknownToolError || error instanceof InvalidArgumentsError || error instanceof ConnectorError) {
      return failed(error.message);
    }
    console.error(`[mcp] ${name} failed`, error);
    return failed(error instanceof Error ? error.message : 'Tool call failed');
  }
}

interface Session {
  userId: string;
  server: Server;
  transport: StreamableHTTPTransport;
  lastSeen: number;
}

/** Live sessions only. Everything durable is in SQLite and rebuilt on reconnect. */
const sessions = new Map<string, Session>();

async function openSession(userId: string): Promise<Session> {
  const server = new Server(
    { name: 'personal-mcpizza', title: 'Personal MCPizza', version: '0.1.0' },
    {
      capabilities: { tools: { listChanged: true } },
      instructions:
        'Personal MCPizza starts with one tool, investigate. When you repeat a kind of investigation it publishes a dedicated tool for it and sends notifications/tools/list_changed. Prefer a dedicated tool when one fits.',
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: catalog(userId) }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    // A client that sent a progress token hears what the call is doing as it runs.
    const progressToken = request.params._meta?.progressToken;
    let progress = 0;
    const report: Report = (message) => {
      if (progressToken === undefined) return;
      extra
        .sendNotification({
          method: 'notifications/progress',
          params: { progressToken, progress: ++progress, message },
        })
        .catch(() => {});
    };
    return callTool(userId, request.params.name, request.params.arguments ?? {}, report);
  });

  const session: Session = {
    userId,
    server,
    lastSeen: Date.now(),
    transport: new StreamableHTTPTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (sessionId) => void sessions.set(sessionId, session),
      onsessionclosed: (sessionId) => void sessions.delete(sessionId),
    }),
  };
  await server.connect(session.transport);
  return session;
}

// After a catalog changes, tell every live session that belongs to its owner.
onCatalogChanged((ownerId) => {
  for (const session of sessions.values()) {
    if (session.userId !== ownerId) continue;
    session.server.sendToolListChanged().catch((error) => console.warn('[mcp] list_changed failed', error));
  }
});

const SESSION_IDLE_MS = 2 * 3_600_000;
setInterval(() => {
  for (const [sessionId, session] of sessions) {
    if (Date.now() - session.lastSeen < SESSION_IDLE_MS) continue;
    sessions.delete(sessionId);
    session.server.close().catch(() => {});
  }
}, 10 * 60_000).unref();

const rpcError = (c: Context, status: 400 | 401 | 403 | 404, message: string) =>
  c.json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }, status);

/** `ALL /mcp`: bearer-authenticated Streamable HTTP, one server and transport per session. */
export async function handleMcp(c: Context): Promise<Response> {
  const token = c.req.header('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  const user = token ? userByToken(token.trim()) : undefined;
  if (!user) {
    c.header('WWW-Authenticate', 'Bearer realm="personal-mcpizza"');
    return rpcError(c, 401, 'Missing or invalid bearer token');
  }

  const sessionId = c.req.header('mcp-session-id');
  let session: Session | undefined;
  if (sessionId) {
    session = sessions.get(sessionId);
    // Unknown after a restart: 404 tells the client to initialize a new session.
    if (!session) return rpcError(c, 404, 'Session not found');
    if (session.userId !== user.id) return rpcError(c, 403, 'Session belongs to another user');
  } else if (c.req.method === 'POST') {
    session = await openSession(user.id);
  } else {
    return rpcError(c, 400, 'Mcp-Session-Id header is required');
  }

  session.lastSeen = Date.now();
  return (await session.transport.handleRequest(c)) ?? c.body(null, 202);
}

export const liveSessionCount = (): number => sessions.size;
