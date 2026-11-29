import { PlusIcon, WrenchIcon } from 'lucide-react';
import { memo, use } from 'react';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from '@/components/ui/code-block';
import { Button } from '@/components/ui/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import { useHighlightedCode } from '@/hooks/use-highlighted-code';
import { ExternalLink } from './format.tsx';
import type { ToolItem } from './session.ts';
import { ShowToolContext } from './tool-details.ts';
import {
  collectLinks,
  formatDuration,
  learnedTool,
  runReport,
  shortUrl,
  summarizeArgs,
  variedInputs,
  type LearnedTool,
  type RunReport,
} from './util.ts';

function JsonBlock({ title, value }: { title: string; value: unknown }) {
  // Results that were not JSON arrive as raw text and are shown untouched.
  const isText = typeof value === 'string';
  const text = isText ? value : (JSON.stringify(value, null, 2) ?? String(value));
  const lines = useHighlightedCode(text, isText ? 'text' : 'json');
  return (
    <CodeBlock size="sm">
      <CodeBlockHeader>
        <CodeBlockTitle>{title}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={text} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent className="max-h-72">
        {lines.map((line, index) => (
          <CodeBlockLine key={index}>{line}</CodeBlockLine>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}

/** What the call did, step by step: rows read, where each read went, and how long it took. */
function Steps({ report }: { report: RunReport }) {
  return (
    <div className="overflow-hidden rounded-lg border border-input text-foreground dark:bg-input/30">
      <Table className="text-xs">
        <TableHeader>
          <TableRow>
            <TableHead>Step</TableHead>
            <TableHead className="text-right">Rows</TableHead>
            <TableHead>Read through</TableHead>
            <TableHead className="text-right">Time</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell className="font-mono">plan</TableCell>
            <TableCell />
            <TableCell className="text-muted-foreground">
              {report.planning
                ? [report.planning.via, report.planning.model].filter(Boolean).join(', ')
                : 'saved workflow, no planning model'}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {report.planning ? formatDuration(report.planning.ms) : ''}
            </TableCell>
          </TableRow>
          {report.steps.map((step) => (
            <TableRow key={step.id}>
              <TableCell className="font-mono">{step.op}</TableCell>
              <TableCell className="text-right tabular-nums">{step.rows}</TableCell>
              <TableCell className="text-muted-foreground">{step.via ?? 'in memory'}</TableCell>
              {/* A join's clock includes the reads it waited for, so only reads show a time. */}
              <TableCell className="text-right tabular-nums">{step.via ? formatDuration(step.ms) : ''}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Details({ item }: { item: ToolItem }) {
  const { links, hidden } = collectLinks(item.result);
  const report = runReport(item.result);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {links.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-sm">
          {links.map((href) => (
            <li key={href} className="truncate">
              <ExternalLink href={href} title={href}>
                {shortUrl(href)}
              </ExternalLink>
            </li>
          ))}
          {hidden > 0 && <li>and {hidden} more in the result</li>}
        </ul>
      )}
      {report && <Steps report={report} />}
      <JsonBlock title="Arguments" value={item.args ?? {}} />
      {item.result !== undefined && <JsonBlock title="Result" value={item.result} />}
    </div>
  );
}

function LearnedNotice({ tool }: { tool: LearnedTool }) {
  const showTool = use(ShowToolContext);
  const evidence = variedInputs(tool);
  return (
    <Item variant="outline" size="sm" role="status">
      <ItemMedia variant="icon">
        <PlusIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle className="line-clamp-none block">
          New tool learned:{' '}
          <code className="font-mono font-normal wrap-anywhere">
            {tool.name}({tool.inputs.join(', ')})
          </code>
        </ItemTitle>
        {evidence ? (
          <ItemDescription className="line-clamp-none">
            The same workflow ran twice, with <code className="font-mono">{evidence[0]}</code> and then{' '}
            <code className="font-mono">{evidence[1]}</code>. The value that changed became the input.
          </ItemDescription>
        ) : (
          tool.description && <ItemDescription>{tool.description}</ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <Button variant="outline" size="sm" onClick={() => showTool(tool.name)}>
          How it learned this
        </Button>
      </ItemActions>
    </Item>
  );
}

/** `live` is false once the response stream has ended, so a call that never finished stops shimmering. */
export const ToolCall = memo(function ToolCall({ item, live }: { item: ToolItem; live: boolean }) {
  const interrupted = item.status === 'running' && !live;
  const status = interrupted ? 'pending' : item.status === 'ok' ? undefined : item.status;
  const learned = learnedTool(item.result);
  // The point of a learned tool is that nothing plans it, so say which kind of call this was.
  const report = item.status === 'ok' ? runReport(item.result) : undefined;
  const how = report && (report.planning ? 'planned' : 'no planning');
  const note =
    item.status === 'error'
      ? 'failed'
      : interrupted
        ? 'interrupted'
        : item.status === 'running'
          ? (item.progress ?? '')
          : [how, item.ms === undefined ? undefined : formatDuration(item.ms)].filter(Boolean).join(' · ');

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <Trace>
        <TraceCollapsible>
          <TraceCollapsibleTrigger aria-label={`${item.name} call details`}>
            <TraceLine status={status}>
              <TraceIcon>
                <WrenchIcon />
              </TraceIcon>
              <TraceTitle className="font-mono">
                <span className="font-medium text-foreground">{item.name}</span>({summarizeArgs(item.args)})
              </TraceTitle>
              {note && <TraceDescription>{note}</TraceDescription>}
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <Details item={item} />
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
      {learned && <LearnedNotice tool={learned} />}
    </div>
  );
});
