import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import { env } from '../env.ts';
import * as schema from './schema.ts';

mkdirSync(dirname(env.databasePath), { recursive: true });

const sqlite = new Database(env.databasePath, { create: true });
sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

export const db = drizzle(sqlite, { schema });

/** Demo accounts the billing source reads. Stands in for a payments provider. */
const DEMO_ACCOUNTS: (typeof schema.accounts.$inferInsert)[] = [
  { id: 'acct_free_tinybakery', name: 'Tiny Bakery', plan: 'Free', status: 'active' },
  { id: 'acct_pro_northwind', name: 'Northwind Labs', plan: 'Pro', status: 'active' },
  { id: 'acct_team_orbital', name: 'Orbital Freight', plan: 'Team', status: 'active' },
  { id: 'acct_pro_lapsed', name: 'Lapsed Studio', plan: 'Pro', status: 'canceled' },
];

/** Applies checked-in migrations and seeds the billing table. Run before serving. */
export function prepareDatabase(): void {
  migrate(db, { migrationsFolder: new URL('../../drizzle', import.meta.url).pathname });
  db.insert(schema.accounts).values(DEMO_ACCOUNTS).onConflictDoNothing().run();
}

export { schema };
