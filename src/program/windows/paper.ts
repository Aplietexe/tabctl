// Makes a PDF of the copy of a page, in a blank tab of its own. The page's server hears nothing of it.
import type { JsonObject } from '../../shared/channel.ts';
import type { Browser } from '../browser.ts';
import { textIn } from '../messages.ts';
import { command, soon } from './inside.ts';

export interface Copy {
  readonly html: string;
  /** Of the whole page. The browser keeps what pages load under it, also what a frame loads. */
  readonly url: string;
}

/** For a page that has no address of its own, such as a window that another page wrote. */
const NOWHERE = 'http://nowhere.invalid/';
/** Pictures and fonts come from the browser's store or not at all, so only a broken one takes this long. */
const LOADS = 5_000;
/** A page of a thousand sheets takes this long. */
const MOST = 60_000;
/** A missing print reply must leave time for a second tab to render the same saved copy. */
const AGAIN_MS = 10_000;

let last: Promise<unknown> = Promise.resolve();

/** One after the other: many tabs at once would take the computer from the person. */
export function pdfOf(browser: Browser, copy: Copy): Promise<Buffer> {
  const made = last.then(async () => {
    using tabs = new DisposableStack();
    const attempt = (): Promise<Buffer> => make(browser, copy, tabs);
    const first = attempt();
    const pdf = (await soon(AGAIN_MS, first)) ?? (await soon(MOST - AGAIN_MS, Promise.any([first, attempt()])));
    if (!pdf) throw Error('The PDF was not ready in time.');
    return pdf;
  });
  last = made.catch(() => {});
  return made;
}

async function make(browser: Browser, { html, url }: Copy, tabs: DisposableStack): Promise<Buffer> {
  const { tab } = await browser.call('create', {});
  using cleanup = new DisposableStack();
  cleanup.defer(() => void browser.call('close', { tab }).catch(() => {}));
  tabs.use(cleanup);
  const cdp = (method: string, params: JsonObject = {}): Promise<JsonObject> =>
    command(browser, tab, null, method, params);
  const loaded = Promise.withResolvers<void>();
  const off = browser.onCdp((event) => {
    if (event.tab !== tab) return;
    if (event.method === 'Fetch.requestPaused') void serve(event.params);
    if (event.method === 'Page.loadEventFired') loaded.resolve();
  });
  cleanup.defer(off);
  let served = false;
  const serve = (params: JsonObject): Promise<unknown> => {
    const requestId = textIn(params, 'requestId');
    if (served) return cdp('Fetch.continueRequest', { requestId }).catch(() => {});
    served = true;
    return cdp('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
      body: Buffer.from(html).toString('base64'),
    }).catch(() => {});
  };
  await browser.call('attach', { tab, agents: true });
  const address = /^https?:/.test(url) ? url : NOWHERE;
  // By rule. The older command counts for the whole process, and a tab of the person can be in it.
  const offline = { urlPattern: '', offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
  await Promise.all([
    cdp('Page.enable'),
    cdp('Emulation.setScriptExecutionDisabled', { value: true }),
    cdp('Network.enable'),
    cdp('Network.setBypassServiceWorker', { bypass: true }),
    cdp('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: [offline] }),
    cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] }),
  ]);
  const { errorText } = await cdp('Page.navigate', { url: address });
  if (typeof errorText === 'string') throw Error(errorText);
  await soon(LOADS, loaded.promise);
  return Buffer.from(textIn(await cdp('Page.printToPDF', { preferCSSPageSize: true }), 'data'), 'base64');
}
