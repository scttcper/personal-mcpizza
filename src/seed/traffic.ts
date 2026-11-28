import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { env } from '../env.ts';
import { sha256 } from '../workflow/signature.ts';

/**
 * Synthetic error traffic for the demo Sentry project. This plays the part of the
 * "demo app" reporting its own errors: it writes events to the project's DSN so the
 * connector reads always have recent data, however long the Sprite was asleep.
 *
 * Counts are a pure function of the hour, and event ids are deterministic, so topping
 * up is idempotent: Sentry drops an event id it has already seen.
 */

const HOUR_MS = 3_600_000;
const BACKFILL_HOURS = 9 * 24;
const TOP_UP_INTERVAL_MS = 10 * 60_000;
const WATERMARK_KEY = 'seed:last_hour';

interface Frame {
  filename: string;
  function: string;
  lineno: number;
  colno?: number;
  in_app: boolean;
  context_line?: string;
}

interface Scenario {
  key: string;
  type: string;
  value: string;
  transaction: string;
  environment: 'production' | 'staging';
  /** Mean events per hour, per account. */
  rate: number;
  accounts: string[];
  frames: Frame[];
}

const runtimeFrames: Frame[] = [
  { filename: 'node:internal/process/task_queues', function: 'processTicksAndRejections', lineno: 105, in_app: false },
  { filename: 'src/server/router.ts', function: 'handleRequest', lineno: 30, colno: 10, in_app: true, context_line: '  return await route.handler(request, context);' },
];

const exportFrames: Frame[] = [
  ...runtimeFrames,
  { filename: 'src/export/csv.ts', function: 'streamCsv', lineno: 23, colno: 13, in_app: true, context_line: "      throw new ExportTimeoutError('CSV export timed out after 30s');" },
];

const SCENARIOS: Scenario[] = [
  {
    // Loud, but only ever hits a free account.
    key: 'widgets',
    type: 'TypeError',
    value: "Cannot read properties of undefined (reading 'map')",
    transaction: 'GET /dashboard',
    environment: 'production',
    rate: 1.3,
    accounts: ['acct_free_tinybakery'],
    frames: [
      ...runtimeFrames,
      { filename: 'src/dashboard/widgets.ts', function: 'renderWidgets', lineno: 14, colno: 18, in_app: true, context_line: '  return layout.widgets.map((widget) => renderWidget(widget, data));' },
    ],
  },
  {
    // Quiet, and hits two paying accounts.
    key: 'export',
    type: 'ExportTimeoutError',
    value: 'CSV export timed out after 30s',
    transaction: 'POST /exports',
    environment: 'production',
    rate: 0.16,
    accounts: ['acct_pro_northwind', 'acct_team_orbital'],
    frames: exportFrames,
  },
  {
    // Hits a canceled subscription and a free account: neither counts as paying.
    key: 'ratelimit',
    type: 'RateLimitError',
    value: 'Upstream API rate limit exceeded (429)',
    transaction: 'GET /api/reports',
    environment: 'production',
    rate: 0.08,
    accounts: ['acct_pro_lapsed', 'acct_free_tinybakery'],
    frames: [
      ...runtimeFrames,
      { filename: 'src/api/client.ts', function: 'request', lineno: 19, colno: 13, in_app: true, context_line: "    throw new RateLimitError('Upstream API rate limit exceeded (429)');" },
    ],
  },
  {
    // The same export failure in staging, which production-only workflows must ignore.
    key: 'export-staging',
    type: 'ExportTimeoutError',
    value: 'CSV export timed out after 30s',
    transaction: 'POST /exports',
    environment: 'staging',
    rate: 0.12,
    accounts: ['acct_team_orbital'],
    frames: exportFrames,
  },
];

/** Deterministic number in [0, 1) for a key. */
const unit = (key: string): number => Number.parseInt(sha256(key).slice(0, 8), 16) / 0x1_0000_0000;

/** Slow swell so that adjacent multi-day windows have visibly different totals. */
const swell = (hour: number): number => 1 + 0.75 * Math.sin((2 * Math.PI * hour) / (5 * 24));

function eventsForHour(scenario: Scenario, hour: number): object[] {
  const events: object[] = [];
  for (const account of scenario.accounts) {
    const mean = scenario.rate * swell(hour);
    const count = Math.floor(mean) + (unit(`${scenario.key}:${account}:${hour}:n`) < mean % 1 ? 1 : 0);
    for (let i = 0; i < count; i++) {
      const seed = `${scenario.key}:${account}:${hour}:${i}`;
      events.push({
        event_id: sha256(seed).slice(0, 32),
        timestamp: (hour * HOUR_MS + Math.floor(unit(`${seed}:t`) * HOUR_MS)) / 1000,
        platform: 'node',
        level: 'error',
        environment: scenario.environment,
        release: 'mcpizza-demo-app@1.4.2',
        server_name: 'web-1',
        transaction: scenario.transaction,
        tags: { account_id: account },
        user: { id: account },
        exception: {
          values: [{ type: scenario.type, value: scenario.value, mechanism: { type: 'generic', handled: false }, stacktrace: { frames: scenario.frames } }],
        },
      });
    }
  }
  return events;
}

interface Dsn {
  envelopeUrl: string;
  publicKey: string;
}

function parseDsn(dsn: string): Dsn | undefined {
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\/+/, '');
    if (!url.username || !projectId) return undefined;
    return { envelopeUrl: `${url.protocol}//${url.host}/api/${projectId}/envelope/`, publicKey: url.username };
  } catch {
    return undefined;
  }
}

async function send(dsn: Dsn, event: { event_id?: string }): Promise<boolean> {
  const envelope = `${JSON.stringify({ event_id: event.event_id, sent_at: new Date().toISOString() })}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}\n`;
  const res = await fetch(dsn.envelopeUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-sentry-envelope',
      'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=mcpizza-demo-app/1.0`,
    },
    body: envelope,
    signal: AbortSignal.timeout(15_000),
  });
  return res.ok;
}

let lastTopUp = 0;
let running: Promise<number> | undefined;

/** Sends events for every completed hour since the last top-up. Returns how many were sent. */
export function topUpTraffic(force = false): Promise<number> {
  const dsn = parseDsn(env.sentry.seedDsn);
  if (!dsn) return Promise.resolve(0);
  if (running) return running;
  if (!force && Date.now() - lastTopUp < TOP_UP_INTERVAL_MS) return Promise.resolve(0);
  lastTopUp = Date.now();

  running = (async () => {
    const lastCompleteHour = Math.floor(Date.now() / HOUR_MS) - 1;
    const stored = db.select().from(schema.kv).where(eq(schema.kv.key, WATERMARK_KEY)).get();
    const from = Math.max(Number(stored?.value ?? 0) + 1, lastCompleteHour - BACKFILL_HOURS + 1);

    let sent = 0;
    for (let hour = from; hour <= lastCompleteHour; hour++) {
      const events = SCENARIOS.flatMap((scenario) => eventsForHour(scenario, hour));
      const results = await Promise.all(events.map((event) => send(dsn, event).catch(() => false)));
      if (results.includes(false)) {
        console.warn(`[seed] Sentry rejected events for hour ${hour}; will retry on the next top-up`);
        break;
      }
      sent += events.length;
      db.insert(schema.kv)
        .values({ key: WATERMARK_KEY, value: String(hour) })
        .onConflictDoUpdate({ target: schema.kv.key, set: { value: String(hour) } })
        .run();
    }
    if (sent) console.log(`[seed] sent ${sent} synthetic events to Sentry`);
    return sent;
  })().finally(() => {
    running = undefined;
  });
  return running;
}
