import type { DemoGuide, Persona, ToolInfo } from '../src/shared/api.ts';
import type { Entry } from './session.ts';

/**
 * The walkthrough. Which step you are on is worked out from what has really happened:
 * the runs on record, the tools in the live catalog and the calls in this chat.
 */

export const OTHER: Record<Persona, Persona> = { founder: 'engineer', engineer: 'founder' };

export interface Step {
  title: string;
  detail: string;
}

export function stepsFor(persona: Persona): Step[] {
  return [
    {
      title: 'Ask a question',
      detail: 'The one built-in tool plans the reads across the connected systems and runs them.',
    },
    {
      title: 'Ask it again for a different time window',
      detail: 'Running the same workflow a second time publishes it as a tool of your own.',
    },
    {
      title: 'Start a new chat and use the tool',
      detail: 'Your tools outlive the chat. The model calls the new one directly, with no planning step.',
    },
    {
      title: 'See that your tools are private',
      detail: `The ${OTHER[persona]} signs in separately, with a catalog of their own. They cannot see or call yours.`,
    },
  ];
}

export type GuideAction =
  | { kind: 'prompt'; text: string }
  | { kind: 'new-chat' }
  | { kind: 'switch'; to: Persona };

export interface GuideState {
  /** Index into `stepsFor`. */
  step: number;
  action: GuideAction;
}

export function guideState(input: {
  persona: Persona;
  guide: DemoGuide;
  runs: number;
  tools: ToolInfo[];
  entries: Entry[];
}): GuideState {
  const learned = new Set(input.tools.filter((tool) => tool.learned).map((tool) => tool.name));
  const calls = input.entries.filter((entry) => entry.kind === 'tool' && entry.status === 'ok');
  const investigated = input.runs > 0 || calls.some((call) => call.kind === 'tool' && call.name === 'investigate');
  const usedLearned = calls.some((call) => call.kind === 'tool' && learned.has(call.name));

  if (learned.size === 0) {
    if (!investigated) return { step: 0, action: { kind: 'prompt', text: input.guide.first } };
    // "Again" has to be the same workflow over a different window. If the last thing asked
    // was already the repeat prompt (say they began with another example), asking it once
    // more would only count as a retry, so offer the first prompt as the second run.
    const lastAsked = input.entries.findLast((entry) => entry.kind === 'user');
    const text = lastAsked?.kind === 'user' && lastAsked.text === input.guide.repeat ? input.guide.first : input.guide.repeat;
    return { step: 1, action: { kind: 'prompt', text } };
  }
  if (!usedLearned) {
    // The point of this step is that the tool survives a new chat, so clear the old one first.
    return {
      step: 2,
      action: input.entries.length > 0 ? { kind: 'new-chat' } : { kind: 'prompt', text: input.guide.reuse },
    };
  }
  return { step: 3, action: { kind: 'switch', to: OTHER[input.persona] } };
}

/** Every prompt on offer for an identity, in walkthrough order. */
export const allPrompts = (guide: DemoGuide): string[] => [
  ...new Set([guide.first, guide.repeat, guide.reuse, ...guide.more]),
];
