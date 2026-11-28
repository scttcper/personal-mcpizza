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

interface Resolved {
  canonical: Canonical;
  /** What a later step sees a column as: an aggregate's alias maps to what it computes. */
  names: Map<string, string>;
}

/**
 * A step expanded into the tree of everything it depends on. Step ids, step order,
 * unused steps and aggregate aliases all disappear, including where a later step reads
 * an alias, so two plans that do the same work have the same canonical form however
 * the planner happened to spell them.
 */
function resolveStep(plan: Plan, id: string): Resolved {
  const step = plan.steps.find((s) => s.id === id);
  if (!step) throw new Error(`Step "${id}" is not defined`);
  switch (step.op) {
    case 'join': {
      const left = resolveStep(plan, step.left);
      const right = resolveStep(plan, step.right);
      return {
        canonical: {
          op: step.op,
          left: left.canonical,
          right: right.canonical,
          left_key: left.names.get(step.left_key) ?? step.left_key,
          right_key: right.names.get(step.right_key) ?? step.right_key,
        },
        names: new Map([...right.names, ...left.names]),
      };
    }
    case 'group': {
      const from = resolveStep(plan, step.from);
      const real = (column: string | null) => (column === null ? '' : (from.names.get(column) ?? column));
      const by = step.by.map(real);
      const aggregates = step.aggregates.map((a) => ({ alias: a.as, computes: `${a.fn}(${real(a.field)})` }));
      return {
        canonical: { op: step.op, from: from.canonical, by: by.toSorted(), aggregates: aggregates.map((a) => a.computes).toSorted() },
        names: new Map([
          ...step.by.map((column, index): [string, string] => [column, by[index]!]),
          ...aggregates.map((a): [string, string] => [a.alias, a.computes]),
        ]),
      };
    }
    case 'compare': {
      const current = resolveStep(plan, step.current);
      const previous = resolveStep(plan, step.previous);
      return {
        canonical: {
          op: step.op,
          current: current.canonical,
          previous: previous.canonical,
          field: current.names.get(step.field) ?? step.field,
        },
        names: new Map(),
      };
    }
    case 'select': {
      const from = resolveStep(plan, step.from);
      const fields = step.fields.map((column) => from.names.get(column) ?? column);
      return {
        canonical: { op: step.op, from: from.canonical, fields: fields.toSorted() },
        names: new Map(step.fields.map((column, index): [string, string] => [column, fields[index]!])),
      };
    }
    default:
      return { canonical: canonicalSource(step), names: new Map() };
  }
}

const canonicalStep = (plan: Plan, id: string): Canonical => resolveStep(plan, id).canonical;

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
