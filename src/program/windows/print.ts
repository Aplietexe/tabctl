// Printing. The page stands still in the browser's print window, but our own script world in it still answers. So the
// page is copied there, as it is at that moment, the window is closed, and a PDF is made of the copy elsewhere.
//
// Nothing happens before something prints. No function of the page is touched.
import path from 'node:path';
import { copy } from '../../page/own-world/copy.ts';
import { timePasses } from '../../page/time-passes.ts';
import type { Json } from '../../shared/channel.ts';
import { inHome, replaceFile } from '../../shared/home.ts';
import type { TabId } from '../../shared/names.ts';
import type { World } from '../browser.ts';
import { isObject, textIn } from '../messages.ts';
import type { Around, Script } from '../seams.ts';
import type { Busy } from './busy.ts';
import { command, inside, soon, topFrame, topWorld } from './inside.ts';
import { type Copy, pdfOf } from './paper.ts';

/** On a computer with much to do, the browser's print window takes some seconds to appear. */
const PATIENCE = 30_000;
/**
 * A tab that prints again so soon holds up nobody, or a page that prints over and over takes the clicks of all others. Its
 * window lay over its own tab only: with clicks in another one all the time, none of them was lost in 550 such prints.
 */
const AGAIN_MS = 5_000;

export class Prints {
  readonly #around: Around;
  readonly #busy: Busy;
  readonly #work = new Map<TabId, Promise<void>>();
  /** When the last window in a tab was closed. Whoever printed before that was in it. */
  readonly #closed = new Map<TabId, number>();
  readonly #count = new WeakMap<Script, number>();

  constructor(around: Around, busy: Busy) {
    this.#around = around;
    this.#busy = busy;
  }

  /**
   * Our world in a document of this tab says that it prints, or that it came so late that the page may print already. All
   * frames that are printed say so, some of them only when they are asked. `at`: when, by the clock of this computer.
   */
  heard(tab: TabId, where: World, at: number): void {
    const script = this.#around.userOf(tab);
    const before = this.#work.get(tab);
    // It fails when the tab closes, and then nothing stands still any more.
    const over = Promise.resolve(before).then(() => this.#print(tab, where, at).catch(() => undefined));
    this.#around.browser.prints(at - (this.#closed.get(tab) ?? 0) < AGAIN_MS ? undefined : over);
    const work = over.then((printed) => {
      if (!printed || !script) return;
      if (this.#around.isSecret(tab))
        script.tell({ about: 'tab', is: 'print not kept', tab: this.#around.nameOf(tab) });
      else this.#busy.keep(script, this.#pdf(tab, script, printed));
    });
    this.#work.set(tab, work);
    void work.then(() => this.#work.get(tab) === work && this.#work.delete(tab));
    if (script) this.#busy.keep(script, work);
  }

  forget(tab: TabId): void {
    this.#closed.delete(tab);
  }

  async #print(tab: TabId, where: World, at: number): Promise<Copy | undefined> {
    if (at <= (this.#closed.get(tab) ?? 0)) return undefined;
    const { browser } = this.#around;
    const goesOn = this.#goesOn(tab, where);
    const windows = await this.#windows(goesOn);
    if (windows.length === 0) return undefined;
    const { url } = await topFrame(browser, tab);
    // A frame of another site can say so before the page around it, and the paper has all of the page.
    const top = await topWorld(browser, tab);
    const all = await inside(browser, tab, top, 'globalThis.tabctlPrints === true').catch(() => false);
    // Whatever goes wrong with the copy, the page has to go on.
    const html = await inside(browser, tab, all ? top : where, `(${String(copy)})()`).catch(() => '');
    // It was only busy, and the window is another page's.
    if (await soon(100, goesOn)) return undefined;
    this.#closed.set(tab, Date.now());
    await this.#close(tab, top, windows, goesOn).catch(() => {});
    return { html: typeof html === 'string' ? html : '', url };
  }

  /** None when the page goes on by itself: the person prints from the browser's menu, or a script makes a PDF. */
  async #windows(goesOn: Promise<true>): Promise<readonly string[]> {
    for (const end = Date.now() + PATIENCE; Date.now() < end;) {
      const windows = await this.#open();
      if (windows.length > 0) return windows;
      if (await soon(50, goesOn)) break;
    }
    return [];
  }

  /** The browser's print windows. It does not say of which tabs they are. */
  async #open(): Promise<readonly string[]> {
    const targets = await this.#around.browser.call('api', { name: 'debugger.getTargets', args: [] });
    return Array.isArray(targets) ? targets.filter(isPrintWindow).map((target) => textIn(target, 'id')) : [];
  }

  #goesOn(tab: TabId, where: World): Promise<true> {
    return inside(this.#around.browser, tab, where, `(${String(timePasses)})()`, true).then(
      () => true,
      () => true,
    );
  }

  /**
   * A move of the tab's history to where it already is closes the window, and is nothing to the page: address, history
   * and scroll position stay. Until the window is ready for it, nothing happens. A page that prints again at once never
   * goes on, but its next window is another one.
   */
  async #close(tab: TabId, top: World, windows: readonly string[], goesOn: Promise<true>): Promise<void> {
    const { browser } = this.#around;
    const move = `globalThis.tabctlMoves ? tabctlMoves() : history.replaceState(history.state, '')`;
    const { currentIndex, entries } = await command(browser, tab, null, 'Page.getNavigationHistory');
    const entry = (entries as { id: number }[])[Number(currentIndex)]!;
    const isOver = async (ms: number): Promise<boolean> => {
      if (await soon(ms, goesOn)) return true;
      const open = await this.#open();
      return !windows.some((window) => open.includes(window));
    };
    for (const end = Date.now() + PATIENCE; Date.now() < end;) {
      await inside(browser, tab, top, move).catch(() => {});
      // The try before may have closed it only now, and the page's next window was not copied yet.
      if (await isOver(0)) return;
      await command(browser, tab, null, 'Page.navigateToHistoryEntry', { entryId: entry.id });
      for (const again = Date.now() + 400; Date.now() < again;) if (await isOver(50)) return;
    }
  }

  async #pdf(tab: TabId, script: Script, taken: Copy): Promise<void> {
    const about = { about: 'window', is: 'printed', tab: this.#around.nameOf(tab) } as const;
    const count = (this.#count.get(script) ?? 0) + 1;
    this.#count.set(script, count);
    const file = path.join(inHome('files'), script.job, `printed-${count}.pdf`);
    try {
      if (!taken.html) throw Error('The page could not be copied.');
      await replaceFile(file, await pdfOf(this.#around.browser, taken));
      this.#around.gives(script, file);
      script.tell({ ...about, pdf: { known: { path: file } } });
    } catch {
      script.tell({ ...about, pdf: 'unknown' });
    }
  }
}

const isPrintWindow = (target: Json): boolean => isObject(target) && textIn(target, 'url').startsWith('chrome://print');
