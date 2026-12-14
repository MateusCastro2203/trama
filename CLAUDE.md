# Trama

Personal study project: a bot platform built in stages to understand the architecture.
Desktop app (Electron shell + local Node core). Bots run on subscription CLIs (`claude` today).
Obsidian project note: `Projetos/Trama/Trama.md`.

## Rules

- Code identifiers and core error messages in English. Window text in Portuguese and English. Docs in Portuguese.
- Subscription login only: never an API key or token.
- Synthetic or personal data only; no corporate data or connectors.
- An MCP server command comes from `config/mcp-servers.json` or from the person, confirmed in a native box of the shell. The page and the window token alone can never add one: `POST /mcp-servers` takes the shell's secret (`TRAMA_SHELL_TOKEN`), which the page never receives.
- A sensitive tool runs only after its `tool.approved` event is on disk. Only the window token can approve.
- The window is dark only, in black, grey and silver. Drawings (black hole, avatars) are SVG made here: no image from outside.
- Commit and push only when Mateus asks.
- Test first. Automatic tests never call the real CLI; real tests are opt-in (`TRAMA_LIVE=1`).

## Layout

| Path | Role |
|---|---|
| `desktop/` | Electron shell: starts the core, opens the window; `runtime.mjs`: how the core is started, engine `PATH`, log file; `mcp-confirm.mjs`: the native box that confirms a new MCP server; `extras.mjs`: system notices, open-at-login and opening the data folder |
| `src/api` | HTTP API + SSE; `main.ts` wires everything |
| `src/harness` | owns every turn, root and child; decides which bot a message is for (`address.ts`) |
| `src/gateway` | the MCP server engines see: turn tokens, connectors, internal tools, approval of sensitive calls |
| `mcp-servers/` | the connectors that come with the app: `notes` (the sample, self-contained), `notebook`, `tasks`, `clock`, `clipboard`, `notify`, `open`, `tables`, `git`, `web`, `files`, `shell`; `lib/`: the shared loop, the one-folder guard, the workspace tree and the web rules |
| `src/registry` | bots (`bots.json`), group threads (`threads.json`), the MCP catalog and the servers the person added (`user-mcp.ts`, kept in `<home>/mcp-servers.json`); `profile.ts`: about the person, rules for every bot and limits (`<home>/settings.json`) |
| `src/schedule` | schedules: `when.ts` (once / weekly / every, next time, missed count), `schedules.ts` (`<home>/schedules.json`), `scheduler.ts` (the tick, skips, pauses, run now), `turn-ends.ts` (how a run ended, from the events) |
| `src/drivers` | one driver per engine (`claude`, `fake`) |
| `src/router` | model table (`models.yaml`), task classifier, model choice |
| `src/team` | the example team: install, cost of a request, rubric, comparison; `spending.ts`: what each bot used, summed from the events; `transfer.ts`: the export file and the import of bots |
| `scripts/` | `compare-team.ts`: team in auto against fixed on the largest model; `package-app.ts` and `make-icon.mjs`: the installable app |
| `src/package` | the closed list of files that go into the app (`stage.ts`) |
| `src/core` | events, bus, NDJSON store, fold; `data.ts`: what is on disk and the conversations no bot owns |
| `web/` | React window; `components/settings/`: the settings, one file per section; `connector-input.ts`: a pasted command line or `mcpServers` JSON turned into command, arguments and variables |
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
pnpm build:core      # the core as one file: dist/core/main.mjs
pnpm package         # out/Trama-darwin-<arch>/Trama.app (TRAMA_ARCH=x64 for Intel)
pnpm dmg             # out/Trama-<version>-<arch>.dmg + SHA-256, from the packaged app
TRAMA_PACKAGE=1 pnpm test tests/package/app.package.test.ts   # builds and opens the real app, isolated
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
- Packaged, the core runs on the app's binary with `ELECTRON_RUN_AS_NODE=1`. The core deletes that variable from its own environment at start; only an MCP server whose catalog command is `node` gets it back. An engine CLI must never inherit it.
- `dist/core/main.mjs` and `src/api/main.ts` are both two folders under the root on purpose: the core finds `config/` and `mcp-servers/` the same way in both.
- A new file the app needs at run time must be added to `src/package/stage.ts`, or the packaged app opens without it. No asar: the core starts processes from files inside the app.
- `open` from a terminal hands the app the terminal's `PATH`: it does not imitate Finder. To test the Finder case, start `Trama.app/Contents/MacOS/Trama` with `PATH=/usr/bin:/bin`.
- The packaged app writes the core's stderr to `<userData>/logs/core.log`; unpackaged runs write it too, under their own `--user-data-dir`.
- The MCP catalog is one object changed in place (`UserMcpServers.entries`): the registry, the gateway and the connector pool all read it live, so a server added or removed needs no restart.
- The whole path from the page's request to the core (`createMcpAdder` in `desktop/mcp-confirm.mjs`) is a plain function with `fetch` and the box injected: test it there, not through Electron.
- What the native box shows is what is stored and run: neither the shell nor the core trims or rewrites a command, argument or variable. A check that would change the text belongs before the box, as a refusal.
- The values of a server's variables never go back to the page (`envNames` only); the file is mode 0600.
- A native dialog cannot be clicked from a test: a script that drives the app replaces `dialog.showMessageBox` before importing `desktop/main.mjs`.
- A pasted command line is never read the way a shell would: `connector-input.ts` refuses pipes, `$VAR`, `~` and wildcards instead of expanding them, because the core starts the program with no shell.
- Window-only choices (language, send key, notices, tool calls shown, text size, chat width) live in the window's `localStorage`, under the app's `userData`, not in `TRAMA_HOME`.
- A system notice names the bot and what happened, never text from the conversation; the shell shows none while the window is in front.
- Open-at-login exists only in the packaged app. Never call `app.setLoginItemSettings` from a test or a drive script: it changes the person's real login items.
- The profile's texts are appended to every bot's instructions at each turn. An empty profile leaves them byte-identical on purpose; any change to the texts changes the instructions hash, so every bot starts a new engine session.
- The page asks the shell to open a place by name (`home`, `models`, `log`), never by path: the shell gets the path from the core or from itself.
- Only a conversation with no owner can be deleted (`DELETE /data/orphans`): no live bot's `dm-<bot>`, no registered group.
- Hiding tool calls (`showTools` off) never hides a call that waits for approval.
- The conversation's width and text size are CSS variables on `.app` (`--chat-width`, `--chat-text`): do not write `760px` or `16.5px` again.
- Spending is never shown as money: tokens, and tokens times the table's cost weight. It is summed from the conversations on disk at each request; a deleted conversation leaves the sum.
- An export file never holds a conversation or the value of a connector's variable. Importing creates bots only: a connector of the file is added by the person through the same native box, one at a time.
- A text function in `web/src/i18n` takes plain values (text, number), never a list: `tests/web/i18n.test.ts` calls every one with a string.
- The text of the "Privacy and about" section is a set of promises: when a change makes the app send, keep or show something new, that text changes in the same commit.
- The version shown comes from the core (`GET /about`, read from `package.json`), not from Electron's `app.getVersion()`, which is Electron's own version when unpackaged.
- A built-in connector's tool that deletes, leaves the app or exposes what was copied is listed in `alwaysAsk` of `config/mcp-servers.json`: it waits for approval whatever the bot's marks say. Do not leave that to `sensitiveTools`.
- `home:<name>` in the built-in catalog is a path inside the data folder; only the built-in catalog has it.
- The app's own servers (`mcp-servers/*.mjs`, loop in `mcp-servers/lib/serve.mjs`) call system programs by fixed path with arguments, never through a shell, and never put a model's text inside a script. Tests point `SYSTEM_BIN_DIR` at stand-ins: no test touches the real clipboard, shows a notice or opens anything.
- A `ToolError` message is written for the model; any other error of an own server is answered as "the tool failed", because it could name a path.
- `web` is the only own server that connects to the internet. Its rules are in `mcp-servers/lib/web.mjs`: a name is resolved, every address must be public, and the request goes to the address that was checked, at each redirect. Tests give it a stand-in network; no automatic test reaches the internet.
- Bots get a shell and files through the `shell` and `files` connectors, never through the engine's own tools (`--tools ''` stays): only a call that crosses the gateway can be shown and approved.
- `shell` has no command filter on purpose; its guard is `alwaysAsk`. It refuses a call whose JSON does not fit the approval card (`TOOL_INPUT_MAX_CHARS`): if that limit changes, change `MAX_SHOWN_CHARS` in `mcp-servers/shell.mjs`.
- Before a sensitive `shell · run_command` waits, the gateway reads the workspace files the command names (`src/gateway/shell-scripts.ts`) and puts them on `tool.approval_needed` (`scripts`); after the approval it reads again and runs only if paths and hashes are the same. A file that does not fit is a refusal, never a cut. It finds names, it does not parse shell.
- `tool.approval_needed` without `scripts` must stay valid: histories on disk have it.
- The window token goes only to the built page's exact URL (`isAppUrl` in `desktop/runtime.mjs`), never to "any local file": a bot can write an HTML file.
- `git` refuses a repository whose own configuration has `filter.*`, `gpg.*`, `include*` or `core.worktree`: the safe flags cannot switch those off.
- `notebook · write_note` only creates; replacing is `replace_note`, in `alwaysAsk`.
- `htmlToText` is one pass on purpose: a pattern that looks for the end of a tag from every `<` takes the square of the page's size.
- A call that needs approval and does not fit `TOOL_INPUT_MAX_CHARS` is refused by the gateway before anybody is asked: nothing is approved cut.
- `web · fetch_page` is in `alwaysAsk`; `search_wikipedia` is not (one fixed destination).
- The import preview shows each new bot's instructions whole; the export replaces a connector argument that looks like a secret with `REMOVED_ARG` (`src/team/transfer.ts`).
- The card of `notebook · replace_note` / `delete_note` shows the note as it is now (`src/gateway/lost-notes.ts`, `use: 'lost'` on the approval request), pinned by the same second look as a script. A note that cannot be shown whole is refused: the person does it by hand.
- A schedule holds no permission: the turn it starts waits for approval like any other. Shell without a card per schedule is stage 27, designed and not built.
- The scheduler's clock is injected (`now`); tests never wait for real time. A run is started late only within `START_GRACE_MS` (10 min); older times are `lost`, counted with `countBetween`.
- Closing the window quits the app: no schedule runs without the page, so scheduled notices are the page's (`scheduleNoticeOf`), not the shell's.
- `schedule_task` is in `INTERNAL_ALWAYS_ASK`, and its `refuse()` runs before the approval card: a call that would be refused is never shown to the person.
- A run still `running` when the core starts was cut by a quit: it is recorded as failed, `interrupted`.
- The project was formerly Cookies-Bot. `tests/naming.test.ts` fails if the old name comes back outside old plans, reports and the data-folder migration (`src/core/migrate-home.ts`).
