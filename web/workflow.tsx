import type { ReactNode } from 'react';
import type { Plan, Step, Window } from '../src/workflow/schema.ts';

/** Plain-language rendering of a workflow definition, for the "how it learned this" view. */

function Param({ name }: { name: string }) {
  return <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground">{name}</code>;
}

function windowText(window: Window): ReactNode {
  if (window.offset === 0) {
    return (
      <>
        the last <Param name={window.param} /> hours
      </>
    );
  }
  return (
    <>
      the <Param name={window.param} /> hours before {window.offset === 1 ? 'that' : `the last ${window.offset}`}
    </>
  );
}

const sentryScope = (step: { query: string; environment: string | null }): string =>
  `${step.environment ?? 'every environment'}, ${step.query.trim() ? `matching "${step.query.trim()}"` : 'all errors'}`;

export interface StepText {
  title: string;
  detail: ReactNode;
}

export function describeStep(step: Step): StepText {
  switch (step.op) {
    case 'sentry_events':
      return { title: 'Read Sentry events', detail: <>{sentryScope(step)}, over {windowText(step.window)}</> };
    case 'sentry_count':
      return { title: 'Count Sentry events', detail: <>{sentryScope(step)}, over {windowText(step.window)}</> };
    case 'sentry_issue_frames':
      return {
        title: 'Find the file each Sentry issue crashes in',
        detail: <>{sentryScope(step)}, over {windowText(step.window)}</>,
      };
    case 'billing_accounts':
      return {
        title: 'Read billing accounts',
        detail: `${step.status === 'active' ? 'active subscriptions' : 'any status'}${step.paid_only ? ', paid plans only' : ''}`,
      };
    case 'github_pr_files':
      return {
        title: 'Read files changed in pull requests',
        detail: `${step.state} pull requests ${step.author === 'me' ? 'you opened' : 'by anyone'}`,
      };
    case 'join':
      return {
        title: 'Join the two',
        detail:
          step.left_key === step.right_key ? `where ${step.left_key} matches` : `where ${step.left_key} matches ${step.right_key}`,
      };
    case 'group':
      return {
        title: `Group by ${step.by[0]}`,
        detail: step.aggregates
          .map((aggregate) =>
            aggregate.fn === 'count'
              ? 'count the rows'
              : aggregate.fn === 'count_distinct'
                ? `count each ${aggregate.field} once`
                : `list each ${aggregate.field}`,
          )
          .join(', '),
      };
    case 'compare':
      return { title: 'Compare the two windows', detail: `difference and percent change in ${step.field}` };
    case 'select':
      return { title: 'Keep the useful columns', detail: step.fields.join(', ') };
  }
}

export const describePlan = (plan: Plan): StepText[] => plan.steps.map(describeStep);
