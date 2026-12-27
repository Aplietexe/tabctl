// What can come over a connection besides whole messages, and connections that broke while nobody used them.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { asLine } from '../../../src/connector/lines.ts';
import { closeLinks, Link, linkTo } from '../../../src/connector/link.ts';
import { send } from '../../../src/connector/machines.ts';
import { Lost, NotReached } from '../../../src/shared/reach.ts';
import { newMachine, noWay } from './connector.ts';

const folder = newMachine('pc').home;
let made = 0;

/** A machine made of a few lines of JavaScript: `n` is the number of the question, `count` how many came before. */
function far(onQuestion: string, atStart = ''): readonly string[] {
  made += 1;
  const file = path.join(folder, `far-${made}.mjs`);
  writeFileSync(
    file,
    `import { createInterface } from 'node:readline';
    const say = (text) => process.stdout.write(text);
    const browsers = (n) => say(JSON.stringify({ n, browsers: ['chrome'] }) + '\\n');
    const answer = (n) => say(JSON.stringify({ n, answer: { ok: true, parts: [{ text: 'done' }] } }) + '\\n');
    ${atStart}
    let count = 0;
    createInterface({ input: process.stdin }).on('line', (line) => {
      const { n, ask } = JSON.parse(line);
      ${onQuestion}
      count += 1;
    });`,
  );
  return [process.execPath, file];
}
const list = { ask: 'list', at: 'pc' } as const;
const open: Link[] = [];
const link = (command: readonly string[]): Link => {
  const next = new Link('pc', command);
  open.push(next);
  return next;
};
afterEach(() => {
  for (const one of open.splice(0)) one.close();
  closeLinks();
});

test('words of the other machine around the messages do no harm', async () => {
  const noisy = far(
    `say('\\x1b[?25l'); ask ? answer(n) : browsers(n); say('Update available: {7.5}\\r\\n');`,
    `say('Welcome to {pc}\\r\\n\\r\\n[motd]\\n');`,
  );
  const { answer } = await link(noisy).ask({}, list);
  assert.deepEqual(answer.parts, [{ text: 'done' }]);
});

test('only ASCII is sent, because a Windows shell in between writes everything else in a character set of its own', () => {
  const message = { n: 1, text: 'ñ € 😀 \u2028' };
  assert.match(asLine(message), /^[\x20-\x7e]+\n$/);
  assert.deepEqual(JSON.parse(asLine(message)), message);
});

test('a machine that says why it is not there: nothing was sent, and the reason is passed on', async () => {
  const command = noWay('Warning: added pc to known hosts\nPermission denied');
  await assert.rejects(link(command).ask({}, list), (error) => {
    assert.ok(error instanceof NotReached);
    assert.equal(error.message, 'Permission denied');
    return true;
  });
  await assert.rejects(link(['/no/such/program']).ask({}, list), NotReached);
});

test('a broken connection ends every call that waits, with the reason', async () => {
  const breaks = far(`if (!ask) browsers(n); else if (count === 3) { console.error('Broken pipe'); process.exit(1); }`);
  const connection = link(breaks);
  const waiting = await Promise.allSettled([1, 2, 3].map(() => connection.ask({}, list)));
  for (const one of waiting) {
    assert.ok(one.status === 'rejected' && one.reason instanceof Lost);
    assert.equal(one.reason.message, 'Broken pipe');
  }
  // From here on it is certain that nothing is sent.
  await assert.rejects(connection.ask({}, list), NotReached);
});

test('a message that cannot be read ends the connection, so that nobody waits for its answer', async () => {
  const damaged = far(`ask ? say(JSON.stringify({ n, answer: { ok: 'yes' } }) + '\\n') : browsers(n);`);
  await assert.rejects(link(damaged).ask({}, list), /could not be read/);
  const cut = far(`ask ? say(JSON.stringify({ n, answer: {} }).slice(0, -1) + '\\n') : browsers(n);`);
  await assert.rejects(link(cut).ask({}, list), /arrived damaged/);
});

test('a refusal is for one question, and the others go on', async () => {
  const refuses = far(
    `ask?.at === 'x' ? say(JSON.stringify({ n, failed: 'no' }) + '\\n') : ask ? answer(n) : browsers(n);`,
  );
  const connection = link(refuses);
  await assert.rejects(connection.ask({}, { ask: 'list', at: 'x' }), /no/);
  assert.equal((await connection.ask({}, list)).answer.ok, true);
});

test('a connection that broke while nobody used it is opened again without a word', async () => {
  // As when a laptop slept.
  const command = far(`ask ? answer(n) : browsers(n); if (count === 0) process.stdout.end(() => process.exit());`);
  const first = linkTo('pc', command);
  while (first.open) await nextTurn();
  const again = far(`ask ? answer(n) : browsers(n);`);
  const { answer } = await send({ name: 'pc', link: () => linkTo('pc', again) }, {}, list);
  assert.equal(answer.ok, true);
});
