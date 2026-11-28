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
const HOURS_KEY = 'seed:hours';
/** Hours sent side by side. */
const HOURS_PER_BATCH = 8;
/** The newest hours that must be in before a read is worth making. */
const RECENT_HOURS = 48;
/** The longest a tool call waits for those hours. */
const MAX_WAIT_MS = 8000;
/** Sentry takes a moment to make a new event searchable. */
const INDEXING_GRACE_MS = 3500;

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

const kv = schema.kv;
const readKv = (key: string): string | undefined => db.select().from(kv).where(eq(kv.key, key)).get()?.value;
const writeKv = (key: string, value: string): void =>
  void db.insert(kv).values({ key, value }).onConflictDoUpdate({ target: kv.key, set: { value } }).run();

/** Hours already sent, within the backfill window. */
function sentHours(oldest: number, newest: number): Set<number> {
  const stored = readKv(HOURS_KEY);
  if (stored) return new Set((JSON.parse(stored) as number[]).filter((hour) => hour >= oldest && hour <= newest));
  // Before hours were tracked one by one there was a single high-water mark.
  const watermark = Number(readKv(WATERMARK_KEY) ?? 0);
  const hours = new Set<number>();
  for (let hour = oldest; hour <= Math.min(watermark, newest); hour++) hours.add(hour);
  return hours;
}

interface TopUp {
  /** Resolves with the number of events sent once every missing hour has been tried. */
  done: Promise<number>;
  /** Resolves once the newest hours, the ones a "last 24 hours" question reads, are in. */
  recent: Promise<void>;
}

let lastTopUp = 0;
let lastSentAt = 0;
let running: TopUp | undefined;

/**
 * Sends events for every completed hour that has not been sent yet, newest first. After
 * the Sprite has slept for a day, the hours a visitor is about to ask about arrive in
 * the first second instead of after the whole backlog.
 */
function startTopUp(dsn: Dsn): TopUp {
  const newest = Math.floor(Date.now() / HOUR_MS) - 1;
  const oldest = newest - BACKFILL_HOURS + 1;
  const sent = sentHours(oldest, newest);
  const missing: number[] = [];
  for (let hour = newest; hour >= oldest; hour--) if (!sent.has(hour)) missing.push(hour);

  let markRecent!: () => void;
  const recent = new Promise<void>((resolve) => (markRecent = resolve));

  const done = (async () => {
    let total = 0;
    for (let index = 0; index < missing.length; index += HOURS_PER_BATCH) {
      const batch = missing.slice(index, index + HOURS_PER_BATCH);
      const results = await Promise.all(
        batch.map(async (hour) => {
          const events = SCENARIOS.flatMap((scenario) => eventsForHour(scenario, hour));
          const accepted = await Promise.all(events.map((event) => send(dsn, event).catch(() => false)));
          return { hour, count: events.length, ok: !accepted.includes(false) };
        }),
      );
      for (const result of results) {
        if (!result.ok) continue;
        sent.add(result.hour);
        total += result.count;
      }
      if (results.some((result) => result.count > 0)) lastSentAt = Date.now();
      writeKv(HOURS_KEY, JSON.stringify([...sent]));
      if (index + HOURS_PER_BATCH >= RECENT_HOURS) markRecent();
      if (results.some((result) => !result.ok)) {
        console.warn('[seed] Sentry rejected some events; the next top-up retries those hours');
        break;
      }
    }
    if (total) console.log(`[seed] sent ${total} synthetic events to Sentry`);
    return total;
  })().finally(() => {
    markRecent();
    running = undefined;
  });

  return { done, recent };
}

/** Sends events for every completed hour not yet sent. Returns how many were sent. */
export function topUpTraffic(force = false): Promise<number> {
  const dsn = parseDsn(env.sentry.seedDsn);
  if (!dsn) return Promise.resolve(0);
  if (running) return running.done;
  if (!force && Date.now() - lastTopUp < TOP_UP_INTERVAL_MS) return Promise.resolve(0);
  lastTopUp = Date.now();
  running = startTopUp(dsn);
  return running.done;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Call before reading Sentry. If a top-up is under way it waits, briefly, for the
 * newest hours to be sent and for Sentry to index them, so the first question after a
 * long sleep does not read an empty window. Returns true if it had to wait.
 */
export async function recentTrafficReady(): Promise<boolean> {
  void topUpTraffic().catch(() => {});
  let waited = false;
  if (running) {
    waited = true;
    await Promise.race([running.recent, sleep(MAX_WAIT_MS)]);
  }
  const settle = INDEXING_GRACE_MS - (Date.now() - lastSentAt);
  if (settle > 0) {
    waited = true;
    await sleep(settle);
  }
  return waited;
}
