import { env } from '../env.ts';

/**
 * Where a provider's API is reached. On the Sprite this is a Sprites connector gateway
 * URL: the request carries no credentials and Fly attaches the stored token after
 * checking that this Sprite is allowed to use the connector.
 */
export interface Endpoint {
  provider: string;
  /** No trailing slash. */
  baseUrl: string;
  headers: Record<string, string>;
  /** Shown in tool evidence, e.g. "Sprites connector: sentry". */
  via: string;
}

interface GatewayConnection {
  provider: string;
  gateway_base_url?: string;
  display_name?: string;
  name?: string;
  label?: string;
  base_url?: string;
  [key: string]: unknown;
}

export class ConnectorError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ConnectorError';
  }
}

const LIST_TTL_MS = 60_000;
let listing: { at: number; connections: GatewayConnection[]; error?: string } | undefined;

/** Connectors this Sprite has been granted, from the gateway's own listing. */
export async function gatewayConnections(force = false): Promise<GatewayConnection[]> {
  if (!force && listing && Date.now() - listing.at < LIST_TTL_MS) return listing.connections;
  try {
    const res = await fetch(env.gatewayListUrl, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`gateway list returned ${res.status}`);
    const body = (await res.json()) as { connections?: GatewayConnection[] };
    listing = { at: Date.now(), connections: body.connections ?? [] };
  } catch (error) {
    // Off-Sprite (local development) the gateway answers 401 or is unreachable.
    listing = { at: Date.now(), connections: [], error: String(error) };
  }
  return listing.connections;
}

const describe = (c: GatewayConnection): string =>
  [c.display_name, c.name, c.label, c.base_url].filter((v) => typeof v === 'string').join(' ').toLowerCase();

const trimSlash = (url: string): string => url.replace(/\/+$/, '');

function fromGateway(connection: GatewayConnection): Endpoint | undefined {
  if (!connection.gateway_base_url) return undefined;
  return {
    provider: connection.provider,
    baseUrl: trimSlash(connection.gateway_base_url),
    headers: {},
    via: `Sprites connector: ${connection.provider}`,
  };
}

const direct = (provider: string, baseUrl: string, token: string): Endpoint => ({
  provider,
  baseUrl: trimSlash(baseUrl),
  headers: token ? { Authorization: `Bearer ${token}` } : {},
  via: 'direct (local development)',
});

/**
 * Finds the endpoint for a provider: a local override if one is set, otherwise the
 * first granted connector whose provider matches. A Custom API connector matches when
 * its name mentions the hint (e.g. "sentry", "openrouter").
 */
export async function resolveEndpoint(options: {
  providers: string[];
  hint: string;
  /** How to describe the missing connector in an error. Defaults to the hint. */
  label?: string;
  local?: { baseUrl: string; token: string; provider: string };
}): Promise<Endpoint> {
  if (options.local?.baseUrl) return direct(options.local.provider, options.local.baseUrl, options.local.token);

  for (const force of [false, true]) {
    const connections = await gatewayConnections(force);
    for (const provider of options.providers) {
      const match = connections.find((c) => c.provider === provider);
      const endpoint = match && fromGateway(match);
      if (endpoint) return endpoint;
    }
    const custom = connections.find((c) => c.provider === 'custom_api' && describe(c).includes(options.hint));
    const endpoint = custom && fromGateway(custom);
    if (endpoint) return { ...endpoint, via: `Sprites connector: custom_api (${options.hint})` };
  }

  throw new ConnectorError(
    options.hint,
    `No ${options.label ?? options.hint} connector is granted to this Sprite. Add one under Connectors in the Fly dashboard and allow this Sprite in its access policy.`,
  );
}

export interface ConnectorResponse<T> {
  body: T;
  headers: Headers;
}

/** JSON request through an endpoint, with provider errors turned into `ConnectorError`. */
export async function requestJson<T>(
  endpoint: Endpoint,
  path: string,
  init: { method?: string; query?: URLSearchParams; body?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<ConnectorResponse<T>> {
  const url = `${endpoint.baseUrl}${path}${init.query?.size ? `?${init.query}` : ''}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...endpoint.headers,
        ...init.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
    });
  } catch (error) {
    throw new ConnectorError(endpoint.provider, `${endpoint.provider} request failed: ${String(error)}`);
  }
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 400);
    throw new ConnectorError(endpoint.provider, `${endpoint.provider} returned ${res.status} for ${path}: ${detail}`, res.status);
  }
  return { body: (await res.json()) as T, headers: res.headers };
}

/** For the health endpoint: provider names of the connectors granted to this Sprite. */
export async function connectorStatus(): Promise<string[]> {
  return (await gatewayConnections(true)).map((c) => c.provider);
}
