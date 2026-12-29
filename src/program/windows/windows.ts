// Windows of the browser and of the system, in tabs that nobody looks at: what would open one happens without it.
import type { Around, Files, Windows } from '../seams.ts';
import { isForPerson, PERMISSIONS, type WindowFact } from '../../shared/facts/window.ts';
import type { TabId } from '../../shared/names.ts';
import { goBack } from './back.ts';
import { Busy } from './busy.ts';
import { Pickers } from './pickers.ts';
import { Prints } from './print.ts';

type Without<F> = F extends WindowFact ? Omit<F, 'about' | 'tab'> : never;
export type Happened = Without<WindowFact>;

export function openWindows(around: Around, { saved }: Pick<Files, 'saved'>): Windows {
  const { browser } = around;
  const busy = new Busy();
  const prints = new Prints(around, busy);
  const returning = new Map<TabId, Promise<void>>();
  const pickers = new Map<TabId, Pickers>();
  const tell = (tab: TabId, fact: Happened): void => {
    around.userOf(tab)?.tell({ about: 'window', tab: around.nameOf(tab), ...fact });
  };
  browser.onEvent((event) => {
    if (event.on === 'said') {
      const { tab, what, more, from } = event;
      if (browser.does(tab) !== 'acts') return;
      if (what === 'prints' && typeof more === 'number') prints.heard(tab, from, more);
      if (what === 'app' && typeof more === 'string') tell(tab, { is: 'app', address: more });
      if (what === 'no full screen') tell(tab, { is: 'no full screen' });
    }
    if (event.on === 'asks') {
      const { tab, what, refused } = event;
      const permission = PERMISSIONS.find((name) => name === what);
      if (permission) tell(tab, { is: 'permission', permission });
      if (what === 'full screen') tell(tab, { is: 'no full screen' });
      if (what === 'file without a click') tell(tab, { is: 'wants a file', cannot: 'no click' });
      if (what === 'file' || what === 'save') {
        const picker = pickers.get(tab);
        if (picker) picker.refused(what);
        else tell(tab, { is: 'early file request', what, refused });
      }
      if (isForPerson(what)) tell(tab, { is: 'only a person', asks: what, ...(refused ? {} : { waits: true }) });
    }
    if (event.on === 'toApp') {
      const { tab, url } = event;
      if (event.possiblePrompt === true) return tell(tab, { is: 'app', address: url, possiblePrompt: true });
      tell(tab, { is: 'app', address: url });
      if (event.back === false || returning.has(tab)) return;
      // It fails when the tab closes.
      const work = goBack(browser, tab).catch(() => {});
      returning.set(tab, work);
      void work.then(() => returning.delete(tab));
    }
    if (event.on === 'cut') pickers.get(event.tab)?.connected();
    if (event.on === 'removed') {
      prints.forget(event.tab);
      pickers.delete(event.tab);
    }
  });
  browser.onCdp(({ tab, method, params }) => {
    if (method !== 'Page.fileChooserOpened') return;
    const picker = pickers.get(tab);
    if (!picker) return tell(tab, { is: 'early file request', what: 'file', refused: false });
    // It fails when the tab closes.
    void picker.asked('backendNodeId' in params).catch(() => {});
  });
  // Leaving the page can close the preview before the copy is ready.
  browser.beforeEach((tab, method) =>
    /^(goto|reload|goBack|goForward|close)$/.test(method)
      ? prints.pending(tab).then(() => returning.get(tab))
      : undefined,
  );
  browser.beforeClosing((tab) => pickers.get(tab)?.leave());
  return {
    begin: async (tab, owner) => {
      const page = browser.pageOf(tab);
      if (!page) return;
      const its = pickers.get(tab) ?? new Pickers({ ...around, busy, saved, tell }, tab, owner, page);
      pickers.set(tab, its);
      its.begin();
      await browser.use(tab, 'reads');
    },
    end: async (tab) => {
      await Promise.all([browser.use(tab, 'nothing'), pickers.get(tab)?.end()]);
    },
    over: (script) => busy.over(script),
  };
}
