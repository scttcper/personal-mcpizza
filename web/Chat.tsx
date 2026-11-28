import { ArrowUpIcon, CheckIcon, ChevronDownIcon, PlusIcon } from 'lucide-react';
import { memo, useEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item';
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
import { cn } from '@/lib/utils';
import type { Persona, StateResponse } from '../src/shared/api.ts';
import { describeError, fetchState, streamChat } from './api.ts';
import { RichText } from './format.tsx';
import { allPrompts, guideState, stepsFor, type GuideAction } from './guide.ts';
import { initSession, reduceSession, type Entry } from './session.ts';
import { ShowToolContext } from './tool-details.ts';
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

/** The one thing to do next: send the suggested prompt, clear the chat, or change identity. */
function StepAction({
  action,
  variant,
  disabled,
  onAction,
}: {
  action: GuideAction;
  variant: 'default' | 'outline';
  disabled: boolean;
  onAction: (action: GuideAction) => void;
}) {
  return (
    <Button
      variant={variant}
      size="sm"
      className="h-auto min-h-7 w-fit max-w-full justify-start py-1 text-left whitespace-normal"
      disabled={disabled}
      onClick={() => onAction(action)}
    >
      {action.kind === 'new-chat' && <PlusIcon data-icon="inline-start" />}
      {action.kind === 'prompt' ? action.text : action.kind === 'new-chat' ? 'New chat' : `Sign in as the ${action.to}`}
    </Button>
  );
}

/** What an empty chat shows: the whole walkthrough, with the current step ready to run. */
function Walkthrough({
  persona,
  step,
  action,
  disabled,
  onAction,
}: {
  persona: Persona;
  step: number;
  action: GuideAction;
  disabled: boolean;
  onAction: (action: GuideAction) => void;
}) {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-5 overflow-y-auto px-4 py-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">How this demo works</h2>
        <p className="text-sm text-muted-foreground">
          You are signed in as the {persona}. Follow the steps, or ask your own question about production errors.
        </p>
      </div>
      <ItemGroup className="gap-1">
        {stepsFor(persona).map((item, index) => (
          <Item
            key={item.title}
            role="listitem"
            size="sm"
            variant={index === step ? 'muted' : 'default'}
            className={cn('items-start', index > step && 'opacity-50')}
            aria-current={index === step ? 'step' : undefined}
          >
            <ItemMedia className="w-5 text-muted-foreground tabular-nums">
              {index < step ? <CheckIcon className="size-4" aria-label="Done" /> : index + 1}
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{item.title}</ItemTitle>
              <ItemDescription className="line-clamp-none">{item.detail}</ItemDescription>
              {index === step && (
                <div className="mt-1.5">
                  <StepAction action={action} variant="default" disabled={disabled} onAction={onAction} />
                </div>
              )}
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
}

/** Above the composer once a chat is under way: the current step and its action. */
function NextStep({
  persona,
  step,
  action,
  disabled,
  onAction,
}: {
  persona: Persona;
  step: number;
  action: GuideAction;
  disabled: boolean;
  onAction: (action: GuideAction) => void;
}) {
  const steps = stepsFor(persona);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <p className="text-sm text-muted-foreground">
        <span className="tabular-nums">
          Step {step + 1} of {steps.length}:
        </span>{' '}
        {steps[step]?.title}
      </p>
      <StepAction action={action} variant="outline" disabled={disabled} onAction={onAction} />
    </div>
  );
}

function Composer({
  busy,
  prompts,
  onSend,
}: {
  busy: boolean;
  /** Every prompt on offer for this identity, for people who want to skip around. */
  prompts: string[];
  onSend: (text: string) => boolean;
}) {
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
          <DropdownMenu>
            <DropdownMenuTrigger render={<InputGroupButton variant="ghost" size="sm" />}>
              Example prompts
              <ChevronDownIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="w-auto max-w-[min(34rem,calc(100vw-2rem))]">
              {prompts.map((prompt) => (
                <DropdownMenuItem key={prompt} disabled={busy} onClick={() => onSend(prompt)}>
                  {prompt}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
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
  onNewChat,
  onPersona,
}: {
  persona: Persona;
  initial: StateResponse;
  /** True while a persona switch or new chat is replacing this session. */
  stale: boolean;
  /** The in-flight chat request, owned by the app so it can cancel before a reload. */
  streamRef: RefObject<AbortController | null>;
  onNewChat: () => void;
  onPersona: (persona: Persona) => void;
}) {
  const [state, dispatch] = useReducer(reduceSession, initial, initSession);
  const { entries, streaming, tools, highlight } = state;
  const [openTool, setOpenTool] = useState<string>();
  // The page was loaded while a turn was still running on the server (a refresh, or a
  // switch away and back). Poll until it has been saved, then show its result.
  const [catchingUp, setCatchingUp] = useState(initial.busy);

  useEffect(() => {
    if (!catchingUp) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const fresh = await fetchState(persona);
        if (cancelled) return;
        if (!fresh.busy) {
          dispatch({ type: 'reload', state: fresh });
          setCatchingUp(false);
          return;
        }
      } catch {
        // Try again on the next tick.
      }
      if (!cancelled) timer = setTimeout(check, 1500);
    };
    timer = setTimeout(check, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [catchingUp, persona]);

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
        } else if (event.type === 'tools' && event.added.length > 0) {
          // Every turn opens with the current list; only one that adds a tool counts here.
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
    if (!message || stale || catchingUp || streamRef.current) return false;
    const controller = new AbortController();
    streamRef.current = controller;
    dispatch({ type: 'send', id: `local-user-${++localIds}`, text: message });
    void run(message, controller);
    return true;
  };

  const busy = streaming || stale || catchingUp;
  const guide = guideState({ persona, guide: initial.guide, runs: initial.runs, tools, entries });
  const act = (action: GuideAction) => {
    if (action.kind === 'prompt') send(action.text);
    else if (action.kind === 'new-chat') onNewChat();
    else onPersona(action.to);
  };
  // A running tool call already shows progress on its own line.
  const thinking = (streaming && running.size === 0) || catchingUp;

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row" inert={stale}>
      <ToolsPanel
        persona={persona}
        tools={tools}
        highlight={highlight}
        running={running}
        mcp={initial.mcp}
        openName={openTool}
        onOpenName={setOpenTool}
      />
      <section aria-label="Conversation" className="flex min-h-0 min-w-0 flex-1 flex-col">
        {entries.length === 0 && !catchingUp ? (
          <Walkthrough persona={persona} step={guide.step} action={guide.action} disabled={busy} onAction={act} />
        ) : (
          // Follow the reply while it streams. Afterwards, expanding a call must not move the view.
          <MessageScrollerProvider autoScroll={streaming}>
            <ShowToolContext value={setOpenTool}>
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
            </ShowToolContext>
          </MessageScrollerProvider>
        )}
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-4">
          {entries.length > 0 && (
            <NextStep persona={persona} step={guide.step} action={guide.action} disabled={busy} onAction={act} />
          )}
          <Composer busy={busy} prompts={allPrompts(initial.guide)} onSend={send} />
        </div>
      </section>
    </div>
  );
}
