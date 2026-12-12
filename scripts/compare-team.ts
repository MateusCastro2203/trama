// Runs the example team twice on the real engines, in `auto` and fixed on the
// largest model, with the same request, and writes a report.
// It spends subscription quota. Usage: pnpm compare-team [--keep]

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ModelTable } from '../src/router/models.ts';
import { renderReport, runVariant, withCore } from '../src/team/compare.ts';
import { loadExampleTeam, loadRubric } from '../src/team/example-team.ts';

const REPO_ROOT = join(import.meta.dirname, '..');
const FIXED_MODEL = 'claude/fable';
const keep = process.argv.includes('--keep');

const team = await loadExampleTeam(join(REPO_ROOT, 'config/example-team.json'));
const rubric = await loadRubric(join(REPO_ROOT, 'config/example-team-rubric.json'));
const cliVersion = await promisify(execFile)(process.env.COOKIES_CLAUDE_BIN || 'claude', ['--version']).then(
  (out) => out.stdout.trim().split(' ')[0] ?? 'unknown',
  () => 'unknown',
);

const home = await mkdtemp(join(tmpdir(), 'cookies-compare-'));
try {
  const report = await withCore({ home }, async (api) => {
    const table = (await (await fetch(`${api.base}/models`, { headers: { Authorization: `Bearer ${api.token}` } })).json()) as ModelTable;
    console.log('team in auto…');
    const auto = await runVariant(api, { suffix: '', model: null }, team, rubric, table);
    console.log(`  ${auto.failed ?? 'done'} · ${auto.cost.turns} turns · ${Math.round(auto.seconds)} s`);
    console.log(`team fixed on ${FIXED_MODEL}…`);
    const fixed = await runVariant(api, { suffix: 'fixo', model: FIXED_MODEL }, team, rubric, table);
    console.log(`  ${fixed.failed ?? 'done'} · ${fixed.cost.turns} turns · ${Math.round(fixed.seconds)} s`);
    return renderReport({
      date: new Date().toISOString().slice(0, 10),
      cliVersion,
      request: rubric.request,
      fixedModel: FIXED_MODEL,
      facts: rubric.facts.length,
      results: { auto, fixed },
    });
  });
  const file = join(REPO_ROOT, 'docs/reports', `${new Date().toISOString().slice(0, 10)}-time-auto-vs-fixo.md`);
  await mkdir(join(REPO_ROOT, 'docs/reports'), { recursive: true });
  await writeFile(file, report);
  console.log(`report: ${file}`);
} finally {
  if (keep) console.log(`conversations kept in ${home}`);
  else await rm(home, { recursive: true, force: true });
}
