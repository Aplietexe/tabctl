// The numbers of elements over the life of a tab, with a browser that knows two documents.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Numbers } from '../../../src/program/relay/numbers.ts';
import { References } from '../../../src/program/relay/references.ts';
import type { Child, Worlds } from '../../../src/program/relay/worlds.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';

const child = {} as Child;
const written = (value: unknown): string => JSON.stringify(value) ?? '';
const COUNT = 'const a = 1;\nvar lastRef = 0;\nfunction next() {}';

/** A tab with one frame, whose document has these elements: the number of the node, and its reference. */
function tab(noted: Record<number, string>) {
  const page = {
    began: 1000,
    nodes: new Set(Object.keys(noted).map(Number)),
    given: undefined as unknown,
    stuck: false,
  };
  const elements = Object.entries(noted);
  const answers: Record<string, (params: JsonObject) => JsonObject> = {
    'Runtime.evaluate': ({ expression }) =>
      written(expression).includes('timeOrigin') && !written(expression).includes('function')
        ? { result: { value: page.began } }
        : { result: { objectId: 'list' } },
    'Runtime.callFunctionOn': (params) => {
      if (params['objectId'] !== 'list') {
        page.given = params['arguments'];
        return {};
      }
      const references = elements.map(([, ref]) => ({ role: 'button', name: 'Buy', ref }));
      return { result: { value: { began: page.began, references } } };
    },
    'Runtime.getProperties': () => ({
      result: elements.map(([node], at) => ({ name: String(at), value: { objectId: `node ${node}` } })),
    }),
    'DOM.describeNode': ({ objectId }) => ({ node: { backendNodeId: Number(/\d+/.exec(written(objectId))?.[0]) } }),
    'DOM.resolveNode': ({ backendNodeId }) => {
      if (!page.nodes.has(Number(backendNodeId))) throw new Error('No node with given id found');
      return { object: { objectId: `again ${Number(backendNodeId)}` } };
    },
    'Runtime.releaseObjectGroup': () => ({}),
  };
  const cdp = async (method: string, params: JsonObject): Promise<JsonObject> => {
    if (page.stuck) return new Promise(() => {});
    return answers[method]?.(params) ?? {};
  };
  const numbers = new Numbers();
  const worlds = { all: () => [[7, 'frame']], found: async () => {} } as unknown as Worlds;
  return { page, numbers, references: new References(cdp, worlds, () => [child], numbers) };
}
const snapshot = (...refs: string[]): JsonObject => ({
  result: {
    value: ['o', 'json', ['a', ...refs.map((ref) => ['o', 'role', 'button', 'ref', ref, 'children', ['a', 'Buy']])]],
  },
});
const asked = { functionDeclaration: 'evaluate(({ injected }) => injected.ariaSnapshotJSON())' };

void describe('numbers of elements', () => {
  void test('the next document goes on where the last one ended', () => {
    const { references } = tab({});
    assert.deepEqual(references.goOn('Runtime.evaluate', { expression: COUNT }), { expression: COUNT });
    references.count('Runtime.callFunctionOn', asked, snapshot('e3', 'f2e41', 'e12'));
    references.count('Runtime.callFunctionOn', { functionDeclaration: 'other' }, snapshot('e99'));
    const { expression } = references.goOn('Runtime.evaluate', { expression: COUNT });
    assert.equal(expression, COUNT.replace('0', '41'));
  });

  void test('the next program begins above all that this one can have given', () => {
    const { references, numbers } = tab({});
    let times = 0;
    numbers.onReserved = () => (times += 1);
    for (const ref of ['e3', 'e999', 'e1000', 'e1001', 'e1500'])
      references.count('Runtime.callFunctionOn', asked, snapshot(ref));
    assert.deepEqual([numbers.reserved, times], [2000, 2]);
    const next = tab({});
    next.numbers.goOnFrom(numbers.reserved);
    const { expression } = next.references.goOn('Runtime.evaluate', { expression: COUNT });
    assert.equal(expression, COUNT.replace('0', '2000'));
  });

  void test('what a page writes is not taken for one', () => {
    const { references } = tab({});
    const text = ['o', 'name', 'ref', 'text', 'e999999', 'children', ['a', 'ref', 'e999999', 'o', 'ref', 'e999999']];
    references.count('Runtime.callFunctionOn', asked, { result: { value: text } });
    assert.deepEqual(references.goOn('Runtime.evaluate', { expression: COUNT }), { expression: COUNT });
  });

  void test('those that an agent was shown are given back to the same elements', async () => {
    const { page, references } = tab({ 51: 'e4', 52: 'e5' });
    references.show('[Buy](e4) [Buy](e5)');
    await references.keep();
    page.nodes.delete(52);
    assert.equal(await references.giveBack(), true);
    assert.deepEqual(page.given, [
      { value: ['e4', 'e5'].map((ref) => ({ role: 'button', name: 'Buy', ref })) },
      { objectId: 'again 51' },
      { value: null },
    ]);
    assert.equal(await references.giveBack(), false, 'only once');
  });

  void test('and to none in another document', async () => {
    const { page, references } = tab({ 51: 'e4' });
    references.show('e4');
    await references.keep();
    page.began = 2000;
    assert.equal(await references.giveBack(), false);
    assert.equal(page.given, undefined);
  });

  void test('a page that nobody looked at is not asked, and one that stands still holds nobody up', async () => {
    const { page, references } = tab({ 51: 'e4' });
    page.stuck = true;
    await references.keep();
    assert.equal(await references.giveBack(), false);
    references.show('e4');
    const start = Date.now();
    await references.keep();
    assert.ok(Date.now() - start < 4000);
  });
});
