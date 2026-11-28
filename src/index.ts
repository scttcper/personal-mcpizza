import { Hono, type Context } from 'hono';
import { serveStatic } from 'hono/bun';
import { getCookie, setCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { GUIDES, clearConversation, isBusy, loadConversation, runChat } from './chat/handler.ts';
import { listTools } from './chat/session.ts';
import { connectorStatus } from './connectors/gateway.ts';
import { prepareDatabase } from './db/index.ts';
import { env } from './env.ts';
import { isPersona, isWorkspaceId, newWorkspaceId, userFor, type User } from './identity.ts';
import { countRuns, forgetUser } from './learner/learner.ts';
import { handleMcp, liveSessionCount } from './mcp/server.ts';
import { topUpTraffic } from './seed/traffic.ts';
import { PERSONAS, type ChatEvent, type StateResponse } from './shared/api.ts';

prepareDatabase();

const COOKIE = 'mcpizza_ws';
const DAY_MS = 86_400_000;

type Env = { Variables: { workspace: string } };
const app = new Hono<Env>();

app.onError((error, c) => {
  console.error('[http]', error);
  return c.json({ error: error instanceof Error ? error.message : 'Internal error' }, 500);
});

app.all('/mcp', handleMcp);

app.get('/healthz', async (c) =>
  c.json({ ok: true, sessions: liveSessionCount(), connectors: await connectorStatus() }),
);

// Every browser gets its own workspace, so judges cannot see each other's catalogs.
app.use('/api/*', async (c, next) => {
  let workspace = getCookie(c, COOKIE);
  if (!isWorkspaceId(workspace)) {
    workspace = newWorkspaceId();
    setCookie(c, COOKIE, workspace, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: publicOrigin(c).startsWith('https://'),
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    });
  }
  c.set('workspace', workspace);
  await next();
});

function publicOrigin(c: Context): string {
  if (env.publicUrl) return env.publicUrl.replace(/\/+$/, '');
  const proto = c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol.replace(':', '');
  const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? new URL(c.req.url).host;
  return `${proto}://${host}`;
}

async function stateFor(c: Context<Env>, user: User): Promise<StateResponse> {
  return {
    persona: user.persona,
    tools: await listTools(user),
    transcript: loadConversation(user.id).transcript,
    guide: GUIDES[user.persona],
    runs: countRuns(user.id),
    mcp: { url: `${publicOrigin(c)}/mcp`, token: user.token },
  };
}

app.get('/api/state', async (c) => {
  const persona = c.req.query('persona');
  if (!isPersona(persona)) return c.json({ error: 'persona must be founder or engineer' }, 400);
  void topUpTraffic().catch((error) => console.warn('[seed] top-up failed', error));
  return c.json(await stateFor(c, userFor(c.get('workspace'), persona)));
});

app.post('/api/new-chat', async (c) => {
  const body = await c.req.json<{ persona?: unknown }>().catch(() => ({ persona: undefined }));
  if (!isPersona(body.persona)) return c.json({ error: 'persona must be founder or engineer' }, 400);
  const user = userFor(c.get('workspace'), body.persona);
  if (isBusy(user.id)) return c.json({ error: 'A response is still streaming for this chat.' }, 409);
  clearConversation(user.id);
  return c.json(await stateFor(c, user));
});

// Start over: both identities in this browser's workspace forget everything.
app.post('/api/reset', (c) => {
  const pair = PERSONAS.map((persona) => userFor(c.get('workspace'), persona));
  if (pair.some((user) => isBusy(user.id))) return c.json({ error: 'A response is still streaming.' }, 409);
  for (const user of pair) {
    forgetUser(user.id);
    clearConversation(user.id);
  }
  return c.json({ ok: true });
});

/** Daily message budgets, so a public demo cannot run up an unbounded model bill. */
const usage = { day: 0, total: 0, perWorkspace: new Map<string, number>() };
function allowMessage(workspace: string): boolean {
  const day = Math.floor(Date.now() / DAY_MS);
  if (usage.day !== day) Object.assign(usage, { day, total: 0, perWorkspace: new Map() });
  const used = usage.perWorkspace.get(workspace) ?? 0;
  if (used >= env.limits.messagesPerWorkspacePerDay || usage.total >= env.limits.messagesPerDay) return false;
  usage.perWorkspace.set(workspace, used + 1);
  usage.total++;
  return true;
}

app.post('/api/chat', async (c) => {
  const body = await c.req.json<{ persona?: unknown; message?: unknown }>().catch(() => ({ persona: undefined, message: undefined }));
  if (!isPersona(body.persona)) return c.json({ error: 'persona must be founder or engineer' }, 400);
  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';
  if (!message) return c.json({ error: 'message is required' }, 400);

  const workspace = c.get('workspace');
  const user = userFor(workspace, body.persona);
  if (isBusy(user.id)) return c.json({ error: 'A response is still streaming for this chat.' }, 409);
  if (!allowMessage(workspace)) return c.json({ error: 'This demo has reached its message limit for today.' }, 429);

  return streamSSE(c, async (stream) => {
    // The turn keeps running and is saved even if the browser disconnects mid-stream.
    let open = true;
    stream.onAbort(() => {
      open = false;
    });
    const queue: ChatEvent[] = [];
    let wake: (() => void) | undefined;
    const turn = runChat(user, message, (event) => {
      queue.push(event);
      wake?.();
    });

    for (;;) {
      const event = queue.shift();
      if (!event) {
        await new Promise<void>((resolve) => (wake = resolve));
        continue;
      }
      if (open) await stream.writeSSE({ data: JSON.stringify(event) }).catch(() => (open = false));
      if (event.type === 'done') break;
    }
    await turn;
  });
});

app.use('/*', serveStatic({ root: './dist/web' }));

const server = Bun.serve({
  port: env.port,
  idleTimeout: 255,
  fetch(request, bunServer) {
    const { pathname } = new URL(request.url);
    // MCP notification streams and chat streams are long-lived and often silent.
    if (pathname === '/mcp' || pathname === '/api/chat') bunServer.timeout(request, 0);
    return app.fetch(request);
  },
});

console.log(`Personal MCPizza listening on http://localhost:${server.port}`);
void topUpTraffic().catch((error) => console.warn('[seed] top-up failed', error));
