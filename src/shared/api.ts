/** Types shared by the Hono API and the browser page. */
import type { Plan } from '../workflow/schema.ts';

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
  /** For a learned tool: the two runs it was promoted from. */
  learnedFrom?: LearnedFrom[];
  /** For a learned tool: the workflow it runs. `params` holds the defaults. */
  definition?: Plan;
}

/** One of the runs a tool was learned from. */
export interface LearnedFrom {
  question: string;
  params: Record<string, number>;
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
      /** While running: the latest MCP progress message from the server. */
      progress?: string;
      /** Parsed JSON tool result when available, otherwise the raw text. */
      result?: unknown;
      ms?: number;
    };

/** The prompts the walkthrough offers one identity. */
export interface DemoGuide {
  /** The first run of a workflow. */
  first: string;
  /** The same workflow over a different window: the run that gets it published. */
  repeat: string;
  /** A third window, for calling the learned tool from a new chat. */
  reuse: string;
  /**
   * A read only this workflow makes. It tells the walkthrough's tool apart from one the
   * visitor taught with other questions, which `reuse` would not call.
   */
  workflowOp: string;
  /** Other things worth asking once the walkthrough is done. */
  more: string[];
}

export interface StateResponse {
  persona: Persona;
  tools: ToolInfo[];
  transcript: TranscriptItem[];
  guide: DemoGuide;
  /** How many investigations this identity has on record, across all of its chats. */
  runs: number;
  /** A turn for this identity is still running on the server, e.g. after a page refresh. */
  busy: boolean;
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
