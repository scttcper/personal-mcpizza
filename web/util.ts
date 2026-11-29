import type { ToolInfo } from '../src/shared/api.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const TRAILING_PUNCTUATION = /[.,;:!?'"*]+$/;
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** Drops sentence punctuation and unbalanced closing brackets that trail a URL found in prose. */
export function trimUrl(raw: string): string {
  let url = raw.replace(TRAILING_PUNCTUATION, '');
  for (;;) {
    const last = url.at(-1);
    const opener = last === undefined ? undefined : CLOSERS[last];
    if (last === undefined || opener === undefined || count(url, last) <= count(url, opener)) {
      return url;
    }
    url = url.slice(0, -1).replace(TRAILING_PUNCTUATION, '');
  }
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"'`\\]+/g;

/** Every unique http(s) URL held in a string anywhere inside `value`, in first-seen order. */
export function collectLinks(value: unknown, cap = 12): { links: string[]; hidden: number } {
  const seen = new Set<string>();
  const visit = (node: unknown, depth: number): void => {
    if (depth > 32) return;
    if (typeof node === 'string') {
      for (const match of node.matchAll(URL_IN_TEXT)) {
        const url = trimUrl(match[0]);
        if (URL.canParse(url)) seen.add(url);
      }
    } else if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
    } else if (isRecord(node)) {
      for (const child of Object.values(node)) visit(child, depth + 1);
    }
  };
  visit(value, 0);
  const all = [...seen];
  return { links: all.slice(0, cap), hidden: Math.max(0, all.length - cap) };
}

/** `https://www.example.com/a/b/` → `example.com/a/b`, middle-truncated when long. */
export function shortUrl(href: string, max = 58): string {
  let label = href.replace(/^https?:\/\//, '');
  try {
    const url = new URL(href);
    label = url.host.replace(/^www\./, '') + url.pathname.replace(/\/$/, '') + url.search + url.hash;
  } catch {
    // Keep the scheme-stripped original.
  }
  if (label.length <= max) return label;
  const head = Math.ceil(max * 0.6);
  return `${label.slice(0, head)}…${label.slice(-(max - head - 1))}`;
}

function compact(value: unknown, max = 72): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** One-line call arguments for a tool header: `hours: 48, env: "production"`. */
export function summarizeArgs(args: unknown): string {
  if (args === null || args === undefined) return '';
  if (!isRecord(args)) return compact(args);
  return Object.entries(args)
    .map(([key, value]) => `${key}: ${compact(value)}`)
    .join(', ');
}

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export function toolParams(tool: ToolInfo): string[] {
  return Object.keys(tool.inputSchema?.properties ?? {});
}

export interface LearnedTool {
  name: string;
  description: string;
  inputs: string[];
  /** The parameter values of the two runs it was learned from. Empty on older results. */
  runs: Record<string, number>[];
}

function runParams(learnedFrom: unknown): Record<string, number>[] {
  if (!Array.isArray(learnedFrom)) return [];
  return learnedFrom.flatMap((run) => {
    if (!isRecord(run) || !isRecord(run.params)) return [];
    const numbers = Object.entries(run.params).filter((entry): entry is [string, number] => typeof entry[1] === 'number');
    return [Object.fromEntries(numbers)];
  });
}

/**
 * What differed between the two runs a tool was learned from, one label per run:
 * `["hours = 24", "hours = 168"]`. Undefined when the runs are missing or nothing varied.
 */
export function variedInputs(tool: LearnedTool): [string, string] | undefined {
  const [first, second] = tool.runs;
  if (!first || !second) return undefined;
  const varied = tool.inputs.filter((input) => first[input] !== undefined && first[input] !== second[input]);
  if (varied.length === 0) return undefined;
  const label = (run: Record<string, number>) => varied.map((input) => `${input} = ${run[input]}`).join(', ');
  return [label(first), label(second)];
}

function inputNames(inputs: unknown): string[] {
  if (Array.isArray(inputs)) {
    return inputs.flatMap((input) => {
      if (typeof input === 'string') return [input];
      return isRecord(input) && typeof input.name === 'string' ? [input.name] : [];
    });
  }
  if (isRecord(inputs)) {
    return Object.keys(isRecord(inputs.properties) ? inputs.properties : inputs);
  }
  return [];
}

/** Reads the `learned_tool` announcement from a tool result, if the call published one. */
export function learnedTool(result: unknown): LearnedTool | undefined {
  if (!isRecord(result)) return undefined;
  const raw = result.learned_tool;
  if (!isRecord(raw) || typeof raw.name !== 'string' || !raw.name) return undefined;
  return {
    name: raw.name,
    description: typeof raw.description === 'string' ? raw.description : '',
    inputs: inputNames(raw.inputs),
    runs: runParams(raw.learned_from),
  };
}

export interface RanStep {
  id: string;
  op: string;
  rows: number;
  ms: number;
  /** Where a read went. Absent for joins and other in-memory steps. */
  via?: string;
}

export interface RunReport {
  planning?: { model: string; ms: number; via?: string };
  steps: RanStep[];
}

/** Reads the step trace out of a tool result, if it has one. */
export function runReport(result: unknown): RunReport | undefined {
  if (!isRecord(result) || !Array.isArray(result.steps)) return undefined;
  const steps = result.steps.flatMap((step): RanStep[] => {
    if (!isRecord(step) || typeof step.id !== 'string' || typeof step.op !== 'string') return [];
    return [
      {
        id: step.id,
        op: step.op,
        rows: typeof step.rows === 'number' ? step.rows : 0,
        ms: typeof step.ms === 'number' ? step.ms : 0,
        via: typeof step.via === 'string' ? step.via : undefined,
      },
    ];
  });
  if (steps.length === 0) return undefined;
  const planning =
    isRecord(result.planning) && typeof result.planning.model === 'string' && typeof result.planning.ms === 'number'
      ? {
          model: result.planning.model,
          ms: result.planning.ms,
          via: typeof result.planning.via === 'string' ? result.planning.via : undefined,
        }
      : undefined;
  return { planning, steps };
}
