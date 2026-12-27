// What tabctl relies on inside Playwright, in the version that is installed. A new version that moved one of these places
// has to be seen here, and not in a page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { meaningOf, sorted } from '../../../src/program/scripts/calls.ts';
import { LAST_OF_SOCKETS, SOCKETS } from '../../../src/program/relay/given.ts';
import { ACTS } from '../../../src/program/relay/use.ts';
import {
  BINDING,
  changeScript,
  CLICKS,
  COUNTS_REFERENCES,
  ENTERS_FRAME,
  GIVES_REFERENCES,
  hideNames,
  TELLS_NAVIGATED,
} from '../../../src/program/relay/inside.ts';

const { resolve } = createRequire(import.meta.url);
const file = path.join(path.dirname(resolve('playwright-core/package.json')), 'lib/coreBundle.js');
const bundle = readFileSync(file, 'utf8');
const times = (text: string): number => bundle.split(text).length - 1;

void test('its script for pages counts references in one place', () => {
  assert.equal(times(COUNTS_REFERENCES), 1);
  assert.ok(times(`injected.${GIVES_REFERENCES}`) + times(`.${GIVES_REFERENCES}(`) > 0);
});

void test('it sends what it runs in a page as text, and gets objects as lists of names and values', () => {
  assert.equal(times('const script = `(utilityScript, ...handles) => utilityScript.evaluate('), 1);
  assert.ok(times('const o = ["o"];') > 0);
  assert.ok(times('node.ref = ariaNode.ref;') > 0);
});

void test('it keeps the reference of an element where tabctl looks for it', () => {
  assert.ok(times('._ariaRef = ariaRef;') > 0);
  assert.equal(times(`+ "e" + ++lastRef }`), 1);
});

void test('it tells of a new document where tabctl listens', () => {
  assert.equal(times(TELLS_NAVIGATED), 1);
  assert.ok(times('event.newDocument') > 0);
});

void test('it looks at a click in one place, and asks for what it saw with the same words', () => {
  for (const place of CLICKS.inThePage) assert.equal(times(place), 1, place);
  assert.ok(times(`evaluate(${CLICKS.outside})`) > 0);
});

void test('it tries a click in the two places where tabctl lets one wait for the other', () => {
  assert.equal(times('async _performPointerAction(progress2, action, '), 1);
  assert.equal(times('this._performPointerAction(progress'), 1);
  assert.equal(times('async _retryWithProgressIfNotConnected(progress2, target, options, action) {'), 1);
});

void test('what a locator looks for says where it goes into a frame', () => {
  assert.ok(times(`>> ${ENTERS_FRAME} >>`) > 0);
});

void test('it says what was typed in these places alone, in quotes', () => {
  const quoted = bundle.matchAll(/progress\d*\.log\(`[^`]*?(\w+)\("\$\{\w+\}"\)`\)/g);
  assert.deepEqual(
    [...quoted].map(([, call = '']) => call).toSorted((a, b) => a.localeCompare(b)),
    ['fill', 'press', 'type'],
  );
});

void test('it gives functions to a page in the places that tabctl changes, and under the names that it hides', () => {
  for (const place of [
    `kBindingName = "${BINDING}"`,
    `kBindingsControllerProperty = "${BINDING}controller__"`,
    `= "${SOCKETS}"`,
    'async exposePlaywrightBindingIfNeeded() {',
    'async exposeBinding(progress2, name, playwrightBinding, noGlobal) {',
    'async removeExposedBinding(binding) {',
    'allInitScripts() {',
    'this._routeWebSocketInitScript = await WebSocketRouteDispatcher.install(',
    'existingDispatcher(',
    '_evaluateCallbacks = []',
  ])
    assert.ok(times(place) > 0, place);
  assert.equal(times(LAST_OF_SOCKETS), 1);
});

void test('no name of Playwright goes to a page with such a function, however deep it is in a command', () => {
  const params = {
    source: `globalThis['${BINDING}controller__']`,
    arguments: [{ value: `${SOCKETS} __pwWebSocketDispatch` }],
  };
  const hidden = JSON.stringify(hideNames(params));
  assert.doesNotMatch(hidden, /playwright|__pw/);
  assert.equal(new Set(hidden.match(/_[\da-f]{32}\d+/g)).size, 3, 'each has one of its own');
  assert.equal(hideNames({ expression: '1' }).expression, '1');
});

void test('the classes of its scripts for pages get names that say nothing, and not the same one', () => {
  const made = ['Utility', 'Injected'].map((of) => {
    const makes = `new (module.exports.${of}Script())(`;
    assert.ok(times(makes) > 0, makes);
    const changed = changeScript(`var ${of}Script = class ${of}Script {}; return ${makes});`, 0);
    assert.doesNotMatch(changed, /UtilityScript|InjectedScript/);
    return /class (\w+)/.exec(changed)![1];
  });
  assert.notEqual(made[0], made[1]);
  assert.equal(changeScript('return InjectedScript', 0), 'return InjectedScript', 'what a script itself runs stays');
});

/** The classes that scripts get, which the bundle does not give out, by the names they have in it. */
const CLASSES = {
  Page: '_Page',
  Frame: '_Frame',
  Locator: '_Locator',
  ElementHandle: 'ElementHandle2',
  JSHandle: 'JSHandle2',
  FrameLocator: 'FrameLocator',
  Keyboard: 'Keyboard2',
  Mouse: 'Mouse2',
  Touchscreen: 'Touchscreen2',
  FileChooser: 'FileChooser2',
};

void test('every method of a page and of what is in it is in the table of what calls mean', () => {
  const module = new Module(file) as Module & { _compile(code: string, name: string): void };
  const names = Object.entries(CLASSES).map(([kind, name]) => `${kind}: ${name}`);
  module.filename = file;
  module._compile(`${bundle}\nmodule.exports = { ${names.join(', ')} };`, file);
  const classes = module.exports as Readonly<Record<string, { readonly prototype: object }>>;
  const known = new Map<string, Set<string>>();
  for (const [kind, { prototype }] of Object.entries(classes)) {
    const methods = Object.getOwnPropertyNames(prototype).filter((name) => !/^(_|constructor$)/.test(name));
    assert.ok(methods.length > 0, kind);
    known.set(kind, new Set(methods));
    const missing = methods.filter((name) => meaningOf(kind, name) === undefined);
    assert.deepEqual(missing, [], `${kind} has methods that nobody sorted`);
  }
  const all = new Set([...known.values()].flatMap((methods) => [...methods]));
  assert.deepEqual(
    sorted().filter((name) => !all.has(name)),
    [],
    'the table has names that Playwright does not',
  );
});

/** All else that it can do with a page. None of it lets the page do something that it would not do by itself. */
const LEAVES_IT =
  /^(aria|boundingBox|content|expect|frameElement|get|inner|input|is[A-Z]|json|ownerFrame|query|resolveSelector|screenshot|text|title|wait(?!ForFunction)|webmcpTools|dispose|close|consoleMessages|pageErrors|requests|clear(Console|Page)|(hideH|h)ighlight|emulateMedia|requestGC|(r|unr)egisterLocator|resolveLocator|setExtraHTTP|setNetwork|setViewport|setDockTile|pdf|st(art|op)(JS|CSS)Coverage|bringToFront|pickLocator|cancelPick|screencast|updateSubscription|webStorage)/;

void test('each call to a page counts either as one that acts there or as one that leaves it as it is', () => {
  const calls = [...bundle.matchAll(/scheme\.(?:Page|Frame|ElementHandle|JSHandle|Worker)(\w+)Params\b/g)];
  const names = new Set(calls.map(([, name = '']) => name[0]?.toLowerCase() + name.slice(1)));
  assert.ok(names.size > 90, String(names.size));
  assert.deepEqual(
    [...names].filter((name) => ACTS.test(name) === LEAVES_IT.test(name)),
    [],
  );
});
