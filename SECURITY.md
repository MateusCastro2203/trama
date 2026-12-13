# Security

Trama runs language models that can act on your computer through connectors.
This file says what the app promises, what it does not, and how to report a
problem.

## Reporting a problem

Use GitHub's private report: the **Security** tab of this repository, then
**Report a vulnerability**. Please do not open a public issue for something
that lets a bot act without approval, read outside its folder, or reach the
window's token.

Say what you did, what happened and what you expected. A command or a file
that shows it is the most useful thing. This is a personal project kept by one
person: there is no response time promised and no bounty.

Only the latest release is fixed.

## What the app promises

- A tool that deletes, replaces, leaves the app, exposes what was copied, or
  runs a command waits for your approval, whatever the bot's own marks say
  (`alwaysAsk` in `config/mcp-servers.json`).
- It runs only after the approval is written to disk, and only the app's own
  window can approve.
- The card shows the call whole. A call that does not fit is refused, not cut.
- For a shell command, the card also shows the workspace files the command
  names; for replacing or deleting a note, the note as it is. If any of them
  changes between your approval and the run, the call does not run.
- A connector's command comes from the built-in catalog or from you, confirmed
  in a system box that shows exactly what will be stored and run.
- The values of a connector's variables never go back to the window and never
  go into an export file.
- No telemetry and no server of the project. The app talks to the engine CLI
  you installed; `web` talks to the sites a bot asks for, after your approval.

## What it does not promise

- **`shell` has no fence.** An approved command runs as you. Read the card.
- **The script reader finds names, it does not read shell.** A file reached
  through a variable, imported by a shown script, or read by `make` is not
  shown. The check is made when the command starts, not while it runs.
- **`files` writes in the workspace with no approval.** That folder is the
  bots' own area; do not keep your own things there.
- **A bot's instructions and what it reads can steer it.** A web page or a
  note can hold text written to mislead a model. Approval is the guard.
- **What a bot reads goes to the engine**, like any tool answer, under that
  engine's own terms.
- **The app is not signed by Apple.** Check the SHA-256 of the file you
  downloaded against the one in the release notes.
- **Reviewed by its author and by AI agents, not by a security professional.**

More detail, with the known gaps, is in the README under "What is not there
yet".
