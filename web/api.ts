import type { ChatEvent, ChatRequest, Persona, StateResponse } from '../src/shared/api.ts';
import { isRecord } from './util.ts';

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function describeError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) return `Could not reach the server (${error.message}).`;
  if (error instanceof Error) return error.message;
  return String(error);
}

async function toApiError(response: Response): Promise<ApiError> {
  let message = `Request failed with HTTP ${response.status}.`;
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === 'string' && body.error) message = body.error;
  } catch {
    // Not JSON; keep the generic message.
  }
  if (response.status === 429 && !/rate.?limit/i.test(message)) {
    message = `Rate limited: ${message}`;
  }
  return new ApiError(message, response.status);
}

async function requestState(input: string, init: RequestInit): Promise<StateResponse> {
  const response = await fetch(input, { credentials: 'same-origin', ...init });
  if (!response.ok) throw await toApiError(response);
  return (await response.json()) as StateResponse;
}

export function fetchState(persona: Persona, signal?: AbortSignal): Promise<StateResponse> {
  return requestState(`/api/state?persona=${encodeURIComponent(persona)}`, {
    headers: { accept: 'application/json' },
    signal,
  });
}

export function newChat(persona: Persona): Promise<StateResponse> {
  return requestState('/api/new-chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ persona }),
  });
}

/** Start over: both identities forget their tools, runs and chats. */
export async function resetDemo(): Promise<void> {
  const response = await fetch('/api/reset', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw await toApiError(response);
}

const EVENT_TYPES = new Set(['item', 'tools', 'error', 'done']);

function parseEvent(block: string): ChatEvent | undefined {
  const data = block
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n');
  if (!data) return undefined;
  try {
    const parsed: unknown = JSON.parse(data);
    if (isRecord(parsed) && typeof parsed.type === 'string' && EVENT_TYPES.has(parsed.type)) {
      return parsed as ChatEvent;
    }
  } catch {
    // Skip a malformed event instead of failing the whole response.
  }
  return undefined;
}

/**
 * Sends one chat message and yields the server-sent events on the response.
 * It is a POST, so the stream is read from the body instead of an `EventSource`.
 */
export async function* streamChat(
  request: ChatRequest,
  signal: AbortSignal,
): AsyncGenerator<ChatEvent, void, undefined> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok) throw await toApiError(response);
  if (!response.body) throw new ApiError('The server sent an empty response.', response.status);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll('\r\n', '\n');
      for (;;) {
        const boundary = buffer.indexOf('\n\n');
        if (boundary === -1) break;
        const event = parseEvent(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        if (event) yield event;
      }
    }
    const trailing = parseEvent(buffer + decoder.decode());
    if (trailing) yield trailing;
  } finally {
    reader.cancel().catch(() => {});
  }
}
