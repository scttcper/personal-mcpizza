import { isSource, validatePlan, type Cell, type Params, type Plan, type Row, type SourceStep, type Step } from './schema.ts';
import { sha256, sourceKey } from './signature.ts';

export interface TimeRange {
  start: Date;
  end: Date;
}

export interface SentryRead {
  query: string;
  environment: string | null;
  range: TimeRange;
}

/** The connector reads a workflow can make. Implemented live by the adapters. */
export interface Sources {
  sentryEvents(read: SentryRead): Promise<Row[]>;
  sentryCount(read: SentryRead): Promise<Row[]>;
  sentryIssueFrames(read: SentryRead): Promise<Row[]>;
  billingAccounts(read: { status: 'active' | 'any'; paidOnly: boolean }): Promise<Row[]>;
  githubPrFiles(read: { author: 'me' | 'any'; state: 'open' | 'closed' | 'all' }): Promise<Row[]>;
}

export interface StepTrace {
  id: string;
  op: Step['op'];
  rows: number;
  ms: number;
  /** For Sentry reads, the window that was actually queried. */
  window?: { from: string; to: string };
}

export interface Execution {
  rows: Row[];
  columns: string[];
  /** Rows each connector read returned, keyed by `sourceKey`. Only the projected columns. */
  fixtures: Record<string, Row[]>;
  trace: StepTrace[];
  resultHash: string;
}

export interface ExecuteOptions {
  now?: Date;
  /** Replay recorded source rows instead of calling connectors. */
  replay?: Record<string, Row[]>;
  /** Called as each live connector read starts, and again when it settles. */
  onRead?: (step: SourceStep) => void;
  onReadDone?: (step: SourceStep) => void;
}

const HOUR_MS = 3_600_000;
/** A many-to-many join multiplies rows. Past this it is a runaway plan, not an answer. */
const MAX_JOIN_ROWS = 20_000;

function rangeFor(step: Extract<SourceStep, { window: unknown }>, params: Params, now: Date): TimeRange {
  const hours = params[step.window.param];
  if (hours === undefined) throw new Error(`Missing parameter "${step.window.param}"`);
  const end = new Date(now.getTime() - step.window.offset * hours * HOUR_MS);
  return { start: new Date(end.getTime() - hours * HOUR_MS), end };
}

const cellKey = (cell: Cell | undefined): string | null =>
  cell === null || cell === undefined || Array.isArray(cell) ? null : String(cell);

function join(left: Row[], right: Row[], leftKey: string, rightKey: string): Row[] {
  const index = Map.groupBy(
    right.filter((row) => cellKey(row[rightKey]) !== null),
    (row) => cellKey(row[rightKey])!,
  );
  const out: Row[] = [];
  for (const row of left) {
    const key = cellKey(row[leftKey]);
    if (key === null) continue;
    for (const match of index.get(key) ?? []) {
      if (out.length >= MAX_JOIN_ROWS) throw new Error(`That join matches more than ${MAX_JOIN_ROWS} row pairs. Narrow the question.`);
      out.push({ ...match, ...row });
    }
  }
  return out;
}

function group(rows: Row[], step: Extract<Step, { op: 'group' }>): Row[] {
  const groups = Map.groupBy(rows, (row) => JSON.stringify(step.by.map((col) => row[col] ?? null)));
  const out = [...groups.entries()].map(([key, members]) => {
    const row: Row = Object.fromEntries(step.by.map((col) => [col, members[0]![col] ?? null]));
    for (const agg of step.aggregates) {
      if (agg.fn === 'count') {
        row[agg.as] = members.length;
        continue;
      }
      const distinct = [...new Set(members.map((m) => cellKey(m[agg.field!])).filter((v) => v !== null))].toSorted();
      row[agg.as] = agg.fn === 'count_distinct' ? distinct.length : distinct;
    }
    return { key, row };
  });

  const first = step.aggregates[0]!.as;
  const size = (row: Row) => (typeof row[first] === 'number' ? row[first] : 0);
  return out
    .toSorted((a, b) => size(b.row) - size(a.row) || a.key.localeCompare(b.key))
    .map((entry) => entry.row);
}

function compare(current: Row[], previous: Row[], field: string): Row[] {
  const now = Number(current[0]?.[field] ?? 0);
  const before = Number(previous[0]?.[field] ?? 0);
  return [
    {
      current: now,
      previous: before,
      delta: now - before,
      change_pct: before === 0 ? null : Math.round(((now - before) / before) * 1000) / 10,
    },
  ];
}

/**
 * Runs a workflow definition. Connector reads happen once per distinct source, and the
 * joins and projections are pure, so replaying the recorded source rows reproduces a
 * run exactly.
 */
export async function execute(plan: Plan, params: Params, sources: Sources, options: ExecuteOptions = {}): Promise<Execution> {
  const columns = validatePlan({ ...plan, params });
  const now = options.now ?? new Date();
  const steps = new Map(plan.steps.map((step) => [step.id, step]));
  const fixtures: Record<string, Row[]> = {};
  const trace: StepTrace[] = [];
  const sourceReads = new Map<string, Promise<Row[]>>();
  const results = new Map<string, Promise<Row[]>>();

  // Read with the same normalized environment the signature and source key use, so
  // "Production" and "production" are one read of one environment.
  const sentryRead = (step: Extract<SourceStep, { window: unknown }>) => ({
    query: step.query,
    environment: step.environment?.trim().toLowerCase() || null,
    range: rangeFor(step, params, now),
  });

  const readSource = (step: SourceStep): Promise<Row[]> => {
    switch (step.op) {
      case 'sentry_events':
        return sources.sentryEvents(sentryRead(step));
      case 'sentry_count':
        return sources.sentryCount(sentryRead(step));
      case 'sentry_issue_frames':
        return sources.sentryIssueFrames(sentryRead(step));
      case 'billing_accounts':
        return sources.billingAccounts({ status: step.status, paidOnly: step.paid_only });
      case 'github_pr_files':
        return sources.githubPrFiles({ author: step.author, state: step.state });
    }
  };

  const source = (step: SourceStep): Promise<Row[]> => {
    const key = sourceKey(step);
    let read = sourceReads.get(key);
    if (!read) {
      if (options.replay) {
        const recorded = options.replay[key];
        read = recorded ? Promise.resolve(recorded) : Promise.reject(new Error(`No recorded rows for step "${step.id}"`));
      } else {
        options.onRead?.(step);
        read = readSource(step).finally(() => options.onReadDone?.(step));
      }
      read = read.then((rows) => (fixtures[key] = rows));
      sourceReads.set(key, read);
    }
    return read;
  };

  const run = (id: string): Promise<Row[]> => {
    const cached = results.get(id);
    if (cached) return cached;
    const step = steps.get(id)!;
    const started = performance.now();

    const pending = (async (): Promise<Row[]> => {
      if (isSource(step)) return source(step);
      switch (step.op) {
        case 'join': {
          const [left, right] = await Promise.all([run(step.left), run(step.right)]);
          return join(left, right, step.left_key, step.right_key);
        }
        case 'group':
          return group(await run(step.from), step);
        case 'compare': {
          const [current, previous] = await Promise.all([run(step.current), run(step.previous)]);
          return compare(current, previous, step.field);
        }
        case 'select': {
          const rows = await run(step.from);
          return rows.map((row) => Object.fromEntries(step.fields.map((col) => [col, row[col] ?? null])));
        }
      }
    })().then((rows) => {
      const entry: StepTrace = { id, op: step.op, rows: rows.length, ms: Math.round(performance.now() - started) };
      if ('window' in step) {
        const range = rangeFor(step, params, now);
        entry.window = { from: range.start.toISOString(), to: range.end.toISOString() };
      }
      trace.push(entry);
      return rows;
    });

    results.set(id, pending);
    return pending;
  };

  const rows = await run(plan.result);
  // Steps finish in whatever order the reads return; report them in plan order.
  const order = new Map(plan.steps.map((step, index) => [step.id, index]));
  trace.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return {
    rows,
    columns: columns.get(plan.result) ?? [],
    fixtures,
    trace,
    resultHash: valueHash(rows),
  };
}

/**
 * Hash of the row values alone. Column names, column order and row order are
 * presentation, so two plans with the same signature produce the same hash for the
 * same source rows even when they group or sort in a different order.
 */
export function valueHash(rows: Row[]): string {
  const serialized = rows.map((row) => JSON.stringify(Object.values(row).map((cell) => JSON.stringify(cell)).toSorted()));
  return sha256(JSON.stringify(serialized.toSorted()));
}
