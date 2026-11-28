import { eq } from 'drizzle-orm';
import { db, schema } from './db/index.ts';
import { PERSONAS, type Persona } from './shared/api.ts';

const { users } = schema;

export type User = typeof users.$inferSelect;

const randomToken = (): string => `mcpz_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().slice(0, 8)}`;

export const isPersona = (value: unknown): value is Persona => PERSONAS.includes(value as Persona);

export const newWorkspaceId = (): string => crypto.randomUUID().replaceAll('-', '');

export const isWorkspaceId = (value: string | undefined): value is string => !!value && /^[a-f0-9]{32}$/.test(value);

/** Each browser workspace owns one founder and one engineer, created on first use. */
export function userFor(workspace: string, persona: Persona): User {
  const id = `${workspace}:${persona}`;
  const existing = db.select().from(users).where(eq(users.id, id)).get();
  if (existing) return existing;
  db.insert(users).values({ id, workspace, persona, token: randomToken() }).onConflictDoNothing().run();
  return db.select().from(users).where(eq(users.id, id)).get()!;
}

export function userByToken(token: string): User | undefined {
  return db.select().from(users).where(eq(users.token, token)).get();
}
