import { PlusIcon } from 'lucide-react';
import { Suspense, use, useRef, useState, useTransition, type RefObject } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { Persona, StateResponse } from '../src/shared/api.ts';
import { describeError, fetchState, newChat } from './api.ts';
import { Chat } from './Chat.tsx';

const PERSONA_OPTIONS = [
  { id: 'founder', label: 'Founder' },
  { id: 'engineer', label: 'Engineer' },
] as const satisfies readonly { id: Persona; label: string }[];

const PERSONA_KEY = 'personal-mcpizza:persona';

const toPersona = (value: unknown): Persona | undefined => PERSONA_OPTIONS.find((option) => option.id === value)?.id;

function readStoredPersona(): Persona {
  try {
    return toPersona(localStorage.getItem(PERSONA_KEY)) ?? 'founder';
  } catch {
    return 'founder';
  }
}

function storePersona(persona: Persona): void {
  try {
    localStorage.setItem(PERSONA_KEY, persona);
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

function Header({
  persona,
  pending,
  onPersona,
  onNewChat,
}: {
  persona: Persona;
  pending: boolean;
  onPersona: (persona: Persona) => void;
  onNewChat: () => void;
}) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b px-4">
      <h1 className="text-sm font-semibold whitespace-nowrap">Personal MCPizza</h1>
      {pending && <Spinner className="text-muted-foreground" />}
      <div className="ml-auto flex items-center gap-2">
        <span className="text-sm text-muted-foreground max-sm:hidden">Signed in as</span>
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
          {PERSONA_OPTIONS.map((option) => (
            <ToggleGroupItem
              key={option.id}
              value={option.id}
              className="aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary/90"
            >
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Button variant="outline" size="sm" aria-label="New chat" onClick={onNewChat}>
          <PlusIcon data-icon="inline-start" />
          <span className="max-sm:hidden">New chat</span>
        </Button>
      </div>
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
}: {
  load: Load;
  pending: boolean;
  streamRef: RefObject<AbortController | null>;
  onRetry: () => void;
}) {
  const result = use(load.promise);
  if (!result.ok) return <LoadFailed error={result.error} retrying={pending} onRetry={onRetry} />;
  return <Chat persona={load.persona} initial={result.state} stale={pending} streamRef={streamRef} />;
}

let firstLoad: Load | undefined;

/**
 * The first request also establishes the session cookie, so it must be sent exactly once
 * even when StrictMode runs state initializers twice.
 */
function initialLoad(persona: Persona): Load {
  firstLoad ??= startLoad(persona, 'resume');
  return firstLoad;
}

export function App() {
  const [persona, setPersona] = useState(readStoredPersona);
  const [load, setLoad] = useState(() => initialLoad(persona));
  const [pending, startTransition] = useTransition();
  const streamRef = useRef<AbortController | null>(null);

  // Inside a transition the current session stays on screen until the next one has loaded.
  const open = (next: Persona, mode: 'resume' | 'new-chat') => {
    streamRef.current?.abort();
    streamRef.current = null;
    startTransition(() => setLoad(startLoad(next, mode)));
  };

  const choosePersona = (next: Persona) => {
    if (next === persona) return;
    setPersona(next);
    storePersona(next);
    open(next, 'resume');
  };

  return (
    <div className="flex h-dvh flex-col">
      <Header persona={persona} pending={pending} onPersona={choosePersona} onNewChat={() => open(persona, 'new-chat')} />
      <Suspense fallback={<Connecting />}>
        <Session key={load.id} load={load} pending={pending} streamRef={streamRef} onRetry={() => open(load.persona, 'resume')} />
      </Suspense>
    </div>
  );
}
