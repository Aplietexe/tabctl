// The core is only as good as the imitation of the browser that it was tried with. `fits` holds a log of the real channel
// against it. Here with the imitation's own logs, and with logs that no browser can have written.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import * as saving from '../../../src/core/tabs-saved.ts';
import * as core from '../../../src/core/tabs.ts';
import type { TabId } from '../../../src/core/names.ts';
import type { BrowserEvent, Json, JsonObject, Op } from '../../../src/shared/channel.ts';
import { fits } from '../../harness/imitation-log.ts';
import type { Logged } from '../../harness/imitation.ts';
import { logsOf } from './tabs-play.ts';
import { howMany } from './play.ts';

const tab = 7 as TabId;
const asks = {
  on: 'cdp',
  tab,
  method: 'Page.javascriptDialogOpening',
  params: { type: 'alert', message: 'Hi' },
} as const;
const closes = { on: 'cdp', tab, method: 'Page.javascriptDialogClosed', params: { result: true } } as const;
const removed = { on: 'removed', tab } as const;

/** Writes a log. Numbers of events are given by themselves. */
function log(write: (say: ReturnType<typeof writer>) => void): string[] {
  const lines: Logged[] = [];
  write(writer(lines));
  return fits(lines);
}
function writer(lines: Logged[]) {
  let last = 0;
  const to = (line: Pick<Logged, 'to' | 'message'>) => void lines.push({ t: lines.length, ...line });
  return {
    ask: (id: number, op: Op, give: JsonObject = { tab }) => to({ to: 'extension', message: { id, op, give } }),
    reply: (id: number, result: Json = {}) => to({ to: 'program', message: { reply: id, result } }),
    fail: (id: number, error: string) => to({ to: 'program', message: { reply: id, error } }),
    event: (is: BrowserEvent, number = ++last) => to({ to: 'program', message: { event: number, is } }),
  };
}

void describe('a log of the channel', () => {
  void test('that the imitation wrote fits', () =>
    logsOf({ ...core, ...saving }, howMany(300), (lines) => assert.deepEqual(fits(lines), [])));

  void test('fits when a reply and an event crossed on the way', () => {
    // The page asked after it was connected, and the question was heard of first.
    const early = log(({ ask, reply, event }) => {
      ask(1, 'attach');
      event(asks);
      reply(1);
    });
    assert.deepEqual(early, []);
    // Closed after the command had run.
    const late = log(({ ask, reply, event }) => {
      ask(1, 'attach');
      reply(1);
      ask(2, 'cdp', { tab, method: 'Page.navigate', params: {} });
      event(removed);
      reply(2);
    });
    assert.deepEqual(late, []);
    // Chrome takes the page apart once the tab is gone.
    const afterwards = log(({ ask, reply, event }) => {
      ask(1, 'attach');
      reply(1);
      event(removed);
      event({ on: 'cdp', tab, method: 'Page.frameDetached', params: {} });
      event({ on: 'refused', tab, url: 'https://site/', error: 'net::ERR_ABORTED' });
    });
    assert.deepEqual(afterwards, []);
    // The browser itself answers while the page stands still, and then the question is still open.
    const meanwhile = log(({ ask, reply, event }) => {
      ask(1, 'attach');
      reply(1);
      event(asks);
      ask(2, 'attach');
      ask(3, 'cdp', { tab, method: 'Page.screencastFrameAck', params: {} });
      ask(4, 'cdp', { tab, method: 'Page.handleJavaScriptDialog', params: { accept: true } });
      reply(2);
      reply(3);
      event(closes);
      reply(4);
    });
    assert.deepEqual(meanwhile, []);
  });

  void test('a late answer fits only if the program still thought the question was open', () => {
    const drawn = { on: 'cdp', tab, method: 'Runtime.bindingCalled', params: {} } as const;
    const answer = (heardThrough: number) =>
      log(({ ask, reply, event }) => {
        ask(1, 'attach');
        reply(1);
        event(asks, 168);
        event(closes, 169);
        event(drawn, 170);
        event(drawn, 171);
        ask(2, 'cdp', { tab, method: 'Page.handleJavaScriptDialog', params: { accept: true }, heardThrough });
        reply(2);
      });
    assert.deepEqual(answer(168), []);
    for (const heard of [167, 169]) assert.match(answer(heard).join('\n'), /reply 2.*no question was open/);
  });

  void test('a person can answer one question between letting go of the tab and connecting again', () => {
    const across = (when: 'early' | 'late' | 'twice' | 'failed' | 'elsewhere') =>
      log(({ ask, reply, event, fail }) => {
        ask(1, 'attach');
        reply(1);
        if (when === 'early') event(asks);
        const where = { tab: when === 'elsewhere' ? 8 : tab };
        ask(2, 'detach', where);
        ask(3, 'attach', where);
        if (when !== 'early') event(asks);
        event(asks);
        if (when === 'twice') event(asks);
        if (when === 'failed') fail(2, 'not detached');
        else reply(2);
      });
    assert.deepEqual(across('early'), []);
    assert.deepEqual(across('late'), []);
    for (const when of ['twice', 'failed', 'elsewhere'] as const) assert.match(across(when).join(), /another question/);
  });

  const impossible: { readonly [what: string]: readonly [Parameters<typeof log>[0], RegExp] } = {
    'a command ran in a page that a question had stopped': [
      ({ ask, reply, event }) => {
        ask(1, 'attach');
        reply(1);
        event(asks);
        ask(2, 'cdp', { tab, method: 'Runtime.evaluate', params: {} });
        reply(2);
      },
      /reply 2, cdp Runtime\.evaluate tab 7: it succeeded, but a question had stopped the page/,
    ],
    'a closed tab was connected': [
      ({ ask, reply, event }) => {
        event(removed);
        ask(1, 'attach');
        reply(1);
      },
      /reply 1, attach tab 7: it succeeded, but the tab was closed/,
    ],
    'a question was answered that was not open': [
      ({ ask, reply, event }) => {
        ask(1, 'attach');
        event(asks);
        event(closes);
        reply(1);
        ask(2, 'cdp', { tab, method: 'Page.handleJavaScriptDialog', params: { accept: true } });
        reply(2);
      },
      /reply 2.*no question was open/,
    ],
    'two questions were open at once': [
      ({ ask, event }) => {
        ask(1, 'attach');
        event(asks);
        event(asks);
      },
      /event 2, cdp, tab 7: it asks something while another question/,
    ],
    'a question closed twice': [
      ({ ask, event }) => {
        ask(1, 'attach');
        event(asks);
        event(closes);
        event(closes);
      },
      /event 3, cdp, tab 7: a question was closed, and none was open/,
    ],
    'a closed tab went on': [
      ({ ask, event }) => {
        ask(1, 'attach');
        event(removed);
        event(asks);
      },
      /event 2, cdp, tab 7: the tab was closed before/,
    ],
    'a new tab got an old number': [
      ({ ask, reply, event }) => {
        event(removed);
        ask(1, 'create', {});
        reply(1, { tab });
      },
      /reply 1, create: it succeeded, but tab 7 is not new/,
    ],
    'an event was lost': [
      ({ event }) => {
        event(removed, 1);
        event({ on: 'removed', tab: 8 as TabId }, 3);
      },
      /event 3: it came after 1/,
    ],
    'a page was heard that nobody had connected': [({ event }) => event(asks), /event 1, cdp, tab 7: nobody had conn/],
    'a request got two replies': [
      ({ ask, reply, fail }) => {
        ask(1, 'attach');
        reply(1);
        fail(1, 'Detached while handling command.');
      },
      /reply 1: this is the second one/,
    ],
    'a reply came to nothing': [({ reply }) => reply(5), /reply 5: nothing was asked/],
    'replies overtook each other': [
      ({ ask, reply, event }) => {
        ask(1, 'attach');
        reply(1);
        event(asks);
        event(closes);
        ask(2, 'cdp', { tab, method: 'Page.handleJavaScriptDialog', params: { accept: true } });
        ask(3, 'cdp', { tab, method: 'Runtime.evaluate', params: {} });
        event(asks);
        event(removed);
        // Alone this could have run before the second question. But the answer came first, and that needs the question.
        reply(2);
        reply(3);
      },
      /reply 3, cdp Runtime\.evaluate tab 7: it succeeded, but a question had stopped the page/,
    ],
  };
  for (const [what, [write, said]] of Object.entries(impossible))
    void test(`does not fit if ${what}`, () => {
      const wrong = log(write);
      assert.equal(wrong.length, 1, wrong.join('\n'));
      assert.match(wrong[0]!, said);
    });
});
