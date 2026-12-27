// What a script does in a tab of the person, and with it all that tabctl does to the page there. This is the one place that
// decides it.
//
// `nothing`: no script has the tab. Its page is as without tabctl. Only the connection stays for a while, because the
// browser shows a bar each time one is made, and with it that the page draws and takes itself for the one in front.
// `reads`: a script has it and has done nothing there yet. Frames of other extensions are emptied, or the browser would
// cut the connection. It may last for hours, while the script waits for what the person does there. What the page asks,
// as with `confirm`, is the person's to answer, also when it was open before.
// `acts`: from the first click, key or line of code of the script until it ends. What would open a window happens
// without one: the page is stopped where it asks for something (extension/stops.ts), and it opens no app and no file
// window, prints nothing, fills no screen, may start several downloads and gets no window for a password or a certificate.
//
// A tab of the agents is always in the last one.
import type { Does } from '../../shared/channel.ts';
import type { Owner } from '../browser.ts';

/** What Playwright calls that lets a page do something. Its name for each, after that of the object. */
export const ACTS =
  /^(evaluate|evalOn|waitForFunction|addInitScript|exposeBinding|setWebSocket|setContent|click|dblclick|tap|hover|press|type|fill|check|uncheck|select|setInputFiles|dispatchEvent|drag|drop|focus|blur|scrollInto|add(Script|Style)Tag|goto|reload|goBack|goForward|runBeforeUnload|keyboard|mouse|touchscreen|webmcpCall)/;

export class Use {
  readonly #isAgents: boolean;
  readonly #carryOut: (does: Does) => Promise<unknown>;
  #does: Does;
  #work: Promise<unknown> | undefined;

  constructor(owner: Owner, does: Does, carryOut: (does: Does) => Promise<unknown>) {
    this.#isAgents = owner === 'agents';
    this.#does = this.#isAgents ? 'acts' : does;
    this.#carryOut = carryOut;
  }

  get does(): Does {
    return this.#does;
  }
  get acts(): boolean {
    return this.#does === 'acts';
  }

  now(does: Does): Promise<unknown> | undefined {
    if (this.#isAgents || (does === 'reads' && this.acts)) return this.#work;
    if (does === this.#does) return this.#work;
    this.#does = does;
    const work: Promise<unknown> = Promise.resolve(this.#work)
      .then(() => this.#carryOut(does))
      // Without the connection there is nothing to do now. It is said again with the next one.
      .catch(() => {})
      .finally(() => {
        if (this.#work === work) this.#work = undefined;
      });
    this.#work = work;
    return work;
  }

  before(method: string): Promise<unknown> | undefined {
    return ACTS.test(method) ? this.now('acts') : undefined;
  }
}
