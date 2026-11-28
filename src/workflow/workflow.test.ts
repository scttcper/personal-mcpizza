import { describe, expect, test } from 'bun:test';
import { execute, type Sources } from './executor.ts';
import { PlanSchema, validatePlan, type Plan, type Row } from './schema.ts';
import { signatureOf } from './signature.ts';

const paidImpact = (hours: number): Plan => ({
  params: { hours },
  steps: [
    { id: 'events', op: 'sentry_events', query: '', environment: 'production', window: { param: 'hours', offset: 0 } },
    { id: 'paid', op: 'billing_accounts', status: 'active', paid_only: true },
    { id: 'joined', op: 'join', left: 'events', right: 'paid', left_key: 'account_id', right_key: 'account_id' },
    {
      id: 'impact',
      op: 'group',
      from: 'joined',
      by: ['issue', 'title', 'issue_url'],
      aggregates: [
        { fn: 'count_distinct', field: 'account_id', as: 'paying_accounts' },
        { fn: 'collect_distinct', field: 'plan', as: 'plans' },
      ],
    },
  ],
  result: 'impact',
});

const trend = (hours: number): Plan => ({
  params: { hours },
  steps: [
    { id: 'current', op: 'sentry_count', query: 'export', environment: 'production', window: { param: 'hours', offset: 0 } },
    { id: 'previous', op: 'sentry_count', query: 'export', environment: 'production', window: { param: 'hours', offset: 1 } },
    { id: 'trend', op: 'compare', current: 'current', previous: 'previous', field: 'count' },
  ],
  result: 'trend',
});

const event = (issue: string, account: string): Row => ({
  issue_id: issue,
  issue: `DEMO-${issue}`,
  title: `Issue ${issue}`,
  issue_url: `https://example.sentry.io/issues/${issue}/`,
  account_id: account,
  event_id: crypto.randomUUID(),
  timestamp: '2026-11-28T00:00:00Z',
});

const NOW = new Date('2026-11-28T12:00:00Z');

function fakeSources(overrides: Partial<Sources> = {}): Sources {
  const unused = () => Promise.reject(new Error('not expected'));
  return {
    sentryEvents: async () => [
      event('1', 'acct_free'),
      event('1', 'acct_free'),
      event('2', 'acct_pro'),
      event('2', 'acct_pro'),
      event('2', 'acct_team'),
      event('3', 'acct_lapsed'),
    ],
    sentryCount: unused,
    sentryIssueFrames: unused,
    billingAccounts: async () => [
      { account_id: 'acct_pro', account_name: 'Pro Co', plan: 'Pro', status: 'active' },
      { account_id: 'acct_team', account_name: 'Team Co', plan: 'Team', status: 'active' },
    ],
    githubPrFiles: unused,
    ...overrides,
  };
}

describe('signature', () => {
  test('ignores parameter values, step ids, step order and aliases', () => {
    const renamed: Plan = {
      params: { hours: 168 },
      steps: [
        { id: 'accounts', op: 'billing_accounts', status: 'active', paid_only: true },
        { id: 'errs', op: 'sentry_events', query: '  ', environment: 'Production', window: { param: 'hours', offset: 0 } },
        { id: 'j', op: 'join', left: 'errs', right: 'accounts', left_key: 'account_id', right_key: 'account_id' },
        {
          id: 'out',
          op: 'group',
          from: 'j',
          by: ['title', 'issue', 'issue_url'],
          aggregates: [
            { fn: 'collect_distinct', field: 'plan', as: 'plan_names' },
            { fn: 'count_distinct', field: 'account_id', as: 'customers' },
          ],
        },
      ],
      result: 'out',
    };
    expect(signatureOf(renamed)).toBe(signatureOf(paidImpact(24)));
  });

  test('follows a renamed aggregate into the steps that read it', () => {
    const counted = (alias: string): Plan => ({
      params: { hours: 24 },
      steps: [
        { id: 'events', op: 'sentry_events', query: '', environment: 'production', window: { param: 'hours', offset: 0 } },
        { id: 'by_issue', op: 'group', from: 'events', by: ['issue'], aggregates: [{ fn: 'count', field: null, as: alias }] },
        { id: 'out', op: 'select', from: 'by_issue', fields: ['issue', alias] },
      ],
      result: 'out',
    });
    expect(signatureOf(counted('hits'))).toBe(signatureOf(counted('events')));
  });

  test('separates different workflows', () => {
    expect(signatureOf(trend(48))).not.toBe(signatureOf(paidImpact(48)));
    const staging = paidImpact(24);
    (staging.steps[0] as { environment: string }).environment = 'staging';
    expect(signatureOf(staging)).not.toBe(signatureOf(paidImpact(24)));
  });
});

describe('validatePlan', () => {
  test('accepts the reference plans', () => {
    for (const plan of [paidImpact(24), trend(48)]) {
      expect(() => validatePlan(PlanSchema.parse(plan))).not.toThrow();
    }
  });

  test('rejects unknown columns and missing params', () => {
    const badColumn = paidImpact(24);
    (badColumn.steps[2] as { left_key: string }).left_key = 'customer';
    expect(() => validatePlan(badColumn)).toThrow(/column "customer"/);

    const badParam = trend(24);
    (badParam.steps[0] as { window: { param: string } }).window.param = 'days';
    expect(() => validatePlan(badParam)).toThrow(/not in params/);
  });
});

describe('execute', () => {
  test('counts each paying account once per issue', async () => {
    const { rows } = await execute(paidImpact(24), { hours: 24 }, fakeSources(), { now: NOW });
    expect(rows).toEqual([
      {
        issue: 'DEMO-2',
        title: 'Issue 2',
        issue_url: 'https://example.sentry.io/issues/2/',
        paying_accounts: 2,
        plans: ['Pro', 'Team'],
      },
    ]);
  });

  test('queries two adjacent windows of equal length', async () => {
    const ranges: string[] = [];
    const sources = fakeSources({
      sentryCount: async ({ range }) => {
        ranges.push(`${range.start.toISOString()}..${range.end.toISOString()}`);
        return [{ count: range.end.getTime() === NOW.getTime() ? 9 : 4 }];
      },
    });
    const { rows } = await execute(trend(48), { hours: 48 }, sources, { now: NOW });
    expect(rows).toEqual([{ current: 9, previous: 4, delta: 5, change_pct: 125 }]);
    expect(ranges.toSorted()).toEqual([
      '2026-11-24T12:00:00.000Z..2026-11-26T12:00:00.000Z',
      '2026-11-26T12:00:00.000Z..2026-11-28T12:00:00.000Z',
    ]);
  });

  test('grouping by the same columns in another order gives the same result hash', async () => {
    const grouped = (by: string[]): Plan => ({
      params: { hours: 24 },
      steps: [
        { id: 'events', op: 'sentry_events', query: '', environment: 'production', window: { param: 'hours', offset: 0 } },
        { id: 'pairs', op: 'group', from: 'events', by, aggregates: [{ fn: 'count', field: null, as: 'n' }] },
      ],
      result: 'pairs',
    });
    const a = await execute(grouped(['issue', 'account_id']), { hours: 24 }, fakeSources(), { now: NOW });
    const b = await execute(grouped(['account_id', 'issue']), { hours: 24 }, fakeSources(), { now: NOW });
    expect(signatureOf(grouped(['issue', 'account_id']))).toBe(signatureOf(grouped(['account_id', 'issue'])));
    expect(b.resultHash).toBe(a.resultHash);
  });

  test('refuses a join that multiplies into a runaway table', async () => {
    const many = Array.from({ length: 200 }, (_, i) => event(String(i), 'acct_same'));
    const selfJoin: Plan = {
      params: { hours: 24 },
      steps: [
        { id: 'a', op: 'sentry_events', query: '', environment: 'production', window: { param: 'hours', offset: 0 } },
        { id: 'b', op: 'sentry_events', query: 'x', environment: 'production', window: { param: 'hours', offset: 0 } },
        { id: 'j', op: 'join', left: 'a', right: 'b', left_key: 'account_id', right_key: 'account_id' },
      ],
      result: 'j',
    };
    await expect(execute(selfJoin, { hours: 24 }, fakeSources({ sentryEvents: async () => many }), { now: NOW })).rejects.toThrow(
      /Narrow the question/,
    );
  });

  test('reads an environment in lower case, matching the signature', async () => {
    const seen: (string | null)[] = [];
    const sources = fakeSources({
      sentryCount: async ({ environment }) => {
        seen.push(environment);
        return [{ count: 1 }];
      },
    });
    const plan = trend(24);
    (plan.steps[0] as { environment: string }).environment = 'Production';
    await execute(plan, { hours: 24 }, sources, { now: NOW });
    expect(new Set(seen)).toEqual(new Set(['production']));
  });

  test('replaying recorded rows reproduces the run without connectors', async () => {
    const live = await execute(paidImpact(24), { hours: 24 }, fakeSources(), { now: NOW });
    const dead = fakeSources({
      sentryEvents: () => Promise.reject(new Error('live read during replay')),
      billingAccounts: () => Promise.reject(new Error('live read during replay')),
    });
    const replayed = await execute(paidImpact(168), { hours: 168 }, dead, { replay: live.fixtures });
    expect(replayed.resultHash).toBe(live.resultHash);
  });
});
