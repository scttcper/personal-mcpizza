import { ConnectorError, requestJson, resolveEndpoint, type Endpoint } from './connectors/gateway.ts';
import { env } from './env.ts';
import { allowModelCall } from './limits.ts';

/** OpenAI-compatible chat completion types (the shape OpenRouter speaks). */
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export type AssistantMessage = Extract<ChatMessage, { role: 'assistant' }>;

export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: unknown };
}

export type ToolChoice = 'auto' | 'required' | { type: 'function'; function: { name: string } };

interface CompletionResponse {
  choices?: { message?: AssistantMessage; finish_reason?: string }[];
  error?: { message?: string };
}

/** Candidate chat-completions paths, by where the endpoint's base URL might stop. */
const PATHS: Record<string, string[]> = {
  openrouter: ['/v1/chat/completions', '/chat/completions', '/api/v1/chat/completions'],
  custom_api: ['/chat/completions', '/api/v1/chat/completions', '/v1/chat/completions'],
  anthropic: ['/v1/chat/completions', '/chat/completions'],
  openai: ['/v1/chat/completions', '/chat/completions'],
};

let resolved: { endpoint: Endpoint; path?: string } | undefined;

async function llm(): Promise<{ endpoint: Endpoint; path?: string }> {
  resolved ??= {
    endpoint: await resolveEndpoint({
      providers: ['openrouter', 'anthropic', 'openai'],
      hint: 'openrouter',
      label: 'model (OpenRouter, Anthropic, or a Custom API connector named "openrouter")',
      local: { provider: 'openrouter', baseUrl: env.llm.baseUrl, token: env.llm.apiKey },
    }),
  };
  return resolved;
}

export async function llmVia(): Promise<string> {
  return (await llm()).endpoint.via;
}

/** Anthropic's own API names models `claude-haiku-5-5`; OpenRouter uses `anthropic/claude-haiku-5.5`. */
const modelFor = (provider: string, model: string): string =>
  provider === 'anthropic' ? model.replace(/^anthropic\//, '').replaceAll('.', '-') : model;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function complete(options: {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  toolChoice?: ToolChoice;
  maxTokens?: number;
}): Promise<AssistantMessage> {
  const target = await llm();
  const { endpoint } = target;
  if (!allowModelCall()) {
    throw new ConnectorError(endpoint.provider, 'This demo has used its model budget for today. Try again tomorrow.');
  }
  const body = {
    model: modelFor(endpoint.provider, options.model),
    messages: options.messages,
    max_tokens: options.maxTokens ?? 1500,
    ...(options.tools?.length ? { tools: options.tools, tool_choice: options.toolChoice ?? 'auto' } : {}),
  };

  const paths = target.path ? [target.path] : (PATHS[endpoint.provider] ?? PATHS.custom_api!);
  let lastError: unknown;

  for (const path of paths) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const { body: response } = await requestJson<CompletionResponse>(endpoint, path, {
          method: 'POST',
          body,
          timeoutMs: 90_000,
          headers: { 'X-Title': 'Personal MCPizza' },
        });
        const message = response.choices?.[0]?.message;
        if (!message) throw new ConnectorError(endpoint.provider, response.error?.message ?? 'Model returned no message');
        target.path = path;
        return { role: 'assistant', content: message.content ?? null, tool_calls: message.tool_calls };
      } catch (error) {
        lastError = error;
        const status = error instanceof ConnectorError ? error.status : undefined;
        // A wrong path is worth trying the next candidate; overload is worth a retry.
        if (status === 404 || status === 405) break;
        if (status === 429 || (status !== undefined && status >= 500)) {
          await sleep(600 * (attempt + 1));
          continue;
        }
        throw error;
      }
    }
  }
  throw lastError;
}

/**
 * Tool arguments sometimes arrive cut off just before the closing brace, with every
 * field that matters already there. Try the usual endings before giving up.
 */
function parseArguments(raw: string): unknown {
  const text = raw.trim() || '{}';
  for (const ending of ['', '}', '"}', ']}', '}}']) {
    try {
      return JSON.parse(text + ending);
    } catch {
      // Try the next ending.
    }
  }
  throw new SyntaxError('Unparseable tool arguments');
}

/**
 * Calls the model expecting a tool call and returns that tool's parsed arguments.
 * Current Claude models reject a forced `tool_choice`, so the prompt has to ask for the
 * call and a text answer gets one reminder. Now and then the arguments come back as
 * broken JSON; that gets one fresh attempt.
 */
export async function completeWithTool<T>(options: {
  model: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  maxTokens?: number;
}): Promise<{ name: string; args: T; message: AssistantMessage }> {
  let problem = new Error('Model did not call a tool');
  for (let attempt = 0; attempt < 2; attempt++) {
    let message = await complete({ ...options, toolChoice: 'auto' });
    if (!message.tool_calls?.length) {
      message = await complete({
        ...options,
        toolChoice: 'auto',
        messages: [
          ...options.messages,
          { role: 'assistant', content: message.content ?? '' },
          { role: 'user', content: 'Do not answer in text. Call one of the tools now.' },
        ],
      });
    }
    const call = message.tool_calls?.[0];
    if (!call) {
      problem = new Error(`Model answered in text instead of calling a tool: ${message.content?.slice(0, 200)}`);
      continue;
    }
    // Some providers hand the arguments back already parsed.
    const raw: unknown = call.function.arguments;
    try {
      const args = (typeof raw === 'string' ? parseArguments(raw) : raw) as T;
      return { name: call.function.name, args, message };
    } catch {
      console.warn(`[llm] ${call.function.name} arguments were not valid JSON: ${String(raw).slice(0, 300)}`);
      problem = new Error(`Model returned invalid JSON arguments for ${call.function.name}`);
    }
  }
  throw problem;
}
