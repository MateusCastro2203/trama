#!/usr/bin/env node
// A to-do list kept in one file of the data folder (TASKS_FILE).

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { dayArg, formatDay, intArg, requiredEnv, schema, serial, serve, textArg, ToolError } from './lib/serve.mjs';

const MAX_TASKS = 1_000;
const MAX_ID = 1_000_000_000;
const file = requiredEnv('tasks', 'TASKS_FILE');
const inTurn = serial();

async function load() {
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, nextId: 1, tasks: [] };
    throw new ToolError('the task file cannot be read');
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = null;
  }
  const ok =
    data !== null && typeof data === 'object' && data.version === 1 && Number.isInteger(data.nextId) && Array.isArray(data.tasks) &&
    data.tasks.every((task) => task !== null && typeof task === 'object' && Number.isInteger(task.id) && typeof task.title === 'string' && typeof task.done === 'boolean' && (task.due === null || typeof task.due === 'string'));
  // A file this server does not understand is left as it is: writing would destroy what is there.
  if (!ok) throw new ToolError('the task file is damaged; it was left untouched');
  return data;
}

async function save(data) {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, file);
}

const line = (task) => `#${task.id} [${task.done ? 'x' : ' '}] ${task.title}${task.due === null ? '' : ` (due ${task.due})`}`;
const id = { type: 'integer', description: 'The number after # in list_tasks' };

function find(data, args) {
  const wanted = intArg(args, 'id', { min: 1, max: MAX_ID });
  const task = data.tasks.find((entry) => entry.id === wanted);
  if (!task) throw new ToolError(`there is no task #${wanted}`);
  return task;
}

serve({
  name: 'tasks',
  tools: [
    {
      name: 'list_tasks',
      description: 'List the tasks: "#id [ ] title (due date)"; [x] marks a done one. status: open, done or all (default).',
      inputSchema: schema({ status: { type: 'string', enum: ['all', 'open', 'done'] } }),
      run: (args) =>
        inTurn(async () => {
          const status = args.status ?? 'all';
          if (!['all', 'open', 'done'].includes(status)) throw new ToolError('status must be all, open or done');
          const tasks = (await load()).tasks.filter((task) => status === 'all' || task.done === (status === 'done'));
          return tasks.length === 0 ? 'no tasks' : tasks.map(line).join('\n');
        }),
    },
    {
      name: 'add_task',
      description: 'Add a task. due is optional, written YYYY-MM-DD.',
      inputSchema: schema({ title: { type: 'string' }, due: { type: 'string', description: 'YYYY-MM-DD' } }, ['title']),
      run: (args) =>
        inTurn(async () => {
          const title = textArg(args, 'title', { max: 500 }).trim();
          if (title === '' || /[\u0000-\u001f\u007f]/.test(title)) throw new ToolError('title must be one line of text');
          const due = args.due === undefined ? null : formatDay(dayArg(args, 'due'));
          const data = await load();
          if (data.tasks.length >= MAX_TASKS) throw new ToolError('the list is full; remove some tasks first');
          const task = { id: data.nextId, title, due, done: false };
          data.tasks.push(task);
          data.nextId += 1;
          await save(data);
          return `added ${line(task)}`;
        }),
    },
    {
      name: 'complete_task',
      description: 'Mark a task as done.',
      inputSchema: schema({ id }, ['id']),
      run: (args) =>
        inTurn(async () => {
          const data = await load();
          const task = find(data, args);
          task.done = true;
          await save(data);
          return line(task);
        }),
    },
    {
      name: 'remove_task',
      description: 'Remove a task from the list for good. Always waits for the person to approve.',
      inputSchema: schema({ id }, ['id']),
      run: (args) =>
        inTurn(async () => {
          const data = await load();
          const task = find(data, args);
          data.tasks = data.tasks.filter((entry) => entry !== task);
          await save(data);
          return `removed ${line(task)}`;
        }),
    },
  ],
});
