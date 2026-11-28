import { and, eq, ne } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import type { Sources } from '../workflow/executor.ts';
import type { Row } from '../workflow/schema.ts';
import { githubPrFiles } from './github.ts';
import { sentryCount, sentryEvents, sentryIssueFrames } from './sentry.ts';

/** Billing reads the demo accounts table. It stands in for a payments provider. */
async function billingAccounts(read: { status: 'active' | 'any'; paidOnly: boolean }): Promise<Row[]> {
  const { accounts } = schema;
  const rows = db
    .select()
    .from(accounts)
    .where(
      and(
        read.status === 'active' ? eq(accounts.status, 'active') : undefined,
        read.paidOnly ? ne(accounts.plan, 'Free') : undefined,
      ),
    )
    .all();
  return rows.map((a) => ({ account_id: a.id, account_name: a.name, plan: a.plan, status: a.status }));
}

/** The live connector reads behind every workflow. */
export const liveSources: Sources = {
  sentryEvents,
  sentryCount,
  sentryIssueFrames,
  billingAccounts,
  githubPrFiles,
};
