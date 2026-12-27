import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChannelEnded, TabGone } from '../../../src/program/channel.ts';
import { frame } from '../../../src/program/framing.ts';
import type { BrowserEvent } from '../../../src/shared/channel.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { browser } from './played.ts';

const tab = (id: number) => id as TabId;

test('a reply reaches the one who asked, whatever the order', async () => {
  const { channel, heard, say, settled } = browser();
  const answers = Promise.all([
    channel.ask('closedParts', { tab: tab(1), near: '', othersMs: 1 }),
    channel.ask('closedParts', { tab: tab(2), near: '', othersMs: 1 }),
  ]);
  await settled();
  assert.deepEqual(
    heard.map((message) => 'give' in message && message.give),
    [
      { tab: 1, near: '', othersMs: 1 },
      { tab: 2, near: '', othersMs: 1 },
    ],
  );
  say({ reply: 2, result: true });
  say({ reply: 1, result: false });
  assert.deepEqual(await answers, [false, true]);
});

test('a refusal of the browser is an error with its reason', async () => {
  const { channel, say } = browser();
  const answer = channel.ask('close', { tab: tab(1) });
  say({ reply: 1, error: 'No tab with id: 1.' });
  await assert.rejects(answer, /No tab with id: 1/);
});

test('messages arrive whole when the pipe cuts them anywhere', async () => {
  const { channel, toProgram, settled } = browser();
  const events: BrowserEvent[] = [];
  channel.onEvent((event) => events.push(event));
  const text = ['ä€😀', 'x'.repeat(300_000), ''];
  const bytes = Buffer.concat(
    text.map((says, i) => frame(JSON.stringify({ event: i + 1, is: { on: 'page', tab: 1, says } }))),
  );
  for (let at = 0; at < bytes.length; at += 65_521) toProgram.write(bytes.subarray(at, at + 65_521));
  for (const byte of frame(JSON.stringify({ event: 4, is: { on: 'removed', tab: 9 } })))
    toProgram.write(Buffer.from([byte]));
  await settled();
  assert.deepEqual(
    events.map((event) => ('says' in event ? event.says : event.on)),
    [...text, 'removed'],
  );
});

test('nothing above 1 MB goes to the browser, and the parts give the whole again', async () => {
  const { channel, heard, settled } = browser();
  const text = '😀"€'.repeat(400_000);
  void channel.ask('cdp', { tab: tab(1), method: 'Page.setDocumentContent', params: { text } }).catch(() => {});
  await settled();
  const parts = heard.filter((message) => 'part' in message);
  assert.ok(parts.length > 1 && parts.length === heard.length);
  for (const part of parts) assert.ok(frame(JSON.stringify(part)).length < 1_000_000);
  assert.ok(parts.every(({ of, long }) => of === parts.length && long === parts[0]?.long));
  const whole = JSON.parse(parts.map((part) => part.text).join(''));
  assert.equal(whole.give.params.text, text);
});

test('when a tab goes, everything asked of it ends with that reason, and nothing else', async () => {
  const { channel, say } = browser();
  const run = channel.ask('cdp', { tab: tab(1), method: 'Runtime.evaluate', params: {} });
  const connect = channel.ask('attach', { tab: tab(1), agents: true });
  const close = channel.ask('close', { tab: tab(1) });
  const other = channel.ask('cdp', { tab: tab(2), method: 'Runtime.evaluate', params: {} });
  say({ event: 1, is: { on: 'removed', tab: 1 } });
  await assert.rejects(run, TabGone);
  await assert.rejects(connect, TabGone);
  assert.equal(await close, null);
  say({ reply: 4, result: { ok: 1 } });
  assert.deepEqual(await other, { ok: 1 });
});

test('when the browser goes, everything ends, also what is asked later', async () => {
  const { channel, toProgram } = browser();
  const run = channel.ask('cdp', { tab: tab(1), method: 'Runtime.evaluate', params: {} });
  toProgram.end();
  await assert.rejects(run, ChannelEnded);
  await channel.closed;
  await assert.rejects(channel.ask('tabs', {}), ChannelEnded);
});

test('what the extension never says is not passed on', async () => {
  const { channel, say, log, settled } = browser();
  const events: BrowserEvent[] = [];
  channel.onEvent((event) => events.push(event));
  for (const strange of [
    7,
    { event: 1, is: { on: 'removed' } },
    { event: 1, is: { on: 'removed', tab: '4' } },
    { event: 1, is: { on: 'constructor', tab: 4 } },
    { event: 1, is: { on: 'cdp', tab: 4, method: 'Page.x', params: [] } },
    { event: 1, is: { on: 'cdp', tab: 4, method: 'Page.x', params: {}, session: 5 } },
  ])
    say(strange);
  await settled();
  assert.deepEqual(events, []);
  assert.equal(log.filter(({ kind }) => kind.startsWith('error')).length, 6);
  const answer = channel.ask('attach', { tab: tab(1), agents: true });
  say({ reply: 1, result: { target: 5 } });
  await assert.rejects(answer, /something else/);
});

test('the log says when an event is missing', async () => {
  const { say, log, settled } = browser();
  say({ event: 1, is: { on: 'removed', tab: 1 } });
  say({ event: 3, is: { on: 'removed', tab: 3 } });
  say({ event: 4, is: { on: 'removed', tab: 4 } });
  await settled();
  assert.equal(log.filter(({ kind }) => kind === 'error: events are missing').length, 1);
});

test('the log has no page text, address or password', async () => {
  const { channel, say, log, settled } = browser();
  void channel.ask('attach', { tab: tab(1), agents: true });
  void channel.ask('cdp', { tab: tab(1), method: 'Input.insertText', params: { text: 'hunter2' } }).catch(() => {});
  say({ event: 1, is: { on: 'password', tab: 1, text: 'hunter2' } });
  say({ event: 2, is: { on: 'popup', tab: 2, opener: 1, url: 'https://hunter2.test/', attached: true } });
  say({ event: 3, is: { on: 'cdp', tab: 1, method: 'Runtime.consoleAPICalled', params: { text: 'hunter2' } } });
  say({ reply: 2, error: 'hunter2' });
  await settled();
  assert.deepEqual(
    log.map(({ kind }) => kind),
    ['attach', 'cdp', 'password', 'popup', 'cdp', 'refusal'],
  );
  assert.doesNotMatch(JSON.stringify(log), /hunter2/);
});

test('the log has nothing about tabs that no script has used, and no download', async () => {
  const { channel, say, log, settled } = browser();
  // The person's tab in front, which gets the keyboard back.
  const front = tab(7);
  void channel.ask('attach', { tab: front, agents: false, light: true });
  void channel.ask('cdp', { tab: front, method: 'Input.dispatchMouseEvent', params: {} });
  void channel.ask('detach', { tab: front });
  say({ event: 1, is: { on: 'appeared', tab: 8, url: 'https://mine.test/', agents: false } });
  say({ event: 2, is: { on: 'removed', tab: 8 } });
  say({ event: 3, is: { on: 'detached', tab: 7, why: 'target_closed' } });
  say({ event: 4, is: { on: 'download', item: { filename: 'mine' }, created: true } });
  for (const reply of [1, 2, 3]) say({ reply, result: reply === 1 ? { target: 'x' } : {} });
  await settled();
  assert.deepEqual(log, []);

  // It becomes one that a script uses, and only from then on.
  void channel.ask('attach', { tab: tab(8), agents: false });
  say({ event: 5, is: { on: 'appeared', tab: 8, url: 'https://mine.test/', agents: false } });
  await settled();
  assert.deepEqual(
    log.map(({ kind, tab }) => [kind, tab]),
    [
      ['attach', 8],
      ['appeared', 8],
    ],
  );
});

test('the log does not say how long a list of tabs is', async () => {
  const { channel, say, log, settled } = browser();
  void channel.ask('tabs', {});
  say({ reply: 1, result: [] });
  await settled();
  assert.deepEqual(log, [
    { to: 'extension', kind: 'tabs', id: 1 },
    { to: 'program', kind: 'reply', id: 1 },
  ]);
});

test('an event does not overtake the reply that came before it', async () => {
  const { channel, toProgram } = browser();
  const order: string[] = [];
  const events = new Promise<void>((done) =>
    channel.onEvent(() => {
      order.push('event');
      done();
    }),
  );
  const asked = async () => {
    await channel.ask('closedParts', { tab: tab(1), near: '', othersMs: 1 });
    for (let step = 0; step < 20; step++) await Promise.resolve();
    order.push('reply');
  };
  const reply = asked();
  toProgram.write(
    Buffer.concat(
      [
        { reply: 1, result: true },
        { event: 1, is: { on: 'removed', tab: 2 } },
      ].map((message) => frame(JSON.stringify(message))),
    ),
  );
  await Promise.all([reply, events]);
  assert.deepEqual(order, ['reply', 'event']);
});

test('what arrived before the end still counts', async () => {
  const { channel, say, toProgram } = browser();
  const answer = channel.ask('closedParts', { tab: tab(1), near: '', othersMs: 1 });
  say({ reply: 1, result: true });
  toProgram.end();
  assert.equal(await answer, true);
});

const removed = (event: number) => frame(JSON.stringify({ event, is: { on: 'removed', tab: event } }));

test('the end is told only after all that came before it, such as the tabs that a browser closes when it quits', async () => {
  const { channel, toProgram } = browser();
  const order: string[] = [];
  channel.onEvent((event) => order.push(event.on));
  const ended = channel.closed.then(() => order.push('ended'));
  toProgram.end(Buffer.concat([1, 2, 3].map(removed)));
  await ended;
  assert.deepEqual(order, ['removed', 'removed', 'removed', 'ended']);
});

test('a listener that fails holds up nothing that comes after it, and not the end', async () => {
  const { channel, toProgram } = browser();
  const heard: number[] = [];
  channel.onEvent((event) => {
    if (!('tab' in event)) return;
    if (event.tab === 1) throw new Error('broken');
    heard.push(event.tab);
  });
  assert.throws(() => toProgram.emit('data', Buffer.concat([1, 2, 3].map(removed))), /broken/);
  toProgram.end();
  await channel.closed;
  assert.deepEqual(heard, [2, 3]);
});
