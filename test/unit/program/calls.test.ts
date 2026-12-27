// Calls of a page to functions of a script, on their way to Playwright. That they work in a browser, and that no other tab
// has anything of it: test/end-to-end/agents/exposed-functions.ts
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Calls } from '../../../src/program/relay/calls.ts';
import { BINDING } from '../../../src/program/relay/inside.ts';
import { Own } from '../../../src/program/relay/own.ts';
import { type Child, Worlds } from '../../../src/program/relay/worlds.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';

const ADD = 'Page.addScriptToEvaluateOnNewDocument';
const REMOVE = 'Page.removeScriptToEvaluateOnNewDocument';
const FRAME = 'top';

/** A tab with one page. Of the script worlds in document n, 10n + 1 is the page's own, + 2 Playwright's and + 3 ours. */
function tab() {
  let document = 0;
  let scripts = 0;
  /** Until this resolves the browser does not say which world is the page's own. */
  let known: Promise<void> = Promise.resolve();
  const sent: { readonly method: string; readonly params: JsonObject; readonly child: Child }[] = [];
  const heard: JsonObject[] = [];
  const cdp = async (method: string, params: JsonObject, child: Child): Promise<JsonObject> => {
    sent.push({ method, params, child });
    const now = document * 10;
    if (method === 'Page.createIsolatedWorld')
      return { executionContextId: now + (params['worldName'] === 'pw' ? 2 : 3) };
    if (method === 'Runtime.evaluate') return { result: { objectId: '1.2.3' } };
    if (method === 'DOM.describeNode') return { node: { backendNodeId: 5 } };
    if (method === 'DOM.resolveNode') return known.then(() => ({ object: { objectId: `1.${now + 1}.3` } }));
    return method === ADD ? { identifier: `script ${++scripts}` } : {};
  };
  const line = {
    cdp,
    emit: (method: string, params: JsonObject) => {
      if (method === 'Runtime.bindingCalled') heard.push(params);
    },
  };
  const own = new Own(cdp, async () => {});
  const worlds = new Worlds(line, (child, frame) => own.listen(child, frame, true));
  const calls = new Calls(line, own, worlds);
  const load = async (): Promise<void> => {
    document++;
    worlds.forget(null, FRAME);
    await worlds.create(null, { frameId: FRAME, worldName: 'pw' });
  };
  /** The page of document `of` calls. */
  const call = (seq: number, of = document): void =>
    calls.called({
      what: 'called',
      more: JSON.stringify({ name: 'ask', seq }),
      from: { session: null, world: of * 10 + 3 },
    });
  const slow = (): (() => void) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    known = promise;
    return resolve;
  };
  return {
    calls,
    worlds,
    sent,
    heard,
    load,
    call,
    slow,
    of: (method: string) => sent.filter((x) => x.method === method),
  };
}
const said = (seq: number, world: number) => ({
  name: BINDING,
  payload: JSON.stringify({ name: 'ask', seq }),
  executionContextId: world,
});

void describe('functions that a script gives to its page', () => {
  void test('without any, the browser gets no command, also not for a frame that comes', async () => {
    const { calls, sent } = tab();
    await calls.start(null);
    await calls.start('frame of another site');
    assert.deepEqual(sent, []);
  });

  void test('every session gets both halves, ours first, and gives them back', async () => {
    const { calls, of } = tab();
    await calls.turn(true, [null, 'a']);
    await calls.start('b');
    assert.deepEqual(
      of(ADD).map(({ child, params }) => [child, 'worldName' in params]),
      [null, 'a', 'b'].flatMap((child) => [
        [child, true],
        [child, false],
      ]),
    );
    await calls.turn(false, [null, 'a', 'b']);
    assert.deepEqual(
      of(REMOVE).map(({ child, params }) => [child, params['identifier']]),
      [
        [null, 'script 1'],
        [null, 'script 2'],
        ['a', 'script 3'],
        ['a', 'script 4'],
        ['b', 'script 5'],
        ['b', 'script 6'],
      ],
    );
  });

  void test('after a cut the halves meet under another name, or the page would be heard twice', async () => {
    const { calls, of } = tab();
    const links = () => of(ADD).map(({ params }) => /_[\da-f-]{36}/.exec(JSON.stringify(params))?.[0]);
    await calls.turn(true, [null]);
    await calls.start(null);
    const [first, same, second, again] = links();
    assert.ok(first && second);
    assert.deepEqual([same, again], [first, second]);
    assert.notEqual(first, second);
  });

  void test('a call from a page that Playwright knows is told at once, before the page can go away', async () => {
    const { load, call, heard } = tab();
    await load();
    call(1);
    assert.deepEqual(heard, [said(1, 11)]);
  });

  void test('calls from the first moment wait until Playwright knows the page, and keep their order', async () => {
    const { calls, worlds, load, call, heard, slow } = tab();
    const goOn = slow();
    const loaded = load();
    await Promise.resolve();
    worlds.look(null, FRAME);
    call(1);
    call(2);
    assert.deepEqual(heard, []);
    goOn();
    await loaded;
    await calls.settled(ADD, null);
    call(3);
    await waitFor(() => heard.length === 3);
    assert.deepEqual(heard, [said(1, 11), said(2, 11), said(3, 11)]);
  });

  void test('a call from a page that is gone by then runs the function, and no call of the next page gets its answer', async () => {
    const { load, call, heard } = tab();
    await load();
    await load();
    call(1, 1);
    assert.deepEqual(heard, [said(0, 21)]);
  });
});

/** Without a clock: all that is under way here ends by itself. */
async function waitFor(isSo: () => boolean): Promise<void> {
  for (let n = 0; n < 100 && !isSo(); n++) await new Promise(setImmediate);
}
