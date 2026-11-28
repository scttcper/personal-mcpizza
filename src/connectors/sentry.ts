import { env } from '../env.ts';
import type { SentryRead } from '../workflow/executor.ts';
import type { Row } from '../workflow/schema.ts';
import { ConnectorError, requestJson, resolveEndpoint, type Endpoint } from './gateway.ts';

/**
 * The Sentry adapter owns every Sentry route and field name. The workflow layer only
 * sees rows with the columns listed in `SOURCE_COLUMNS`.
 */

const MAX_EVENTS = 500;
const PAGE_SIZE = 100;
const MAX_ISSUES = 10;

let resolved: { endpoint: Endpoint; prefix: string } | undefined;

const orgPath = (prefix: string, rest: string): string => `${prefix}/organizations/${env.sentry.org}${rest}`;

/**
 * Resolves the Sentry endpoint and works out whether its base URL already includes
 * `/api/0` by reading the organization once.
 */
async function sentry(): Promise<{ endpoint: Endpoint; prefix: string }> {
  if (resolved) return resolved;
  const endpoint = await resolveEndpoint({
    providers: ['sentry'],
    hint: 'sentry',
    local: { provider: 'sentry', baseUrl: env.sentry.baseUrl, token: env.sentry.token },
  });
  let lastError: unknown;
  for (const prefix of ['/api/0', '']) {
    try {
      await requestJson(endpoint, orgPath(prefix, '/'), { timeoutMs: 10_000 });
      resolved = { endpoint, prefix };
      return resolved;
    } catch (error) {
      lastError = error;
      if (error instanceof ConnectorError && error.status !== 404) break;
    }
  }
  throw lastError;
}

export async function sentryVia(): Promise<string> {
  return (await sentry()).endpoint.via;
}

interface EventsResponse {
  data: Record<string, string | number | null>[];
}

function eventsQuery(read: SentryRead, fields: string[], extra: Record<string, string> = {}): URLSearchParams {
  const query = new URLSearchParams({
    dataset: 'errors',
    start: read.range.start.toISOString(),
    end: read.range.end.toISOString(),
    query: read.query.trim(),
    ...extra,
  });
  if (env.sentry.projectId) query.set('project', env.sentry.projectId);
  if (read.environment) query.set('environment', read.environment);
  for (const field of fields) query.append('field', field);
  return query;
}

const nextCursor = (link: string | null): string | undefined =>
  link?.match(/rel="next";\s*results="true";\s*cursor="([^"]+)"/)?.[1];

const issueUrl = (issueId: string | number | null | undefined): string | null =>
  issueId ? `${env.sentry.webUrl}/issues/${issueId}/` : null;

/** One row per matching error event in the window. */
export async function sentryEvents(read: SentryRead): Promise<Row[]> {
  const { endpoint, prefix } = await sentry();
  const fields = ['id', 'issue', 'issue.id', 'title', 'timestamp', 'tags[account_id]'];
  const rows: Row[] = [];
  let cursor: string | undefined;

  do {
    const query = eventsQuery(read, fields, { sort: '-timestamp', per_page: String(PAGE_SIZE) });
    if (cursor) query.set('cursor', cursor);
    const { body, headers } = await requestJson<EventsResponse>(endpoint, orgPath(prefix, '/events/'), { query });
    for (const event of body.data) {
      rows.push({
        issue_id: String(event['issue.id'] ?? ''),
        issue: String(event.issue ?? ''),
        title: String(event.title ?? ''),
        issue_url: issueUrl(event['issue.id']),
        account_id: (event['tags[account_id]'] as string | null) || null,
        event_id: String(event.id ?? ''),
        timestamp: String(event.timestamp ?? ''),
      });
    }
    cursor = body.data.length === PAGE_SIZE ? nextCursor(headers.get('link')) : undefined;
  } while (cursor && rows.length < MAX_EVENTS);

  return rows;
}

/** A single row with the number of matching error events in the window. */
export async function sentryCount(read: SentryRead): Promise<Row[]> {
  const { endpoint, prefix } = await sentry();
  const { body } = await requestJson<EventsResponse>(endpoint, orgPath(prefix, '/events/'), {
    query: eventsQuery(read, ['count()']),
  });
  return [{ count: Number(body.data[0]?.['count()'] ?? 0) }];
}

interface SentryFrame {
  filename?: string | null;
  absPath?: string | null;
  function?: string | null;
  lineNo?: number | null;
  inApp?: boolean;
}

interface LatestEvent {
  entries?: { type: string; data?: { values?: { stacktrace?: { frames?: SentryFrame[] } | null }[] } }[];
}

/** Sentry lists frames oldest call first, so the crash site is the last in-app frame. */
function crashFrame(event: LatestEvent): SentryFrame | undefined {
  const exceptions = event.entries?.find((entry) => entry.type === 'exception')?.data?.values ?? [];
  for (const exception of exceptions.toReversed()) {
    const frame = exception.stacktrace?.frames?.findLast((f) => f.inApp && f.filename);
    if (frame) return frame;
  }
  return undefined;
}

/**
 * One row per issue seen in the window, with the repository-relative file of the
 * in-app frame from a representative (latest) event.
 */
export async function sentryIssueFrames(read: SentryRead): Promise<Row[]> {
  const { endpoint, prefix } = await sentry();
  const { body } = await requestJson<EventsResponse>(endpoint, orgPath(prefix, '/events/'), {
    query: eventsQuery(read, ['issue', 'issue.id', 'title', 'count()'], { sort: '-count()', per_page: String(MAX_ISSUES) }),
  });

  const rows = await Promise.all(
    body.data.map(async (issue): Promise<Row | undefined> => {
      const issueId = String(issue['issue.id'] ?? '');
      if (!issueId) return undefined;
      const query = new URLSearchParams();
      if (read.environment) query.set('environment', read.environment);
      const latest = await requestJson<LatestEvent>(endpoint, orgPath(prefix, `/issues/${issueId}/events/latest/`), { query });
      const frame = crashFrame(latest.body);
      if (!frame?.filename) return undefined;
      return {
        issue_id: issueId,
        issue: String(issue.issue ?? ''),
        title: String(issue.title ?? ''),
        issue_url: issueUrl(issueId),
        events: Number(issue['count()'] ?? 0),
        filename: frame.filename.replace(/^\.?\//, ''),
        function: frame.function ?? null,
        line: frame.lineNo ?? null,
      };
    }),
  );
  return rows.filter((row) => row !== undefined);
}
