import * as z from 'zod';
import { env } from '../env.ts';
import { completeWithTool, type ChatMessage, type ToolDefinition } from '../llm.ts';
import { HOURS_MAX, PlanSchema, SOURCE_COLUMNS, validatePlan, type Plan } from '../workflow/schema.ts';

export interface PriorRun {
  question: string;
  plan: Plan;
}

/** The planner could not turn the question into a workflow. Shown to the user as-is. */
export class CannotPlanError extends Error {}

const columns = (op: keyof typeof SOURCE_COLUMNS) => SOURCE_COLUMNS[op].join(', ');

const SYSTEM = `You plan investigations for an engineering team by composing typed operations. You never answer the question yourself: you call submit_plan with a workflow the server will execute against live data.

# Connected data
- Sentry (errors): organization "${env.sentry.org}", project "${env.sentry.project}". Environments: "production" and "staging". Every event carries the customer account in the account_id column.
- Billing: customer accounts with a plan (Free, Pro, Team) and a subscription status (active or canceled). A "paid" or "paying" account is an active subscription on a plan other than Free.
- GitHub: repository "${env.github.repo}". "Me" is the current user.

# Source operations (read live data)
- sentry_events: one row per error event in a time window. Columns: ${columns('sentry_events')}
- sentry_count: a single row with the number of error events in a time window. Columns: ${columns('sentry_count')}
- sentry_issue_frames: one row per issue active in a time window, with the file of the in-app stack frame where it crashed. Columns: ${columns('sentry_issue_frames')}
- billing_accounts: one row per customer account. Columns: ${columns('billing_accounts')}
- github_pr_files: one row per file changed in each pull request. Columns: ${columns('github_pr_files')}

# Transform operations (pure)
- join: inner join of two steps where left_key equals right_key. Output has the columns of both.
- group: group rows by columns, with aggregates count, count_distinct(field) or collect_distinct(field). Output has the by columns plus one column per aggregate, largest first.
- compare: compare one numeric column between a current and a previous step. Columns: current, previous, delta, change_pct
- select: keep only the listed columns.

# Rules
- Every time window is expressed through one integer parameter named "hours" in params (1 to ${HOURS_MAX}). Convert days and weeks to hours: "last 7 days" is {"hours": 168}. If the question gives no window, use 24.
- window.offset 0 is the window ending now. To compare with "the previous" period of the same length, use a second step with offset 1.
- Default to environment "production" unless the question names another environment.
- query is Sentry search text. Use "" for all errors. For a kind of error, use one lowercase keyword from the question, such as "export".
- To count distinct customers per issue, group by issue, title and issue_url with count_distinct on account_id. That counts each issue and account pair once.
- Include link columns (issue_url, pr_url) in the result so the answer can cite evidence.
- Use the fewest steps that answer the question. Do not add a select step after a group or compare.
- When the question is the same investigation as one of the user's previous investigations and only the time window differs, reuse that plan exactly: same steps, same ids, same query text, changing only the values in params.
- If the connected data cannot answer the question, call cannot_answer with a short reason and what you can investigate instead.`;

const TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'submit_plan',
      description: 'Submit the workflow that answers the question.',
      parameters: z.toJSONSchema(PlanSchema, { target: 'draft-7' }),
    },
  },
  {
    type: 'function',
    function: {
      name: 'cannot_answer',
      description: 'Use when the connected data cannot answer the question.',
      parameters: {
        type: 'object',
        properties: { reason: { type: 'string' } },
        required: ['reason'],
        additionalProperties: false,
      },
    },
  },
];

function priorSection(prior: PriorRun[]): string {
  if (prior.length === 0) return 'The user has no previous investigations.';
  return `The user's previous investigations:\n${prior
    .map((run, i) => `${i + 1}. Question: ${JSON.stringify(run.question)}\n   Plan: ${JSON.stringify(run.plan)}`)
    .join('\n')}`;
}

/**
 * Turns a self-contained question into a validated workflow. The model sees the allowed
 * operation schemas and the shapes of this user's earlier investigations, never the data.
 */
export async function planQuestion(question: string, prior: PriorRun[]): Promise<Plan> {
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `${priorSection(prior)}\n\nNew question: ${question}` },
  ];

  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const { name, args, message } = await completeWithTool<unknown>({
      model: env.llm.plannerModel,
      messages,
      tools: TOOLS,
      maxTokens: 2000,
    });

    if (name === 'cannot_answer') {
      throw new CannotPlanError(String((args as { reason?: unknown }).reason ?? 'The connected data cannot answer that.'));
    }

    const parsed = PlanSchema.safeParse(args);
    if (parsed.success) {
      try {
        validatePlan(parsed.data);
        return parsed.data;
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
    } else {
      problem = z.prettifyError(parsed.error);
    }

    // Give the model its own plan back with the reason it was rejected.
    messages.push(
      message,
      ...message.tool_calls!.map(
        (call): ChatMessage => ({
          role: 'tool',
          tool_call_id: call.id,
          content: `That plan is invalid: ${problem}\nCall submit_plan again with a corrected plan.`,
        }),
      ),
    );
  }
  throw new Error(`The planner could not produce a valid workflow: ${problem}`);
}
