import * as z from 'zod';

/**
 * The executable workflow definition. The planner model writes one of these for a
 * question, the executor runs it, and a learned tool is one of these stored with the
 * parameters lifted out as tool inputs.
 */

export type Cell = string | number | null | string[];
export type Row = Record<string, Cell>;

const stepId = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/)
  .describe('Short snake_case id other steps use to reference this step');

export const WindowSchema = z.object({
  param: z.string().describe('Name of the integer parameter (in `params`) holding the window length in hours'),
  offset: z
    .number()
    .int()
    .min(0)
    .max(3)
    .describe('0 = the window ending now. 1 = the equally long window immediately before it, and so on.'),
});
export type Window = z.infer<typeof WindowSchema>;

const sentryQuery = z
  .string()
  .describe('Sentry search text narrowing the events, e.g. "export" or "error.type:TypeError". Empty string for all errors.');
const environment = z.string().nullable().describe('Sentry environment such as "production", or null for all');

export const SentryEventsStep = z.object({
  id: stepId,
  op: z.literal('sentry_events'),
  query: sentryQuery,
  environment,
  window: WindowSchema,
});

export const SentryCountStep = z.object({
  id: stepId,
  op: z.literal('sentry_count'),
  query: sentryQuery,
  environment,
  window: WindowSchema,
});

export const SentryIssueFramesStep = z.object({
  id: stepId,
  op: z.literal('sentry_issue_frames'),
  query: sentryQuery,
  environment,
  window: WindowSchema,
});

export const BillingAccountsStep = z.object({
  id: stepId,
  op: z.literal('billing_accounts'),
  status: z.enum(['active', 'any']).describe('"active" keeps only accounts with an active subscription'),
  paid_only: z.boolean().describe('true drops accounts on the Free plan'),
});

export const GithubPrFilesStep = z.object({
  id: stepId,
  op: z.literal('github_pr_files'),
  author: z.enum(['me', 'any']).describe('"me" = pull requests opened by the current user'),
  state: z.enum(['open', 'closed', 'all']),
});

export const JoinStep = z.object({
  id: stepId,
  op: z.literal('join'),
  left: stepId,
  right: stepId,
  left_key: z.string(),
  right_key: z.string(),
});

export const GroupStep = z.object({
  id: stepId,
  op: z.literal('group'),
  from: stepId,
  by: z.array(z.string()).min(1).max(5),
  aggregates: z
    .array(
      z.object({
        fn: z.enum(['count', 'count_distinct', 'collect_distinct']),
        field: z.string().nullable().describe('Column to aggregate; null for plain count'),
        as: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
      }),
    )
    .min(1)
    .max(4),
});

export const CompareStep = z.object({
  id: stepId,
  op: z.literal('compare'),
  current: stepId,
  previous: stepId,
  field: z.string().describe('Numeric column to compare, taken from the first row of each side'),
});

export const SelectStep = z.object({
  id: stepId,
  op: z.literal('select'),
  from: stepId,
  fields: z.array(z.string()).min(1).max(10),
});

export const StepSchema = z.discriminatedUnion('op', [
  SentryEventsStep,
  SentryCountStep,
  SentryIssueFramesStep,
  BillingAccountsStep,
  GithubPrFilesStep,
  JoinStep,
  GroupStep,
  CompareStep,
  SelectStep,
]);
export type Step = z.infer<typeof StepSchema>;
export type SourceStep = Extract<
  Step,
  { op: 'sentry_events' | 'sentry_count' | 'sentry_issue_frames' | 'billing_accounts' | 'github_pr_files' }
>;

export const HOURS_MIN = 1;
export const HOURS_MAX = 720;

export const PlanSchema = z.object({
  params: z
    .record(z.string().regex(/^[a-z][a-z0-9_]{0,23}$/), z.number().int().min(HOURS_MIN).max(HOURS_MAX))
    .describe('Named integer parameters, e.g. {"hours": 24}. Every window refers to one of these.'),
  steps: z.array(StepSchema).min(1).max(8),
  result: stepId.describe('Id of the step whose rows answer the question'),
});
export type Plan = z.infer<typeof PlanSchema>;
export type Params = Plan['params'];

const SOURCE_OPS = new Set<Step['op']>([
  'sentry_events',
  'sentry_count',
  'sentry_issue_frames',
  'billing_accounts',
  'github_pr_files',
]);

export const isSource = (step: Step): step is SourceStep => SOURCE_OPS.has(step.op);

/** Columns each source produces. Documented to the planner and used to validate plans. */
export const SOURCE_COLUMNS = {
  sentry_events: ['issue_id', 'issue', 'title', 'issue_url', 'account_id', 'event_id', 'timestamp'],
  sentry_count: ['count'],
  sentry_issue_frames: ['issue_id', 'issue', 'title', 'issue_url', 'events', 'filename', 'function', 'line'],
  billing_accounts: ['account_id', 'account_name', 'plan', 'status'],
  github_pr_files: ['pr_number', 'pr_title', 'pr_url', 'pr_author', 'filename'],
} as const satisfies Record<SourceStep['op'], readonly string[]>;

/** Step ids a step reads from. */
export function inputsOf(step: Step): string[] {
  switch (step.op) {
    case 'join':
      return [step.left, step.right];
    case 'compare':
      return [step.current, step.previous];
    case 'group':
    case 'select':
      return [step.from];
    default:
      return [];
  }
}

/**
 * Checks the things Zod cannot: references resolve, there are no cycles, windows name
 * real params, and every column a step uses exists on its input. Returns the columns of
 * each step, or throws with a message the planner can act on.
 */
export function validatePlan(plan: Plan): Map<string, string[]> {
  const byId = new Map<string, Step>();
  for (const step of plan.steps) {
    if (byId.has(step.id)) throw new Error(`Duplicate step id "${step.id}"`);
    byId.set(step.id, step);
  }
  if (!byId.has(plan.result)) throw new Error(`result "${plan.result}" is not a step id`);

  const columns = new Map<string, string[]>();
  const visiting = new Set<string>();

  const need = (cols: string[], col: string, where: string) => {
    if (!cols.includes(col)) throw new Error(`${where}: column "${col}" does not exist. Available: ${cols.join(', ')}`);
  };

  const resolve = (id: string): string[] => {
    const known = columns.get(id);
    if (known) return known;
    const step = byId.get(id);
    if (!step) throw new Error(`Step "${id}" is referenced but not defined`);
    if (visiting.has(id)) throw new Error(`Steps form a cycle at "${id}"`);
    visiting.add(id);

    let cols: string[];
    switch (step.op) {
      case 'sentry_events':
      case 'sentry_count':
      case 'sentry_issue_frames':
        if (!(step.window.param in plan.params)) {
          throw new Error(`Step "${id}": window.param "${step.window.param}" is not in params`);
        }
        cols = [...SOURCE_COLUMNS[step.op]];
        break;
      case 'billing_accounts':
      case 'github_pr_files':
        cols = [...SOURCE_COLUMNS[step.op]];
        break;
      case 'join': {
        const left = resolve(step.left);
        const right = resolve(step.right);
        need(left, step.left_key, `Step "${id}" left_key`);
        need(right, step.right_key, `Step "${id}" right_key`);
        cols = [...new Set([...left, ...right])];
        break;
      }
      case 'group': {
        const from = resolve(step.from);
        for (const col of step.by) need(from, col, `Step "${id}" by`);
        for (const agg of step.aggregates) {
          if (agg.fn !== 'count') {
            if (!agg.field) throw new Error(`Step "${id}": ${agg.fn} needs a field`);
            need(from, agg.field, `Step "${id}" aggregate`);
          }
        }
        cols = [...step.by, ...step.aggregates.map((a) => a.as)];
        break;
      }
      case 'compare': {
        need(resolve(step.current), step.field, `Step "${id}" current`);
        need(resolve(step.previous), step.field, `Step "${id}" previous`);
        cols = ['current', 'previous', 'delta', 'change_pct'];
        break;
      }
      case 'select': {
        const from = resolve(step.from);
        for (const col of step.fields) need(from, col, `Step "${id}" fields`);
        cols = [...step.fields];
        break;
      }
    }

    visiting.delete(id);
    columns.set(id, cols);
    return cols;
  };

  resolve(plan.result);
  return columns;
}
