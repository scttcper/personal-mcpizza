import { PlugIcon } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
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
import { describePlan } from './workflow.tsx';

const ADDED = 'animate-row-added motion-reduce:animate-none';

function Signature({ tool }: { tool: ToolInfo }) {
  return (
    <>
      {tool.name}
      <span className="font-normal text-muted-foreground">({toolParams(tool).join(', ')})</span>
    </>
  );
}

function ToolRow({
  tool,
  isNew,
  isRunning,
  onOpen,
}: {
  tool: ToolInfo;
  isNew: boolean;
  isRunning: boolean;
  onOpen: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isNew) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [isNew]);

  return (
    <div ref={ref} role="listitem">
      <Item
        size="sm"
        className={cn('cursor-pointer items-start text-left hover:bg-muted', isNew && ADDED, isRunning && 'bg-muted')}
        render={<button type="button" aria-label={`How ${tool.name} works`} onClick={onOpen} />}
      >
        <ItemContent>
          <ItemTitle className="line-clamp-none flex-wrap gap-0 font-mono wrap-anywhere">
            <Signature tool={tool} />
          </ItemTitle>
          <ItemDescription>{tool.description.replace(/\s+/g, ' ').trim()}</ItemDescription>
        </ItemContent>
        {(isRunning || tool.learned) && (
          <ItemActions>
            {isRunning ? <Spinner className="text-muted-foreground" /> : <Badge variant="secondary">Learned</Badge>}
          </ItemActions>
        )}
      </Item>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

/** Where a tool came from: the two questions behind it and the fixed workflow it now runs. */
function ToolDetails({ tool, onClose }: { tool: ToolInfo | undefined; onClose: () => void }) {
  const steps = tool?.definition ? describePlan(tool.definition) : [];
  const inputs = tool ? toolParams(tool) : [];

  return (
    <Dialog open={tool !== undefined} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        {tool && (
          <>
            <DialogHeader>
              <DialogTitle className="font-mono leading-snug wrap-anywhere">
                <Signature tool={tool} />
              </DialogTitle>
              <DialogDescription>{tool.description}</DialogDescription>
            </DialogHeader>

            {tool.learned ? (
              <>
                {tool.learnedFrom && tool.learnedFrom.length > 0 && (
                  <Section title="Learned from two questions">
                    <ul className="flex flex-col gap-1.5 text-sm">
                      {tool.learnedFrom.map((run, index) => (
                        <li key={index} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                          <span className="text-muted-foreground">{run.question}</span>
                          {Object.entries(run.params).map(([name, value]) => (
                            <Badge key={name} variant="outline" className="font-mono">
                              {name} = {value}
                            </Badge>
                          ))}
                        </li>
                      ))}
                    </ul>
                    <p className="text-sm text-muted-foreground">
                      What changed between them became the input{inputs.length === 1 ? '' : 's'}. Everything they shared
                      is fixed.
                    </p>
                  </Section>
                )}
                {steps.length > 0 && (
                  <Section title="What it runs">
                    <ol className="flex flex-col gap-2 text-sm">
                      {steps.map((step, index) => (
                        <li key={index} className="flex gap-3">
                          <span className="w-4 shrink-0 text-right text-muted-foreground tabular-nums">{index + 1}</span>
                          <span className="flex min-w-0 flex-col">
                            <span>{step.title}</span>
                            <span className="text-muted-foreground">{step.detail}</span>
                          </span>
                        </li>
                      ))}
                    </ol>
                    <p className="text-sm text-muted-foreground">
                      Replayed against both runs before it was published. Calling it involves no planning model.
                    </p>
                  </Section>
                )}
              </>
            ) : (
              <Section title="The one built-in tool">
                <p className="text-sm text-muted-foreground">
                  It asks a planning model for a typed workflow of reads, joins and comparisons, runs it, and remembers
                  what worked. Run the same workflow twice and it is published as a tool of your own.
                </p>
                <p className="text-sm text-muted-foreground">
                  Reads Sentry and GitHub through Sprites connectors, and a billing table on the Sprite.
                </p>
              </Section>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ConnectDialog({ mcp }: { mcp: StateResponse['mcp'] }) {
  const command = `claude mcp add --transport http personal-mcpizza ${mcp.url} --header "Authorization: Bearer ${mcp.token}"`;
  const config = JSON.stringify(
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
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <PlugIcon data-icon="inline-start" />
        Connect your MCP client
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Connect your own MCP client</DialogTitle>
          <DialogDescription>
            This is the same authenticated endpoint the chat uses. Tools you earn in this chat show up in your client
            as they are published.
          </DialogDescription>
        </DialogHeader>
        <CodeBlock size="sm">
          <CodeBlockHeader>
            <CodeBlockTitle>Claude Code</CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton value={command} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent wrap>{command}</CodeBlockContent>
        </CodeBlock>
        <CodeBlock size="sm">
          <CodeBlockHeader>
            <CodeBlockTitle>Any client, as JSON</CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton value={config} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent className="max-h-56">{config}</CodeBlockContent>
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
  openName,
  onOpenName,
}: {
  persona: Persona;
  tools: ToolInfo[];
  highlight: { names: readonly string[]; seq: number };
  running: ReadonlySet<string>;
  mcp: StateResponse['mcp'];
  /** The tool whose details are open. Owned by the chat so a message can open it too. */
  openName: string | undefined;
  onOpenName: (name: string | undefined) => void;
}) {
  // Look the tool up by name so the dialog follows catalog updates.
  const openTool = tools.find((tool) => tool.name === openName);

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
              className={cn('cursor-pointer font-mono', highlight.names.includes(tool.name) && ADDED)}
              render={<button type="button" aria-label={`How ${tool.name} works`} onClick={() => onOpenName(tool.name)} />}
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
            onOpen={() => onOpenName(tool.name)}
          />
        ))}
      </ItemGroup>

      <div className="hidden md:block">
        <ConnectDialog mcp={mcp} />
      </div>

      <ToolDetails tool={openTool} onClose={() => onOpenName(undefined)} />
    </aside>
  );
}
