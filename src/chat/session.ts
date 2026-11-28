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

const sessions = new Map<string, Promise<McpSession>>();

async function open(user: User): Promise<McpSession> {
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
  transport.onclose = () => sessions.delete(user.id);
  await client.connect(transport);
  return { client, onToolsChanged };
}

export function mcpSession(user: User): Promise<McpSession> {
  let session = sessions.get(user.id);
  if (!session) {
    session = open(user).catch((error) => {
      sessions.delete(user.id);
      throw error;
    });
    sessions.set(user.id, session);
  }
  return session;
}

/** Drops a session so the next call reconnects, e.g. after the server forgot it. */
export function resetMcpSession(user: User): void {
  const session = sessions.get(user.id);
  sessions.delete(user.id);
  session?.then((s) => s.client.close()).catch(() => {});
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
