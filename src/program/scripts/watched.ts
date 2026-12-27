// What the calls of a script mean for its pages, noted while they are made.
import type { Route } from 'playwright-core';
import { framesAround, kindOf, pageAround, placeOf } from '../relay/inside.ts';
import { meaningOf } from './calls.ts';
import type { Means } from './calls.ts';
import { textOf } from './code.ts';
import type { Call, Callback } from './membrane.ts';
import { own } from './own-methods.ts';
import type { Hands } from './own.ts';
import type { Script } from './script.ts';
import { within } from '../within.ts';
import { withoutValues } from './typed.ts';

const CLICKS = /\.(click|submit|requestSubmit|reset|dispatchEvent|focus|blur)\s*\(/;

/** What can put a password into a field without a key, or bring one out of it that nobody typed. So does code. */
const FIELDS = /^(setContent|addScriptTag|inputValue|getAttribute|innerHTML|content|ariaSnapshot(JSON)?|jsonValue)$/;
/** After an error the page may not answer any more. Then its values are left out of what Playwright says. */
const AFTER_ERROR = 1_000;

const inTable = (real: object, name: string): Means | undefined => meaningOf(kindOf(real), name);
export function meansOf({ real, name, given }: Pick<Call, 'real' | 'name' | 'given'>): Means | undefined {
  const means = inTable(real, name);
  const clicks = given.some((one) => /^(function|string)$/.test(typeof one) && CLICKS.test(textIn(one)));
  return means === 'runs code' && clicks ? 'acts' : means;
}

/** Whether it needs the keyboard. A click with a key held down does too. */
const types = ({ real, name, given }: Call): boolean =>
  kindOf(real) === 'Keyboard' ||
  /^(press(Sequentially)?|type|fill|clear)$/.test(name) ||
  given.some((one) => typeof one === 'object' && one !== null && 'modifiers' in one);

export function watched(script: Script, hands: Hands, call: Call, run: () => unknown): unknown {
  const { real, name, given } = call;
  const page = pageAround(real);
  if (!page) return run();
  if (page === script.blank) script.blank = undefined;
  const means = meansOf(call);
  const left = means === 'leaves' ? hands.leaves(page) : undefined;
  const isCode = inTable(real, name) === 'runs code';
  const reads = isCode || means === 'reads';
  const asked = async (): Promise<unknown> => run();
  const made =
    means === 'acts'
      ? hands.act(script, page, asked, types(call) ? 'types' : 'acts')
      : isCode
        ? hands.runs(script, page, asked)
        : run();
  if (!(made instanceof Promise)) return made;
  const brings = made.then((brought: unknown) => {
    left?.();
    if (!reads) return brought;
    const what = `${broughtBy.get(real) ?? placeOf(real)} ${name} ${given.map(textIn).join()}`;
    for (const [i, one] of [brought].flat().entries()) if (isPlaywrights(one)) broughtBy.set(one, `${what} ${i}`);
    // Code that gives nothing back brought nothing out, and neither did one that gives something to go on with in the page.
    if (!isCode || (brought !== undefined && !isPlaywrights(brought))) hands.hasRead(script, page, what);
    return brought;
  });
  if (means === undefined) return brings;
  // A script that was stopped hears nothing any more, and one that has ended only that.
  const { stopped } = script;
  const learn = (): Promise<void> => hands.learn(framesAround(real));
  const mustLearn = (): Promise<void> =>
    learn().catch((error: unknown) => {
      if (stopped.aborted) return;
      // The line of the script that is quoted can have it too.
      for (const text of textsIn(given)) script.typed.add(text);
      throw error;
    });
  return brings.then(
    async (brought) => {
      if (isCode || FIELDS.test(name)) await mustLearn();
      return brought;
    },
    async (error: unknown) => {
      if (stopped.aborted || script.isOfEnd(error)) throw error;
      // What code of the page throws can be anything that it has read.
      if (isCode && !(error instanceof Error && error.name === 'TimeoutError')) await mustLearn();
      // Playwright says what the element looks like, whatever was to be done with it.
      else if (
        !(await within(
          AFTER_ERROR,
          learn().then(() => true),
        ))
      )
        throw withoutValues(error);
      throw error;
    },
  );
}
const textsIn = (given: readonly unknown[]): readonly string[] =>
  given
    .flatMap((one) => (typeof one === 'object' && one !== null ? Object.values(one) : [one]))
    .filter((one) => typeof one === 'string');
/** Each time a script asks for an element it gets another handle. This is what it asked for. */
const broughtBy = new WeakMap<object, string>();
const isPlaywrights = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && kindOf(value) !== undefined;
const textIn = (code: unknown): string =>
  typeof code === 'function' ? Function.prototype.toString.call(code) : textOf(code);

/** Of these Playwright tells nobody when they fail. */
const UNHEARD = /^(on|once|\w*[lL]istener|route|routeWebSocket|addLocatorHandler)$/;

/** Its script is told of the error. Nobody has to do anything about this one. */
export class ToldAlready extends Error {}

export function called(script: Script, { name, event, given, later }: Callback, run: () => unknown): unknown {
  if (!later) return script.enter(run);
  if (name.startsWith('route')) {
    const route = given[0] as Route;
    // A request or a web socket that was already on its way here goes on as if the script had never been.
    if (script.stopped.aborted || script.setups.over)
      return own(route, name === 'route' ? 'fallback' : 'connectToServer')();
    if (name === 'route') script.holds(route);
  }
  if (script.stopped.aborted) return undefined;
  const running = script.turn(run);
  if (!UNHEARD.test(name)) return running;
  const what = /^on|istener$/.test(name) ? event : name;
  return running.catch((error: unknown) => {
    script.failedAside(error, error, what);
    // Playwright has to hear it too, or it takes what the function was given for answered, or waits for that for ever.
    if (name.startsWith('route')) throw new ToldAlready();
  });
}
