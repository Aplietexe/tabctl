// The browser's window for choosing a file. It would open over the person's. With this it does not, and says so instead:
// while a script acts in the tab, and while one listens for that window, which is when Playwright wants it.
import type { JsonObject } from '../../shared/channel.ts';
import type { Child } from './worlds.ts';

export const CHOOSING = 'Page.setInterceptFileChooserDialog';

export class Choosing {
  #listens = false;
  readonly #acts: () => boolean;
  readonly #send: (method: string, params: JsonObject, child: Child) => Promise<JsonObject>;

  constructor(acts: () => boolean, send: (method: string, params: JsonObject, child: Child) => Promise<JsonObject>) {
    this.#acts = acts;
    this.#send = send;
  }

  /** Each frame that runs apart needs it for itself. */
  say(child: Child): Promise<JsonObject> {
    return this.#send(CHOOSING, { enabled: this.#listens || this.#acts() }, child);
  }
  asked(params: JsonObject, child: Child): Promise<JsonObject> {
    this.#listens = params['enabled'] === true;
    return this.say(child);
  }
}
