// Everything one set needs, and only for it: a screen, a home folder, a test site, a browser with tabctl, agents.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Agent, type Said } from './agent.ts';
import { attach, type Cdp } from './cdp.ts';
import { Browser, type Kind } from './browser.ts';
import type { TestSet } from './checks.ts';
import { type Host, startHost } from '../../harness/channel-test-host.ts';
import { tabctl } from './product-tabctl.ts';
import type { Product } from './product.ts';
import { Site } from './site/server.ts';
import { Relay } from './relay.ts';
import { Display, plainEnv } from './system.ts';
import { Vault } from './vault.ts';
import { until } from './wait.ts';
import { Witness } from './witness.ts';

export interface Wish {
  readonly kind: Kind;
  readonly from?: string;
  /** A folder of its own. */
  readonly folder: string;
  readonly headless: boolean;
}

/** A tab of the person, and what must still be true of it at the end. */
export interface PersonsTab {
  readonly id: number;
  readonly url: string;
  readonly token: string;
}

/** Another machine with a browser and a tabctl of its own. In truth it is this one, with other folders. */
export interface Machine {
  readonly name: string;
  readonly product: Product;
  readonly browser: Browser;
  readonly witness: Witness;
  /** The connection to it. */
  readonly relay: Relay;
}

/** The person turns it on once, on the extensions page. */
export async function developerMode(cdp: Cdp, witness: Witness): Promise<void> {
  const on = `chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }).then(() => 'on')`;
  // In Vivaldi now and then a tab right after the start never gets its page, and one that is connected to before it has
  // its page never answers. So each try has a tab of its own.
  const inNewTab = async (): Promise<unknown> => {
    const id = Number(await witness.browser(`chrome.tabs.create({ url: 'chrome://extensions' }).then((t) => t.id)`));
    try {
      await until('the page of extensions', async () => (await witness.tab(id))?.status === 'complete', 5000);
      const { targetInfos } = await cdp.send('Target.getTargets');
      const target = targetInfos.find((t) => t.type === 'page' && /^\w+:\/\/extensions/.test(t.url));
      if (!target) return false;
      const page = await attach(cdp, target.targetId, 2000);
      return await page.evaluate(on, { within: 2000 }).finally(() => page.leave());
    } finally {
      await witness.browser(`chrome.tabs.remove(${id}).then(() => 0)`);
    }
  };
  await until('developer mode', inNewTab);
}

/** What tells one page of the site from the next. Else, what is there instead. */
const TOKEN = `(() => {
  if (typeof TOKEN === 'string') return TOKEN;
  throw new Error('there is ' + document.readyState + ' ' + location.href + ' ' + document.title);
})()`;

export class Bench {
  readonly kind: Kind;
  readonly folder: string;
  readonly site: Site;
  readonly vault = new Vault();
  readonly answers: Said[] = [];
  readonly persons: PersonsTab[] = [];
  readonly downloads: string;
  readonly product: Product;
  /** This machine's, and the ones of others. */
  readonly products: Product[];
  readonly display: Display | undefined;
  readonly #wish: Wish;
  readonly #set: TestSet;
  readonly #agents: Agent[] = [];
  readonly #others: Browser[] = [];
  /** Between the browser of this machine and its program. */
  readonly gate: Host;
  #browser: Browser | undefined;
  #witness: Witness | undefined;
  #agent: Agent | undefined;

  private constructor(wish: Wish, set: TestSet, site: Site, display: Display | undefined, gate: Host) {
    this.kind = wish.kind;
    this.folder = wish.folder;
    this.#wish = wish;
    this.#set = set;
    this.site = site;
    this.display = display;
    this.gate = gate;
    this.downloads = path.join(wish.folder, 'downloads');
    if (set.options.clock) this.setClock(0);
    this.product = this.#install('home');
    this.products = [this.product];
  }

  static async start(wish: Wish, set: TestSet): Promise<Bench> {
    mkdirSync(wish.folder, { recursive: true });
    writeFileSync(path.join(wish.folder, 'logins.json'), '[]');
    const site = new Site(set.pages, set.routes);
    const own = process.platform === 'linux' && !wish.headless;
    const [display] = await Promise.all([
      own ? Display.start() : undefined,
      site.start(path.join(wish.folder, 'site')),
    ]);
    // Where messages are later than that, scripts run out of time and nothing else is seen.
    const gate = await startHost(path.join(wish.folder, 'gate.json'), path.join(wish.folder, 'gate.log'), 1_000);
    const bench = new Bench(wish, set, site, display, gate);
    try {
      // The only name of which no browser warns a person who wants https everywhere.
      await bench.startBrowser(`${set.options.preferences ? site.other : site.url}/person?k=start`);
      const first = await until('the first tab', async () =>
        (await bench.witness.tabs()).find((t) => /k=start/.test(t.url)),
      );
      await bench.#mine(first.id, first.url);
      bench.#agent = await bench.agent();
    } catch (e) {
      await bench.stop();
      throw e;
    }
    return bench;
  }

  get browser(): Browser {
    if (!this.#browser) throw new Error('no browser is running');
    return this.#browser;
  }
  get witness(): Witness {
    if (!this.#witness) throw new Error('no browser is running');
    return this.#witness;
  }
  /** The agent that checks use when they do not ask for one of their own. */
  get mainAgent(): Agent {
    if (!this.#agent) throw new Error('no agent yet');
    return this.#agent;
  }

  #settings(folder: string, profileName: string, product = this.product) {
    const display = this.display ? { DISPLAY: this.display.name } : {};
    return {
      kind: this.kind,
      folder,
      profileName,
      downloads: this.downloads,
      extensions: [product.extension, path.join(import.meta.dirname, 'other-extension')],
      env: { ...plainEnv(), ...product.connectTo(folder), ...display },
      args: [
        ...this.site.browserArgs,
        ...(this.#wish.headless ? ['--headless=new'] : []),
        ...(this.#set.options.browserArgs ?? []),
      ],
      ...(this.#set.options.preferences && { preferences: this.#set.options.preferences }),
    };
  }

  /** Without an address, the windows of the last time come back, and the person's tabs have new numbers. */
  async startBrowser(address?: string): Promise<void> {
    this.#browser = await Browser.start(this.#settings(path.join(this.folder, 'browser'), 'Main'), address);
    this.#witness = await Witness.start(this.#browser.cdp);
    await developerMode(this.#browser.cdp, this.#witness);
    await this.product.ready();
    if (!address) await Promise.all(this.persons.map((_, i) => this.#cameBack(i)));
  }
  async #cameBack(i: number): Promise<void> {
    const was = this.persons[i];
    if (!was) return;
    const now = (await this.witness.tabs()).find((t) => t.url === was.url);
    if (!now) return;
    const token = await until('the page', () => this.witness.page(now.id, TOKEN));
    this.persons[i] = { ...was, id: now.id, token: String(token) };
  }

  #install(home: string): Product {
    const { folder, from } = this.#wish;
    mkdirSync(path.join(folder, home), { recursive: true });
    return tabctl({
      home: path.join(folder, home),
      op: [process.execPath, path.join(import.meta.dirname, 'site', 'op.ts'), path.join(folder, 'logins.json')],
      ...(from && { from }),
      ...(this.#set.options.clock && { clock: this.#clockFile }),
      ...(home === 'home' && { gate: path.join(folder, 'gate.json') }),
    });
  }

  async startMachine(name: string, address: string): Promise<Machine> {
    const product = this.#install(`home-${name}`);
    const browser = await Browser.start(
      this.#settings(path.join(this.folder, `browser-${name}`), 'Far', product),
      address,
    );
    this.#others.push(browser);
    const witness = await Witness.start(browser.cdp);
    await developerMode(browser.cdp, witness);
    await product.ready();
    this.products.push(product);
    const relay = new Relay(path.join(this.folder, `connection-${name}`), { ...plainEnv(), ...product.env });
    this.product.addMachine(name, [...relay.command, ...product.command]);
    return { name, product, browser, witness, relay };
  }

  /** A second profile, in a browser process of its own, as with a second folder. */
  async startProfile(name: string, address: string): Promise<{ browser: Browser; witness: Witness }> {
    const browser = await Browser.start(this.#settings(path.join(this.folder, `browser-${name}`), name), address);
    this.#others.push(browser);
    const witness = await Witness.start(browser.cdp);
    await developerMode(browser.cdp, witness);
    return { browser, witness };
  }

  async agent(): Promise<Agent> {
    const agent = await Agent.start(this.product.connector(), (s) => {
      this.answers.push(s);
      if (s.mark) this.site.marks.push(/\S+(?=\])/.exec(s.mark)?.[0] ?? '');
    });
    this.#agents.push(agent);
    return agent;
  }

  /** The person opens a page. At the end it must be just as it is now. */
  async person(url: string, more: { active?: boolean; windowId?: number } = {}): Promise<number> {
    const id = await this.witness.open(url, more);
    await this.#mine(id, url);
    return id;
  }
  async #mine(id: number, url: string): Promise<void> {
    const token = await until('the page', () => this.witness.page(id, TOKEN));
    this.persons.push({ id, url, token: String(token) });
  }
  /** From here on this tab may change: an agent was given it, or the person closed it. */
  noLongerUntouched(id: number): void {
    const at = this.persons.findIndex((t) => t.id === id);
    if (at >= 0) this.persons.splice(at, 1);
  }

  get #clockFile(): string {
    return path.join(this.folder, 'clock');
  }
  /** How far the program's clock is ahead, in seconds. Its timers run ahead too, as if that time had passed. */
  setClock(seconds: number): void {
    // In one step: the program looks at it all the time, and ends when it is empty.
    writeFileSync(`${this.#clockFile}.new`, `+${seconds}s\n`);
    renameSync(`${this.#clockFile}.new`, this.#clockFile);
  }

  /** The made-up 1Password vault. */
  setLogins(logins: readonly object[]): void {
    writeFileSync(path.join(this.folder, 'logins.json'), JSON.stringify(logins));
  }

  async stop(): Promise<void> {
    await Promise.all(this.#agents.map((a) => a.close()));
    const browsers = [this.#browser, ...this.#others].filter((b) => b !== undefined);
    await Promise.all(browsers.map((b) => b.end().catch(() => b.kill())));
    this.gate.close();
    this.site.stop();
    this.display?.stop();
  }
}
