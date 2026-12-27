// The same page used twice, by hand with real keys and clicks and by an agent, and what the page and its server saw each time.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Ask } from './agent.ts';
import type { Bench } from './bench.ts';
import type { Page } from './site/kit.ts';
import { reply, type Hit, type Route } from './site/server.ts';
import type { Display } from './system.ts';
import { happens, sleep, until, word } from './wait.ts';

type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
export interface Happened {
  readonly type: string;
  readonly on: string;
  readonly facts: Readonly<Record<string, unknown>>;
}
/** One report of site/watch/page.js: what happened since the last one, and how things are now. */
export interface Sight {
  readonly label: string;
  /** Before anything else in the page ran. */
  readonly first: readonly string[];
  readonly functions: readonly string[];
  readonly changes: readonly string[];
  readonly events: readonly Happened[];
  readonly jumps: readonly string[];
  readonly sprung: readonly string[];
  readonly workers: readonly string[];
  readonly facts: Readonly<Record<string, string>>;
  readonly document: readonly string[];
  readonly boxes: Readonly<Record<string, Box>>;
  /** Of the window: its place, its size, and the size of the page in it. */
  readonly took: number;
  readonly place: readonly [number, number, number, number, number, number];
}
export const WHERE = ['page', 'frame'] as const;
export type Where = (typeof WHERE)[number];
export type Step = 'opened' | 'looked' | 'clicked' | 'typed' | 'clicked in the frame' | 'typed in the frame';
export interface Run {
  readonly k: string;
  readonly steps: Readonly<Record<Step, Readonly<Record<Where, Sight>>>>;
  readonly hits: readonly Hit[];
}

/** By hand and with an agent the same text, with a capital, a space and a number. */
const TYPED = 'Ab 1c';
const KEYS = ['keydown', 'shift', 'key', 'a', 'keyup', 'shift', 'key', 'b', 'key', 'space', 'key', '1', 'key', 'c'];

const body = (where: Where, more: string): string => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Watched ${where}</title><script>globalThis.NAMES = __NAMES__;</script>
${['functions', 'traps', 'events', 'page'].map((f) => `<script src="/watch/${f}.js"></script>`).join('\n')}
<link rel="stylesheet" href="/watch/style.css"></head><body><h1>Watched ${where}</h1>
<p>${'Nothing here is out of the ordinary, and a person reads it from top to bottom. '.repeat(4)}</p>
<button id="first" onclick="out.textContent = 'Clicked'">First</button>
<input id="field" aria-label="Field"><input id="other" aria-label="Other"><p id="out">-</p>
<img src="/watch/picture.svg" alt="A picture">${more}</body></html>`;

/**
 * Vivaldi goes to the line that is marked in its list. On a busy computer that is still one of its own suggestions when
 * the last letter is there, and Return opens the site of a stranger.
 */
const MARKED = `document.hasFocus() ? document.querySelector('.OmniLinkItem--Highlighted')?.textContent : undefined`;

/** A new tab and its address, by keyboard. */
async function typeAddress(bench: Bench, d: Display, address: string): Promise<void> {
  const tabs = () => bench.witness.tabs();
  for (let tries = 0; tries < 4; tries++) {
    const before = (await tabs()).length;
    await d.xdotool('key', 'Escape', 'key', 'ctrl+t');
    await until('a new tab', async () => {
      const now = await tabs();
      return now.length > before && now.every((t) => t.status === 'complete');
    });
    await d.xdotool('key', 'ctrl+l');
    // Vivaldi loses what comes right after it. An address without its first letters would be that of an app.
    await sleep(500);
    await d.type(address, 12).done;
    const isMarked = async () => (await bench.witness.around(MARKED)) === address;
    if (bench.kind === 'vivaldi' && !(await happens(isMarked, 5000))) continue;
    await d.xdotool('key', 'Return');
    if (await happens(async () => (await tabs()).some((t) => t.url === address), 3000)) return;
  }
  throw new Error(`the address field did not take ${address}`);
}

/** The routes of the watched pages, and what they sent. */
export class Watched {
  readonly #orders = new Map<string, string>();
  readonly #sights = new Map<string, Sight>();
  /** Names of events in the code of the tool under test. A page can listen for them too. */
  names: readonly string[] = [];

  readonly pages: Readonly<Record<string, (hit: Hit) => Page>> = {
    '/watched': (hit) =>
      this.#page(
        'page',
        `<br><iframe id="frame" src="${this.other}/watched-frame?k=${hit.k}" width="600" height="300"></iframe>`,
      ),
    '/watched-frame': () => this.#page('frame', ''),
  };
  other = '';

  #page(where: Where, more: string): Page {
    return { title: where, bare: true, body: body(where, more).replace('__NAMES__', JSON.stringify(this.names)) };
  }

  readonly routes: Readonly<Record<string, Route>> = {
    ...Object.fromEntries(
      ['functions', 'traps', 'events', 'page', 'worker'].map((f) => [
        `/watch/${f}.js`,
        (_: Hit, res: Parameters<Route>[1]) =>
          reply(res, 200, readFileSync(path.join(import.meta.dirname, 'site/watch', `${f}.js`)), 'text/javascript'),
      ]),
    ),
    '/watch/style.css': (_, res) => reply(res, 200, 'body { font: 16px sans-serif; min-height: 1500px }', 'text/css'),
    '/watch/picture.svg': (_, res) =>
      reply(res, 200, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"/>', 'image/svg+xml'),
    '/watch/data': (_, res) => reply(res, 200, 'data'),
    '/watch/older': (_, res) => reply(res, 200, 'data'),
    '/watch/next': (hit, res) => {
      const key = `${hit.k} ${hit.query.get('where')}`;
      reply(res, 200, this.#orders.get(key) ?? '');
      this.#orders.delete(key);
    },
    '/watch/record': (hit, res) => {
      // Only site/watch/page.js sends to this address.
      const sight = JSON.parse(hit.body.toString()) as Sight;
      this.#sights.set(`${hit.k} ${hit.query.get('where')} ${sight.label}`, sight);
      reply(res, 200, '');
    },
  };

  async #sight(k: string, where: Where, label: string): Promise<Sight> {
    this.#orders.set(`${k} ${where}`, label);
    return until(`the watched ${where} to report "${label}"`, () => this.#sights.get(`${k} ${where} ${label}`), 20_000);
  }
  async see(k: string, label: string): Promise<Record<Where, Sight>> {
    const [page, frame] = await Promise.all(WHERE.map((w) => this.#sight(k, w, label)));
    if (!page || !frame) throw new Error('both report');
    return { page, frame };
  }

  async byHand(bench: Bench): Promise<Run> {
    const d = bench.display;
    if (!d) throw new Error('this needs a screen with real keys');
    const k = word(8);
    // Next to the window, so that the page opens with no mouse over it.
    await d.xdotool('mousemove', '1390', '990');
    await typeAddress(bench, d, `${bench.site.url}/watched?k=${k}`);
    const opened = await this.see(k, 'opened');
    const looked = await this.see(k, 'looked');

    // Where the page is on the screen, a page knows from the first movement in it.
    const [x, y, w, h] = opened.page.place;
    await d.xdotool('mousemove', String(x + w - 200), String(y + h - 200));
    const entered = await this.see(k, 'entered');
    const begins = entered.page.events.find((e) => e.type === 'mousemove')?.facts.begins;
    if (!Array.isArray(begins)) throw new Error('the page saw no movement');
    const middle = (id: string, inFrame = false): [number, number] => {
      const boxes = (inFrame ? opened.frame : opened.page).boxes;
      const [box, frame] = [boxes[id], opened.page.boxes['frame']];
      if (!box || !frame) throw new Error(`there is no ${id}`);
      // A frame has a border of 2 pixels.
      const [fx, fy] = inFrame ? [frame.x + 2, frame.y + 2] : [0, 0];
      return [Number(begins[0]) + fx + box.x + box.width / 2, Number(begins[1]) + fy + box.y + box.height / 2];
    };
    const type = async (inFrame: boolean) => {
      await d.click(...middle('field', inFrame));
      await d.xdotool(...KEYS);
    };
    await d.click(...middle('first'));
    const clicked = await this.see(k, 'clicked');
    await type(false);
    const typed = await this.see(k, 'typed');
    await d.click(...middle('first', true));
    const frameClicked = await this.see(k, 'clicked in the frame');
    await type(true);
    const frameTyped = await this.see(k, 'typed in the frame');
    return this.#run(bench, k, {
      opened,
      looked,
      clicked,
      typed,
      'clicked in the frame': frameClicked,
      'typed in the frame': frameTyped,
    });
  }

  /** The same with an agent. Also gives its tab, to go on in. */
  async byAgent(bench: Bench): Promise<Run & { readonly tab: string }> {
    const k = word(8);
    const use = async (ask: Ask) => {
      const said = await bench.mainAgent.ask(ask);
      if (!said.ok) throw new Error(`the agent could not: ${ask.code}\n${said.text}`);
      return said;
    };
    const { tab } = await use({ code: `await open(${JSON.stringify(`${bench.site.url}/watched?k=${k}`)})` });
    const opened = await this.see(k, 'opened');
    await use({ tab, code: 'return look(page)' });
    const looked = await this.see(k, 'looked');
    await use({ tab, code: `await page.click('#first')` });
    const clicked = await this.see(k, 'clicked');
    await use({ tab, code: `await page.click('#field'); await page.keyboard.type(${JSON.stringify(TYPED)})` });
    const typed = await this.see(k, 'typed');
    const frame = `const f = page.frameLocator('#frame');`;
    await use({ tab, code: `${frame} await f.locator('#first').click()` });
    const frameClicked = await this.see(k, 'clicked in the frame');
    await use({
      tab,
      code: `${frame} await f.locator('#field').click(); await page.keyboard.type(${JSON.stringify(TYPED)})`,
    });
    const frameTyped = await this.see(k, 'typed in the frame');
    const steps = {
      opened,
      looked,
      clicked,
      typed,
      'clicked in the frame': frameClicked,
      'typed in the frame': frameTyped,
    };
    return { ...this.#run(bench, k, steps), tab };
  }

  #run(bench: Bench, k: string, steps: Run['steps']): Run {
    return { k, steps, hits: bench.site.hits.filter((h) => h.k === k) };
  }
}
