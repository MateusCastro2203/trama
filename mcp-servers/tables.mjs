#!/usr/bin/env node
// CSV files in one folder of the data folder (TABLES_DIR): read, filter, sum,
// and write a new one. A model adds columns badly; this server adds them.
//
// Numbers: a file separated by ";" is read the way spreadsheets in Brazil
// write it (1.234,50); any other file the other way (1,234.50).

import { openFolder } from './lib/folder.mjs';
import { intArg, requiredEnv, schema, serve, textArg, ToolError } from './lib/serve.mjs';

const MAX_FILE_BYTES = 5_000_000;
const MAX_ROWS_OUT = 200;
const MAX_ROWS_IN = 5_000;
const MAX_COLUMNS = 50;
const MAX_CELL_CHARS = 5_000;
const folder = await openFolder(requiredEnv('tables', 'TABLES_DIR'), 'csv');

/** The separator used most on the first line, outside quotes. */
function separatorOf(text) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '\n' || char === '\r')) break;
    else if (!quoted && Object.hasOwn(counts, char)) counts[char] += 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][1] === 0 ? ',' : Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
}

/** RFC 4180: quoted fields, doubled quotes, line breaks inside quotes, CRLF or LF. */
function parseCsv(text, separator) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === separator) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  if (cell !== '' || row.length > 0) rows.push([...row, cell]);
  return rows.filter((cells) => cells.length > 1 || cells[0] !== '');
}

async function load(name) {
  const text = (await folder.read(name, MAX_FILE_BYTES)).replace(/^﻿/, '');
  const separator = separatorOf(text);
  const [header, ...lines] = parseCsv(text, separator);
  const columns = (header ?? []).map((column) => column.trim());
  if (columns.length === 0 || columns.some((column) => column === '') || new Set(columns).size !== columns.length) throw new ToolError('the first line must name every column, each name once');
  const rows = lines.map((cells) => Object.fromEntries(columns.map((column, index) => [column, cells[index] ?? ''])));
  return { columns, rows, commaDecimal: separator === ';' };
}

function toNumber(value, commaDecimal) {
  const text = value.trim().replace(/^R\$\s*/, '');
  const [thousands, decimal] = commaDecimal ? ['.', ','] : [',', '.'];
  const escape = (char) => `\\${char}`;
  const grouped = new RegExp(`^-?\\d{1,3}(${escape(thousands)}\\d{3})+(${escape(decimal)}\\d+)?$`);
  const plain = new RegExp(`^-?\\d+(${escape(decimal)}\\d+)?$`);
  if (grouped.test(text) || plain.test(text)) return Number(text.split(thousands).join('').replace(decimal, '.'));
  // A plain number written the other way (12.5 in a ";" file) is still a number.
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : NaN;
}

const columnArg = (table, args, key) => {
  const column = args?.[key];
  if (typeof column !== 'string' || !table.columns.includes(column)) throw new ToolError(`${key} must be one of the columns: ${table.columns.join(', ')}`);
  return column;
};

function matcher(table, where) {
  if (where === undefined) return () => true;
  if (where === null || typeof where !== 'object') throw new ToolError('where must be an object');
  const column = columnArg(table, where, 'column');
  const tests = ['is', 'contains', 'above', 'below'].filter((key) => where[key] !== undefined);
  if (tests.length !== 1) throw new ToolError('where needs exactly one of: is, contains, above, below');
  const [test] = tests;
  const wanted = where[test];
  if (test === 'is' || test === 'contains') {
    if (typeof wanted !== 'string') throw new ToolError(`${test} must be text`);
    const lower = wanted.toLowerCase();
    return (row) => (test === 'is' ? row[column].trim().toLowerCase() === lower.trim() : row[column].toLowerCase().includes(lower));
  }
  if (typeof wanted !== 'number' || !Number.isFinite(wanted)) throw new ToolError(`${test} must be a number`);
  return (row) => {
    const value = toNumber(row[column], table.commaDecimal);
    return !Number.isNaN(value) && (test === 'above' ? value > wanted : value < wanted);
  };
}

const round = (value) => String(Number(value.toFixed(6)));
const quote = (cell) => (/[",\r\n;\t]|^\s|\s$/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell);
const name = { type: 'string', description: 'File name ending in .csv, as returned by list_tables' };
const where = {
  type: 'object',
  description: 'Keep only the rows where a column: is (same text), contains (text inside), above or below (number).',
  properties: { column: { type: 'string' }, is: { type: 'string' }, contains: { type: 'string' }, above: { type: 'number' }, below: { type: 'number' } },
  required: ['column'],
};

serve({
  name: 'tables',
  tools: [
    { name: 'list_tables', description: 'List the CSV files in the tables folder.', inputSchema: schema({}), run: async () => (await folder.list()).join('\n') },
    {
      name: 'describe_table',
      description: 'The number of rows and the column names of one table.',
      inputSchema: schema({ name }, ['name']),
      async run(args) {
        const table = await load(args.name);
        return `${table.rows.length} rows\ncolumns: ${table.columns.join(', ')}`;
      },
    },
    {
      name: 'read_rows',
      description: `Rows of a table as JSON: {"total": rows that match, "rows": [...]}. At most ${MAX_ROWS_OUT} rows a call; use offset for more.`,
      inputSchema: schema({ name, where, limit: { type: 'integer' }, offset: { type: 'integer' } }, ['name']),
      async run(args) {
        const limit = intArg(args, 'limit', { min: 1, max: MAX_ROWS_OUT, fallback: 50 });
        const offset = intArg(args, 'offset', { min: 0, max: 10_000_000, fallback: 0 });
        const table = await load(args.name);
        const rows = table.rows.filter(matcher(table, args.where));
        return JSON.stringify({ total: rows.length, rows: rows.slice(offset, offset + limit) });
      },
    },
    {
      name: 'sum_column',
      description: 'Add up one column, over all rows or the rows that match where; with by, one sum per value of another column. Says how many cells were not numbers.',
      inputSchema: schema({ name, column: { type: 'string' }, by: { type: 'string' }, where }, ['name', 'column']),
      async run(args) {
        const table = await load(args.name);
        const column = columnArg(table, args, 'column');
        const by = args.by === undefined ? null : columnArg(table, args, 'by');
        const rows = table.rows.filter(matcher(table, args.where));
        const sums = new Map();
        let skipped = 0;
        for (const row of rows) {
          const value = toNumber(row[column], table.commaDecimal);
          const group = by === null ? '' : row[by];
          if (!sums.has(group)) sums.set(group, 0);
          if (Number.isNaN(value)) skipped += 1;
          else sums.set(group, sums.get(group) + value);
        }
        const tail = `(${rows.length} rows, ${skipped} not numbers)`;
        if (by === null) return `sum of ${column}: ${round(sums.get('') ?? 0)} ${tail}`;
        return [...[...sums].map(([group, sum]) => `${group === '' ? '(empty)' : group}: ${round(sum)}`), tail].join('\n');
      },
    },
    {
      name: 'write_table',
      description: 'Create a CSV file (or replace one of the same name) from column names and rows of text cells. Always waits for the person to approve.',
      inputSchema: schema({ name, columns: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } } }, ['name', 'columns', 'rows']),
      async run(args) {
        const { columns, rows } = args;
        const cellOk = (cell) => typeof cell === 'string' && cell.length <= MAX_CELL_CHARS && !cell.includes('\0');
        if (!Array.isArray(columns) || columns.length === 0 || columns.length > MAX_COLUMNS || !columns.every((column) => cellOk(column) && column.trim() !== '') || new Set(columns.map((column) => column.trim())).size !== columns.length) {
          throw new ToolError(`columns must be 1 to ${MAX_COLUMNS} distinct names`);
        }
        if (!Array.isArray(rows) || rows.length > MAX_ROWS_IN || !rows.every((row) => Array.isArray(row) && row.length === columns.length && row.every(cellOk))) {
          throw new ToolError(`rows must be at most ${MAX_ROWS_IN} lists of text, each with one cell per column`);
        }
        textArg(args, 'name', { max: 104 });
        await folder.write(args.name, [columns.map((column) => column.trim()), ...rows].map((row) => row.map(quote).join(',')).join('\n') + '\n');
        return `saved ${args.name}: ${rows.length} rows`;
      },
    },
  ],
});
