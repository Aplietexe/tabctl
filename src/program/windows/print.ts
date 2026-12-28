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
  readonly #last = new WeakMap<Script, { count: number; told: Promise<void> }>();

  constructor(around: Around, busy: Busy) {
    this.#around = around;
    this.#busy = busy;
  }

  async pending(tab: TabId): Promise<void> {
    const { browser } = this.#around;
    if (browser.does(tab) === 'acts') await browser.call('sync', {});
    return this.#work.get(tab);
  }

  /** A page can write and print a new window before we connect to it. Its opener stands still until the preview closes. */
  opening(tab: TabId, session?: string): void {
    const { browser } = this.#around;
    if (!browser.hello.vivaldi || browser.does(tab) !== 'acts') return;
    const from = browser.ownWorld(tab, session);
    if (!from) return;
    const goesOn = this.#goesOn(tab, from);
    browser.prints(this.#hasWindow(goesOn, 3_000).then((shown) => (shown ? soon(PATIENCE, goesOn) : undefined)));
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
    const itGoesOn = this.#goesOn(tab, where);
    if (!(await this.#hasWindow(itGoesOn))) return undefined;
    // Only now, or the page may begin to print after the question. Some frames say so before the page around them, or while
    // it prints the next time, and the paper has all of the page.
    const top = await topWorld(browser, tab);
    const isAll = await inside(browser, tab, top, 'globalThis.tabctlPrints === true').catch(() => false);
    const from = isAll ? top : where;
    const goesOn = isAll ? this.#goesOn(tab, top) : itGoesOn;
    const { url } = await topFrame(browser, tab);
    // It fails when the document is gone.
    const printed = (): Promise<unknown> =>
      inside(browser, tab, from, 'globalThis.tabctlPrinted ?? 0').catch(() => 'gone');
    const before = await printed();
    const isOver = async (ms: number): Promise<boolean> =>
      (await soon(ms, goesOn)) === true || (await printed()) !== before;
    // Whatever goes wrong with the copy, the page has to go on.
    const html = await inside(browser, tab, from, `(${String(copy)})()`).catch(() => '');
    // It was only busy, and the window is another page's.
    if (await soon(100, goesOn)) return undefined;
    this.#closed.set(tab, Date.now());
    await this.#close(tab, top, isOver).catch(() => {});
    return { html: typeof html === 'string' ? html : '', url };
  }

  /** False when the page goes on by itself: the person prints from the browser's menu, or a script makes a PDF. */
  async #hasWindow(goesOn: Promise<true>, patience = PATIENCE): Promise<boolean> {
    for (const end = Date.now() + patience; Date.now() < end;) {
      const targets = await this.#around.browser.call('api', { name: 'debugger.getTargets', args: [] });
      if (Array.isArray(targets) && targets.some(isPrintWindow)) return true;
      if (await soon(50, goesOn)) return false;
    }
    return false;
  }

  #goesOn(tab: TabId, where: World): Promise<true> {
    return inside(this.#around.browser, tab, where, `(${String(timePasses)})()`, true).then(
      () => true,
      () => true,
    );
  }

  /**
   * A move of the tab's history to where it already is closes the window, and is nothing to the page: address, history
   * and scroll position stay. Until the window is ready for it, nothing happens, or the browser opens another one for the
   * same print. A page that prints again at once never goes on, but it hears that the print before is over.
   */
  async #close(tab: TabId, top: World, isOver: (ms: number) => Promise<boolean>): Promise<void> {
    const { browser } = this.#around;
    const move = `globalThis.tabctlMoves ? tabctlMoves() : history.replaceState(history.state, '')`;
    for (const end = Date.now() + PATIENCE; Date.now() < end;) {
      const { currentIndex, entries } = await command(browser, tab, null, 'Page.getNavigationHistory');
      const entry = (entries as { id: number }[])[Number(currentIndex)];
      await inside(browser, tab, top, move).catch(() => {});
      // The try before may have closed it only now, and the page's next window was not copied yet.
      if (await isOver(0)) return;
      if (entry) await command(browser, tab, null, 'Page.navigateToHistoryEntry', { entryId: entry.id });
      for (const again = Date.now() + 400; Date.now() < again;) if (await isOver(50)) return;
    }
  }

  async #pdf(tab: TabId, script: Script, taken: Copy): Promise<void> {
    const about = { about: 'window', is: 'printed', tab: this.#around.nameOf(tab) } as const;
    const before = this.#last.get(script);
    const count = (before?.count ?? 0) + 1;
    const file = path.join(inHome('files'), script.job, `printed-${count}.pdf`);
    const told = Promise.withResolvers<void>();
    this.#last.set(script, { count, told: told.promise });
    try {
      if (!taken.html) throw Error('The page could not be copied.');
      await replaceFile(file, await pdfOf(this.#around.browser, taken));
      await before?.told;
      this.#around.gives(script, file);
      script.tell({ ...about, pdf: { known: { path: file } } });
    } catch {
      await before?.told;
      script.tell({ ...about, pdf: 'unknown' });
    } finally {
      told.resolve();
    }
  }
}

const isPrintWindow = (target: Json): boolean => isObject(target) && textIn(target, 'url').startsWith('chrome://print');
