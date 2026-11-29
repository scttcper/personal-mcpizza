import { and, asc, count, desc, eq } from 'drizzle-orm';
import { liveSources } from '../connectors/index.ts';
import { githubVia } from '../connectors/github.ts';
import { sentryVia } from '../connectors/sentry.ts';
import { db, schema } from '../db/index.ts';
import { env } from '../env.ts';
import { llmVia } from '../llm.ts';
import { recentTrafficReady } from '../seed/traffic.ts';
import type { LearnedFrom, ToolInfo } from '../shared/api.ts';
import { execute, type Execution, type StepTrace } from '../workflow/executor.ts';
import { HOURS_MAX, HOURS_MIN, type Params, type Plan, type Row, type SourceStep } from '../workflow/schema.ts';
import { sha256, signatureOf } from '../workflow/signature.ts';
import { nameTool } from './naming.ts';
import { planQuestion, type PriorRun } from './planner.ts';

const { runs, tools } = schema;

export type LearnedTool = typeof tools.$inferSelect;

const MAX_RESULT_ROWS = 40;
const PRIOR_RUNS = 6;

export interface LearnedToolNotice {
  name: string;
  description: string;
  inputs: string[];
  /** The two runs behind it: the question asked and the parameter values it ran with. */
  learned_from: LearnedFrom[];
}

/** One executed step, with where a read went. */
export type StepReport = StepTrace & { via?: string };

/** Tells the caller what a long call is doing. Sent to MCP clients as progress. */
export type Report = (message: string) => void;

const READS: Record<SourceStep['op'], string> = {
  sentry_events: 'Sentry events',
  sentry_count: 'Sentry event counts',
  sentry_issue_frames: 'Sentry stack frames',
  billing_accounts: 'billing accounts',
  github_pr_files: 'GitHub pull requests',
};

const BILLING_VIA = 'billing table on the Sprite';

/**
 * Narrates the reads that are still in flight. Reads often run side by side, and the
 * local billing lookup returns at once, so it is only named when nothing slower is running.
 */
function narrateReads(report: Report) {
  const inFlight = new Map<string, string>();
  let last = '';
  const say = () => {
    const names = [...new Set(inFlight.values())];
    const remote = names.filter((name) => name !== READS.billing_accounts);
    const shown = remote.length > 0 ? remote : names;
    const message = shown.length > 0 ? `Reading ${shown.join(' and ')}` : '';
    if (message && message !== last) report((last = message));
  };
  return {
    onRead: (step: SourceStep) => {
      inFlight.set(step.id, READS[step.op]);
      say();
    },
    onReadDone: (step: SourceStep) => {
      inFlight.delete(step.id);
      say();
    },
  };
}

/** What every tool call returns: the answer rows plus the evidence behind them. */
export interface WorkflowResult {
  rows: Row[];
  row_count: number;
  parameters: Params;
  steps: StepReport[];
  connectors: string[];
  /** Present on `investigate` results: the model that wrote the plan and how long it took. */
  planning?: { model: string; ms: number; via: string };
  /** Present on `investigate` results: the workflow the planner wrote. */
  plan?: Plan;
  /** Present when this call taught the server a new tool. */
  learned_tool?: LearnedToolNotice;
  tip?: string;
}

type CatalogListener = (ownerId: string) => void;
const catalogListeners = new Set<CatalogListener>();

/** Subscribe to catalog changes. The MCP layer uses this to notify live sessions. */
export function onCatalogChanged(listener: CatalogListener): () => void {
  catalogListeners.add(listener);
  return () => catalogListeners.delete(listener);
}

/** Investigations on record for a user. */
export function countRuns(userId: string): number {
  return db.select({ n: count() }).from(runs).where(eq(runs.userId, userId)).get()?.n ?? 0;
}

/** Deletes everything a user has learned. Their identity and bearer token stay valid. */
export function forgetUser(userId: string): void {
  db.delete(tools).where(eq(tools.ownerId, userId)).run();
  db.delete(runs).where(eq(runs.userId, userId)).run();
  for (const listener of catalogListeners) listener(userId);
}

export function listLearnedTools(ownerId: string): LearnedTool[] {
  return db.select().from(tools).where(eq(tools.ownerId, ownerId)).orderBy(asc(tools.createdAt)).all();
}

/**
 * Identifies a request: the same workflow with the same parameters on the same day.
 * Asking again straight away is a retry and replaces the earlier run. Asking for a
 * different window, or the same thing tomorrow, is a new run.
 */
function requestKey(signature: string, params: Params, question: string, now = new Date()): string {
  const sorted = Object.entries(params).toSorted(([a], [b]) => a.localeCompare(b));
  // A workflow with no parameters has nothing else to tell two requests apart, so the
  // wording does: asking the same thing in new words is a second run.
  const wording = sorted.length === 0 ? question.trim().toLowerCase().replace(/\s+/g, ' ') : '';
  return sha256(`${signature}|${JSON.stringify(sorted)}|${now.toISOString().slice(0, 10)}|${wording}`).slice(0, 32);
}

/** Where a step's read went: a Sprites connector, the billing table, or nowhere for a transform. */
async function viaFor(op: StepTrace['op']): Promise<string | undefined> {
  if (op.startsWith('sentry_')) return sentryVia();
  if (op === 'github_pr_files') return githubVia();
  if (op === 'billing_accounts') return BILLING_VIA;
  return undefined;
}

async function toResult(params: Params, execution: Execution): Promise<WorkflowResult> {
  const steps = await Promise.all(
    execution.trace.map(async (step): Promise<StepReport> => {
      const via = await viaFor(step.op);
      return via ? { ...step, via } : step;
    }),
  );
  return {
    rows: execution.rows.slice(0, MAX_RESULT_ROWS),
    row_count: execution.rows.length,
    parameters: params,
    steps,
    connectors: [...new Set(steps.flatMap((step) => (step.via ? [step.via] : [])))],
  };
}

/** A stored `learnedFrom` entry, whichever shape it was written in. */
export const toLearnedFrom = (entry: LearnedFrom | string): LearnedFrom =>
  typeof entry === 'string' ? { question: entry, params: {} } : entry;

/**
 * The demo's Sentry project is topped up when someone arrives. A plan that reads Sentry
 * waits for the newest hours to land first, so it does not answer from an empty window.
 */
async function freshTraffic(plan: Plan, report: Report): Promise<void> {
  if (!plan.steps.some((step) => step.op.startsWith('sentry_'))) return;
  const timer = setTimeout(() => report('Catching up on recent errors'), 400);
  try {
    await recentTrafficReady();
  } finally {
    clearTimeout(timer);
  }
}

/** Most recent run of each distinct workflow, so the planner can recognize a repeat. */
function priorRuns(userId: string): PriorRun[] {
  const recent = db.select().from(runs).where(eq(runs.userId, userId)).orderBy(desc(runs.createdAt)).limit(40).all();
  const seen = new Set<string>();
  const distinct: PriorRun[] = [];
  for (const run of recent) {
    if (seen.has(run.signature)) continue;
    seen.add(run.signature);
    distinct.push({ question: run.question, plan: run.plan });
    if (distinct.length === PRIOR_RUNS) break;
  }
  return distinct;
}

/**
 * Publishes a tool once the same user has two successful runs of one workflow.
 * Parameters whose values differed between the runs become required inputs; the
 * choices both runs shared stay fixed inside the definition.
 */
async function promote(userId: string, signature: string, report: Report): Promise<LearnedTool | undefined> {
  const owned = and(eq(tools.ownerId, userId), eq(tools.signature, signature));
  if (db.select({ id: tools.id }).from(tools).where(owned).get()) return undefined;

  // The unique (user, request) index means these are two different requests.
  const [latest, earlier] = db
    .select()
    .from(runs)
    .where(and(eq(runs.userId, userId), eq(runs.signature, signature)))
    .orderBy(desc(runs.createdAt))
    .limit(2)
    .all();
  if (!latest || !earlier) return undefined;

  const definition = latest.plan;
  report('Second run of this workflow. Replaying both runs');

  // Replay the definition against the rows each run actually read. Both must reproduce.
  for (const run of [earlier, latest]) {
    const replayed = await execute(definition, run.params, liveSources, { replay: run.fixtures });
    if (replayed.resultHash !== run.resultHash) {
      console.warn(`[learner] replay mismatch for ${signature.slice(0, 8)}; not publishing`);
      return undefined;
    }
  }

  report('Naming and publishing a new tool');
  const naming = await nameTool({ questions: [earlier.question, latest.question], definition });

  // Naming takes a second or two. If the user started over meanwhile, the runs are gone
  // and so is the reason to publish.
  const stillThere = db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.userId, userId), eq(runs.signature, signature)))
    .all();
  if (![earlier.id, latest.id].every((id) => stillThere.some((run) => run.id === id))) return undefined;

  const properties: NonNullable<ToolInfo['inputSchema']['properties']> = {};
  const required: string[] = [];
  for (const param of Object.keys(definition.params).toSorted()) {
    const varied = earlier.params[param] !== latest.params[param];
    properties[param] = {
      type: 'integer',
      minimum: HOURS_MIN,
      maximum: HOURS_MAX,
      description: naming.paramDescriptions[param] ?? `Value for ${param}`,
      ...(varied ? {} : { default: latest.params[param] }),
    } as (typeof properties)[string];
    if (varied) required.push(param);
  }

  const taken = new Set(listLearnedTools(userId).map((tool) => tool.name)).add('investigate');
  let name = naming.name;
  for (let suffix = 2; taken.has(name); suffix++) name = `${naming.name}_${suffix}`;

  return publishTool({
    ownerId: userId,
    signature,
    name,
    description: naming.description,
    inputSchema: { type: 'object', properties, required },
    definition,
    learnedFrom: [earlier, latest].map((run) => ({ question: run.question, params: run.params })),
  });
}

/**
 * Commits a tool and notifies its owner's live sessions. The unique key on owner and
 * signature makes this idempotent: a second attempt returns undefined and notifies no one.
 */
export function publishTool(tool: Omit<typeof tools.$inferInsert, 'id'>): LearnedTool | undefined {
  const inserted = db
    .insert(tools)
    .values({ id: crypto.randomUUID(), ...tool })
    .onConflictDoNothing()
    .returning()
    .get();
  if (!inserted) return undefined;
  for (const listener of catalogListeners) listener(inserted.ownerId);
  return inserted;
}

/**
 * The built-in tool: plan the question, run it, remember what worked, and publish a
 * dedicated tool when this is the second time the user has run the workflow.
 */
export async function investigate(userId: string, question: string, report: Report = () => {}): Promise<WorkflowResult> {
  report('Planning the reads');
  const planStarted = performance.now();
  const plan = await planQuestion(question, priorRuns(userId));
  const planning = { model: env.llm.plannerModel, ms: Math.round(performance.now() - planStarted), via: await llmVia() };

  await freshTraffic(plan, report);
  const execution = await execute(plan, plan.params, liveSources, narrateReads(report));
  const signature = signatureOf(plan);

  const record = {
    question,
    signature,
    plan,
    params: plan.params,
    fixtures: execution.fixtures,
    resultHash: execution.resultHash,
    createdAt: new Date(),
  };
  db.insert(runs)
    .values({ id: crypto.randomUUID(), userId, requestKey: requestKey(signature, plan.params, question), ...record })
    // A retry of the same request replaces its earlier run rather than counting twice.
    .onConflictDoUpdate({ target: [runs.userId, runs.requestKey], set: record })
    .run();

  const result: WorkflowResult = { ...(await toResult(plan.params, execution)), planning, plan };

  const learned = await promote(userId, signature, report).catch((error) => {
    console.error('[learner] promotion failed', error);
    return undefined;
  });
  if (learned) {
    result.learned_tool = {
      name: learned.name,
      description: learned.description,
      inputs: Object.keys(learned.inputSchema.properties ?? {}),
      learned_from: learned.learnedFrom.map(toLearnedFrom),
    };
  } else {
    const existing = db
      .select({ name: tools.name })
      .from(tools)
      .where(and(eq(tools.ownerId, userId), eq(tools.signature, signature)))
      .get();
    if (existing) result.tip = `The tool ${existing.name} already runs this workflow. Call it directly next time.`;
  }
  return result;
}

export class UnknownToolError extends Error {}
export class InvalidArgumentsError extends Error {}

/** Runs a learned tool for its owner. No planning model is involved. */
export async function runLearnedTool(
  userId: string,
  name: string,
  args: Record<string, unknown>,
  report: Report = () => {},
): Promise<WorkflowResult> {
  const tool = db
    .select()
    .from(tools)
    .where(and(eq(tools.ownerId, userId), eq(tools.name, name)))
    .get();
  // A tool another user owns is indistinguishable from one that does not exist.
  if (!tool) throw new UnknownToolError(`Unknown tool: ${name}`);

  const params: Params = { ...tool.definition.params };
  const required = new Set(tool.inputSchema.required ?? []);
  for (const param of Object.keys(tool.inputSchema.properties ?? {})) {
    const value = args[param];
    if (value === undefined || value === null) {
      if (required.has(param)) throw new InvalidArgumentsError(`Missing required argument "${param}"`);
      continue;
    }
    const number = typeof value === 'string' ? Number(value) : value;
    if (typeof number !== 'number' || !Number.isInteger(number) || number < HOURS_MIN || number > HOURS_MAX) {
      throw new InvalidArgumentsError(`"${param}" must be an integer from ${HOURS_MIN} to ${HOURS_MAX}`);
    }
    params[param] = number;
  }

  await freshTraffic(tool.definition, report);
  const execution = await execute(tool.definition, params, liveSources, narrateReads(report));
  return toResult(params, execution);
}
