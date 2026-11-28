/** Types shared by the Hono API and the browser terminal. */

export type Persona = 'founder' | 'engineer';

export const PERSONAS: readonly Persona[] = ['founder', 'engineer'];

/** One row of `tools/list` from the persona's authenticated MCP session. */
export interface ToolInfo {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties?: Record<string, { type?: string; description?: string; default?: unknown }>;
    required?: string[];
  };
  /** False for the built-in `investigate` tool, true for tools the server learned. */
  learned: boolean;
}

export type TranscriptItem =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'assistant'; id: string; text: string }
  | {
      kind: 'tool';
      id: string;
      name: string;
      args: unknown;
      status: 'running' | 'ok' | 'error';
      /** Parsed JSON tool result when available, otherwise the raw text. */
      result?: unknown;
      ms?: number;
    };

export interface StateResponse {
  persona: Persona;
  tools: ToolInfo[];
  transcript: TranscriptItem[];
  /** Clickable starter prompts for this persona. */
  examples: string[];
  /** Connection details for pointing an external MCP client at this identity. */
  mcp: { url: string; token: string };
}

/** Server-sent events on the `POST /api/chat` response stream. */
export type ChatEvent =
  /** A new transcript item, or an update to an existing one with the same id. */
  | { type: 'item'; item: TranscriptItem }
  /** The MCP session reported `notifications/tools/list_changed`; this is the fresh list. */
  | { type: 'tools'; tools: ToolInfo[]; added: string[] }
  | { type: 'error'; message: string }
  | { type: 'done' };

export interface ChatRequest {
  persona: Persona;
  message: string;
}
