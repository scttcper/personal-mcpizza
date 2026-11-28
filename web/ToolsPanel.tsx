import { useEffect, useRef } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from '@/components/ui/code-block';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import type { Persona, StateResponse, ToolInfo } from '../src/shared/api.ts';
import { PizzaMark } from './PizzaMark.tsx';
import { toolParams } from './util.ts';

const ADDED = 'animate-row-added motion-reduce:animate-none';

function ToolRow({ tool, isNew, isRunning }: { tool: ToolInfo; isNew: boolean; isRunning: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isNew) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [isNew]);

  return (
    <Item ref={ref} role="listitem" size="sm" className={cn('items-start', isNew && ADDED, isRunning && 'bg-muted')}>
      <ItemContent>
        <ItemTitle className="line-clamp-none flex-wrap gap-0 font-mono wrap-anywhere">
          {tool.name}
          <span className="font-normal text-muted-foreground">({toolParams(tool).join(', ')})</span>
        </ItemTitle>
        <ItemDescription>{tool.description.replace(/\s+/g, ' ').trim()}</ItemDescription>
      </ItemContent>
      {(isRunning || tool.learned) && (
        <ItemActions>
          {isRunning ? <Spinner className="text-muted-foreground" /> : <Badge variant="secondary">Learned</Badge>}
        </ItemActions>
      )}
    </Item>
  );
}

function ConnectDialog({ mcp }: { mcp: StateResponse['mcp'] }) {
  const snippet = JSON.stringify(
    {
      mcpServers: {
        'personal-mcpizza': { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } },
      },
    },
    null,
    2,
  );

  return (
    <Dialog>
      <DialogTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground" />}>
        Connect an MCP client
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Connect your own MCP client</DialogTitle>
          <DialogDescription>
            This identity's tools are served over Streamable HTTP. Any MCP client can use the same endpoint this chat
            does.
          </DialogDescription>
        </DialogHeader>
        <CodeBlock size="sm">
          <CodeBlockHeader>
            <CodeBlockTitle>Client config</CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton value={snippet} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent className="max-h-64">{snippet}</CodeBlockContent>
        </CodeBlock>
      </DialogContent>
    </Dialog>
  );
}

export function ToolsPanel({
  persona,
  tools,
  highlight,
  running,
  mcp,
}: {
  persona: Persona;
  tools: ToolInfo[];
  highlight: { names: readonly string[]; seq: number };
  running: ReadonlySet<string>;
  mcp: StateResponse['mcp'];
}) {
  return (
    <aside
      aria-label="Your tools"
      className="flex shrink-0 flex-col gap-3 border-b p-4 md:order-last md:w-80 md:overflow-y-auto md:border-b-0 md:border-l lg:w-96"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold" aria-live="polite">
          {/* One lit slice per tool. A slice that was just earned animates in. */}
          <PizzaMark
            key={highlight.seq}
            filled={tools.length}
            animateFrom={highlight.names.length > 0 ? tools.length - highlight.names.length : undefined}
            stagger={150}
            className="size-6"
          />
          <span>
            Your tools <span className="text-muted-foreground tabular-nums">({tools.length})</span>
          </span>
        </h2>
        <div className="md:hidden">
          <ConnectDialog mcp={mcp} />
        </div>
      </div>
      <p className="-mt-2 text-sm text-muted-foreground">
        Only the {persona} can list or call these. The {persona === 'founder' ? 'engineer' : 'founder'} has a separate
        catalog.
      </p>

      {/* Narrow screens: the count and a compact list sit above the chat. */}
      <ul className="-mx-4 flex gap-1.5 overflow-x-auto px-4 md:hidden">
        {tools.map((tool) => (
          <li key={tool.name}>
            <Badge
              variant={running.has(tool.name) ? 'secondary' : 'outline'}
              className={cn('font-mono', highlight.names.includes(tool.name) && ADDED)}
            >
              {tool.name}
            </Badge>
          </li>
        ))}
      </ul>

      <ItemGroup className="-mx-3 hidden w-auto gap-1 md:flex">
        {tools.map((tool) => (
          <ToolRow
            key={tool.name}
            tool={tool}
            isNew={highlight.names.includes(tool.name)}
            isRunning={running.has(tool.name)}
          />
        ))}
      </ItemGroup>

      <div className="-ml-2.5 hidden md:block">
        <ConnectDialog mcp={mcp} />
      </div>
    </aside>
  );
}
