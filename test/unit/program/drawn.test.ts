// The tab of a page that does not begin to draw. That it draws then is seen in browsers: test/system/browser-side/never-shown.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Drawn } from '../../../src/program/relay/drawn.ts';
import type { Json, JsonObject } from '../../../src/shared/channel.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { browser } from './played.ts';

const PERSONS = 1;
const AGENTS = 2;
const TAB = 7 as TabId;

interface Given {
  readonly active?: boolean;
  readonly state?: string;
  readonly others?: readonly JsonObject[];
  /** So many times the tab may not go back. */
  readonly refusals?: number;
}

/** Where the tab was put, one after the other, and when it was asked whether it draws. */
async function pushed(
  { active = false, state = 'normal', others, refusals = 0 }: Given,
  drawn: boolean | 'during' = false,
) {
  const { channel, heard, say } = browser();
  const moves: Json[] = [];
  const line = { tab: TAB, hasDrawn: drawn === true, draws: async () => moves.push('draws') > 0 };
  let left = refusals;
  const answer = (name: string, to: Json | undefined): JsonObject => {
    if (name === 'tabs.get') return { result: { id: TAB, windowId: AGENTS, index: 3, active } };
    if (name === 'windows.getAll') {
      if (drawn === 'during') line.hasDrawn = true;
      return { result: [{ id: AGENTS, state }, ...(others ?? [{ id: PERSONS, incognito: false }])] };
    }
    assert.equal(name, 'tabs.move');
    if (moves.length > 0 && left-- > 0) return { error: 'Tabs cannot be edited right now.' };
    moves.push(to ?? null);
    return { result: null };
  };
  const stop = answers({ heard, say }, (name, args) => answer(name, args[1]));
  await new Drawn(channel).push(line).finally(stop);
  return moves;
}

/** The browser answers what it is asked of its tabs and windows. Gives what ends that. */
function answers(
  { heard, say }: Pick<ReturnType<typeof browser>, 'heard' | 'say'>,
  answer: (name: string, args: readonly Json[]) => JsonObject,
): () => void {
  let answered = 0;
  const every = setInterval(() => {
    for (; answered < heard.length; answered++) {
      const message = heard[answered];
      if (!message || !('op' in message) || message.op !== 'api') continue;
      const { name, args } = message.give as { name: string; args: readonly Json[] };
      say({ reply: message.id, ...answer(name, args) });
    }
  }, 1);
  return () => clearInterval(every);
}

test('it goes to the window of the person and back to its place, and gets no input before it draws there', async () => {
  assert.deepEqual(await pushed({}), [{ windowId: PERSONS, index: -1 }, { windowId: AGENTS, index: 3 }, 'draws']);
});

test('it goes back also when the browser refuses that at first', async () => {
  assert.deepEqual((await pushed({ refusals: 2 })).at(-2), { windowId: AGENTS, index: 3 });
});

test('it stays where it is when that would not help or would show', async () => {
  const none: readonly JsonObject[] = [];
  assert.deepEqual(await pushed({}, true), [], 'it draws by now');
  assert.deepEqual(await pushed({}, 'during'), [], 'it drew while the browser looked up its windows');
  assert.deepEqual(await pushed({ active: true }), [], 'the person can be looking at it');
  assert.deepEqual(await pushed({ state: 'minimized' }), [], 'nothing is drawn there');
  assert.deepEqual(await pushed({ others: none }), [], 'there is no other window');
  assert.deepEqual(await pushed({ others: [{ id: 3, incognito: true }] }), [], 'a private window is not for this');
});

/** What is said of the wheel in a minimized window whose page says this when it is asked whether it draws. */
async function wheel(draws: (ms: number) => Promise<boolean | undefined>): Promise<void> {
  const { channel, heard, say } = browser();
  const stop = answers({ heard, say }, (name) => ({
    result: name === 'tabs.get' ? { id: TAB, windowId: AGENTS } : { id: AGENTS, state: 'minimized' },
  }));
  await new Drawn(channel).forWheel({ tab: TAB, draws, cdp: async () => ({}) }).finally(stop);
}

test('in a minimized window the wheel turns only in a page that still draws', async () => {
  await wheel(async (ms) => ms > 1_000);
  await assert.rejects(
    wheel(async () => false),
    /window of this tab is minimized/,
  );
  await assert.rejects(
    wheel(() => new Promise<never>(() => {})),
    /window of this tab is minimized/,
    'it takes long to say',
  );
});

test('a click does not go into a page that has never drawn in a minimized window, where it would be lost', async () => {
  const given = async (state: string, neverDrew: boolean): Promise<void> => {
    const { channel, heard, say } = browser();
    const stop = answers({ heard, say }, (name) => ({
      result: name === 'tabs.get' ? { id: TAB, windowId: AGENTS } : { id: AGENTS, state },
    }));
    await new Drawn(channel).forInput({ tab: TAB, neverDrew }).finally(stop);
  };
  await assert.rejects(given('minimized', true), /nothing was done. Load the page again/);
  await given('minimized', false);
  await given('normal', true);
});
