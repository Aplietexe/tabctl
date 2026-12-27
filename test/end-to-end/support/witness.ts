// The second judge: what the browser says about its tabs through its debugging port, without tabctl.
import { attach, type Cdp, type Target } from './cdp.ts';
import { until } from './wait.ts';

export interface SeenTab {
  readonly id: number;
  readonly url: string;
  readonly title: string;
  readonly active: boolean;
  readonly windowId: number;
  readonly status: string;
  readonly asleep: boolean;
}

export const numberOf = (tab: string): number => Number(tab.split(':').at(-1));

export class Witness {
  readonly #cdp: Cdp;
  /** The person's other extension. It is asked for things only an extension can see, such as tab numbers. */
  readonly #helper: Target;

  private constructor(cdp: Cdp, helper: Target) {
    this.#cdp = cdp;
    this.#helper = helper;
  }

  static async start(cdp: Cdp): Promise<Witness> {
    const helper = await until(
      "the person's other extension",
      async () => {
        const { targetInfos } = await cdp.send('Target.getTargets');
        for (const t of targetInfos.filter((x) => x.type === 'service_worker' && x.url.endsWith('/worker.js'))) {
          const target = await attach(cdp, t.targetId);
          const name = await target.evaluate('chrome.runtime.getManifest().name');
          if (name === "Stands for the person's other extensions") return target;
          await target.leave();
        }
        return undefined;
      },
      30_000,
      200,
    );
    return new Witness(cdp, helper);
  }

  /** Anything the browser offers an extension. */
  async browser(expression: string): Promise<unknown> {
    return this.#helper.evaluate(expression);
  }

  async tabs(): Promise<SeenTab[]> {
    const l = await this.browser(`chrome.tabs.query({}).then((l) => l.map((t) => ({
      id: t.id, url: t.url || t.pendingUrl || '', title: t.title ?? '', active: t.active,
      windowId: t.windowId, status: t.status ?? '', asleep: t.discarded })))`);
    // This expression makes exactly these fields.
    return l as SeenTab[];
  }

  async tab(id: number | string): Promise<SeenTab | undefined> {
    const n = typeof id === 'string' ? numberOf(id) : id;
    return (await this.tabs()).find((t) => t.id === n);
  }

  /** A tab opened the way a person does it: in their own window, usually in front. */
  async open(url: string, { active = true, windowId }: { active?: boolean; windowId?: number } = {}): Promise<number> {
    const give = JSON.stringify({ url, active, ...(windowId !== undefined && { windowId }) });
    const id = Number(await this.browser(`chrome.tabs.create(${give}).then((t) => t.id)`));
    await until(`${url} to load`, async () => (await this.tab(id))?.status === 'complete', 20_000);
    return id;
  }

  async #target(tab: number): Promise<string> {
    const found = await this.browser(
      `chrome.debugger.getTargets().then((l) => l.find((t) => t.tabId === ${tab} && t.type === 'page')?.id)`,
    );
    if (typeof found !== 'string') throw new Error(`there is no tab ${tab}`);
    return found;
  }

  /** Look into a tab for a while. Call `leave` afterwards: being connected can be seen. */
  async into(tab: number | string): Promise<Target> {
    return attach(this.#cdp, await this.#target(typeof tab === 'string' ? numberOf(tab) : tab));
  }

  /** One question to a page. */
  async page(
    tab: number | string,
    expression: string,
    more: { click?: boolean; within?: number } = {},
  ): Promise<unknown> {
    const target = await this.into(tab);
    try {
      return await target.evaluate(expression, more);
    } finally {
      await target.leave();
    }
  }

  /** What `expression` finds in a window that Vivaldi draws around the pages. */
  async around(expression: string): Promise<unknown> {
    const { targetInfos } = await this.#cdp.send('Target.getTargets');
    for (const { targetId } of targetInfos.filter(({ url }) => url.endsWith('/window.html'))) {
      const target = await attach(this.#cdp, targetId);
      const found = await target.evaluate(expression).finally(() => target.leave());
      if (found !== undefined && found !== null) return found;
    }
    return undefined;
  }

  /** Numbers of the tabs that something is connected to. */
  async connected(): Promise<number[]> {
    const l = await this.browser(
      `chrome.debugger.getTargets().then((l) => l.filter((t) => t.attached && t.tabId).map((t) => t.tabId))`,
    );
    return Array.isArray(l) ? l.map(Number) : [];
  }

  /** Does a tab still answer? A question nobody closed, or a stuck page, does not. */
  async alive(tab: number, within = 2000): Promise<boolean> {
    return this.page(tab, '1 + 1', { within }).then(
      (x) => x === 2,
      () => false,
    );
  }
}
