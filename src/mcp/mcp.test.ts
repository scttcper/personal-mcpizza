import { afterAll, beforeAll, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// The compatibility check from the plan: two users stay connected, a tool is published
// for one of them, and only its owner discovers it and can call it.

// The port and database come from src/test-setup.ts, which bunfig preloads.
const PORT = Number(process.env.PORT);
const DB = process.env.DATABASE_PATH!;

let identity: typeof import('../identity.ts');
let learner: typeof import('../learner/learner.ts');

beforeAll(async () => {
  await import('../index.ts');
  identity = await import('../identity.ts');
  learner = await import('../learner/learner.ts');
});

afterAll(() => {
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB}${suffix}`, { force: true });
});

async function connect(token: string) {
  let changes = 0;
  const client = new Client(
    { name: 'compat-test', version: '0.0.0' },
    { listChanged: { tools: { autoRefresh: false, debounceMs: 0, onChanged: () => void changes++ } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const names = async () => (await client.listTools()).tools.map((tool) => tool.name);
  return { client, names, changes: () => changes };
}

test('rejects requests without a valid bearer token', async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer nope' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  expect(res.status).toBe(401);
});

test('a workspace id the server never issued is replaced, not trusted', async () => {
  const state = (cookie?: string) =>
    fetch(`http://127.0.0.1:${PORT}/api/state?persona=founder`, { headers: cookie ? { Cookie: cookie } : {} });

  const forged = await state(`mcpizza_ws=${'ab'.repeat(16)}`);
  expect(forged.status).toBe(200);
  const issued = forged.headers.get('set-cookie')?.match(/mcpizza_ws=([a-f0-9]{32})/)?.[1];
  expect(issued).toBeDefined();
  expect(issued).not.toBe('ab'.repeat(16));

  // The id it issued is honoured from then on: same identity, no new cookie.
  const first = (await forged.json()) as { mcp: { token: string }; busy: boolean };
  const again = await state(`mcpizza_ws=${issued}`);
  expect(again.headers.get('set-cookie')).toBeNull();
  expect(((await again.json()) as typeof first).mcp.token).toBe(first.mcp.token);
  expect(first.busy).toBe(false);
});

test('a published tool reaches only its owner, live', async () => {
  const workspace = identity.newWorkspaceId();
  const founderUser = identity.userFor(workspace, 'founder');
  const engineerUser = identity.userFor(workspace, 'engineer');
  const founder = await connect(founderUser.token);
  const engineer = await connect(engineerUser.token);

  expect(await founder.names()).toEqual(['investigate']);
  expect(await engineer.names()).toEqual(['investigate']);

  const tool = {
    ownerId: founderUser.id,
    signature: 'test-signature',
    name: 'paying_accounts',
    description: 'Lists accounts with an active paid subscription.',
    inputSchema: { type: 'object' as const, properties: {}, required: [] },
    definition: {
      params: {},
      steps: [{ id: 'paid', op: 'billing_accounts' as const, status: 'active' as const, paid_only: true }],
      result: 'paid',
    },
    learnedFrom: ['who pays us?', 'which accounts are paying?'],
  };
  expect(learner.publishTool(tool)).toBeDefined();
  await Bun.sleep(300);

  expect(founder.changes()).toBe(1);
  expect(engineer.changes()).toBe(0);
  expect(await founder.names()).toEqual(['investigate', 'paying_accounts']);
  expect(await engineer.names()).toEqual(['investigate']);

  // Publishing the same workflow again is a no-op.
  expect(learner.publishTool({ ...tool, name: 'paying_accounts_again' })).toBeUndefined();
  await Bun.sleep(100);
  expect(founder.changes()).toBe(1);

  // A client that asks for progress hears what the call is doing.
  const heard: string[] = [];
  const result = await founder.client.callTool({ name: 'paying_accounts', arguments: {} }, undefined, {
    onprogress: (update) => void heard.push(update.message ?? ''),
  });
  expect(result.isError).toBeFalsy();
  expect(heard).toEqual(['Reading billing accounts']);
  const { steps } = result.structuredContent as { steps: { op: string; via?: string }[] };
  expect(steps).toEqual([expect.objectContaining({ op: 'billing_accounts', via: 'billing table on the Sprite' })]);
  const { rows } = result.structuredContent as { rows: { plan: string }[] };
  expect(rows.map((row) => row.plan).toSorted()).toEqual(['Pro', 'Team']);

  // The engineer cannot call the founder's tool by name.
  const denied = await engineer.client.callTool({ name: 'paying_accounts', arguments: {} });
  expect(denied.isError).toBe(true);
  expect(JSON.stringify(denied.content)).toContain('Unknown tool');

  // A session id from one user is refused for another.
  const stolen = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${engineerUser.token}`,
      'Mcp-Session-Id': founder.client.transport!.sessionId!,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }),
  });
  expect(stolen.status).toBe(403);

  // Starting over removes the tool and tells the owner's live session.
  learner.forgetUser(founderUser.id);
  await Bun.sleep(300);
  expect(founder.changes()).toBe(2);
  expect(engineer.changes()).toBe(0);
  expect(await founder.names()).toEqual(['investigate']);
  expect(learner.countRuns(founderUser.id)).toBe(0);

  await Promise.all([founder.client.close(), engineer.client.close()]);
});
