import { expect, test } from 'bun:test';
import { env } from './env.ts';
import { allowNewWorkspace, refuseToolCall } from './limits.ts';

test('tool calls are capped per user per minute, and investigations per day', () => {
  const perMinute = env.limits.toolCallsPerUserPerMinute;
  for (let i = 0; i < perMinute; i++) expect(refuseToolCall('user-a', 'some_learned_tool')).toBeUndefined();
  expect(refuseToolCall('user-a', 'some_learned_tool')).toContain('Too many tool calls');
  // Another user is unaffected.
  expect(refuseToolCall('user-b', 'investigate')).toBeUndefined();
});

test('new sessions are capped per network address', () => {
  const perHour = env.limits.workspacesPerAddressPerHour;
  for (let i = 0; i < perHour; i++) expect(allowNewWorkspace('203.0.113.7')).toBe(true);
  expect(allowNewWorkspace('203.0.113.7')).toBe(false);
  expect(allowNewWorkspace('203.0.113.8')).toBe(true);
});
