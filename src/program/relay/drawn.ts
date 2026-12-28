// Pages that Vivaldi does not draw. The mouse wheel needs a drawing, and so do pictures. Chrome draws every tab whose
// screencast is on, also in a minimized window. What was seen: SPEC-EXTENDED.md, section 4.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Json, JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { Channel } from '../channel.ts';
import { isObject, objectIn } from '../messages.ts';
import type { Line } from './line.ts';

/** Some pages draw once a second. That is enough. */
const SELDOM_MS = 1_300;
/** A page that has stopped may take so long to begin again. */
const AGAIN_MS = 5_000;
/** For the picture of a page of which nothing was ever seen. Mostly there is none then. */
const FIRST_PICTURE_MS = 3_000;
const PICTURE_MS = 12_000;
const ONE_POINT = { format: 'jpeg', quality: 1, clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } };

const MINIMIZED =
  'The window of this tab is minimized, and Vivaldi draws nothing there: no screenshots and no mouse wheel. Reading, ' +
  'clicks and keys work. To scroll: page.evaluate(() => scrollBy(0, 600)).';
const NEVER_DRAWN =
  'The window of this tab is minimized, and Vivaldi has not drawn this page since it came. Until it does, clicks and keys ' +
  'are lost there, so nothing was done. Load the page again.';
const NOTHING_CAME =
  'Vivaldi gives no picture of this page. That happens while other windows cover its window completely, such as a ' +
  'maximized one, and while the screen is off or locked. Reading, clicks, keys and page.pdf() work. A screenshot works ' +
  'once something of that window could be seen again.';
const [BACK_TRIES, BACK_MS] = [300, 100];
/**
 * Right after a tab came back, Vivaldi can leave the keyboard with another tab of the window, although this one has
 * answered the press that takes it: 42 of 403 texts went into the other tab. After 0.3 s none did, but in a browser that
 * had just started on a busy computer one still did after 0.4 s.
 */
const SETTLES_MS = 1_000;

const NO_WHEEL = 'Vivaldi does not draw this page, so the mouse wheel does nothing there. Load the page again.';

export class Drawn {
  readonly #channel: Channel;
  readonly #waking = new WeakSet<object>();
  #pushing: Promise<unknown> = Promise.resolve();

  constructor(channel: Channel) {
    this.#channel = channel;
  }

  /** Before the wheel turns: a page that is not drawn does not scroll. */
  async forWheel(line: Pick<Line, 'tab' | 'draws' | 'cdp'>): Promise<void> {
    const draws = await this.#draws(line, SELDOM_MS);
    if (draws) return;
    // Also when the page has not answered: a wheel that turns there never comes to an end.
    if (await this.#isMinimized(line.tab)) throw Error(MINIMIZED);
    if (draws === undefined) return;
    await this.wake(line);
    for (const end = Date.now() + AGAIN_MS; Date.now() < end;) if ((await this.#draws(line, 100)) !== false) return;
    throw Error(NO_WHEEL);
  }

  /** Before a click or key goes to a page although it has not drawn: in a minimized window it is lost without a word. */
  async forInput(line: Pick<Line, 'tab' | 'neverDrew'>): Promise<void> {
    if (line.neverDrew && (await this.#isMinimized(line.tab))) throw Error(NEVER_DRAWN);
  }

  /** Undefined of a page that is stuck, or on its way. Its input waits for that anyway. */
  #draws(line: Pick<Line, 'draws'>, ms: number): Promise<boolean | undefined> {
    return Promise.race([line.draws(ms), sleep(ms + 200, undefined, { ref: false })]);
  }

  /** Some pages wait for a drawing with what they show. */
  async mustDraw(line: Line): Promise<void> {
    if ((await this.#draws(line, 100)) === false) await this.wake(line);
  }

  /**
   * As soon as other windows cover a window, Vivaldi stops drawing its pages, although their screencast is on. A page draws
   * again when it is asked for a picture. The picture itself may never come. False in a minimized window: there clicks
   * are lost until it comes.
   */
  async wake(line: Pick<Line, 'tab' | 'cdp'>): Promise<boolean> {
    if (await this.#isMinimized(line.tab)) return false;
    if (this.#waking.has(line)) return true;
    this.#waking.add(line);
    const picture = line.cdp('Page.captureScreenshot', ONE_POINT).catch(() => {});
    void picture.then(() => this.#waking.delete(line));
    return true;
  }

  /** One that Vivaldi cannot take never comes. */
  async picture(line: Line, take: () => Promise<JsonObject>): Promise<JsonObject> {
    if (await this.#isMinimized(line.tab)) throw Error(MINIMIZED);
    const picture = take();
    const came = picture.then(
      () => true,
      () => true,
    );
    const isThere = (ms: number): Promise<boolean> => Promise.race([came, sleep(ms, false, { ref: false })]);
    if ((await isThere(FIRST_PICTURE_MS)) || (line.wasSeen && (await isThere(PICTURE_MS - FIRST_PICTURE_MS))))
      return picture;
    throw Error(NOTHING_CAME);
  }

  /**
   * For a page that does not begin to draw. In a window of which nothing has been on the screen since the browser started,
   * Vivaldi may never get to showing a new tab: nothing is drawn there, and every click is lost. One that comes in from
   * another window it does show. New tabs come the same way (extension/windows.ts), but with nothing in them yet.
   *
   * What did not help, or not each time: another size of the window, another screencast, a picture, loading the page
   * again, moving the tab within its window.
   *
   * Over when the page can be given its input.
   */
  async push(line: Pick<Line, 'tab' | 'hasDrawn' | 'draws'>): Promise<void> {
    // one after the other, so that each comes back to its place
    const moved = this.#pushing
      .then(() => !line.hasDrawn && this.#outAndBack(line))
      // the tab can be gone
      .catch(() => false);
    this.#pushing = moved;
    if (!(await moved)) return;
    await this.#draws(line, SELDOM_MS);
    await sleep(SETTLES_MS);
  }

  async #outAndBack(line: Pick<Line, 'tab' | 'hasDrawn'>): Promise<boolean> {
    const tab = Number(line.tab);
    const windows = await this.#ask('windows.getAll', { windowTypes: ['normal'] });
    // While the windows were being looked up, the tab could have drawn or the person could have selected it.
    const { windowId = null, index = null, active } = await this.#api('tabs.get', tab);
    if (line.hasDrawn || active) return false;
    const all = Array.isArray(windows) ? windows.filter(isObject) : [];
    const beside = all.find(({ id, incognito }) => id !== windowId && !incognito)?.['id'];
    const own = all.find(({ id }) => id === windowId);
    if (beside === undefined || !own || own['state'] === 'minimized') return false;
    await this.#api('tabs.move', tab, { windowId: beside, index: -1 });
    // The browser refuses while the person drags a tab. This one must not stay among theirs.
    for (let left = BACK_TRIES; left > 0; left--)
      try {
        await this.#api('tabs.move', tab, { windowId, index });
        break;
      } catch {
        await sleep(BACK_MS);
        await this.#api('tabs.get', tab);
      }
    return true;
  }

  async #isMinimized(tab: TabId): Promise<boolean> {
    const { windowId = null } = await this.#api('tabs.get', Number(tab));
    return (await this.#api('windows.get', windowId))['state'] === 'minimized';
  }

  async #api(name: string, ...args: readonly Json[]): Promise<JsonObject> {
    return objectIn({ found: await this.#ask(name, ...args) }, 'found');
  }
  #ask = (name: string, ...args: readonly Json[]): Promise<Json> => this.#channel.ask('api', { name, args: [...args] });
}
