import { expect, test } from 'bun:test';
import type { DemoGuide, ToolInfo } from '../src/shared/api.ts';
import { guideState } from './guide.ts';
import type { Entry } from './session.ts';

const guide: DemoGuide = { first: 'paid 24h?', repeat: 'paid 7d?', reuse: 'paid 48h?', more: ['export trend?'] };
const investigate: ToolInfo = { name: 'investigate', description: '', inputSchema: { type: 'object' }, learned: false };
const learned: ToolInfo = { name: 'paid_impact', description: '', inputSchema: { type: 'object' }, learned: true };

const asked = (text: string, tool = 'investigate'): Entry[] => [
  { kind: 'user', id: `u-${text}`, text },
  { kind: 'tool', id: `t-${text}`, name: tool, args: {}, status: 'ok' },
];

const at = (tools: ToolInfo[], entries: Entry[], runs = 0) => guideState({ persona: 'founder', guide, runs, tools, entries });

test('walks from the first question to the repeat', () => {
  expect(at([investigate], [])).toEqual({ step: 0, action: { kind: 'prompt', text: 'paid 24h?' } });
  expect(at([investigate], asked('paid 24h?'))).toEqual({ step: 1, action: { kind: 'prompt', text: 'paid 7d?' } });
});

test('does not keep suggesting the question that was just asked', () => {
  // Began with a different example, then followed the guide: the 7 day question was the
  // first run of that workflow, so the second run has to be the 24 hour one.
  const entries = [...asked('export trend?'), ...asked('paid 7d?')];
  expect(at([investigate], entries)).toEqual({ step: 1, action: { kind: 'prompt', text: 'paid 24h?' } });
});

test('after a tool is learned: new chat, then reuse, then the other identity', () => {
  const tools = [investigate, learned];
  expect(at(tools, asked('paid 7d?')).action).toEqual({ kind: 'new-chat' });
  expect(at(tools, [], 2).action).toEqual({ kind: 'prompt', text: 'paid 48h?' });
  expect(at(tools, asked('paid 48h?', 'paid_impact'))).toEqual({ step: 3, action: { kind: 'switch', to: 'engineer' } });
});
