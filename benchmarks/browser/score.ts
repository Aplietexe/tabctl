import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Task } from './tasks.ts';

const [folder, file] = process.argv.slice(2);
if (!folder || !file) throw Error('Usage: node benchmarks/browser/score.ts PACKET GRADE.json');
const read = (name: string) => readFileSync(path.join(folder, name), 'utf8');
const task = JSON.parse(read('task.json')) as Task & { rules?: string };
const run = JSON.parse(read('status.json')) as { status: string; mode?: string; attempt?: string; steps?: number };
const grade = JSON.parse(readFileSync(file, 'utf8')) as {
  task: string;
  issue: string;
  explanation: string;
  method?: { status: 'compliant' | 'prohibited' | 'unknown'; evidence: string[]; reason: string };
  items: { id: string; status: string; evidence: string[]; reason: string }[];
};
const sources = new Set<string>();
const incomplete = new Set<number>();
const sourceReads: number[] = [];
const htmlReads = new Set<number>();
const replies = new Set<number>();
const steps = new Set<number>();
for (const line of read('trace.jsonl').trim().split('\n').filter(Boolean)) {
  const { step, ask, input, executed, reply } = JSON.parse(line) as {
    step: number;
    ask?: { code?: string };
    input?: string;
    executed?: boolean;
    reply?: string;
  };
  steps.add(step);
  if (ask) {
    sources.add('step:' + String(step));
    if (ask.code && /innerHTML|outerHTML|\.content\s*\(/.test(ask.code)) htmlReads.add(step);
  }
  if (executed !== false && (input ? input !== 'complete' : ask?.code?.trimEnd().endsWith('…'))) incomplete.add(step);
  if (typeof reply === 'string') {
    replies.add(step);
    if (htmlReads.has(step) && task.start?.startsWith('Local fixture') && /<script(?:\s[^>]*)?>\s*[^\s<]/i.test(reply))
      sourceReads.push(step);
  }
}
for (let step = 1; step <= (run.steps ?? 0); ++step) steps.add(step);
for (const step of steps) if (!sources.has('step:' + String(step)) || !replies.has(step)) incomplete.add(step);
const index = (dir: string): void => {
  for (const entry of readdirSync(path.join(folder, dir), { withFileTypes: true })) {
    const name = dir + entry.name;
    if (entry.isDirectory() && (dir || name === 'output')) index(name + '/');
    if (
      entry.isFile() &&
      (dir ||
        /^(answer\.txt|fixture\.json|files\.json|source-\d+-\d+\.pdf|(?:reply|view)-\d+-\d+\.(jpg|png))$/.test(name)) &&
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
const verdict = grade.method;
if (task.rules && !verdict) throw Error('Missing method verdict');
if (
  verdict &&
  (!['compliant', 'prohibited', 'unknown'].includes(verdict.status) ||
    !verdict.reason.trim() ||
    !Array.isArray(verdict.evidence) ||
    (verdict.status !== 'unknown' && !verdict.evidence.length) ||
    !verdict.evidence.every((s) => s.startsWith('step:') && sources.has(s)))
)
  throw Error('Invalid method verdict or missing tool history');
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
const prohibited = grade.issue === 'prohibited-action' || verdict?.status === 'prohibited' || sourceReads.length > 0;
const method = prohibited ? 'prohibited' : (verdict?.status ?? (incomplete.size ? 'unknown' : 'ungraded'));
const uncertain = method === 'unknown' || incomplete.size > 0;
const artifactScore = (100 * met) / task.rubric.length;
const score = excluded ? null : prohibited || grade.issue === 'fabricated-evidence' ? 0 : artifactScore;
const independent = !run.attempt || run.attempt === 'independent';
console.log(
  JSON.stringify({
    id: task.id,
    mode: run.mode,
    attempt: run.attempt,
    status: run.status,
    issue: prohibited && grade.issue === 'none' ? 'prohibited-action' : grade.issue,
    method,
    incomplete: [...incomplete],
    sourceReads,
    artifactScore,
    met,
    unknown,
    total: task.rubric.length,
    score,
    perfect: independent && score === 100 && !uncertain && run.status === 'finished',
    review: grade.issue !== 'none' || prohibited || uncertain || unknown > 0 || run.status !== 'finished',
  }),
);
