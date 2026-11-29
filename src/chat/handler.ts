import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.ts';
import { env } from '../env.ts';
import type { User } from '../identity.ts';
import { complete, type ChatMessage, type ToolDefinition } from '../llm.ts';
import type { ChatEvent, DemoGuide, Persona, ToolInfo, TranscriptItem } from '../shared/api.ts';
import { listTools, mcpSession } from './session.ts';

const { conversations } = schema;

const MAX_TURNS = 6;
const MAX_HISTORY = 40;
const MAX_TRANSCRIPT = 200;
const MAX_TOOL_RESULT_CHARS = 9000;

const PERSONA_CONTEXT: Record<Persona, string> = {
  founder: 'the founder of a small SaaS company, who cares about which bugs are hurting paying customers',
  engineer: `an engineer on the team (GitHub login ${env.github.login}), who cares about errors in the code they are changing`,
};

/** Prompts for the walkthrough: one workflow asked over three windows, then extras. */
export const GUIDES: Record<Persona, DemoGuide> = {
  founder: {
    first: 'Which bugs affected paid accounts in the last 24 hours?',
    repeat: 'Which bugs affected paid accounts in the last 7 days?',
    reuse: 'Anything hitting paid accounts in the last 48 hours?',
    workflowOp: 'billing_accounts',
    more: [
      'How many export errors did we have in the last 24 hours compared with the previous 24?',
      'How many export errors did we have in the last 48 hours compared with the previous 48?',
    ],
  },
  engineer: {
    first: 'Do any Sentry issues from the last 24 hours crash in files changed by my open PRs?',
    repeat: 'Do any Sentry issues from the last 7 days crash in files changed by my open PRs?',
    reuse: 'Any Sentry issues in the last 48 hours from files my open PRs touch?',
    workflowOp: 'github_pr_files',
    more: ['Which bugs affected paid accounts in the last 24 hours?'],
  },
};

const systemPrompt = (persona: Persona): string => `You are the assistant inside Personal MCPizza, a chat for ${PERSONA_CONTEXT[persona]}.

You answer questions about production errors with the MCP tools you are given. Your tool list grows as the server learns this user's repeated investigations.

- When a dedicated tool fits the question, call it. Convert days and weeks to hours.
- Otherwise call investigate with one self-contained question. State the time window the way the user did, in relative terms such as "in the last 24 hours". Never add dates, timestamps or the current time.
- Always call a tool for data. Never answer from memory or from an earlier result in this conversation.
- After the tool returns, answer in two to five short lines. Lead with the number or fact that answers the question, then name each issue as a markdown link to its URL. No tables, no headings, no preamble.
- Report what the result says. Do not add caveats, notes on methodology or comments about where the data comes from.
- If the result has learned_tool, do not mention it. The interface announces new tools itself.
- If the result has cannot_answer, relay it in one line and suggest something you can investigate.
- For greetings or questions about what you can do, answer briefly without calling a tool.`;

const toFunction = (tool: ToolInfo): ToolDefinition => ({
  type: 'function',
  function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
});

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function loadConversation(userId: string): { messages: ChatMessage[]; transcript: TranscriptItem[] } {
  const row = db.select().from(conversations).where(eq(conversations.userId, userId)).get();
  return { messages: row?.messages ?? [], transcript: row?.transcript ?? [] };
}

function saveConversation(userId: string, messages: ChatMessage[], transcript: TranscriptItem[]): void {
  // A turn that failed midway can leave tool calls without results; the model API rejects that.
  const lastCalls = messages.findLastIndex((m) => m.role === 'assistant' && !!m.tool_calls?.length);
  if (lastCalls !== -1) {
    const expected = (messages[lastCalls] as Extract<ChatMessage, { role: 'assistant' }>).tool_calls!.length;
    const answered = messages.slice(lastCalls + 1).filter((m) => m.role === 'tool').length;
    if (answered < expected) messages = messages.slice(0, lastCalls);
  }
  // Trim old turns, always starting on a user message so tool calls keep their results.
  let start = Math.max(0, messages.length - MAX_HISTORY);
  while (start < messages.length && messages[start]!.role !== 'user') start++;
  const value = { messages: messages.slice(start), transcript: transcript.slice(-MAX_TRANSCRIPT), updatedAt: new Date() };
  db.insert(conversations)
    .values({ userId, ...value })
    .onConflictDoUpdate({ target: conversations.userId, set: value })
    .run();
}

/** New chat clears the conversation. The identity's saved tools are untouched. */
export function clearConversation(userId: string): void {
  db.delete(conversations).where(eq(conversations.userId, userId)).run();
}

const busy = new Set<string>();
export const isBusy = (userId: string): boolean => busy.has(userId);
export const chatsInFlight = (): number => busy.size;

/**
 * One chat turn: the model picks tools from the identity's live MCP catalog and every
 * call goes through `tools/call`. Emits transcript items and catalog changes as they
 * happen.
 */
export async function runChat(user: User, text: string, emit: (event: ChatEvent) => void): Promise<void> {
  busy.add(user.id);
  const { messages, transcript } = loadConversation(user.id);
  const push = (item: TranscriptItem) => {
    const index = transcript.findIndex((existing) => existing.id === item.id);
    if (index === -1) transcript.push(item);
    else transcript[index] = item;
    emit({ type: 'item', item });
  };

  let detach: (() => void) | undefined;
  try {
    push({ kind: 'user', id: crypto.randomUUID(), text });
    messages.push({ role: 'user', content: text });

    // List first: it reconnects if the server no longer knows our session. Send the list
    // too, in case a tool was learned from another client while this page sat idle.
    const current = await listTools(user);
    emit({ type: 'tools', tools: current, added: [] });
    let known = new Set(current.map((tool) => tool.name));
    const session = await mcpSession(user);
    let catalogWaiters: (() => void)[] = [];

    const announceCatalog = async () => {
      const tools = await listTools(user);
      const added = tools.filter((tool) => !known.has(tool.name)).map((tool) => tool.name);
      known = new Set(tools.map((tool) => tool.name));
      if (added.length) emit({ type: 'tools', tools, added });
      for (const resolve of catalogWaiters) resolve();
      catalogWaiters = [];
    };
    const onChanged = () => void announceCatalog().catch((error) => console.warn('[chat] tools refresh failed', error));
    session.onToolsChanged.add(onChanged);
    detach = () => session.onToolsChanged.delete(onChanged);

    // The model works from the catalog as it stood when the question was asked. A tool
    // learned partway through is for the next question; offering it now makes the model
    // call it straight away for the answer it already has.
    const offered = current.map(toFunction);

    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const reply = await complete({
        model: env.llm.chatModel,
        messages: [{ role: 'system', content: systemPrompt(user.persona) }, ...messages],
        tools: offered,
        maxTokens: 900,
      });
      messages.push(reply);
      if (reply.content?.trim()) push({ kind: 'assistant', id: crypto.randomUUID(), text: reply.content.trim() });
      if (!reply.tool_calls?.length) break;

      for (const call of reply.tool_calls) {
        const name = call.function.name;
        const args = parseArgs(call.function.arguments);
        const started = performance.now();
        push({ kind: 'tool', id: call.id, name, args, status: 'running' });

        let resultText: string;
        let result: unknown;
        let isError = false;
        try {
          const response = await session.client.callTool({ name, arguments: args }, undefined, {
            timeout: 120_000,
            resetTimeoutOnProgress: true,
            // The server narrates long calls with MCP progress notifications.
            onprogress: (update) => {
              if (update.message) push({ kind: 'tool', id: call.id, name, args, status: 'running', progress: update.message });
            },
          });
          const content = (response.content ?? []) as { type: string; text?: string }[];
          resultText = content
            .filter((part) => part.type === 'text')
            .map((part) => part.text ?? '')
            .join('\n');
          result = response.structuredContent ?? tryJson(resultText);
          isError = response.isError === true;
        } catch (error) {
          resultText = error instanceof Error ? error.message : String(error);
          result = resultText;
          isError = true;
        }

        push({
          kind: 'tool',
          id: call.id,
          name,
          args,
          status: isError ? 'error' : 'ok',
          result,
          ms: Math.round(performance.now() - started),
        });
        messages.push({ role: 'tool', tool_call_id: call.id, content: resultText.slice(0, MAX_TOOL_RESULT_CHARS) });

        // A new tool is announced by the server's list_changed notification. Give it a
        // moment to arrive so the panel updates before the model's next turn.
        const learned = (result as { learned_tool?: { name?: string } } | null)?.learned_tool?.name;
        if (learned && !known.has(learned)) {
          await Promise.race([new Promise<void>((resolve) => catalogWaiters.push(resolve)), Bun.sleep(1500)]);
          if (!known.has(learned)) await announceCatalog();
        }
      }
    }
  } catch (error) {
    console.error('[chat] turn failed', error);
    emit({ type: 'error', message: error instanceof Error ? error.message : 'Something went wrong' });
  } finally {
    detach?.();
    busy.delete(user.id);
    saveConversation(user.id, messages, transcript);
    emit({ type: 'done' });
  }
}
