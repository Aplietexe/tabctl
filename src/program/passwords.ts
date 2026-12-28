// What stands in password fields is known before anything of the page can be said. What a key puts there tells itself
// (own-world/passwords.ts). What a script, the page or the server puts there does not, so the fields are read.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Frame } from 'playwright-core';
import { typedPasswords } from '../page/passwords.ts';
import type { TabId } from '../shared/names.ts';
import type { Secrets } from '../shared/secrets.ts';
import type { Browser } from './browser.ts';
import { lookIn } from './relay/inside.ts';
import { within } from './within.ts';

export interface Around {
  readonly browser: Browser;
  readonly secrets: Secrets;
}

/** As long as an action looks for its element: a page can be busy with what a script has just done there. */
const PATIENCE = 10_000;
const SHORT = 1_000;
const OTHERS = 500;

/** Those that did not answer the last time, such as an advertisement that hangs. They hold up nobody again. */
const stuck = new WeakSet<Frame>();

/**
 * After a call that ran in one of these frames, and before its script gets what it gave. It takes a millisecond, and 5 in
 * a page of 20 000 elements. Fails when the frame does not answer. Of several it is not known which one was meant.
 */
export async function learnIn(around: Around, frames: readonly Frame[]): Promise<void> {
  const isOne = frames.length === 1;
  const learned = await Promise.all(
    frames.map(async (frame) => {
      const patience = !isOne && stuck.has(frame) ? SHORT : PATIENCE;
      const isLearned = await learnFrom(around, frame, patience, isOne ? 'around' : null);
      if (isLearned) stuck.delete(frame);
      else stuck.add(frame);
      return isLearned;
    }),
  );
  if (isOne && learned.includes(false))
    throw new Error(
      `The page did not answer for ${PATIENCE / 1000} s after this. What the call gave is held back: a password that is not known yet could be in it.`,
    );
}

async function learnFrom(
  { browser, secrets }: Around,
  frame: Frame,
  patience: number,
  where: 'around' | null,
): Promise<boolean> {
  const tab = browser.tabOf(frame.page());
  if (tab === undefined) return true;
  // A page that asks stands still until its script has answered, and that may wait for this.
  const asks = Promise.withResolvers<true>();
  const stopListening = browser.onEvent((event) => {
    if (event.on === 'question' && event.tab === tab) asks.resolve(true);
  });
  if (browser.asks(tab)) asks.resolve(true);
  const learned = opened(browser, frame).then(async () => {
    const typed = await fieldsIn(frame, patience, where);
    for (const text of typed ?? []) secrets.typed(text, tab, 'reading');
    return typed !== undefined;
  });
  const isDone = await within(patience, Promise.race([learned, asks.promise]));
  stopListening();
  return isDone === true;
}

/** The page can put one into a part that it keeps closed, too. True also when the browser cannot say it. */
const opened = (browser: Browser, frame: Frame): Promise<true> =>
  browser.openClosed(frame, OTHERS).then(
    () => true,
    () => true,
  );

async function fieldsIn(
  frame: Frame,
  patience: number,
  where: 'around' | null,
): Promise<readonly string[] | undefined> {
  for (const end = Date.now() + patience; Date.now() < end; await sleep(20)) {
    // One that has gone away has told what it held.
    if (frame.isDetached() || frame.page().isClosed()) return [];
    try {
      return await lookIn(frame, typedPasswords, where);
    } catch {
      // Such as when another document comes. Then that one is read.
    }
  }
  return undefined;
}

export async function learnAll({ browser, secrets }: Around, tabs: readonly TabId[], ms: number): Promise<TabId[]> {
  const silent = tabs.map(async (tab) => {
    const limit = browser.asks(tab) ? SHORT : ms;
    const page = browser.pageOf(tab);
    const isOpen = page && (await within(limit, opened(browser, page.mainFrame())));
    const typed = await within(limit, browser.read(tab, typedPasswords, null, SHORT));
    for (const text of typed?.flat() ?? []) secrets.typed(text, tab, 'reading');
    return (isOpen && typed?.length) || !browser.pageOf(tab) ? [] : [tab];
  });
  return (await Promise.all(silent)).flat();
}
