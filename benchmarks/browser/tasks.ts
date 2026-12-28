import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const revision = '02d42e1437b0154bd1313026957d4262f627102a';
const release = 'https://raw.githubusercontent.com/ljang0/odysseys2-benchmark/' + revision + '/odysseys2-tasks.json';
const hash = '6aa36915e714f62f45ce60286682514c144dd5a95fe8bbb117f386c8099715ef';

export interface Task {
  id: string;
  title: string;
  start: string;
  prompt: string;
  setup: string;
  source: string;
  rubric: string[];
  evidence: string[];
}

interface Original {
  id: string;
  title: string;
  start_url: string;
  instruction: string;
  rubric: { id: string; name: string; requirement: string; weight: number }[];
}

async function published(): Promise<Original[]> {
  const file = path.resolve(import.meta.dirname, '../../test-results/odysseys2-' + revision + '.json');
  const saved = existsSync(file);
  const bytes = saved
    ? readFileSync(file)
    : Buffer.from(await (await fetch(release, { signal: AbortSignal.timeout(30000) })).arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== hash)
    throw Error('Unexpected Odysseys2 file. Check ' + release);
  if (!saved) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
  return (JSON.parse(bytes.toString()) as { tasks: Original[] }).tasks;
}

const read = (name: string): unknown => JSON.parse(readFileSync(path.join(import.meta.dirname, name), 'utf8'));

export async function catalog(personalOnly = false): Promise<Task[]> {
  const personal = read('personal.json') as Task[];
  if (personalOnly) return personal;
  const selection = read('public.json') as Record<string, { title: string; evidence: string }>;
  const all = await published();
  const tasks = Object.entries(selection).map(([id, item]) => {
    const t = all.find((x) => x.id === id);
    if (!t || t.title !== item.title || !t.rubric.every((r, i) => r.id === 'R' + String(i + 1) && r.weight === 1))
      throw Error('Mismatch for ' + id);
    return {
      id,
      title: t.title,
      start: t.start_url,
      prompt: t.instruction,
      setup: 'Clean, signed-out Chrome.',
      source: release,
      rubric: t.rubric.map((r) => r.name + ' — ' + r.requirement),
      evidence: [item.evidence],
    };
  });
  if (tasks.length !== 20 || tasks.reduce((s, t) => s + t.rubric.length, 0) !== 193)
    throw Error('Unexpected public selection');
  const combined = [...tasks, ...personal];
  if (new Set(combined.map((t) => t.id)).size !== combined.length) throw Error('Duplicate task ID');
  for (const t of combined) {
    if (!t.prompt || !t.start || !t.evidence.length || !t.rubric.length || t.rubric.some((r) => !r.trim()))
      throw Error('Incomplete task ' + t.id);
  }
  return combined;
}

if (import.meta.main) {
  const tasks = await catalog();
  const id = process.argv[2];
  if (id) {
    const task = tasks.find((t) => t.id === id);
    if (!task) throw Error('Unknown task ' + id);
    console.log(JSON.stringify(task, null, 2));
  } else {
    for (const t of tasks) console.log([t.id, t.title, t.rubric.length, t.start].join('\t'));
  }
}
