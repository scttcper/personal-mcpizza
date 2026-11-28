import type { Plan, SourceStep, Step } from './schema.ts';

export const sha256 = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex');

const normalizeQuery = (query: string): string => query.trim().toLowerCase().replace(/\s+/g, ' ');

type Canonical = { op: Step['op'] } & Record<string, unknown>;

const canonicalSource = (step: SourceStep): Canonical => {
  switch (step.op) {
    case 'sentry_events':
    case 'sentry_count':
    case 'sentry_issue_frames':
      return {
        op: step.op,
        query: normalizeQuery(step.query),
        environment: step.environment?.trim().toLowerCase() || null,
        window: { param: step.window.param, offset: step.window.offset },
      };
    case 'billing_accounts':
      return { op: step.op, status: step.status, paid_only: step.paid_only };
    case 'github_pr_files':
      return { op: step.op, author: step.author, state: step.state };
  }
};

/**
 * A step expanded into the tree of everything it depends on. Step ids, step order,
 * output column aliases and unused steps all disappear, so two plans that do the same
 * work have the same canonical form however the planner happened to spell them.
 */
function canonicalStep(plan: Plan, id: string): Canonical {
  const step = plan.steps.find((s) => s.id === id);
  if (!step) throw new Error(`Step "${id}" is not defined`);
  switch (step.op) {
    case 'join':
      return {
        op: step.op,
        left: canonicalStep(plan, step.left),
        right: canonicalStep(plan, step.right),
        left_key: step.left_key,
        right_key: step.right_key,
      };
    case 'group':
      return {
        op: step.op,
        from: canonicalStep(plan, step.from),
        by: step.by.toSorted(),
        aggregates: step.aggregates.map((a) => `${a.fn}(${a.field ?? ''})`).toSorted(),
      };
    case 'compare':
      return {
        op: step.op,
        current: canonicalStep(plan, step.current),
        previous: canonicalStep(plan, step.previous),
        field: step.field,
      };
    case 'select':
      return { op: step.op, from: canonicalStep(plan, step.from), fields: step.fields.toSorted() };
    default:
      return canonicalSource(step);
  }
}

/**
 * Identifies a workflow independent of its parameter values: the same investigation
 * over 24 hours and over 168 hours has one signature.
 */
export function signatureOf(plan: Plan): string {
  return sha256(
    JSON.stringify({ params: Object.keys(plan.params).toSorted(), result: canonicalStep(plan, plan.result) }),
  );
}

/** Stable key for one connector read, shared by every plan with the same signature. */
export function sourceKey(step: SourceStep): string {
  return sha256(JSON.stringify(canonicalSource(step))).slice(0, 16);
}
