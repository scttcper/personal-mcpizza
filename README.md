# <img src="web/public/favicon.svg" width="30" align="top" alt="" /> Personal MCPizza

An MCP server that starts with **one tool** and learns new ones as you work.

Ask a question and the built-in `investigate` tool plans and runs it across Sentry, billing
and GitHub. Ask the same kind of question a second time and the server publishes a private
tool for that workflow. Your next chat calls it directly against fresh data, with no
planning model in the loop.

**Live demo:** https://personal-mcpizza-jdt.sprites.app

**37-second explainer:** [watch it](https://personal-mcpizza-jdt.sprites.app/demo/), or grab the
[MP4](web/public/demo/personal-mcpizza-demo.mp4). It is an animation in the style of 90s clip
art, drawn in SVG and rendered by [`scripts/render-demo.mjs`](scripts/render-demo.mjs).

Built for [Fly.io Hacksgiving 2026](https://fly.io/hacksgiving/). It runs on a Fly.io Sprite and
reads everything through Sprites connectors.

## Try it

1. Open the demo and pick who to sign in as: the **Founder** or the **Engineer**. Each has its
   own private tools. **Your tools (1)** lists only `investigate`.
2. Ask the first suggested question, for example *Which bugs affected paid accounts in the last
   24 hours?*
3. Ask it again for a different window. A second tool appears in the panel, with `hours` as
   its input because that is what changed between your two questions.
4. Start a **New chat** and ask about a third window. The model calls your new tool directly.
5. Sign in as the other identity. Their catalog is separate and they cannot see or call yours.

The page walks you through these steps and tracks them from real state: the runs on record,
the live tool list and the calls in the chat. **Start over** wipes both identities so you can
run it again. Every browser gets its own workspace, so your catalog is yours.

## How it learns

1. **Plan.** `investigate(question)` asks a planning model for a typed workflow: connector
   reads plus joins, groupings and comparisons ([`src/workflow/schema.ts`](src/workflow/schema.ts)).
   The model sees operation schemas and the shapes of your earlier plans. It never sees data.
2. **Run.** The executor performs the reads through the connector gateway and returns rows
   with evidence links ([`src/workflow/executor.ts`](src/workflow/executor.ts)).
3. **Record.** The run is stored with its operations, parameters and the minimal rows each
   read returned. A retry of the same question counts once.
4. **Recognize.** Each plan has a signature that ignores parameter values, step names, step
   order and column aliases ([`src/workflow/signature.ts`](src/workflow/signature.ts)). Two
   runs with one signature are a repeated investigation.
5. **Publish.** Parameters that differed between the two runs become required inputs, and
   everything the runs shared stays fixed. The definition is replayed against the rows from
   both runs and must reproduce both results. Then it is committed to SQLite under a unique
   key on owner and signature, and the owner's live MCP sessions get
   `notifications/tools/list_changed` ([`src/learner/learner.ts`](src/learner/learner.ts)).

## What is real

Nothing in the chat page is scripted. The chat handler is an ordinary MCP client: it
connects to this server's authenticated `/mcp` endpoint, fills the panel from `tools/list`,
refreshes on `notifications/tools/list_changed`, and sends every model-selected call through
`tools/call`. You can point your own MCP client at the same endpoint. The demo page shows
the URL and bearer token for the identity you are using.

## Connectors

Provider reads go through the [Sprites connector gateway](https://docs.fly.io/sprites/concepts/connectors).
The Sprite holds no provider credentials.

| Connector | Used for |
| --- | --- |
| Sentry | Error events, counts and stack frames from a test project |
| GitHub | Open pull requests and their changed files in [`mcpizza-demo-app`](https://github.com/scttcper/mcpizza-demo-app) |
| Model provider | The planner and the chat model |

Billing data (which accounts pay, and for what plan) is a small seeded SQLite table on the
Sprite. The Sentry project is fed synthetic errors by [`src/seed/traffic.ts`](src/seed/traffic.ts)
so the demo always has recent data.

## Stack

TypeScript on Bun, [Hono](https://hono.dev), `@hono/mcp` with MCP SDK v1 Streamable HTTP
sessions, Zod 4 and Drizzle on `bun:sqlite`. The front end is React 19 on
[shadcn/ui](https://ui.shadcn.com) with Base UI primitives and Tailwind v4, built by Vite. The
conversation uses shadcn's chat components (message scroller, bubbles, trace lines for tool calls).

## Development

```bash
pnpm install
cp .env.example .env
pnpm run build:web
pnpm run dev
```

For front-end work, `pnpm run dev:web` starts Vite with `/api` and `/mcp` proxied to the server,
and `bun scripts/mock-api.ts` serves the built page against canned data on port 8787.

```bash
pnpm test
```

The gateway only answers requests from a running Sprite, so local development needs the
direct `*_BASE_URL` and token overrides in `.env.example`. Never commit them.

## Deploy

```bash
./scripts/deploy.sh
```
