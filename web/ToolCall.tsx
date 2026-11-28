import { PlusIcon, WrenchIcon } from 'lucide-react';
import { memo } from 'react';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from '@/components/ui/code-block';
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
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
import { collectLinks, formatDuration, learnedTool, shortUrl, summarizeArgs, type LearnedTool } from './util.ts';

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

function Details({ item }: { item: ToolItem }) {
  const { links, hidden } = collectLinks(item.result);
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
      <JsonBlock title="Arguments" value={item.args ?? {}} />
      {item.result !== undefined && <JsonBlock title="Result" value={item.result} />}
    </div>
  );
}

function LearnedNotice({ tool }: { tool: LearnedTool }) {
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
        {tool.description && <ItemDescription>{tool.description}</ItemDescription>}
      </ItemContent>
    </Item>
  );
}

/** `live` is false once the response stream has ended, so a call that never finished stops shimmering. */
export const ToolCall = memo(function ToolCall({ item, live }: { item: ToolItem; live: boolean }) {
  const interrupted = item.status === 'running' && !live;
  const status = interrupted ? 'pending' : item.status === 'ok' ? undefined : item.status;
  const learned = learnedTool(item.result);
  const note =
    item.status === 'error' ? 'failed' : interrupted ? 'interrupted' : item.ms === undefined ? '' : formatDuration(item.ms);

  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <Trace>
        <TraceCollapsible>
          <TraceCollapsibleTrigger>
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
