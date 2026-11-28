import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { LearnedFrom, Persona, ToolInfo, TranscriptItem } from '../shared/api.ts';
import type { Params, Plan, Row } from '../workflow/schema.ts';
import type { ChatMessage } from '../llm.ts';

const createdAt = () =>
  integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .$defaultFn(() => new Date());

/** One demo identity. Every browser workspace gets its own founder and engineer. */
export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    workspace: text('workspace').notNull(),
    persona: text('persona').$type<Persona>().notNull(),
    /** Bearer token for this identity's `/mcp` endpoint. */
    token: text('token').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('users_token').on(t.token), index('users_workspace').on(t.workspace)],
);

/** A successful investigation: the validated operations and what they depended on. */
export const runs = sqliteTable(
  'runs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Hash of workflow, parameters and day, so a retry of the same request counts once. */
    requestKey: text('request_key').notNull(),
    question: text('question').notNull(),
    signature: text('signature').notNull(),
    plan: text('plan', { mode: 'json' }).$type<Plan>().notNull(),
    params: text('params', { mode: 'json' }).$type<Params>().notNull(),
    /** Minimal projected rows per connector read. No raw event bodies. */
    fixtures: text('fixtures', { mode: 'json' }).$type<Record<string, Row[]>>().notNull(),
    resultHash: text('result_hash').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('runs_user_request').on(t.userId, t.requestKey),
    index('runs_user_signature').on(t.userId, t.signature),
  ],
);

/** A tool one user earned. Private to its owner. */
export const tools = sqliteTable(
  'tools',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    signature: text('signature').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    inputSchema: text('input_schema', { mode: 'json' }).$type<ToolInfo['inputSchema']>().notNull(),
    /** The executable workflow. `definition.params` holds the defaults. */
    definition: text('definition', { mode: 'json' }).$type<Plan>().notNull(),
    /** The two runs behind the tool. Rows written before params were kept hold bare questions. */
    learnedFrom: text('learned_from', { mode: 'json' }).$type<(LearnedFrom | string)[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    // Makes promotion idempotent: one tool per owner per workflow.
    uniqueIndex('tools_owner_signature').on(t.ownerId, t.signature),
    uniqueIndex('tools_owner_name').on(t.ownerId, t.name),
  ],
);

export const conversations = sqliteTable('conversations', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  messages: text('messages', { mode: 'json' }).$type<ChatMessage[]>().notNull(),
  transcript: text('transcript', { mode: 'json' }).$type<TranscriptItem[]>().notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

/** Demo billing data: which accounts pay, and for what plan. */
export const accounts = sqliteTable('accounts', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  plan: text('plan').notNull(),
  status: text('status').$type<'active' | 'canceled'>().notNull(),
});

export const kv = sqliteTable('kv', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});
