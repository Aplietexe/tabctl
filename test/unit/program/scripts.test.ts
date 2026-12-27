// What scripts do to themselves, to each other and to the process they share.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { suite, test } from 'node:test';
import type { Asked, Order, Outcome } from './scripts-host.ts';

interface Ran {
  readonly outcomes: readonly Outcome[];
  /** Errors and words that belong to no script. */
  readonly lost: readonly string[];
  /** What came out where the browser listens. */
  readonly channel: string;
  readonly isKilled: boolean;
  readonly blocked: boolean;
}

async function run(...scripts: (Order | string)[]): Promise<Ran> {
  const folder = mkdtempSync(path.join(tmpdir(), 'tabctl-scripts-'));
  try {
    const asked: Asked = {
      scripts: scripts.map((one) => (typeof one === 'string' ? { text: one } : one)),
      to: path.join(folder, 'outcomes'),
      blocked: path.join(folder, 'blocked'),
    };
    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'scripts-host.ts'), JSON.stringify(asked)]);
    let channel = '';
    let errors = '';
    child.stdout.on('data', (text) => (channel += String(text)));
    child.stderr.on('data', (text) => (errors += String(text)));
    const killed = await new Promise<boolean>((done) => child.once('close', (_, by) => done(by !== null)));
    const blocked = existsSync(asked.blocked);
    // Windows does not say how a process ended.
    const isKilled = killed || (process.platform === 'win32' && !existsSync(asked.to));
    if (isKilled) return { outcomes: [], lost: [], channel, isKilled, blocked };
    assert.ok(existsSync(asked.to), errors);
    const { outcomes, lost } = JSON.parse(readFileSync(asked.to, 'utf8')) as Pick<Ran, 'outcomes' | 'lost'>;
    return { outcomes, lost, channel, isKilled, blocked };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const quiet = { notes: [], asides: [] };

// Each has a process of its own, and most of their time is waiting.
void suite('scripts that share a process', { concurrency: 3 }, () => {
  void test('an expression gives back what it is, statements what they return, and both may wait', async () => {
    const { outcomes } = await run(
      '1 + 1',
      'await Promise.resolve([1, { a: 2 }]);',
      'const x = await Promise.resolve(3);\nreturn x',
      'const page = 4; return page',
      "const { sep } = require('node:path'); const os = await import('node:os'); return [sep.length, typeof os.EOL]",
    );
    const gave = [2, [1, { a: 2 }], 3, 4, [1, 'string']];
    assert.deepEqual(
      outcomes,
      gave.map((one) => ({ how: 'finished', gave: one, ...quiet })),
    );
  });

  void test('a script that never pauses is ended at its line, and the others go on', async () => {
    const { outcomes, isKilled } = await run(
      "log('begins');\nlet n = 0;\nfor (;;) n += 1;",
      "for (let i = 0; i < 12; i++) await sleep(100);\nreturn 'the other'",
      'setTimeout(() => {\n  while (true);\n}, 100);\nawait sleep(60_000)',
      'await null;\nconst grow = (n) => {\n  for (;;) JSON.stringify(n);\n};\ngrow(1)',
    );
    assert.equal(isKilled, false);
    assert.deepEqual(
      outcomes.map(({ how, line, gave }) => [how, line ?? gave]),
      [
        ['frozen', 3],
        ['finished', 'the other'],
        ['frozen', 2],
        ['frozen', 3],
      ],
    );
    assert.deepEqual(outcomes[0]?.notes, ['begins']);
  });

  void test('a command that holds everything ends the program, and the next one finds that out', async () => {
    const { isKilled, blocked } = await run("require('node:child_process').execSync('sleep 20')");
    assert.deepEqual([isKilled, blocked], [true, true]);
    const short = await run("require('node:child_process').execSync('sleep 0.2'); return 'done'");
    assert.deepEqual([short.outcomes[0]?.gave, short.blocked], ['done', false]);
  });

  void test('no script can end the process that all share, or move it', async () => {
    const { outcomes, lost } = await run(
      'process.exit(3)',
      "process.kill(process.pid, 'SIGTERM')",
      "process.chdir('/')",
      'setTimeout(() => process.exit(3), 1); await sleep(50); return process.kill(process.pid, 0)',
      "return process.cwd() === '/'",
    );
    const [exit, kill, chdir, later, where] = outcomes;
    assert.match(exit?.error ?? '', /process\.exit\(\) is not for scripts/);
    assert.match(kill?.error ?? '', /the process of tabctl itself/);
    assert.match(chdir?.error ?? '', /whole paths/);
    assert.equal(later?.gave, true);
    assert.match(later?.asides[0] ?? '', /process\.exit\(\) is not for scripts/);
    assert.equal(where?.gave, false);
    assert.deepEqual(lost, []);
  });

  void test('what a script writes to the console is its own note, and never gets into the channel', async () => {
    const { outcomes, channel, lost } = await run(
      "console.log('one', { a: 1 }); process.stdout.write('two\\n'); console.error('three')",
      "require('node:child_process').execSync('echo out; cat', { stdio: 'inherit' }); console.log('four')",
      `const { spawn } = await import('node:child_process');
       const child = spawn('sh', ['-c', 'echo out; cat'], { stdio: ['inherit', 'inherit', 'ignore'] });
       return new Promise((done) => child.on('close', done))`,
    );
    assert.deepEqual(outcomes[0]?.notes, ['one { a: 1 }', 'two', 'three']);
    assert.deepEqual(outcomes[1], { how: 'finished', notes: ['four'], asides: [] });
    assert.equal(outcomes[2]?.gave, 0);
    assert.deepEqual([channel, lost], ['', []]);
  });

  void test('an error that nobody waited for belongs to the script it came from', async () => {
    const { outcomes, lost } = await run(
      "setTimeout(() => { throw new Error('in a timer') }, 1); await sleep(30); return 'a'",
      "void Promise.reject(new Error('a promise')); await sleep(30); return 'b'",
      "const later = Promise.reject(new Error('waited for')); await sleep(30); return later.catch(() => 'c')",
      "require('node:fs').readFile('/', () => { throw new Error('from Node') }); await sleep(30); return 'd'",
      "void open('x'); await sleep(30); return 'e'",
    );
    assert.deepEqual(
      outcomes.map(({ gave, asides }) => [gave, asides]),
      [
        ['a', ['in a timer']],
        ['b', ['a promise']],
        ['c', []],
        ['d', ['from Node']],
        ['e', ['open: x was not found']],
      ],
    );
    assert.deepEqual(lost, []);
  });

  void test('an error has its line also when it was made later, by us or by Node', async () => {
    const { outcomes } = await run(
      "await sleep(1);\nawait open('https://jobs.example/job-1234:5')",
      "await sleep(1);\nawait fs.promises.readFile('/not/there')",
      "await sleep(1);\nthrow 'a text'",
    );
    assert.deepEqual(
      outcomes.map(({ line }) => line),
      [2, 2, undefined],
    );
  });

  void test('nothing of a stopped script goes on, and nothing is left of one that ended', async () => {
    const { outcomes, lost } = await run(
      {
        text: "setInterval(() => log('tick'), 20); try { await sleep(5_000) } finally { log('last') }",
        stopAfter: 100,
      },
      { text: "for (;;) { await sleep(10).catch(() => {}); log('again') }", stopAfter: 100 },
      "setTimeout(() => log('too late'), 20); setInterval(() => log('too late'), 20); return 'over'",
    );
    const [ticks, stubborn, over] = outcomes;
    assert.deepEqual([ticks?.how, stubborn?.how, over?.how], ['stopped', 'stopped', 'finished']);
    assert.ok((ticks?.notes.length ?? 0) < 8, `it ticked on: ${ticks?.notes.length}`);
    assert.ok((stubborn?.notes.length ?? 0) < 15, `it went on: ${stubborn?.notes.length}`);
    assert.deepEqual([over?.notes, lost], [[], []]);
  });
});
