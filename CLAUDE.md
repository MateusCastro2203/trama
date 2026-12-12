# Trama

Personal study project: a bot platform built in stages to understand the architecture.
Desktop app (Electron shell + local Node core). Bots run on subscription CLIs (`claude` today).
Obsidian project note: `Projetos/Trama/Trama.md`.

## Rules

- Code identifiers and core error messages in English. Window text in Portuguese and English. Docs in Portuguese.
- Subscription login only: never an API key or token.
- Synthetic or personal data only; no corporate data or connectors.
- An MCP server command comes only from `config/mcp-servers.json`, never from the API or the window.
- A sensitive tool runs only after its `tool.approved` event is on disk. Only the window token can approve.
- The window is dark only, in black, grey and silver. Drawings (black hole, avatars) are SVG made here: no image from outside.
- Commit and push only when Mateus asks.
- Test first. Automatic tests never call the real CLI; real tests are opt-in (`TRAMA_LIVE=1`).

## Layout

| Path | Role |
|---|---|
| `desktop/` | Electron shell: starts the core, opens the window |
| `src/api` | HTTP API + SSE; `main.ts` wires everything |
| `src/harness` | owns every turn, root and child; decides which bot a message is for (`address.ts`) |
| `src/gateway` | the MCP server engines see: turn tokens, connectors, internal tools, approval of sensitive calls |
| `src/registry` | bots (`bots.json`), group threads (`threads.json`) and the MCP catalog |
| `src/drivers` | one driver per engine (`claude`, `fake`) |
| `src/router` | model table (`models.yaml`), task classifier, model choice |
| `src/team` | the example team: install, cost of a request, rubric, comparison |
| `scripts/` | `compare-team.ts`: team in auto against fixed on the largest model |
| `src/core` | events, bus, NDJSON store, fold |
| `web/` | React window |
| `docs/specs`, `docs/plans` | design spec; one plan per stage |
| `docs/mockups` | static HTML sketches of the window, approved before the code |

## Commands

```
pnpm test            # all automatic tests
pnpm typecheck
pnpm build:web
TRAMA_LIVE=1 pnpm test tests/gateway/gateway.live.test.ts   # real claude CLI, spends quota
TRAMA_LIVE=1 pnpm test tests/gateway/group.live.test.ts     # two bots in one thread, two haiku turns
pnpm compare-team    # real claude CLI, 7 turns on fable: spends quota
```

## Known traps

- A session of the claude CLI can be resumed with another `--model`; that is why the router changes model without losing the conversation.
- Scores in `config/models.yaml` are mostly estimates. A number is called a benchmark only when its `source` names one.
- `claude --resume` ignores a new `--system-prompt`: a session belongs to one set of instructions.
- The CLI cuts an MCP tool call whose plain JSON answer takes over 60 s; the gateway answers as an event stream with keep-alive.
- Electron and the real `claude` do not run inside the sandbox.
- A bot's id comes from its name. A team is installed in dependency order so each bot is told the ids the others really got.
- A group thread (`g-<slug>`) is registered; a `dm-<bot>` thread is not. In a group, each bot has its own engine session and reads the others with `read_thread`: the conversation is never pasted into its prompt.
- `threads.changed` on the SSE stream is a named frame, not an event: it is never stored.
- A fake-engine reply that must match inside a group thread cannot anchor on `^` alone: the prompt may start with the unseen-messages line.
- Isolated app run: `TRAMA_HOME=<dir> ./node_modules/.bin/electron --user-data-dir=<dir> <script>`.
- A new data folder starts with Tars alone. Tests that need bots on the fake engine start the core with `TRAMA_DEFAULT_BOTS=tests/fixtures/default-bots.json`.
- `web/src/styles.css` keeps the class names the tests query (`.bot`, `.bot-name`, `.message`, `.author`, `.tool`, `.approval`, `.request-total`, `.team-note`): restyle, do not rename.
- The project was formerly Cookies-Bot. `tests/naming.test.ts` fails if the old name comes back outside old plans, reports and the data-folder migration (`src/core/migrate-home.ts`).
