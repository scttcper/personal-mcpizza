import * as z from 'zod';
import { env } from '../env.ts';
import { completeWithTool } from '../llm.ts';
import type { Plan } from '../workflow/schema.ts';
import { signatureOf } from '../workflow/signature.ts';

export interface ToolNaming {
  name: string;
  description: string;
  paramDescriptions: Record<string, string>;
}

// The description is sometimes cut off in transit. A good name is still worth keeping.
const NamingSchema = z.object({ name: z.string(), description: z.string().optional() });

/** Inputs are described here rather than by the model: one less thing for it to get wrong. */
const describeParam = (param: string): string =>
  param === 'hours'
    ? 'How many hours back to look, e.g. 24 for the last day or 168 for the last week.'
    : `Value for ${param}.`;

const describeParams = (definition: Plan): Record<string, string> =>
  Object.fromEntries(Object.keys(definition.params).map((param) => [param, describeParam(param)]));

const sanitize = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 't_$1')
    .slice(0, 48);

const NOUNS: Partial<Record<Plan['steps'][number]['op'], string>> = {
  sentry_events: 'errors',
  sentry_count: 'error_count',
  sentry_issue_frames: 'crash_files',
  billing_accounts: 'accounts',
  github_pr_files: 'pr_files',
};

/**
 * Used when the naming model fails. Built from what the workflow reads and how it ends,
 * e.g. errors_accounts_by_issue or error_count_trend: plain, but it says what it is.
 */
function fallback(definition: Plan): ToolNaming {
  const reads = [...new Set(definition.steps.flatMap((step) => NOUNS[step.op] ?? []))];
  const last = definition.steps.find((step) => step.id === definition.result);
  const ending =
    last?.op === 'group' ? `by_${last.by[0]}` : last?.op === 'compare' ? 'trend' : last?.op === 'join' ? 'matches' : '';
  const name = sanitize([...reads, ending].filter(Boolean).join('_'));
  return {
    name: name.length >= 3 ? name : `workflow_${signatureOf(definition).slice(0, 4)}`,
    description: `Runs a saved ${definition.steps.map((step) => step.op).join(' → ')} workflow against live data.`,
    paramDescriptions: describeParams(definition),
  };
}

/** Asks the model for a callable name and one-line description for a workflow. */
export async function nameTool(input: { questions: string[]; definition: Plan }): Promise<ToolNaming> {
  try {
    const { args } = await completeWithTool<unknown>({
      model: env.llm.chatModel,
      // Room for the model to think out loud before the call without squeezing the arguments.
      maxTokens: 1000,
      messages: [
        {
          role: 'system',
          content:
            'You name a reusable tool for a workflow a user has run twice. Call name_tool. ' +
            'name: snake_case, 2 to 4 words, a noun phrase for what the tool reports (for example paid_customer_impact, export_error_trend, issues_in_my_prs). ' +
            'No verbs like get or fetch, no mention of hours or time. ' +
            'description: one sentence under 150 characters saying what it returns and which systems it reads.',
        },
        {
          role: 'user',
          content: `Questions the user asked:\n${input.questions.map((q) => `- ${q}`).join('\n')}\n\nWorkflow:\n${JSON.stringify(input.definition)}\n\nParameters: ${Object.keys(input.definition.params).join(', ')}`,
        },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'name_tool',
            description: 'Name the tool.',
            parameters: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                description: { type: 'string' },
              },
              required: ['name', 'description'],
            },
          },
        },
      ],
    });
    const parsed = NamingSchema.parse(args);
    const name = sanitize(parsed.name);
    if (name.length < 3) return fallback(input.definition);
    return {
      name,
      description: parsed.description?.trim().slice(0, 200) || fallback(input.definition).description,
      paramDescriptions: describeParams(input.definition),
    };
  } catch (error) {
    console.warn('[learner] naming model failed, using fallback name', error);
    return fallback(input.definition);
  }
}
