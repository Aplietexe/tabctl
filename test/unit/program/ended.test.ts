// What a script may still do when it has ended: its tabs can belong to somebody else by then.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meaningOf, sorted } from '../../../src/program/scripts/calls.ts';
import { mayAfterEnd } from '../../../src/program/scripts/ended.ts';
import { Script } from '../../../src/program/scripts/script.ts';
import type { JobId } from '../../../src/shared/names.ts';

class Part {
  readonly _connection = {};
  readonly _type: string;
  constructor(type: string) {
    this._type = type;
  }
}
const may = (kind: string, name: string): boolean => mayAfterEnd({ real: new Part(kind), name });

test('it listens, reads what an event brought, and says where to look', () => {
  for (const [kind, names] of Object.entries({
    Page: 'on off url mainFrame locator getByRole',
    Frame: 'name parentFrame',
    Request: 'url postData response',
    Response: 'text json',
    ConsoleMessage: 'text args',
    JSHandle: 'jsonValue',
    Download: 'path saveAs',
    Dialog: 'type message defaultValue page',
  }))
    for (const name of names.split(' ')) assert.ok(may(kind, name), `${kind}.${name}`);
});

test('nothing that acts, sets something up or asks the page is left', () => {
  const others = sorted().filter((name) => meaningOf('Page', name) !== 'names');
  assert.ok(others.length > 100);
  for (const name of others) assert.ok(!may('Page', name), name);
  for (const [kind, name] of [
    ['Keyboard', 'press'],
    ['JSHandle', 'evaluate'],
    ['Download', 'cancel'],
    ['Dialog', 'accept'],
    ['Dialog', 'dismiss'],
    ['FileChooser', 'setFiles'],
    ['BrowserContext', 'newPage'],
    ['Something', 'new'],
  ] as const)
    assert.ok(!may(kind, name), `${kind}.${name}`);
});

test('what it does when it ends is called off and told, unless it is done after all, and its listeners go on', async () => {
  const script = new Script({ job: 'x' as JobId, text: '', at: 'here/chrome', tab: undefined, files: [] }, () => {});
  const untilTheEnd = (): Promise<never> =>
    new Promise((_, failed) => script.done.addEventListener('abort', () => failed(script.done.reason)));
  const started = (call: string) => ({ call, asked: new Error(), became: () => 'unknown' as const });
  const closing = Promise.withResolvers<void>();
  await script.goesOn(Promise.resolve(), started('done before'));
  const why = (made: Promise<never>): Promise<unknown> => made.catch((error: unknown) => error);
  const failed = [why(script.goesOn(untilTheEnd(), started('click'))), why(script.goesOn(untilTheEnd()))];
  const close = script.goesOn(closing.promise, started('close'));
  void script.goesOn(new Promise(() => {}), started('chrome'));
  script.end({ how: 'finished', gave: undefined });
  const over = script.ceased(50);
  closing.resolve();
  await Promise.all([over, close]);
  assert.deepEqual(
    script.leftUnderWay.map(({ call }) => call),
    ['click', 'chrome'],
  );
  for (const error of await Promise.all(failed)) script.failedAside(error, error);
  script.failedAside('other', new Error('page.click: ', { cause: script.done.reason }));
  assert.equal(script.asides.length, 0, 'also as Playwright says it');
  script.failedAside('own', new Error('its own'));
  assert.equal(script.asides.length, 1);
  assert.equal(script.stopped.aborted, false);
});
