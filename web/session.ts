import type { ChatEvent, StateResponse, ToolInfo, TranscriptItem } from '../src/shared/api.ts';

/** A client-only transcript line for failures; the server never sends these as items. */
export interface ErrorEntry {
  kind: 'error';
  id: string;
  text: string;
}

export type Entry = TranscriptItem | ErrorEntry;
export type ToolItem = Extract<TranscriptItem, { kind: 'tool' }>;

export interface SessionState {
  tools: ToolInfo[];
  entries: Entry[];
  streaming: boolean;
  /** Id of the user's line that was rendered before the server echoed it. */
  optimisticId: string | null;
  /** Tool names to flash in the panel; `seq` increments each time tools are added. */
  highlight: { names: readonly string[]; seq: number };
  errorCount: number;
}

export type SessionAction =
  | { type: 'send'; id: string; text: string }
  | { type: 'event'; event: ChatEvent }
  | { type: 'fail'; message: string }
  | { type: 'finish' }
  /** A turn that was running when the page loaded has finished; take the saved result. */
  | { type: 'reload'; state: StateResponse }
  | { type: 'highlight-expired'; seq: number };

export function initSession(initial: StateResponse): SessionState {
  return {
    tools: initial.tools,
    entries: initial.transcript,
    streaming: false,
    optimisticId: null,
    highlight: { names: [], seq: 0 },
    errorCount: 0,
  };
}

function upsertItem(state: SessionState, item: TranscriptItem): SessionState {
  const existing = state.entries.findIndex((entry) => entry.id === item.id);
  if (existing !== -1) return { ...state, entries: state.entries.with(existing, item) };

  // The server's echo of the message we already drew takes over that line in place.
  if (item.kind === 'user' && state.optimisticId !== null) {
    const optimistic = state.entries.findIndex((entry) => entry.id === state.optimisticId);
    if (optimistic !== -1) {
      return { ...state, optimisticId: null, entries: state.entries.with(optimistic, item) };
    }
  }
  return { ...state, entries: [...state.entries, item] };
}

function appendError(state: SessionState, text: string): SessionState {
  const errorCount = state.errorCount + 1;
  const entry: ErrorEntry = { kind: 'error', id: `local-error-${errorCount}`, text };
  return { ...state, errorCount, entries: [...state.entries, entry] };
}

function applyEvent(state: SessionState, event: ChatEvent): SessionState {
  switch (event.type) {
    case 'item':
      return upsertItem(state, event.item);
    case 'tools': {
      const listed = new Set(event.tools.map((tool) => tool.name));
      const names = event.added.filter((name) => listed.has(name));
      return {
        ...state,
        tools: event.tools,
        highlight: names.length > 0 ? { names, seq: state.highlight.seq + 1 } : state.highlight,
      };
    }
    case 'error':
      return appendError(state, event.message);
    case 'done':
      return { ...state, streaming: false, optimisticId: null };
  }
}

export function reduceSession(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case 'send':
      return {
        ...state,
        streaming: true,
        optimisticId: action.id,
        entries: [...state.entries, { kind: 'user', id: action.id, text: action.text }],
      };
    case 'event':
      return applyEvent(state, action.event);
    case 'fail':
      return appendError(state, action.message);
    case 'reload':
      return { ...state, tools: action.state.tools, entries: action.state.transcript, streaming: false, optimisticId: null };
    case 'finish':
      return state.streaming || state.optimisticId !== null
        ? { ...state, streaming: false, optimisticId: null }
        : state;
    case 'highlight-expired':
      return action.seq === state.highlight.seq && state.highlight.names.length > 0
        ? { ...state, highlight: { names: [], seq: state.highlight.seq } }
        : state;
  }
}
