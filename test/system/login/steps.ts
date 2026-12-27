// Runs login() again and again, and lets something happen before each command that it sends to the browser: at the first
// one in the first run, at the second one in the second, until all is sent. So it happens at every single step there is,
// and none is left to luck. While login() waits it looks at the page again and again. Of looks at the same page that ask
// the same, only the first is a step: how many there are depends on the computer, and each run takes some seconds.
import assert from 'node:assert/strict';
import { Channel } from '../../../src/program/channel.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import type { Op, Ops } from '../../../src/shared/channel.ts';
import type { TabId } from '../../../src/shared/names.ts';
import type { Session } from '../../harness/outside.ts';
import { type Done, inMemory, VIVALDI, type World } from './start.ts';

/** What happens to the page while the command waits. */
export interface Change {
  readonly path: string;
  /** Only the steps after something was sent there. Without it, all. */
  readonly after?: string;
  /** Only the steps with such a command. How many there are before it differs a little from run to run. */
  readonly only?: RegExp;
  /** False: it is too late for this one. Silent: from now on the tab answers nothing. */
  readonly run: (session: Session, name: string, tab: TabId) => Promise<boolean | 'silent'>;
}
export interface Ran {
  readonly step: number;
  /** Of the page. */
  readonly name: string;
  /** The command that was held back. Undefined: it was too late to change anything. */
  readonly at: string | undefined;
  readonly done: Done;
  /** By login(), in ms. */
  readonly took: number;
}

interface Hold {
  /** What happens to the page first. */
  readonly change: Promise<unknown> | undefined;
  /** Then the command goes to the browser. In a tab that answers nothing it never does. */
  readonly goes: Promise<unknown>;
}
/** Called before the command goes to the browser. */
const holds = new Map<TabId, (method: string, asks: string) => Hold>();
/** In Vivaldi whatever goes out last has the keyboard, so no input may overtake what is held back for another tab. */
let input: Promise<unknown> = Promise.resolve();
const send = Reflect.get(Channel.prototype, 'ask');
Channel.prototype.ask = async function <O extends Op>(
  this: Channel,
  op: O,
  give: Ops[O]['give'],
): Promise<Ops[O]['get']> {
  if (op === 'cdp' && 'tab' in give && 'method' in give) {
    const isOfLogin = /^(Runtime\.(evaluate|callFunctionOn)|Input\.|DOM\.|Page\.createIsolatedWorld)/.test(give.method);
    const { functionDeclaration, expression } = give.params;
    const hold = isOfLogin
      ? holds.get(give.tab)?.(give.method, JSON.stringify(functionDeclaration ?? expression ?? null))
      : undefined;
    if (give.method.startsWith('Input.')) await (input = Promise.allSettled([input, hold?.change]));
    await hold?.goes;
  }
  return send.call(this, op, give) as Promise<Ops[O]['get']>;
};

/** Tabs that work at the same time. In Vivaldi they share one keyboard, and more of them only wait for it. */
const TABS = VIVALDI ? 4 : 8;

/** `judge`: called after each run, while its page is still there. */
export async function atEveryStep(here: World, change: Change, judge: (ran: Ran) => Promise<void>): Promise<void> {
  const steps: string[] = [];
  const tooLate: string[] = [];
  let next = 0;
  let isOver = false;
  const work = async (): Promise<void> => {
    while (!isOver) {
      const step = ++next;
      // Not in the tab of the last step: an Enter that arrives there late still sends a form.
      const page = await here.agent.open('about:blank');
      const tab = here.agent.browser.tabOf(page);
      assert.ok(tab !== undefined);
      const name = here.site.name();
      const address = here.site.url('uni.localhost', change.path, name);
      await page.goto(address);
      const session = await here.agent.test.outside.session(({ type, url }) => type === 'page' && url === address);
      let count = 0;
      let at: string | undefined;
      let changing: ReturnType<Change['run']> | undefined;
      const { promise: silence, reject: endSilence } = Promise.withResolvers<never>();
      silence.catch(() => {});
      const known = new Set<string>();
      let acts = 0;
      holds.set(tab, (method, asks) => {
        const isAfter = change.after === undefined || here.site.sent(name).some(({ path }) => path === change.after);
        if (method.startsWith('Input.') || /found\.(fill|press)/.test(asks)) acts++;
        const look = `${here.site.sent(name).length} ${acts} ${method} ${asks}`;
        if (isAfter && !known.has(look) && (change.only?.test(method) ?? true)) count++;
        known.add(look);
        if (count === step && !changing && !here.site.isLeft(name)) {
          at = method;
          changing = change.run(session, name, tab);
        }
        return {
          change: changing,
          goes: (changing ?? Promise.resolve()).then((is) => (is === 'silent' ? silence : is)),
        };
      });
      const began = Date.now();
      const done = await here.login(page, { vault: inMemory(here) });
      const took = Date.now() - began;
      holds.delete(tab);
      endSilence(new Error('The tab answers again.'));
      if (!(await changing)) at = undefined;
      session.close();
      await judge({ step, name, at, done, took });
      if (at === undefined) {
        isOver = true;
        tooLate.push(`step ${step}, ${took} ms: ${done.text}`);
      } else steps.push(at);
      await page.close();
    }
  };
  await Promise.all(Array.from({ length: TABS }, work));
  console.log(`${steps.length} steps: ${steps.join(' ')}`);
  // Where messages are late login() can give up before anything was held.
  if (!IS_SLOW) assert.ok(steps.length >= (change.only ? 1 : 5), `it was hardly tried\n${tooLate.join('\n')}`);
}
