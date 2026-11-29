import { env } from '../env.ts';
import type { SentryRead } from '../workflow/executor.ts';
import type { Row } from '../workflow/schema.ts';
import { ConnectorError, requestJson, resolveEndpoint, type Endpoint } from './gateway.ts';

/**
 * The Sentry adapter owns every Sentry route and field name. The workflow layer only
 * sees rows with the columns listed in `SOURCE_COLUMNS`.
 */

/** Covers the longest window (30 days) at the demo's traffic. Past this the read is cut off. */
const MAX_EVENTS = 1500;
const PAGE_SIZE = 100;
const MAX_ISSUES = 10;

const PREFIX = '/api/0';

let endpoint: Endpoint | undefined;

const orgPath = (prefix: string, rest: string): string => `${prefix}/organizations/${env.sentry.org}${rest}`;

/**
 * Every read is pinned to one organization and one project. Sentry rejects a search
 * that names a project outside the `project` parameter, so nothing a planner or a
 * visitor writes into a query can reach other projects. Without a project id there
 * is no pin, so refuse to run.
 */
async function sentry(): Promise<{ endpoint: Endpoint; prefix: string }> {
  if (!env.sentry.projectId) {
    throw new ConnectorError('sentry', 'SENTRY_PROJECT_ID is not set, so Sentry reads are disabled.');
  }
  endpoint ??= await resolveEndpoint({
    providers: ['sentry'],
    hint: 'sentry',
    local: { provider: 'sentry', baseUrl: env.sentry.baseUrl, token: env.sentry.token },
  });
  return { endpoint, prefix: PREFIX };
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
  query.set('project', env.sentry.projectId);
  if (read.environment) query.set('environment', read.environment);
  for (const field of fields) query.append('field', field);
  return query;
}

const nextCursor = (link: string | null): string | undefined =>
  link?.match(/rel="next";\s*results="true";\s*cursor="([^"]+)"/)?.[1];

const issueUrl = (issueId: string | number | null | undefined): string | null =>
  issueId ? `${env.sentry.webUrl}/issues/${issueId}/` : null;

const SHARE_RECHECK_MS = 10 * 60_000;
const links = new Map<string, { url: string | null; shared: boolean; at: number }>();

/**
 * The link to cite for an issue. When the issue has been shared publicly this is its
 * share page, which opens without a Sentry login; otherwise the normal issue page.
 */
async function linkFor(endpoint: Endpoint, prefix: string, issueId: string): Promise<string | null> {
  if (!issueId) return null;
  const known = links.get(issueId);
  if (known && (known.shared || Date.now() - known.at < SHARE_RECHECK_MS)) return known.url;

  let url = issueUrl(issueId);
  let shared = false;
  try {
    const { body } = await requestJson<{ shareId?: string | null }>(endpoint, orgPath(prefix, `/issues/${issueId}/`), {
      timeoutMs: 8000,
    });
    if (body.shareId) {
      url = `${env.sentry.webUrl}/share/issue/${body.shareId}/`;
      shared = true;
    }
  } catch {
    // Keep the private link; the answer is still right without a public one.
  }
  links.set(issueId, { url, shared, at: Date.now() });
  return url;
}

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

  // A few issues account for all the events, so resolve each issue's link once.
  const issueIds = [...new Set(rows.map((row) => String(row.issue_id)))];
  const urls = new Map(await Promise.all(issueIds.map(async (id) => [id, await linkFor(endpoint, prefix, id)] as const)));
  for (const row of rows) row.issue_url = urls.get(String(row.issue_id)) ?? row.issue_url ?? null;

  if (cursor) console.warn(`[sentry] events read stopped at ${rows.length} rows; older matches were left out`);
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
        issue_url: await linkFor(endpoint, prefix, issueId),
        events: Number(issue['count()'] ?? 0),
        filename: frame.filename.replace(/^\.?\//, ''),
        function: frame.function ?? null,
        line: frame.lineNo ?? null,
      };
    }),
  );
  return rows.filter((row) => row !== undefined);
}
