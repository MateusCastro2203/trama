# Trama

Formerly Cookies-Bot. The first start under the new name moves the old data
folder (~/.cookies-bot) to `~/.trama`, unless `TRAMA_HOME` is set or `~/.trama` already exists.
Quit the old app before opening the new one: the folder is moved, and an old
window left open would keep writing to a folder that is no longer there.
A variable still set under the old prefix stops the core, which names its new `TRAMA_*`.

A desktop app to talk to a team of bots, where each bot runs on an engine and
model of your choice (subscription CLIs such as `claude`, `codex`, `grok`).
Built in stages to learn the architecture; see the design in
[`docs/specs`](docs/specs/2026-12-10-bots-plataforma-design.md).

**Current state: stages 1 to 25** (stage 5, a second engine, is on hold). For
macOS. Download the app from the
[releases](https://github.com/MateusCastro2203/trama/releases) or run it from
the repository. Read [What is not there yet](#what-is-not-there-yet) and
[SECURITY.md](SECURITY.md) before you give a bot the `shell` connector.

![The approval card of a shell command, showing the script it would run](docs/screenshots/approval-script.png)

What it does today:

- Bots with their own instructions, model and tools, alone or in a group conversation.
- A bot that coordinates hands tasks to the others (`delegate`).
- Twelve connectors come with the app: notebook, tasks, tables, clock,
  clipboard, notices, open, git, web, files, shell and the sample `notes`. You
  can add your own.
- Anything that deletes, leaves the app, or runs a command waits for your approval.
- Everything stays in files on this computer. No server, no telemetry.

## Download

1. From the [releases](https://github.com/MateusCastro2203/trama/releases),
   take `Trama-<version>-arm64.dmg` (Apple chip) or `-x64.dmg` (Intel).
2. Open it and drag Trama into Applications.
3. The app has no Apple signature, so the first open is refused. Open it
   once, close the warning, then go to System Settings → Privacy & Security
   and choose **Open Anyway**. To be sure the file is the one published,
   compare `shasum -a 256 Trama-*.dmg` with the release notes.
4. Trama runs bots on the `claude` CLI, which is not inside the app:
   [install it](https://claude.com/claude-code) and log in
   with your subscription (`claude`, then `/login`). No API key is used.
   Settings → AI shows whether the app found it.

There is no automatic update: a new version is a new download. Your bots and
conversations stay in `~/.trama` and are kept.

| | |
|---|---|
| ![A page a bot wants to read, with its exact address](docs/screenshots/approval-page.png) | ![Replacing a note shows the note as it is](docs/screenshots/approval-note.png) |
| ![The import preview shows each bot's instructions](docs/screenshots/import-preview.png) | |

## Run from the repository

Requires Node 25+ and pnpm.

```bash
pnpm install
pnpm start      # builds the window and opens the app
pnpm dev        # same, with hot reload
pnpm test       # unit and integration tests
pnpm typecheck
```

## Connectors (MCP servers)

A bot only acts through connectors. With none, it can only write text.

### The ones that come with the app

| Connector | What a bot can do | Always asks first |
|---|---|---|
| `notebook` | list, read, create, add to, replace and delete Markdown notes | replacing, deleting: the card shows the note as it is now, and a note changed while the card waits is left alone |
| `tasks` | add, complete, list and remove to-dos | removing |
| `tables` | read, filter and sum CSV files; write a new one | writing |
| `clock` | date, time and zone; add days; count working days (Monday to Friday, no holidays) | nothing |
| `clipboard` | read and write the Mac clipboard | both |
| `notify` | show a system notification with a short text | nothing |
| `open` | open an http(s) link, a file or a folder in its usual program | always |
| `git` | status, log and diff of a repository; changes nothing; refuses a repository whose own configuration names a filter, a signature program, another work folder or an included file | all three |
| `web` | read a public page as text; search Wikipedia | reading a page |
| `files` | list, read, write, edit and delete files in the workspace folder | deleting |
| `shell` | run a command line in the terminal, as you | always |
| `notes` | read the sample notes (the example team uses it) | nothing |

- **Where they keep things.** In the data folder (`~/.trama`): `notebook/`,
  `tasks.json`, `tables/` and `workspace/` (shared by `files` and `shell`).
- **"Always asks first" is fixed by the app**, not by the bot: in the bot editor
  those tools show ticked and locked. The other tools can be marked per bot.
- **`shell` has no fence.** An approved command can read, change or delete
  anything you can, and use the internet. There is no filter of "dangerous
  commands": the guard is your approval, with the exact command on the card.
  A call too long to be shown whole on the card is refused.
- **The card shows the files the command names.** A bot can write `x.py` in
  the workspace with no approval and then ask for `python3 x.py`: the card
  shows `x.py` whole, with its hash. If the file is changed, removed, or
  another one appears between your approval and the run, the command does not
  run. A file that does not fit whole on the card (8000 characters, 4 files)
  is refused, never cut.
- **What that does not see.** Only names written in the command (and what a
  `*.py` takes), and only files of the workspace. The check is made when the
  command starts: `sleep 60; python3 x.py` reads the file a minute later. A script that imports another, a `make` that reads
  its Makefile, a path built from a variable: not shown. The shown script is
  where you would see the import. Files outside the workspace are not read: a
  bot cannot write there without a command you approved.
- **`web` refuses addresses of this computer and of local networks**, at every
  redirect. A bot can put something it knows into an address it asks for, so
  `fetch_page` always asks first and the card shows the exact address. The
  Wikipedia search does not ask: what a bot searches for reaches Wikipedia
  only (a bot could still put private text in a search). Not there yet: a
  list of sites per bot, chosen by you, that would need no card.
- **`files` reaches nothing outside the workspace**: relative paths, plain
  names, no link followed. That is why reading and writing there do not ask.
- `clipboard`, `notify` and `open` use macOS programs (`pbcopy`, `osascript`,
  `open`). A notice from `notify` is shown by the system's Script Editor, with
  its icon.
- They are plain files in `mcp-servers/`, written here with no outside package.
  `notes.mjs` is the one to read to see the protocol with nothing hidden.

### Adding your own

Settings → Connectors lists the built-in ones and the ones you add. A connector
is a command that runs on this computer, so adding one takes two steps: you
fill the form (or paste a command line or an `mcpServers` JSON), and the app
shows the exact command in a system box. Only "Add" in that box adds it. The
page itself cannot: the core refuses an addition that does not carry a secret
only the app's shell has.

- Added connectors are kept in `~/.trama/mcp-servers.json` (readable by you
  only). The value of a variable is not shown again after saving.
- "Test" starts the connector and lists its tools, or says it did not answer.
- After adding, turn the connector on in each bot (Edit). No restart is needed.
- To change a connector, remove it and add it again.
- `node` as the command means the Node inside the app; any other command is
  looked for in the same folders as the engine CLIs (see below).
- A pasted command line is not read the way a shell would: pipes, `$VAR`, `~`
  and wildcards are refused, because the core starts the program with no shell.
- Only local commands for now; a remote server by URL is not supported.

## Settings

| Section | What is there |
|---|---|
| Connectors | the list above, add, test, remove |
| AI | the engines: installed or not, logged in or not, how to install |
| You and your bots | who you are and rules for every bot, added to each bot's instructions; limits |
| Spending | tokens and weighted tokens per bot and per model, by period. Never money |
| Data | where the files are, their size, conversations no bot owns, open the folder |
| Import and export | a file with your bots and connectors (no conversation, no variable value) |
| Appearance | text size, conversation width, show or hide tool calls |
| General | language, send key, system notices, open at login (installed app only) |
| Privacy and about | what leaves this computer and what stays; the version |

- Changing "You and your bots" changes every bot's instructions, so every bot
  starts a new engine session.
- Importing creates bots only. A connector in the file is added by you, one at
  a time, through the same system box.
- A call that waits for approval is shown even with tool calls hidden.

## Install on the Mac

```bash
pnpm package    # builds out/Trama-darwin-<arch>/Trama.app
pnpm dmg        # out/Trama-<version>-<arch>.dmg, and prints its SHA-256
TRAMA_ARCH=x64 pnpm package && TRAMA_ARCH=x64 pnpm dmg   # for an Intel Mac
```

Copy `Trama.app` to `/Applications` (or `~/Applications`) and open it with a
double click. No Apple signature, no notarization, no automatic update: an
app built here opens at once on this Mac; one that was downloaded needs
**Open Anyway** the first time (see [Download](#download)).

- The app carries the core inside it (one file, run on the app's own binary)
  and needs neither `node` nor the repository once built. The `claude` CLI is
  not inside: install it and log in as before.
- Opened from Finder, an app does not get the terminal's `PATH`. The core looks
  for engine CLIs in the system `PATH` and then in `~/.local/bin`,
  `~/.claude/local`, `/opt/homebrew/bin` and `/usr/local/bin`. A CLI installed
  anywhere else shows as "not installed" in the bot editor; link it into one of
  those folders.
- There is no terminal either: everything the core writes goes to
  `~/Library/Application Support/Trama/logs/core.log` (at most 1 MB). At start
  it has one line per engine, for example `engine claude: installed, logged in`
  or `engine claude: not installed (looked for claude)`. An error box names
  this file.
- The installed app and `pnpm start` share one data folder (`~/.trama`) and one
  instance lock: with one open, the other only brings its window forward.
- `pnpm icon` rebuilds `desktop/icon.icns` from `desktop/icon.svg`.
- `TRAMA_PACKAGE=1 pnpm test tests/package/app.package.test.ts` builds the app
  and opens it in a temporary folder (slow; opens a window for a moment).

## Engines

| Engine | Needs |
|---|---|
| `claude` | the `claude` CLI installed and logged in to a subscription (`claude auth status`) |
| `fake` | nothing: it is there to try the app and for the tests |

A new install starts with one bot, **Tars**, on `claude` with the model chosen
by the router. Every other bot is made in the window.

A Claude bot runs as `claude -p` with no native tools and none of your settings, hooks
or `CLAUDE.md`. The only tools it can have are the connectors its
configuration names; without any, it can only write text. A shell and files
come from the `shell` and `files` connectors, not from the engine's own Bash,
Read and Edit: only a call that crosses the gateway can be shown and approved. File reads are
denied as well, because the CLI would otherwise attach any file written as
`@/path` in a message. It never uses an API key or another provider: the
driver strips `ANTHROPIC_*` and `CLAUDE_CODE_USE_*` from the CLI's environment. The
conversation continues across turns and restarts because the engine's session
id is stored as an event (`session.ref`).

`TRAMA_LIVE=1 pnpm test tests/drivers/claude.live.test.ts` runs the driver
against the real CLI (spends a little quota). The normal suite never does.

The fake engine answers `oi`, streams a long text for `conta ...` (use it to
try the Stop button) and fails on purpose for `!erro`. To use it, create a bot
and pick `fake` as its engine.

Conversations are stored in `~/.trama` (override with `TRAMA_HOME`).

## Bots

A bot is configuration, not a process: a name, instructions, an `engine/model`
and a list of MCP servers. Bots live in `~/.trama/bots.json`, written the
first time the app runs from `config/default-bots.json`. Create, edit and delete
them in the window ("New bot", "Edit"). `TRAMA_DEFAULT_BOTS=<file>` names
another file of starting bots; the tests use it.

Each bot has an avatar, one of eight celestial bodies drawn for this project.
Pick it in the editor; a bot with none gets one from its id (never the ringed
giant, which is Tars's).

- An edit applies from the next message on. Editing or deleting a bot that is
  answering is refused.
- Changing the **instructions** starts a new engine session: the bot follows the
  new instructions but no longer remembers the earlier conversation (the
  messages stay on screen). The `claude` CLI keeps a session's original system
  prompt when resuming, so this is the only way an edit takes effect.
- Deleting a bot removes its configuration. Its conversation stays on disk in
  `~/.trama/threads/`.
- If `bots.json` cannot be read, it is renamed to `bots.json.broken` and the
  app starts with the default bots.

## MCP servers

`config/mcp-servers.json` is the catalog of the servers that come with the app.
Together with the ones you added, the window lists them by name and a bot picks
from that list.

```json
{
  "notes": {
    "description": { "pt": "…", "en": "…" },
    "command": "node",
    "args": ["mcp-servers/notes.mjs"],
    "env": { "NOTES_DIR": "config/notes-sample" }
  },
  "tasks": {
    "description": { "pt": "…", "en": "…" },
    "command": "node",
    "args": ["mcp-servers/tasks.mjs"],
    "env": { "TASKS_FILE": "home:tasks.json" },
    "alwaysAsk": ["remove_task"]
  }
}
```

- `home:<name>` is a path inside the data folder. Only this file may use it.
- `alwaysAsk` names the tools that wait for approval whatever a bot's marks say.

**An MCP server is a command that runs on your machine, with your user's
permissions.** That is why a server comes either from this file or from you,
confirmed in a system box of the app's shell: the page and its token alone can
never add one. A web page, or anything else that reached the API, could
otherwise make the app run a command of its choice. Add only servers you trust.

`mcp-servers/notes.mjs` is a small read-only server written by hand, with no
SDK, to show the protocol. It serves the sample notes in `config/notes-sample`.
The example team uses it.

The core starts a server the first time a bot needs it and keeps it running
until the app closes. The engine never talks to it directly; see the next
section.

## Gateway

Every tool call of every bot passes through the core. To an engine there is
one MCP server, the **gateway** (`POST /mcp` on the core, named `trama`
inside the CLI). Behind it are the servers of the catalog, which the core
reaches as an MCP client, and the core's own tools.

```
claude CLI ──HTTP MCP──► gateway (core) ──stdio MCP──► a connector (notes, files, shell…)
                             └──► internal tools: delegate, read_thread, post_to_thread
```

- **What a bot sees.** The tools of every server configured on that bot, named
  `<server>__<tool>`, plus its internal tools. The list is built from the bot's
  configuration at the start of each turn, so a server ticked in the editor is
  there on the next message. A configured server that fails to start is never
  silently missing: it shows under the message as `notes · connect failed`.
- **What the core sees.** Each call and its result, as they happen. They are
  recorded in the thread (`notes · read_note ok`). This is also where a call
  can be held for approval (next section).
- **Two tokens.** The window has its token for the API. Each turn gets its own
  token for the gateway, valid only while that turn runs and only on `/mcp`.
  Neither opens the other door, and the gateway refuses any request that comes
  from a web page. The turn token reaches the CLI in a file only your user can
  read, never in a command-line argument.
- **`delegate(bot, task)`** hands a task to another bot. That bot runs a turn of
  its own in the same thread, in a fresh session that sees only the task, and
  its answer comes back as the tool's result. In the window the delegated turn
  appears set in below the message that asked for it. Limits: two levels deep,
  eight delegated turns per message, ten minutes each. Cancelling the message
  cancels everything under it.
- **`read_thread()`** returns the finished messages of the conversation the bot
  is in. It has no thread parameter: a bot reads only its own conversation.

A bot gets internal tools in the editor ("Internal tools"): tick `delegate` on
the bot that should hand out tasks.

## Approval

A tool can be marked, per bot, to **ask before running**. The bot still decides
to call it; the gateway holds the call, the conversation shows a card with the
tool and the exact input, and nothing runs until a person clicks Approve or
Deny.

```
tool.requested → tool.approval_needed → tool.approved → (the tool runs) → tool.result
                                      └→ tool.denied  → tool.result (failed; the tool never ran)
```

- **Fixed by the app.** Some tools of the built-in connectors always ask, on
  every bot (see the table in Connectors). No mark can switch that off.
- **Marking.** In the bot editor, under each ticked connector: one box per tool
  and one for the whole connector (which also covers tools the connector gains
  later). Internal tools such as `delegate` have the box too. The same tool can
  be free on one bot and ask on another.
- **Only a person decides.** The decision goes through the API with the
  window's token. A turn token does not open the API, so an engine cannot
  approve its own call.
- **When in doubt, it does not run.** The approval is written to the thread
  before the tool is called. No answer in 5 minutes (after that, the rest of
  the turn does not wait again), a cancelled turn, a core
  that restarted, an approval that could not be written: all count as denied.
  The model is told (`the user denied this call`) and the turn goes on.
- **What you approve is what you see.** The card shows the input as text. If it
  was cut to fit, the card says so.
- **A mark belongs to one bot.** If bot A may `delegate` to bot B and B has the
  same tool unmarked, A can get it done through B with no card. Mark `delegate`
  on A, or the tool on B as well.
- Every sensitive call asks again; there is no "always allow". A call inside a
  delegated turn asks in the same way, on the delegated message.

## Model router

A bot's model is either fixed (`claude/sonnet`) or **Automatic**. In automatic,
each message gets the cheapest model that can handle it:

```
turn.started (auto) → route.decided → text… → turn.completed
```

1. **Classify.** The message becomes a kind of task (conversation, extraction,
   synthesis, code, reasoning) and a difficulty (low, medium, high). Rules on
   the words answer at once. When they do not decide, the cheapest model is
   asked in a call of its own (no tools, no session, 20 s at most). If that
   fails, the default is conversation / medium: classifying never fails a turn.
2. **Filter.** A model is a candidate only if the bot may use its engine, the
   engine is installed and logged in, and the model is not rate limited.
3. **Choose.** Among those whose score for that kind of task reaches the
   minimum for the difficulty, the lowest cost; equal cost goes to the higher
   score. If none reaches it, the highest score.
4. **Record.** `route.decided` keeps the candidates with their scores, the one
   chosen, the reason and what the classification cost. The conversation shows
   it under the answer: `claude/sonnet · synthesis, medium · the cheapest that
   reaches the minimum score`.

- **The table** is `models.yaml` in the data folder (`~/.trama`), created
  from `config/models.yaml`. It is read at every turn: an edit applies from the
  next message. A file that cannot be read is set aside as `models.yaml.broken`
  and the defaults come back. The editor shows the table but does not edit it.
- **The numbers are a starting point, not a measurement.** `costWeight` is the
  ratio of public list prices (haiku = 1), not money and not what a
  subscription charges. Most scores are estimates; each entry's `source` says
  which ones come from a public benchmark. Change them as you learn how each
  model does on your own tasks.
- **Rate limit.** A model that reports one is left out for 15 minutes. The
  turn is redone on the next model only if it had not asked for any tool yet;
  after that it fails, so nothing runs twice. How the CLI words a rate limit
  was not measured (it cannot be provoked on purpose): the driver goes by the
  usual wording, and a miss only means the turn fails as an ordinary error.
- **Context.** Measured on the claude CLI: a session created with one model can
  be resumed with another, so the conversation continues across models of the
  same engine. When the router moves a bot to another engine, the new engine
  gets the last messages as text in front of the prompt.
- A delegated task for a bot in automatic is routed by the text of the task.

## Example team

Three bots that write a diary of the week from the sample notes. They are
configuration only (`config/example-team.json`): they talk through `delegate`,
like any bots.

| Bot | Role | Tools |
|---|---|---|
| Pauteiro | coordinates: lists the notes, hands one note at a time to Coletor, then every fact to Redator | `notes`, `delegate` |
| Coletor | reads one note and lists its facts | `notes` |
| Redator | writes the diary from the facts it is given, and nothing else | none |

"Adicionar time de exemplo" in the sidebar creates the bots that are not there
yet (`POST /example-team`). A bot is recognized by its name. Ask Pauteiro for
the diary; the collections and the writing appear nested under its answer, and
a line gives the total of the request:

```
7 turnos · custo 26 · claude/haiku ×6, claude/sonnet ×1
```

`custo` is the sum of the cost weight (`models.yaml`) of the model of each turn.

### Comparing auto with the largest model

```
pnpm compare-team          # real claude CLI, spends quota; --keep keeps the conversations
```

The script starts a core on a temporary folder, creates the team twice (in
`auto`, and a copy fixed on `claude/fable`), sends both the same request and
writes `docs/reports/<date>-time-auto-vs-fixo.md`: turns, models, two cost
measures, time, and a rubric.

What the report does not prove:

- It is one run per variant: a sample, not statistics.
- The rubric (`config/example-team-rubric.json`) checks, by words, that the
  facts of the notes are in the text and that no name was made up. It says
  nothing about how well the text reads.
- Cost weights are ratios of list prices, not what a subscription charges.

## Group threads

A conversation with several bots ("Conversas" in the sidebar). It has a title,
members and a default bot, and lives in `<home>/threads.json`. A conversation
with one bot needs no entry: it is still `dm-<bot>`.

- **One bot answers each message.** The one named at its very start
  (`@Tars ...`, by name or id, case and accents ignored), else the default.
  A name that is not a member is refused (`unknown_addressee`): a message sent
  to the wrong bot in silence would be worse. The core decides this, not the
  window; the answer to `POST /threads/:id/messages` says who got it.
- **Each bot keeps its own engine session.** A bot is not handed the whole
  conversation. When others spoke since its last turn, its prompt gets one
  line saying so, and it reads them with `read_thread`, which every member of
  a group thread has.
- **Notes.** A bot given `post_to_thread` can leave a note in the middle of
  its turn ("halfway there"). A note is shown at once, ends nothing and wakes
  nobody. At most 10 per turn; it can be marked to ask for approval.
- **Delegation** inside a group thread reaches only its members.
- Deleting a bot takes it out of every thread. Deleting a thread removes it
  from the list; its events stay on disk, and its id is not given out again.

| Route | Answer |
|---|---|
| `GET /threads` | `{ threads }` |
| `POST /threads` | `201 { thread }` · `400 invalid_thread` + `field` · `409 thread_limit` |
| `PUT /threads/:id`, `DELETE /threads/:id` | `404 unknown_thread` · `409 turn_active` while a turn runs in it |
| `POST /threads/:id/messages` | `202 { turnId, botId }` · `400 unknown_addressee`, `bot_not_in_thread`, `empty_message` · `409 thread_has_no_bots` |

A change to the list is announced on the event stream as a frame named
`threads.changed`. It is a notice, not an event: nothing is stored.

What this stage does not do: several addressees in one message, a bot that
answers without being called, bots taking turns on their own.

## Schedule

A schedule sends a request to a bot at a set time ("Agenda" in the
settings): once, on chosen weekdays at a time, or every 15 to 1440 minutes.
It lives in `<home>/schedules.json` (mode 0600) and holds no permission of
its own: the turn it starts is an ordinary turn, and a tool that asks still
waits for you.

- **Only while the app is open.** Closing the window quits the app. A time
  that passed while it was closed is recorded as `lost`, with how many times;
  a run is never started late, except within 10 minutes of its time.
- **Off by default for bots.** A bot given `schedule_task` can make a
  schedule for itself, in its own conversation or one of its groups, and
  only after your approval (it always asks, whatever the bot's marks say).
  It is refused before you are asked in a delegated turn, in a turn a
  schedule started, and over 20 schedules. `list_schedules` and
  `cancel_schedule` see only the bot's own.
- **Skipped, not queued.** A run is skipped when the previous one is still
  going, when the daily cap is reached (48 by default, in "You and your
  bots"), or when the conversation stays busy for 10 minutes.
- **Paused** when its bot is deleted or leaves the group.
- The message is signed "Schedule · <name>" in the conversation, and the bot
  is told it came from a schedule. A system notice names the bot and the
  schedule, never the conversation.

| Route | Answer |
|---|---|
| `GET /schedules` | `{ schedules, today: { started, cap } }` |
| `POST /schedules` | `201 { schedule }` · `400 invalid_schedule` + `field` |
| `PUT /schedules/:id`, `DELETE /schedules/:id` | `404 unknown_schedule` |
| `POST /schedules/:id/run` | `202 { turnId }` · `409 schedule_busy`, `schedule_target` · `429 daily_cap` |

Frames on the event stream: `schedules.changed`, and `schedule.run` with the
schedule's id and name, the bot and the outcome.

## How it fits together

```
desktop/main.mjs   Electron shell: starts the core, opens the window, stops both
      │ spawns (random token, random port on 127.0.0.1)
      ▼
src/api            HTTP API + SSE stream            ◄── web/ (React window)
src/harness        runs one turn: prompt → driver → events
src/gateway        the one MCP server engines see: connectors, internal tools, turn tokens
src/registry       the bots (bots.json), the group threads (threads.json), the MCP server catalog, your profile
mcp-servers        the connectors that come with the app, one file each
src/drivers        one driver per engine, all emit the same events
src/core           events, bus, NDJSON store, fold (events → screen state)
```

- **Two processes.** The window holds no agent logic. It sends commands over
  HTTP and renders what arrives on the event stream.
- **Events are the source of truth.** Every event is written to disk before it
  is published. The screen state is a pure fold over the events, so a restart
  rebuilds the conversation from the file.
- **Local only.** The core listens on loopback, on a port picked at launch, and
  requires a token generated at launch.
- **Two languages.** Code is in English. Interface text comes from
  `web/src/i18n` (Portuguese and English).

## What is not there yet

- **A second engine.** Everything runs on the `claude` CLI.
- **Scheduling with the app closed.** A schedule runs only while Trama is
  open; a time that passes while it is closed is recorded as missed, never
  run late.
- **Shell commands without a card in a scheduled run.** A scheduled run that
  calls a tool that asks waits for you like any other turn (stage 27 is
  designed, not built).
- **An Apple signature and automatic updates.** The download is a disk image
  with no signature from Apple; a new version is a new download. macOS only.
- **A general web search.** `web` reads pages and searches Wikipedia.
- **A chosen folder for `files`.** It works in the workspace only; anything
  else goes through `shell`, with approval.
- **A human review.** Stages 15 to 25 were read once by two other AI agents
  with no part in writing them (connectors; approval path, import, window).
  What they found and judged important was fixed, each with a test. Left as
  it is, by choice or for later:
  - `files` writes and replaces in the workspace with no approval, and has no
    limit on how many files.
  - A call that needs approval and does not fit the card (2000 characters as
    JSON) is refused: a long table or a long text for the clipboard goes in
    parts.
  - An export leaves out a connector's argument that looks like a secret. It
    is a guess: put secrets in variables, whose values never go in the file.
  - The approval of a script counts for the moment the command starts:
    `sleep 60; python3 x.py` reads the file a minute later.
  - `open` will open an `.html` a bot wrote, after you approve.

What was tried for real, on the `claude` CLI with the cheapest model, in an
isolated data folder: a bot wrote a script and ran it after approval; a
coordinator had one bot search and read the web, another save a note and add a
task with a date counted in working days, and showed a system notice. That run
found one defect, fixed since (`web` did not accept the certificate of a
network that inspects traffic). A second run covered `git`, `tables`, the
deleting tools (one denied, the others approved), `clipboard`, `open` (a
folder and a file; the link was denied) and a script changed while its
approval waited, which did not run. It found one more defect, fixed since:
the model gave its own working folder as `cwd`. A third, short run covered
what the reviews changed: a repository with a filter in its configuration was
refused, replacing a note and reading a page each waited for approval, and a
script named as `*.py` was shown and, changed while it waited, did not run.

## License

[MIT](LICENSE).
