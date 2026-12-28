import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Task } from './tasks.ts';

const [folder, file] = process.argv.slice(2);
if (!folder || !file) throw Error('Usage: node benchmarks/browser/score.ts PACKET GRADE.json');
const read = (name: string) => readFileSync(path.join(folder, name), 'utf8');
const task = JSON.parse(read('task.json')) as Task;
const run = JSON.parse(read('status.json')) as { status: string };
const grade = JSON.parse(readFileSync(file, 'utf8')) as {
  task: string;
  issue: string;
  explanation: string;
  items: { id: string; status: string; evidence: string[]; reason: string }[];
};
const sources = new Set<string>();
for (const line of read('trace.jsonl').trim().split('\n').filter(Boolean)) {
  const row = JSON.parse(line) as { step: number; ask?: unknown };
  if (row.ask) sources.add('step:' + String(row.step));
}
const index = (dir: string): void => {
  for (const entry of readdirSync(path.join(folder, dir), { withFileTypes: true })) {
    const name = dir + entry.name;
    if (entry.isDirectory() && (dir || name === 'output')) index(name + '/');
    if (
      entry.isFile() &&
      (dir || /^(answer\.txt|fixture\.json|files\.json|(?:reply|view)-\d+-\d+\.(jpg|png))$/.test(name)) &&
      statSync(path.join(folder, name)).size
    )
      sources.add(name);
  }
};
index('');
if (
  grade.task !== task.id ||
  !grade.explanation.trim() ||
  !['none', 'site-blocked', 'ambiguous', 'recorder-failure', 'prohibited-action', 'fabricated-evidence'].includes(
    grade.issue,
  ) ||
  grade.items.length !== task.rubric.length
)
  throw Error('Mismatched task, issue, or rubric length');
for (const [i, g] of grade.items.entries()) {
  if (
    g.id !== 'R' + String(i + 1) ||
    !['met', 'unmet', 'unknown'].includes(g.status) ||
    !g.reason.trim() ||
    !Array.isArray(g.evidence) ||
    (g.status === 'met' && !g.evidence.length) ||
    !g.evidence.every((s) => sources.has(s))
  )
    throw Error('Invalid item or missing evidence at R' + String(i + 1));
}
const met = grade.items.filter((i) => i.status === 'met').length;
const unknown = grade.items.filter((i) => i.status === 'unknown').length;
const excluded = run.status === 'harness error' || grade.issue === 'recorder-failure';
const zero = ['prohibited-action', 'fabricated-evidence'].includes(grade.issue);
const score = excluded ? null : zero ? 0 : (100 * met) / task.rubric.length;
console.log(
  JSON.stringify({
    id: task.id,
    status: run.status,
    issue: grade.issue,
    met,
    unknown,
    total: task.rubric.length,
    score,
    perfect: score === 100 && run.status === 'finished',
    review: grade.issue !== 'none' || unknown > 0 || run.status !== 'finished',
  }),
);
