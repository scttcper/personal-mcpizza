import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { env } from '../env.ts';
import type { User } from '../identity.ts';
import { DEFINITION_META, LEARNED_FROM_META, LEARNED_META } from '../mcp/server.ts';
import type { LearnedFrom, ToolInfo } from '../shared/api.ts';
import type { Plan } from '../workflow/schema.ts';

/**
 * The chat handler is an ordinary MCP client. For each identity it holds one
 * Streamable HTTP session against this server's own authenticated `/mcp` endpoint,
 * the same endpoint an external client would use.
 */
export interface McpSession {
  client: Client;
  /** Called when the server sends `notifications/tools/list_changed`. */
  onToolsChanged: Set<() => void>;
}

interface Held {
  session: Promise<McpSession>;
  lastUsed: number;
}

const sessions = new Map<string, Held>();

/** Each session holds a loopback notification stream, so they are not kept forever. */
const IDLE_MS = 10 * 60_000;
const MAX_SESSIONS = 120;

function close(userId: string, held: Held): void {
  if (sessions.get(userId) === held) sessions.delete(userId);
  held.session.then((s) => s.client.close()).catch(() => {});
}

setInterval(() => {
  const now = Date.now();
  for (const [userId, held] of sessions) {
    if (now - held.lastUsed > IDLE_MS) close(userId, held);
  }
}, 60_000).unref();

async function open(user: User, onClosed: () => void): Promise<McpSession> {
  const onToolsChanged = new Set<() => void>();
  const client = new Client(
    { name: 'personal-mcpizza-terminal', version: '0.1.0' },
    {
      listChanged: {
        tools: {
          // We re-list ourselves so pagination is handled in one place.
          autoRefresh: false,
          debounceMs: 0,
          onChanged: () => {
            for (const listener of onToolsChanged) listener();
          },
        },
      },
    },
  );
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${env.port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${user.token}` } },
  });
  transport.onclose = onClosed;
  await client.connect(transport);
  return { client, onToolsChanged };
}

export function mcpSession(user: User): Promise<McpSession> {
  let held = sessions.get(user.id);
  if (!held) {
    // Make room first: the least recently used identity reconnects on its next visit.
    if (sessions.size >= MAX_SESSIONS) {
      const [oldestId, oldest] = [...sessions].reduce((a, b) => (a[1].lastUsed <= b[1].lastUsed ? a : b));
      close(oldestId, oldest);
    }
    const mine: Held = { session: undefined as unknown as Promise<McpSession>, lastUsed: Date.now() };
    // Only forget this session. A late close from an old transport must not evict its replacement.
    const forget = () => {
      if (sessions.get(user.id) === mine) sessions.delete(user.id);
    };
    mine.session = open(user, forget).catch((error) => {
      forget();
      throw error;
    });
    sessions.set(user.id, mine);
    held = mine;
  }
  held.lastUsed = Date.now();
  return held.session;
}

/** Drops a session so the next call reconnects, e.g. after the server forgot it. */
export function resetMcpSession(user: User): void {
  const held = sessions.get(user.id);
  if (held) close(user.id, held);
}

const toToolInfo = (tool: Tool): ToolInfo => ({
  name: tool.name,
  description: tool.description ?? '',
  inputSchema: tool.inputSchema as ToolInfo['inputSchema'],
  learned: tool._meta?.[LEARNED_META] === true,
  learnedFrom: tool._meta?.[LEARNED_FROM_META] as LearnedFrom[] | undefined,
  definition: tool._meta?.[DEFINITION_META] as Plan | undefined,
});

/** `tools/list` for this identity, following every page. */
export async function listTools(user: User): Promise<ToolInfo[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { client } = await mcpSession(user);
      const tools: Tool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined);
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      return tools.map(toToolInfo);
    } catch (error) {
      if (attempt > 0) throw error;
      resetMcpSession(user);
    }
  }
}
