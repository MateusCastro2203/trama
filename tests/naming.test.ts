// The project used to be called Cookies-Bot. This keeps the old name from coming back:
// it may appear only in history (old plans and reports) and in the code that moves the old data folder.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const OLD_NAME = /cookies/i;

/** Files that may say the old name anywhere. */
const HISTORY = [
  /^docs\/plans\//,
  /^docs\/reports\//,
  /^tests\/naming\.test\.ts$/,
  /^src\/core\/migrate-home\.ts$/,
  /^tests\/core\/migrate-home\.test\.ts$/,
  /^tests\/api\/migrate-home\.main\.test\.ts$/,
];
/** Elsewhere, only a line that says what the project was called before, or names the old data folder to explain the move. */
const NOTE = /(formerly|antes)[^\n]*Cookies-Bot|~\/\.cookies-bot/i;
const BINARY = /\.(png|jpg|jpeg|gif|ico|icns|woff2?|ttf|pdf|zip)$/i;

test('the old name of the project appears only in history and in the migration of the data folder', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  const found: string[] = [];
  for (const file of files) {
    if (OLD_NAME.test(file)) found.push(`${file} (file name)`);
    if (BINARY.test(file) || HISTORY.some((allowed) => allowed.test(file))) continue;
    let text: string;
    try {
      text = readFileSync(join(ROOT, file), 'utf8');
    } catch {
      continue; // Deleted in the working tree.
    }
    text.split('\n').forEach((line, index) => {
      if (OLD_NAME.test(line) && !NOTE.test(line)) found.push(`${file}:${index + 1}`);
    });
  }
  expect(found).toEqual([]);
});
