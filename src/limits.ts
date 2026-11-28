import { env } from './env.ts';

/**
 * Budgets for a public demo. Everything here is a fixed-window counter held in memory:
 * enough to stop one visitor, or one script, from running up the model bill or
 * hammering the connectors. The hard stop on spend is the provider key's own limit.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

class Counter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly windowMs: number,
    private readonly limit: number,
  ) {}

  /** Counts one use of `key` and says whether it is within the limit. */
  take(key = 'all'): boolean {
    const now = Date.now();
    let window = this.windows.get(key);
    if (!window || now - window.start >= this.windowMs) {
      window = { start: now, count: 0 };
      this.windows.set(key, window);
    }
    if (window.count >= this.limit) return false;
    window.count++;
    return true;
  }

  sweep(): void {
    const now = Date.now();
    for (const [key, window] of this.windows) {
      if (now - window.start >= this.windowMs) this.windows.delete(key);
    }
  }
}

const { limits } = env;

const counters = {
  chatPerWorkspace: new Counter(DAY, limits.messagesPerWorkspacePerDay),
  chatGlobal: new Counter(DAY, limits.messagesPerDay),
  investigatePerUser: new Counter(DAY, limits.investigationsPerUserPerDay),
  investigateGlobal: new Counter(DAY, limits.investigationsPerDay),
  toolCallsPerUser: new Counter(MINUTE, limits.toolCallsPerUserPerMinute),
  workspacesPerAddress: new Counter(HOUR, limits.workspacesPerAddressPerHour),
  workspacesGlobal: new Counter(DAY, limits.workspacesPerDay),
  modelCalls: new Counter(DAY, limits.modelCallsPerDay),
};

setInterval(() => {
  for (const counter of Object.values(counters)) counter.sweep();
}, 10 * MINUTE).unref();

/** A chat message from the page. */
export const allowChatMessage = (workspace: string): boolean =>
  counters.chatPerWorkspace.take(workspace) && counters.chatGlobal.take();

/**
 * A tool call over MCP, whether it came from the page or from someone's own client.
 * Returns why it was refused, or undefined when it may run.
 */
export function refuseToolCall(userId: string, tool: string): string | undefined {
  if (!counters.toolCallsPerUser.take(userId)) return 'Too many tool calls. Wait a minute and try again.';
  if (tool === 'investigate' && !(counters.investigatePerUser.take(userId) && counters.investigateGlobal.take())) {
    return 'This demo has reached its limit of investigations for today.';
  }
  return undefined;
}

/** A browser arriving without a workspace cookie. */
export const allowNewWorkspace = (address: string): boolean =>
  counters.workspacesPerAddress.take(address) && counters.workspacesGlobal.take();

/** Any call to the model provider. The last line of defence on cost inside the app. */
export const allowModelCall = (): boolean => counters.modelCalls.take();
