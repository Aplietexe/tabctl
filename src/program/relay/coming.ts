// What a script wants clicked and typed in a tab, until it goes out to the page. If a script ends while its click
// waits for the page, nothing more goes out except the release of a button already down.
// Playwright sends all three parts of a click at once, and all three again if one fails. So each part waits for the
// previous one to go out, even when the connection was cut. If that part failed, the rest must stay back.
import type { JsonObject } from '../../shared/channel.ts';

const DOWN = /^(mousePressed|keyDown|rawKeyDown)$/;
const UP = /^(mouseReleased|keyUp)$/;

export interface Step {
  mustBeWanted(): void;
  goes(): void;
  /** The page has the one before it, or never will. Also if that one had to go out again. */
  readonly through: Promise<void>;
  /** It never reached the browser. Nothing may pass it while it goes out again. */
  refused(): void;
  /** One before it was refused. */
  isBehind(): boolean;
  readonly isHeld: boolean;
}

export class Coming {
  #last: Promise<void> = Promise.resolve();
  #through: Promise<void> = Promise.resolve();
  #calledOff = 0;
  #count = 0;
  /** Those that go out again. */
  readonly #refused = new Set<number>();
  /** The number of the last step that can have reached the page. A refused step's number is never reused. */
  #sent = 0;
  readonly #down = new Set<string>();

  get sent(): number {
    return this.#sent;
  }

  /** What has not gone out yet never does. Only what is down in the page still comes up. */
  callOff(): void {
    this.#calledOff++;
  }

  async run<T>(
    { type, button, code, key }: JsonObject,
    ready: Promise<unknown>,
    run: (step: Step) => Promise<T>,
  ): Promise<T> {
    const [now, place] = [this.#calledOff, ++this.#count];
    const does = typeof type === 'string' ? type : '';
    const name = JSON.stringify(button ?? code ?? key);
    const mustBeWanted = (): void => {
      const comesUp = UP.test(does) && this.#down.has(name);
      if (this.#calledOff !== now && !comesUp) throw new Error('Nobody waits for this any more.');
    };
    const { promise: over, resolve } = Promise.withResolvers<void>();
    const { promise: isThrough, resolve: ends } = Promise.withResolvers<void>();
    const [before, through] = [this.#last, this.#through];
    [this.#last, this.#through] = [over, isThrough];
    let isOut = false;
    const goes = (): void => {
      mustBeWanted();
      this.#sent = place;
      isOut = true;
      if (DOWN.test(does)) this.#down.add(name);
      if (UP.test(does)) this.#down.delete(name);
      resolve();
    };
    try {
      await Promise.all([before, ready]);
      mustBeWanted();
      return await run({
        mustBeWanted,
        goes,
        through,
        refused: () => void this.#refused.add(place),
        isBehind: () => [...this.#refused].some((one) => one < place),
        isHeld: this.#down.size > 0,
      });
    } catch (error) {
      // The page never got it, so nothing is down there.
      if (DOWN.test(does)) this.#down.delete(name);
      if (!isOut && this.#calledOff === now) this.callOff();
      throw error;
    } finally {
      this.#refused.delete(place);
      resolve();
      ends();
    }
  }
}
