/**
 * A stand-in for the real backend, for working on the browser terminal alone.
 *
 *   bun run build:web && bun scripts/mock-api.ts   →  http://localhost:8787
 *
 * It serves `dist/web` and implements the three `/api` endpoints from
 * `src/shared/api.ts` with canned data. Each persona learns a tool on every
 * second message, so "Your tools" grows 1 → 2 → 3. Messages containing
 * "boom", "429" or "hang up" exercise the error paths.
 *
 * Env: MOCK_PORT (8787), MOCK_STEP_MS (400), MOCK_STATE_DELAY_MS (0).
 */
import type {
  ChatEvent,
  ChatRequest,
  DemoGuide,
  Persona,
  StateResponse,
  ToolInfo,
  TranscriptItem,
} from '../src/shared/api.ts';

// Not `PORT`: Bun loads the project's `.env`, and that variable belongs to the real server.
const PORT = Number(process.env.MOCK_PORT ?? 8787);
const STEP_MS = Number(process.env.MOCK_STEP_MS ?? 400);
/** Set to a few thousand to look at the "connecting…" and persona-switch states. */
const STATE_DELAY_MS = Number(process.env.MOCK_STATE_DELAY_MS ?? 0);
const WEB_ROOT = new URL('../dist/web/', import.meta.url);

const SENTRY = 'https://acme-demo.sentry.io/issues';
const GITHUB = 'https://github.com/acme/demo-app';

const INVESTIGATE: ToolInfo = {
  name: 'investigate',
  description:
    'Answer a question about your product by reading Sentry, billing and GitHub. Repeated investigations become their own tools.',
  inputSchema: {
    type: 'object',
    properties: { question: { type: 'string', description: 'A self-contained question.' } },
    required: ['question'],
  },
  learned: false,
};

function learnedTool(name: string, description: string, op: 'billing_accounts' | 'github_pr_files' | 'sentry_count'): ToolInfo {
  const window = { param: 'hours', offset: 0 };
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: { hours: { type: 'integer', description: 'Look-back window.', default: 24 } },
      required: ['hours'],
    },
    learned: true,
    learnedFrom: [
      { question: 'The first time it was asked, over a day.', params: { hours: 24 } },
      { question: 'The second time, over a week.', params: { hours: 168 } },
    ],
    definition: {
      params: { hours: 168 },
      steps:
        op === 'sentry_count'
          ? [{ id: 'now', op, query: 'export', environment: 'production', window }]
          : [
              { id: 'events', op: 'sentry_events', query: '', environment: 'production', window },
              op === 'billing_accounts'
                ? { id: 'other', op, status: 'active', paid_only: true }
                : { id: 'other', op, author: 'me', state: 'open' },
            ],
      result: op === 'sentry_count' ? 'now' : 'events',
    },
  };
}

interface Workspace {
  tools: ToolInfo[];
  transcript: TranscriptItem[];
  guide: DemoGuide;
  /** Tools this persona has not learned yet, in the order they will appear. */
  learnable: ToolInfo[];
  turns: number;
}

const freshWorkspaces = (): Record<Persona, Workspace> => ({
  founder: {
    tools: [INVESTIGATE],
    transcript: [],
    turns: 0,
    guide: {
      first: 'Which bugs affected paid accounts in the last 24 hours?',
      repeat: 'Which bugs affected paid accounts in the last 7 days?',
      reuse: 'Anything hitting paid accounts in the last 48 hours?',
      workflowOp: 'billing_accounts',
      more: ['How many export errors did we have in the last 48 hours compared with the previous 48?'],
    },
    learnable: [
      learnedTool(
        'paid_customer_impact',
        'Sentry issues that hit accounts with an active paid subscription in the last N hours, with the distinct paying-account count and plan names.',
        'billing_accounts',
      ),
      learnedTool(
        'export_error_trend',
        'Export-error counts for the last N hours compared with the N hours before.',
        'sentry_count',
      ),
    ],
  },
  engineer: {
    tools: [INVESTIGATE],
    transcript: [],
    turns: 0,
    guide: {
      first: 'Do any Sentry issues from the last 24 hours crash in files changed by my open PRs?',
      repeat: 'Do any Sentry issues from the last 7 days crash in files changed by my open PRs?',
      reuse: 'Any Sentry issues in the last 48 hours from files my open PRs touch?',
      workflowOp: 'github_pr_files',
      more: ['Which bugs affected paid accounts in the last 24 hours?'],
    },
    learnable: [
      learnedTool(
        'issues_in_my_prs',
        'Sentry issues from the last N hours whose in-app stack frame is a file changed in one of your open pull requests.',
        'github_pr_files',
      ),
    ],
  },
});

let workspaces = freshWorkspaces();

const evidence: Record<Persona, Record<string, unknown>> = {
  founder: {
    window_hours: 24,
    issues: [
      {
        title: 'ExportTimeoutError: CSV export exceeded 30s',
        issue_url: `${SENTRY}/5012/`,
        events: 14,
        paying_accounts: 2,
        plans: ['Team', 'Business'],
        customers: [
          'https://acme-demo.sentry.io/issues/5012/events/latest/',
          'https://acme-demo.sentry.io/issues/5012/tags/account_id/',
        ],
      },
      {
        title: 'TypeError: Cannot read properties of undefined (reading "avatar")',
        issue_url: `${SENTRY}/4977/`,
        events: 311,
        paying_accounts: 0,
        plans: [],
      },
    ],
    notes: `Counted once per account. See ${SENTRY}/5012/events/ for the raw events.`,
  },
  engineer: {
    window_hours: 24,
    matches: [
      {
        issue: 'TypeError: Cannot read properties of undefined (reading "avatar")',
        issue_url: `${SENTRY}/4977/`,
        path: 'src/components/ProfileMenu.tsx',
        pull_request: `${GITHUB}/pull/42`,
        file_url: `${GITHUB}/pull/42/files#diff-profile-menu`,
      },
    ],
  },
};

const answers: Record<Persona, string> = {
  founder: [
    '## Paid impact',
    `**One issue hit paying customers.** [ExportTimeoutError](${SENTRY}/5012/) affected **2 paid accounts** (Team, Business) across 14 events.`,
    '',
    `The noisier \`TypeError\` (311 events) only touched a free account: ${SENTRY}/4977/.`,
    '',
    'Counts are deduplicated per account, in `production` only.',
    '',
    `- [ExportTimeoutError](${SENTRY}/5012/): 2 paid accounts`,
    `- \`TypeError\`: free accounts only`,
  ].join('\n'),
  engineer: [
    `**One issue lands in your open work.** The \`TypeError\` in [issue 4977](${SENTRY}/4977/) throws from \`src/components/ProfileMenu.tsx\`,`,
    `which you changed in ${GITHUB}/pull/42.`,
    '',
    '```',
    'src/components/ProfileMenu.tsx:88  user.profile.avatar',
    '```',
  ].join('\n'),
};

function stateOf(persona: Persona, request: Request): StateResponse {
  const workspace = workspaces[persona];
  return {
    persona,
    tools: workspace.tools,
    transcript: workspace.transcript,
    guide: workspace.guide,
    runs: workspace.turns,
    busy: false,
    mcp: { url: `${new URL(request.url).origin}/mcp`, token: `mock-${persona}-token` },
  };
}

function isPersona(value: unknown): value is Persona {
  return value === 'founder' || value === 'engineer';
}

function fail(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

async function readPersona(request: Request): Promise<{ persona: Persona; message: string } | Response> {
  let body: Partial<ChatRequest>;
  try {
    body = (await request.json()) as Partial<ChatRequest>;
  } catch {
    return fail(400, 'Expected a JSON body.');
  }
  if (!isPersona(body.persona)) return fail(400, 'Unknown persona.');
  return { persona: body.persona, message: typeof body.message === 'string' ? body.message : '' };
}

function chat(persona: Persona, message: string): Response {
  const workspace = workspaces[persona];
  const turn = ++workspace.turns;
  const encoder = new TextEncoder();
  let itemIds = 0;
  const nextId = (kind: string) => `${persona}-${turn}-${kind}-${++itemIds}`;

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (text: string) => controller.enqueue(encoder.encode(text));
      const frame = (event: ChatEvent) => `data: ${JSON.stringify(event)}\n\n`;
      const record = (item: TranscriptItem) => {
        const index = workspace.transcript.findIndex((saved) => saved.id === item.id);
        if (index === -1) workspace.transcript.push(item);
        else workspace.transcript[index] = item;
      };
      const emit = (event: ChatEvent) => {
        if (event.type === 'item') record(event.item);
        write(frame(event));
      };

      emit({ type: 'item', item: { kind: 'user', id: nextId('user'), text: message } });
      await Bun.sleep(STEP_MS);

      if (/hang up/i.test(message)) {
        controller.close();
        return;
      }
      if (/boom/i.test(message)) {
        emit({ type: 'error', message: 'The planner could not build a workflow for that request.' });
        emit({ type: 'done' });
        controller.close();
        return;
      }

      // Even turns publish the next tool; once one exists, odd turns call it directly.
      const teaches = turn % 2 === 0 ? workspace.learnable.shift() : undefined;
      const direct = teaches ? undefined : turn > 1 ? workspace.tools.findLast((tool) => tool.learned) : undefined;
      const name = direct?.name ?? 'investigate';
      const args = direct ? { hours: 48 } : { question: message };
      const toolId = nextId('tool');

      emit({ type: 'item', item: { kind: 'tool', id: toolId, name, args, status: 'running' } });
      await Bun.sleep(STEP_MS * 2);

      const result: Record<string, unknown> = {
        ...evidence[persona],
        steps: [
          { id: 'events', op: 'sentry_events', rows: 14, ms: 210, via: 'Sprites connector: sentry' },
          { id: 'joined', op: 'join', rows: 2, ms: 1 },
        ],
      };
      if (!direct) result.planning = { model: 'mock/planner', ms: 2900, via: 'Sprites connector: openrouter' };
      if (teaches) {
        result.learned_tool = {
          name: teaches.name,
          description: teaches.description,
          inputs: Object.keys(teaches.inputSchema.properties ?? {}),
          learned_from: teaches.learnedFrom,
        };
      }
      emit({
        type: 'item',
        item: { kind: 'tool', id: toolId, name, args, status: 'ok', result, ms: 380 + turn * 37 },
      });

      if (teaches) {
        await Bun.sleep(STEP_MS / 2);
        workspace.tools = [...workspace.tools, teaches];
        emit({ type: 'tools', tools: workspace.tools, added: [teaches.name] });
      }
      await Bun.sleep(STEP_MS);

      // The answer arrives twice under one id with growing text, and the second
      // event is split across two chunks to exercise the client's stream parser.
      const assistantId = nextId('assistant');
      const text = teaches
        ? `${answers[persona]}\n\nThat is the second time you have asked this, so I saved it as \`${teaches.name}\`.`
        : answers[persona];
      const half = text.slice(0, Math.floor(text.length / 2));
      emit({ type: 'item', item: { kind: 'assistant', id: assistantId, text: half } });
      await Bun.sleep(STEP_MS);

      const final: TranscriptItem = { kind: 'assistant', id: assistantId, text };
      record(final);
      const split = frame({ type: 'item', item: final });
      write(split.slice(0, 40));
      await Bun.sleep(50);
      write(split.slice(40));

      emit({ type: 'done' });
      controller.close();
    },
  });

  return new Response(body, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
  });
}

async function serveStatic(pathname: string): Promise<Response> {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const target = new URL(relative, WEB_ROOT);
  if (!target.href.startsWith(WEB_ROOT.href)) return new Response('Not found', { status: 404 });
  const file = Bun.file(target);
  if (!(await file.exists())) return new Response('Not found', { status: 404 });
  return new Response(file);
}

const server = Bun.serve({
  port: PORT,
  routes: {
    '/api/state': {
      GET: async (request) => {
        const persona = new URL(request.url).searchParams.get('persona');
        await Bun.sleep(STATE_DELAY_MS);
        return isPersona(persona) ? Response.json(stateOf(persona, request)) : fail(400, 'Unknown persona.');
      },
    },
    '/api/new-chat': {
      POST: async (request) => {
        const parsed = await readPersona(request);
        if (parsed instanceof Response) return parsed;
        workspaces[parsed.persona].transcript = [];
        return Response.json(stateOf(parsed.persona, request));
      },
    },
    '/api/reset': {
      POST: () => {
        workspaces = freshWorkspaces();
        return Response.json({ ok: true });
      },
    },
    '/api/chat': {
      POST: async (request) => {
        const parsed = await readPersona(request);
        if (parsed instanceof Response) return parsed;
        if (!parsed.message.trim()) return fail(400, 'Message is empty.');
        if (parsed.message.includes('429')) return fail(429, 'Too many messages. Try again in a minute.');
        return chat(parsed.persona, parsed.message);
      },
    },
  },
  fetch: (request) => serveStatic(new URL(request.url).pathname),
});

console.log(`Mock Personal MCPizza API on ${server.url}`);
