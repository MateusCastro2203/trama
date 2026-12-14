# Changelog

## 1.1.0 (not released)

- Schedule: a bot gets a request by itself at a set time (once, on weekdays,
  or every 15 to 1440 minutes), only while Trama is open. A missed time is
  recorded, never run late. A daily cap, 48 by default.
- A bot given `schedule_task` can schedule a task for itself, after your
  approval; `list_schedules` and `cancel_schedule` see only its own.
- System notices for scheduled runs name the bot and the schedule.

## 1.0.0

The first release meant for other people. macOS only.

- Bots with their own instructions, model and tools, alone or in a group
  conversation; a coordinator can hand tasks to others.
- One engine: the `claude` CLI, logged in with your subscription. No API key.
- A model router: a bot in `auto` gets a model picked for each message.
- Twelve built-in connectors (notebook, tasks, tables, clock, clipboard,
  notices, open, git, web, files, shell, and a sample) and your own, added
  through a system box.
- Approval: anything that deletes, replaces, leaves the app or runs a command
  waits for you. The card shows the call whole, the scripts a command names,
  and the note a call would destroy.
- Settings: about you, limits, spending in tokens, data on disk, export and
  import of bots, appearance, privacy.
- Everything in files on your computer. No server, no telemetry.

Not in it: a second engine, scheduling, a general web search, automatic
updates, an Apple signature. See the README.
