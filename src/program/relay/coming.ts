// What a script wants clicked and typed in a tab, until it goes out to the page. A click is three commands, and they can wait
// for seconds behind those of other tabs. If the script is stopped meanwhile, or its time is up, the page never gets them.
// Playwright sends all three at once, and all of them again if one fails. So none goes out before the one that came before
// it, and none after that failed: the page would get the click twice. That holds too for what goes out again after the
// connection was cut.
import type { JsonObject } from '../../shared/channel.ts';

const DOWN = /^(mousePressed|keyDown|rawKeyDown)$/;
const UP = /^(mouseReleased|keyUp)$/;

export interface Step {
  mustBeWanted(): void;
  /** The one before it went out, or never will. */
  readonly before: Promise<void>;
  goes(): void;
  /** A key in Vivaldi can still be refused. Until its last try only other tabs take a turn. */
  readonly waitForReply: boolean;
  /** The page has the one before it, or never will. Also if that one had to go out again. */
  readonly through: Promise<void>;
  /** It never reached the browser. Nothing may pass it while it goes out again. */
  refused(): void;
  /** One before it was refused. */
  isBehind(): boolean;
  isHeld(): boolean;
}

export class Coming {
  #ready: Promise<unknown> = Promise.resolve();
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
    waitForReply = false,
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
    let previous = 0;
    const noteHeld = (): void => {
      if (DOWN.test(does)) this.#down.add(name);
      if (UP.test(does)) this.#down.delete(name);
    };
    const goes = (): void => {
      mustBeWanted();
      previous = this.#sent;
      this.#sent = place;
      isOut = true;
      if (!waitForReply) {
        noteHeld();
        resolve();
      }
    };
    const refused = (): void => {
      if (!waitForReply) return void this.#refused.add(place);
      // A capital letter's Shift may already be there.
      if (this.#sent === place) this.#sent = previous;
      isOut = previous === place;
    };
    const isReady = Promise.all([this.#ready, ready]);
    this.#ready = waitForReply ? isThrough : isReady.catch(() => {});
    try {
      await isReady;
      const done = await run({
        mustBeWanted,
        before,
        goes,
        waitForReply,
        through,
        refused,
        isBehind: () => [...this.#refused].some((one) => one < place),
        isHeld: () => this.#down.size > 0,
      });
      if (waitForReply && isOut) noteHeld();
      return done;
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
