import { and, asc, count, desc, eq } from 'drizzle-orm';
import { liveSources } from '../connectors/index.ts';
import { githubVia } from '../connectors/github.ts';
import { sentryVia } from '../connectors/sentry.ts';
import { db, schema } from '../db/index.ts';
import type { ToolInfo } from '../shared/api.ts';
import { execute, type Execution, type StepTrace } from '../workflow/executor.ts';
import { HOURS_MAX, HOURS_MIN, type Params, type Plan, type Row } from '../workflow/schema.ts';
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
  learned_from: string[];
}

/** What every tool call returns: the answer rows plus the evidence behind them. */
export interface WorkflowResult {
  rows: Row[];
  row_count: number;
  parameters: Params;
  steps: StepTrace[];
  connectors: string[];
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
function requestKey(signature: string, params: Params, now = new Date()): string {
  const sorted = Object.entries(params).toSorted(([a], [b]) => a.localeCompare(b));
  return sha256(`${signature}|${JSON.stringify(sorted)}|${now.toISOString().slice(0, 10)}`).slice(0, 32);
}

async function connectorsUsed(plan: Plan): Promise<string[]> {
  const ops = new Set(plan.steps.map((step) => step.op));
  const used: string[] = [];
  if ([...ops].some((op) => op.startsWith('sentry_'))) used.push(await sentryVia());
  if (ops.has('github_pr_files')) used.push(await githubVia());
  if (ops.has('billing_accounts')) used.push('demo billing table (SQLite on the Sprite)');
  return used;
}

async function toResult(plan: Plan, params: Params, execution: Execution): Promise<WorkflowResult> {
  return {
    rows: execution.rows.slice(0, MAX_RESULT_ROWS),
    row_count: execution.rows.length,
    parameters: params,
    steps: execution.trace,
    connectors: await connectorsUsed(plan),
  };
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
async function promote(userId: string, signature: string): Promise<LearnedTool | undefined> {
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

  // Replay the definition against the rows each run actually read. Both must reproduce.
  for (const run of [earlier, latest]) {
    const replayed = await execute(definition, run.params, liveSources, { replay: run.fixtures });
    if (replayed.resultHash !== run.resultHash) {
      console.warn(`[learner] replay mismatch for ${signature.slice(0, 8)}; not publishing`);
      return undefined;
    }
  }

  const naming = await nameTool({ questions: [earlier.question, latest.question], definition });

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
    learnedFrom: [earlier.question, latest.question],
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
export async function investigate(userId: string, question: string): Promise<WorkflowResult> {
  const plan = await planQuestion(question, priorRuns(userId));
  const execution = await execute(plan, plan.params, liveSources);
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
    .values({ id: crypto.randomUUID(), userId, requestKey: requestKey(signature, plan.params), ...record })
    // A retry of the same request replaces its earlier run rather than counting twice.
    .onConflictDoUpdate({ target: [runs.userId, runs.requestKey], set: record })
    .run();

  const result: WorkflowResult = { ...(await toResult(plan, plan.params, execution)), plan };

  const learned = await promote(userId, signature).catch((error) => {
    console.error('[learner] promotion failed', error);
    return undefined;
  });
  if (learned) {
    result.learned_tool = {
      name: learned.name,
      description: learned.description,
      inputs: Object.keys(learned.inputSchema.properties ?? {}),
      learned_from: learned.learnedFrom,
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
export async function runLearnedTool(userId: string, name: string, args: Record<string, unknown>): Promise<WorkflowResult> {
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

  const execution = await execute(tool.definition, params, liveSources);
  return toResult(tool.definition, params, execution);
}
