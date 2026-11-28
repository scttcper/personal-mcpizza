import { ArrowUpIcon } from 'lucide-react';
import { memo, useEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group';
import { Message, MessageContent } from '@/components/ui/message';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller';
import { Spinner } from '@/components/ui/spinner';
import { Trace, TraceLine, TraceTitle } from '@/components/ui/trace';
import type { Persona, StateResponse } from '../src/shared/api.ts';
import { describeError, fetchState, streamChat } from './api.ts';
import { RichText } from './format.tsx';
import { initSession, reduceSession, type Entry } from './session.ts';
import { ToolCall } from './ToolCall.tsx';
import { ToolsPanel } from './ToolsPanel.tsx';
import { learnedTool } from './util.ts';

/** Slightly longer than the row-added animation in styles.css. */
const HIGHLIGHT_MS = 2700;

let localIds = 0;

const EntryView = memo(function EntryView({ entry, live }: { entry: Entry; live: boolean }) {
  switch (entry.kind) {
    case 'user':
      return (
        <Message align="end">
          <MessageContent>
            <Bubble align="end" variant="muted">
              <BubbleContent className="whitespace-pre-wrap">{entry.text}</BubbleContent>
            </Bubble>
          </MessageContent>
        </Message>
      );
    case 'assistant':
      return (
        <Message>
          <MessageContent>
            <Bubble variant="ghost">
              <BubbleContent>
                <RichText text={entry.text} />
              </BubbleContent>
            </Bubble>
          </MessageContent>
        </Message>
      );
    case 'tool':
      return <ToolCall item={entry} live={live} />;
    case 'error':
      return (
        <Message role="alert">
          <MessageContent>
            <Bubble variant="destructive">
              <BubbleContent>{entry.text}</BubbleContent>
            </Bubble>
          </MessageContent>
        </Message>
      );
  }
});

function Welcome({ examples, disabled, onPick }: { examples: string[]; disabled: boolean; onPick: (text: string) => void }) {
  return (
    <Empty className="flex-1">
      <EmptyHeader className="max-w-md">
        <EmptyTitle>This server starts with one tool</EmptyTitle>
        <EmptyDescription>
          Ask the same kind of question twice and it publishes a tool for that workflow. The tool appears in Your tools,
          and your next chat can call it directly.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="max-w-md text-wrap">
        {examples.map((example) => (
          <Button
            key={example}
            variant="outline"
            className="h-auto w-full justify-start py-2 text-left font-normal whitespace-normal"
            disabled={disabled}
            onClick={() => onPick(example)}
          >
            {example}
          </Button>
        ))}
      </EmptyContent>
    </Empty>
  );
}

function Suggestions({ examples, disabled, onPick }: { examples: string[]; disabled: boolean; onPick: (text: string) => void }) {
  return (
    <div className="scrollbar-none flex scroll-fade-x gap-2 overflow-x-auto overscroll-x-contain">
      {examples.map((example) => (
        <Button
          key={example}
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={disabled}
          onClick={() => onPick(example)}
        >
          {example}
        </Button>
      ))}
    </div>
  );
}

function Composer({ busy, onSend }: { busy: boolean; onSend: (text: string) => boolean }) {
  const [draft, setDraft] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // Do not pop a phone's keyboard over the page on load.
    if (!window.matchMedia('(pointer: coarse)').matches) inputRef.current?.focus();
  }, []);

  return (
    <form
      ref={formRef}
      onSubmit={(event) => {
        event.preventDefault();
        if (onSend(draft)) setDraft('');
      }}
    >
      <InputGroup>
        <InputGroupTextarea
          ref={inputRef}
          value={draft}
          placeholder="Ask about production errors"
          aria-label="Message"
          className="max-h-40 min-h-11 p-3"
          enterKeyHint="send"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              formRef.current?.requestSubmit();
            }
          }}
        />
        <InputGroupAddon align="block-end">
          <InputGroupButton
            type="submit"
            variant="default"
            size="icon-sm"
            className="ml-auto rounded-full"
            disabled={busy || !draft.trim()}
            aria-label="Send"
          >
            {busy ? <Spinner /> : <ArrowUpIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}

export function Chat({
  persona,
  initial,
  stale,
  streamRef,
}: {
  persona: Persona;
  initial: StateResponse;
  /** True while a persona switch or new chat is replacing this session. */
  stale: boolean;
  /** The in-flight chat request, owned by the app so it can cancel before a reload. */
  streamRef: RefObject<AbortController | null>;
}) {
  const [state, dispatch] = useReducer(reduceSession, initial, initSession);
  const { entries, streaming, tools, highlight } = state;

  useEffect(
    () => () => {
      streamRef.current?.abort();
      streamRef.current = null;
    },
    [streamRef],
  );

  useEffect(() => {
    if (highlight.names.length === 0) return;
    const timer = setTimeout(() => dispatch({ type: 'highlight-expired', seq: highlight.seq }), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlight]);

  const running = useMemo(() => {
    const names = new Set<string>();
    if (!streaming) return names;
    for (const entry of entries) {
      if (entry.kind === 'tool' && entry.status === 'running') names.add(entry.name);
    }
    return names;
  }, [entries, streaming]);

  /** Safety net: a tool was announced in a result but no `tools` event followed. */
  const refreshTools = async (added: string[], signal: AbortSignal) => {
    try {
      const fresh = await fetchState(persona, signal);
      dispatch({ type: 'event', event: { type: 'tools', tools: fresh.tools, added } });
    } catch {
      // The next state load picks the new tool up.
    }
  };

  const run = async (message: string, controller: AbortController) => {
    const learned = new Set<string>();
    let sawTools = false;
    let sawDone = false;
    try {
      for await (const event of streamChat({ persona, message }, controller.signal)) {
        dispatch({ type: 'event', event });
        if (event.type === 'item' && event.item.kind === 'tool') {
          const tool = learnedTool(event.item.result);
          if (tool) learned.add(tool.name);
        } else if (event.type === 'tools') {
          sawTools = true;
        } else if (event.type === 'done') {
          sawDone = true;
          break;
        }
      }
      if (!sawDone) dispatch({ type: 'fail', message: 'The connection closed before the response finished.' });
      if (learned.size > 0 && !sawTools) void refreshTools([...learned], controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) dispatch({ type: 'fail', message: describeError(error) });
    } finally {
      if (streamRef.current === controller) streamRef.current = null;
      if (!controller.signal.aborted) dispatch({ type: 'finish' });
    }
  };

  const send = (text: string): boolean => {
    const message = text.trim();
    if (!message || stale || streamRef.current) return false;
    const controller = new AbortController();
    streamRef.current = controller;
    dispatch({ type: 'send', id: `local-user-${++localIds}`, text: message });
    void run(message, controller);
    return true;
  };

  const busy = streaming || stale;
  // A running tool call already shows progress on its own line.
  const thinking = streaming && running.size === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row" inert={stale}>
      <ToolsPanel persona={persona} tools={tools} highlight={highlight} running={running} mcp={initial.mcp} />
      <section aria-label="Conversation" className="flex min-h-0 min-w-0 flex-1 flex-col">
        {entries.length === 0 ? (
          <Welcome examples={initial.examples} disabled={busy} onPick={send} />
        ) : (
          <MessageScrollerProvider autoScroll>
            <MessageScroller>
              <MessageScrollerViewport aria-label="Transcript">
                <MessageScrollerContent className="mx-auto w-full max-w-3xl gap-5 px-4 py-6">
                  {entries.map((entry) => (
                    <MessageScrollerItem key={entry.id} messageId={entry.id} scrollAnchor={entry.kind === 'user'}>
                      <EntryView entry={entry} live={entry.kind === 'tool' && streaming} />
                    </MessageScrollerItem>
                  ))}
                  {thinking && (
                    <MessageScrollerItem>
                      <Trace>
                        <TraceLine status="running" role="status">
                          <TraceTitle>Working</TraceTitle>
                        </TraceLine>
                      </Trace>
                    </MessageScrollerItem>
                  )}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>
        )}
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-4">
          {entries.length > 0 && <Suggestions examples={initial.examples} disabled={busy} onPick={send} />}
          <Composer busy={busy} onSend={send} />
        </div>
      </section>
    </div>
  );
}
