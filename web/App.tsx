import { ChevronRightIcon, PlayIcon, PlusIcon, RotateCcwIcon } from 'lucide-react';
import { Suspense, use, useRef, useState, useTransition, type RefObject } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import type { Persona, StateResponse } from '../src/shared/api.ts';
import { describeError, fetchState, newChat, resetDemo } from './api.ts';
import { Chat } from './Chat.tsx';
import { PizzaMark, Wordmark } from './PizzaMark.tsx';

const IDENTITIES = [
  {
    id: 'founder',
    label: 'Founder',
    about: 'Which bugs are hurting paying customers? Reads Sentry and billing.',
  },
  {
    id: 'engineer',
    label: 'Engineer',
    about: 'Which errors come from code in my open pull requests? Reads Sentry and GitHub.',
  },
] as const satisfies readonly { id: Persona; label: string; about: string }[];

const PERSONA_KEY = 'personal-mcpizza:persona';

const toPersona = (value: unknown): Persona | undefined => IDENTITIES.find((identity) => identity.id === value)?.id;

/** Null until the visitor has picked who to sign in as. */
function readStoredPersona(): Persona | null {
  try {
    return toPersona(localStorage.getItem(PERSONA_KEY)) ?? null;
  } catch {
    return null;
  }
}

function storePersona(persona: Persona | null): void {
  try {
    if (persona) localStorage.setItem(PERSONA_KEY, persona);
    else localStorage.removeItem(PERSONA_KEY);
  } catch {
    // Storage is unavailable (private mode, blocked site data); the choice lasts for this visit.
  }
}

type LoadResult = { ok: true; state: StateResponse } | { ok: false; error: string };

/** One request for a persona's session. The promise never rejects, so `use` needs no error boundary. */
interface Load {
  id: number;
  persona: Persona;
  promise: Promise<LoadResult>;
}

let loadIds = 0;

function startLoad(persona: Persona, mode: 'resume' | 'new-chat'): Load {
  const request = mode === 'new-chat' ? newChat(persona) : fetchState(persona);
  return {
    id: ++loadIds,
    persona,
    promise: request.then(
      (state): LoadResult => ({ ok: true, state }),
      (error: unknown): LoadResult => ({ ok: false, error: describeError(error) }),
    ),
  };
}

/** Tool names that appear beside the mark in the opening dialog, one per lit slice. */
const PREVIEW_TOOLS = [
  { name: 'investigate', params: 'question' },
  { name: 'paid_customer_impact', params: 'hours' },
  { name: 'export_error_trend', params: 'hours' },
];
const PREVIEW_STAGGER_MS = 800;

/**
 * The first thing a visitor sees. The mark lights a slice as each tool name appears,
 * which is the whole idea in two seconds; then they choose who to be.
 */
function IdentityPicker({ open, onPick }: { open: boolean; onPick: (persona: Persona) => void }) {
  return (
    <Dialog open={open} disablePointerDismissal>
      <DialogContent showCloseButton={false} className="gap-0 overflow-hidden p-0 sm:max-w-xl">
        <div aria-hidden="true" className="flex items-center gap-6 border-b bg-muted/40 px-6 py-6 max-sm:gap-4 max-sm:px-4">
          <PizzaMark
            detailed
            filled={PREVIEW_TOOLS.length}
            animateFrom={1}
            stagger={PREVIEW_STAGGER_MS}
            className="size-28 max-sm:size-20"
          />
          <div className="flex min-w-0 flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">Your tools</span>
            <ul className="flex flex-col gap-1.5 font-mono text-sm max-sm:text-xs">
              {PREVIEW_TOOLS.map((tool, index) => (
                <li
                  key={tool.name}
                  className={cn('flex items-center gap-2', index > 0 && 'animate-rise-in motion-reduce:animate-none')}
                  style={index > 0 ? { animationDelay: `${index * PREVIEW_STAGGER_MS}ms` } : undefined}
                >
                  <span className="size-2 shrink-0 rounded-[2px] bg-brand" />
                  <span className="truncate">
                    {tool.name}
                    <span className="text-muted-foreground">({tool.params})</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div className="flex flex-col gap-5 p-6 max-sm:p-4">
          <DialogHeader>
            <DialogTitle className="text-xl">
              <Wordmark />
            </DialogTitle>
            <DialogDescription className="text-base text-pretty">
              An MCP server that starts with one tool. Ask the same kind of question twice and it becomes a tool of
              your own.
            </DialogDescription>
            <a
              href="/demo/"
              target="_blank"
              rel="noreferrer"
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'mt-1 w-fit')}
            >
              <PlayIcon data-icon="inline-start" />
              Watch the 37-second demo
            </a>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium">Sign in as</p>
            <ItemGroup className="gap-2">
              {IDENTITIES.map((identity) => (
                <Item
                  key={identity.id}
                  variant="outline"
                  size="sm"
                  className="cursor-pointer text-left hover:bg-muted"
                  render={<button type="button" onClick={() => onPick(identity.id)} />}
                >
                  <ItemContent>
                    <ItemTitle>{identity.label}</ItemTitle>
                    <ItemDescription className="line-clamp-none">{identity.about}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <ChevronRightIcon className="size-4 text-muted-foreground" />
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          </div>
          <p className="text-xs text-muted-foreground">
            Each identity keeps its own private tools. Runs on a Fly.io Sprite and reads Sentry and GitHub through
            Sprites connectors.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function StartOver({ onReset }: { onReset: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      await onReset();
      setOpen(false);
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <Button variant="ghost" size="sm" aria-label="Start over" onClick={() => setOpen(true)}>
        <RotateCcwIcon data-icon="inline-start" />
        <span className="max-md:hidden">Start over</span>
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Start the demo over?</AlertDialogTitle>
            <AlertDialogDescription>
              Both identities forget the tools they learned and their chats are cleared. You will pick an identity
              again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button variant="destructive" disabled={pending} onClick={confirm}>
              {pending && <Spinner data-icon="inline-start" />}
              Start over
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Header({
  persona,
  pending,
  onPersona,
  onNewChat,
  onReset,
}: {
  persona: Persona | null;
  pending: boolean;
  onPersona: (persona: Persona) => void;
  onNewChat: () => void;
  onReset: () => Promise<void>;
}) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b px-4">
      <h1 className="flex items-center gap-2 text-sm">
        <PizzaMark slices={6} className="size-5" />
        <Wordmark />
      </h1>
      {pending && <Spinner className="text-muted-foreground" />}
      {persona && (
        <div className="ml-auto flex items-center gap-2">
          <span className="text-sm text-muted-foreground max-md:hidden">Signed in as</span>
          <ToggleGroup
            aria-label="Signed in as"
            variant="outline"
            size="sm"
            spacing={0}
            value={[persona]}
            onValueChange={(value) => {
              // Clicking the active identity would clear the group; keep one selected.
              const next = toPersona(value[0]);
              if (next) onPersona(next);
            }}
          >
            {IDENTITIES.map((identity) => (
              <ToggleGroupItem
                key={identity.id}
                value={identity.id}
                className="aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary/90"
              >
                {identity.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Button variant="outline" size="sm" aria-label="New chat" onClick={onNewChat}>
            <PlusIcon data-icon="inline-start" />
            <span className="max-sm:hidden">New chat</span>
          </Button>
          <StartOver onReset={onReset} />
        </div>
      )}
    </header>
  );
}

function Connecting() {
  return (
    <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
      <Spinner />
      Connecting to your MCP server
    </div>
  );
}

function LoadFailed({ error, retrying, onRetry }: { error: string; retrying: boolean; onRetry: () => void }) {
  return (
    <div className="mx-auto flex w-full max-w-lg flex-1 flex-col items-start justify-center gap-3 px-4">
      <Alert variant="destructive">
        <AlertTitle>Could not load your session</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
      <Button variant="outline" size="sm" disabled={retrying} onClick={onRetry}>
        {retrying && <Spinner data-icon="inline-start" />}
        Retry
      </Button>
    </div>
  );
}

function Session({
  load,
  pending,
  streamRef,
  onRetry,
  onNewChat,
  onPersona,
}: {
  load: Load;
  pending: boolean;
  streamRef: RefObject<AbortController | null>;
  onRetry: () => void;
  onNewChat: () => void;
  onPersona: (persona: Persona) => void;
}) {
  const result = use(load.promise);
  if (!result.ok) return <LoadFailed error={result.error} retrying={pending} onRetry={onRetry} />;
  return (
    <Chat
      persona={load.persona}
      initial={result.state}
      stale={pending}
      streamRef={streamRef}
      onNewChat={onNewChat}
      onPersona={onPersona}
    />
  );
}

let firstLoad: Load | undefined;

/**
 * The first request also establishes the session cookie, so it must be sent exactly once
 * even when StrictMode runs state initializers twice.
 */
function initialLoad(persona: Persona | null): Load | null {
  if (!persona) return null;
  firstLoad ??= startLoad(persona, 'resume');
  return firstLoad;
}

export function App() {
  const [persona, setPersona] = useState(readStoredPersona);
  const [load, setLoad] = useState(() => initialLoad(persona));
  const [pending, startTransition] = useTransition();
  const streamRef = useRef<AbortController | null>(null);

  const stopStream = () => {
    streamRef.current?.abort();
    streamRef.current = null;
  };

  // Inside a transition the current session stays on screen until the next one has loaded.
  const open = (next: Persona, mode: 'resume' | 'new-chat') => {
    stopStream();
    startTransition(() => setLoad(startLoad(next, mode)));
  };

  const choosePersona = (next: Persona) => {
    if (next === persona) return;
    setPersona(next);
    storePersona(next);
    open(next, 'resume');
  };

  const reset = async () => {
    // The server refuses while a reply is running. Ask first, so a refusal leaves the
    // chat exactly as it was instead of cut off from its own stream.
    await resetDemo();
    stopStream();
    storePersona(null);
    setPersona(null);
    setLoad(null);
  };

  return (
    <div className="flex h-dvh flex-col">
      <Header
        persona={persona}
        pending={pending}
        onPersona={choosePersona}
        onNewChat={() => persona && open(persona, 'new-chat')}
        onReset={reset}
      />
      {load ? (
        <Suspense fallback={<Connecting />}>
          <Session
            key={load.id}
            load={load}
            pending={pending}
            streamRef={streamRef}
            onRetry={() => open(load.persona, 'resume')}
            onNewChat={() => open(load.persona, 'new-chat')}
            onPersona={choosePersona}
          />
        </Suspense>
      ) : (
        <div className="flex-1" />
      )}
      <IdentityPicker open={persona === null} onPick={choosePersona} />
    </div>
  );
}
