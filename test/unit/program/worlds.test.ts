// The script worlds of a new page are found also when the browser refuses at first.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Worlds } from '../../../src/program/relay/worlds.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';

const WORLD = { frameId: 'top', worldName: 'own', grantUniveralAccess: true };
const REFUSED = 'Cannot attach to this target.';

/** A tab whose browser answers the next requests for a world with these errors, and then with a world. */
function setUp() {
  const errors: string[] = [];
  const told: JsonObject[] = [];
  const gone: JsonObject[] = [];
  let asked = 0;
  /** The document that is in the frame. */
  let document = 0;
  const answers: Record<string, () => JsonObject> = {
    'Page.createIsolatedWorld': () => {
      asked += 1;
      const error = errors.shift();
      if (error) throw Error(error);
      return { executionContextId: 100 + document };
    },
    'Runtime.evaluate': () => ({ result: { objectId: '1.2.3' } }),
    'DOM.describeNode': () => ({ node: { backendNodeId: 5 } }),
    'DOM.resolveNode': () => ({ object: { objectId: `1.${200 + document}.3` } }),
  };
  const line = {
    cdp: async (method: string) => answers[method]?.() ?? {},
    emit: (method: string, params: JsonObject) => {
      if (method === 'Runtime.executionContextCreated') told.push(params);
      if (method === 'Runtime.executionContextDestroyed') gone.push(params);
    },
  };
  const worlds = new Worlds(line, () => {});
  const load = (): void => {
    document += 1;
    worlds.forget(null, 'top');
    worlds.look(null, 'top');
  };
  return { worlds, errors, told, gone, load, asked: () => asked };
}

void describe('worlds of a new page', () => {
  void test('a page behind which a warning was a moment ago: Playwright hears of them once the browser gives them', async () => {
    const { worlds, errors, told, load, asked } = setUp();
    await worlds.create(null, WORLD);
    told.length = 0;
    errors.push(REFUSED, REFUSED);
    load();
    await worlds.found();
    assert.equal(asked(), 4);
    assert.equal(told.length, 2);
    assert.equal(worlds.own(null, 'top'), 101);
  });

  void test('a document that is looked at twice: Playwright does not hear that its worlds went away', async () => {
    const { worlds, told, gone, load } = setUp();
    await worlds.create(null, WORLD);
    worlds.look(null, 'top');
    await worlds.create(null, WORLD);
    await worlds.found();
    assert.deepEqual([told.length, gone.length], [2, 0]);
    // another document can have worlds of the same numbers, in a process of its own
    worlds.forget(null, 'top');
    worlds.look(null, 'top');
    await worlds.found();
    assert.deepEqual([told.length, gone.length], [4, 2]);
    load();
    await worlds.found();
    assert.deepEqual([told.length, gone.length], [6, 4]);
  });

  void test('a newer page in the frame: nobody insists on the one before', async () => {
    const { worlds, errors, asked } = setUp();
    await worlds.create(null, WORLD);
    errors.push(REFUSED);
    worlds.look(null, 'top');
    worlds.look(null, 'top');
    await worlds.found();
    assert.equal(asked(), 3);
  });

  void test('any other error is final: the frame is gone', async () => {
    const { worlds, errors, asked } = setUp();
    await worlds.create(null, WORLD);
    errors.push('No frame for given id found');
    worlds.look(null, 'top');
    await worlds.found();
    assert.equal(asked(), 2);
  });
});
