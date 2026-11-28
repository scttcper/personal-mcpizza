import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { serveStatic } from 'hono/bun';
import { getCookie, setCookie } from 'hono/cookie';
import { secureHeaders } from 'hono/secure-headers';
import { streamSSE } from 'hono/streaming';
import { GUIDES, chatsInFlight, clearConversation, isBusy, loadConversation, runChat } from './chat/handler.ts';
import { listTools } from './chat/session.ts';
import { connectorStatus } from './connectors/gateway.ts';
import { prepareDatabase } from './db/index.ts';
import { env } from './env.ts';
import { isPersona, isWorkspaceId, newWorkspaceId, userFor, workspaceExists, type User } from './identity.ts';
import { countRuns, forgetUser } from './learner/learner.ts';
import { allowChatMessage, allowNewWorkspace } from './limits.ts';
import { handleMcp, liveSessionCount } from './mcp/server.ts';
import { topUpTraffic } from './seed/traffic.ts';
import { PERSONAS, type ChatEvent, type StateResponse } from './shared/api.ts';

prepareDatabase();

const COOKIE = 'mcpizza_ws';

type Env = { Variables: { workspace: string } };
const app = new Hono<Env>();

app.onError((error, c) => {
  console.error('[http]', error);
  return c.json({ error: error instanceof Error ? error.message : 'Internal error' }, 500);
});

// The page loads only its own scripts and talks only to its own origin.
app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
  }),
);

const tooLarge = (c: Context) => c.json({ error: 'Request body is too large.' }, 413);
app.use('/mcp', bodyLimit({ maxSize: 256 * 1024, onError: tooLarge }));
app.use('/api/*', bodyLimit({ maxSize: 32 * 1024, onError: tooLarge }));

app.all('/mcp', handleMcp);

app.get('/healthz', async (c) => {
  // An uptime check doubles as the heartbeat that keeps the demo's Sentry data recent.
  void topUpTraffic().catch((error) => console.warn('[seed] top-up failed', error));
  return c.json({ ok: true, sessions: liveSessionCount(), connectors: await connectorStatus() });
});

// Every browser gets its own workspace, so judges cannot see each other's catalogs.
app.use('/api/*', async (c, next) => {
  let workspace = getCookie(c, COOKIE);
  // A well-formed id we never issued is a new arrival too, or anyone could mint ids to
  // dodge the per-workspace limits.
  if (!isWorkspaceId(workspace) || !workspaceExists(workspace)) {
    if (!allowNewWorkspace(clientAddress(c))) {
      return c.json({ error: 'Too many new sessions from this network. Try again in an hour.' }, 429);
    }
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

/** The visitor's address as Fly's proxy reports it. Only used to throttle new sessions. */
function clientAddress(c: Context): string {
  return c.req.header('fly-client-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
}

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
    busy: isBusy(user.id),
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

app.post('/api/chat', async (c) => {
  const body = await c.req.json<{ persona?: unknown; message?: unknown }>().catch(() => ({ persona: undefined, message: undefined }));
  if (!isPersona(body.persona)) return c.json({ error: 'persona must be founder or engineer' }, 400);
  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 2000) : '';
  if (!message) return c.json({ error: 'message is required' }, 400);

  const workspace = c.get('workspace');
  const user = userFor(workspace, body.persona);
  if (isBusy(user.id)) return c.json({ error: 'A response is still streaming for this chat.' }, 409);
  if (chatsInFlight() >= env.limits.concurrentChats) {
    return c.json({ error: 'The demo is busy right now. Try again in a moment.' }, 429);
  }
  if (!allowChatMessage(workspace)) return c.json({ error: 'This demo has reached its message limit for today.' }, 429);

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

// The explainer's assets are relative, so it has to be reached with the trailing slash.
app.get('/demo', (c) => c.redirect('/demo/'));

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
