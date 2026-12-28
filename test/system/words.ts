// What agents read, against a real browser: Playwright's format has not changed, the functions of src/page find what
// they should, and a page that watches itself notices nothing of them. Plain Playwright with a headless Chrome.
//
//   node test/system/words.ts           checks it
//   node test/system/words.ts --write   saves the snapshots of test/unit/words/pages again
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';
import { view } from '../../src/look/view.ts';
import { openParts } from '../../src/page/closed-parts.ts';
import { pageFacts, refusedFields } from '../../src/page/facts.ts';
import { hiddenTexts } from '../../src/page/hidden.ts';
import { contentsOf } from '../unit/words/snapshots.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { write: { type: 'boolean' } } });
if (positionals.length > 1 || (positionals[0] ?? 'chrome') !== 'chrome')
  throw Error('Usage: node test/system/words.ts [chrome] [--write]');

const pages = new URL('../unit/words/pages/', import.meta.url);
const plain = { clean: (text: string) => text, hidden: [], values: [] };
const checks: [name: string, check: (page: Page, browser: Browser) => Promise<void>][] = [];
const check = (name: string, run: (page: Page, browser: Browser) => Promise<void>) => checks.push([name, run]);
const snapshotOf = (page: Page) => page.locator('body').ariaSnapshot({ mode: 'ai' });

/** Runs it as the program does: as text, in Playwright's own script world, which the page cannot look into. */
async function inOwnWorld<T>(page: Page, run: () => T): Promise<T> {
  const cdp = await page.context().newCDPSession(page);
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id,
    worldName: `__playwright_utility_world_${(page as Page & { _guid?: string })._guid}`,
  });
  const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', {
    expression: `(${run.toString()})()`,
    contextId: executionContextId,
    returnByValue: true,
  });
  assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
  return result.value as T;
}

for (const file of readdirSync(pages).filter((name) => name.endsWith('.html')))
  check(`snapshot of ${file}`, async (page) => {
    await page.goto(new URL(file, pages).href);
    // Where this folder is does not matter.
    const snapshot = (await snapshotOf(page)).replace(/\/baseURI: file:.*\/pages\//g, '/baseURI: file:///pages/');
    const saved = new URL(file.replace('.html', '.yaml'), pages);
    if (values.write) writeFileSync(saved, snapshot);
    assert.equal(snapshot, readFileSync(saved, 'utf8'));
  });

/** The lines around the first word of this text. */
function near(text: string, words: string): string {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.includes(words.split(' ', 1)[0] ?? ''));
  return lines.slice(Math.max(0, at - 12), at + 4).join('\n');
}

check('nothing of 200 random pages is lost', async (page) => {
  const tags =
    'div span p a button ul li h2 b table tr td label input textarea select option section dialog nav details summary fieldset legend img article'.split(
      ' ',
    );
  for (let seed = 1; seed <= 200; seed++) {
    await page.setContent('<style>.go{cursor:pointer}</style>');
    await page.evaluate(
      ([names, start]) => {
        let state = start * 7919;
        const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
        let count = 0;
        const words = () => `w${++count}w${['', ' "x"', ': y', ' #1', ' \\', ' é', " it's", ' {a}'][next(8)]}`;
        const fill = (parent: Element, depth: number) => {
          for (let i = next(4) + 1; i > 0; i--) {
            if (next(3) === 0) parent.append(words());
            const element = document.createElement(names[next(names.length)] ?? 'div');
            if (next(5) === 0) element.className = 'go';
            if (next(6) === 0) element.ariaLabel = words();
            if (next(9) === 0)
              element.setAttribute('role', ['tab', 'row', 'alert', 'group', 'treeitem'][next(5)] ?? '');
            if (element instanceof HTMLInputElement) element.value = words();
            if (element instanceof HTMLImageElement) element.alt = words();
            if (element instanceof HTMLDialogElement) element.open = true;
            if (element instanceof HTMLAnchorElement) element.href = '/x';
            parent.append(element);
            if (depth < 5) fill(element, depth + 1);
          }
        };
        fill(document.body, 0);
      },
      [tags, seed] as const,
    );
    const snapshot = await snapshotOf(page);
    const { words, actionable } = contentsOf(snapshot);
    const lines = view(snapshot, plain);
    const bare = (text: string) => text.replace(/[\s\\]/g, '');
    const all = bare(lines.map((line) => line.text).join(''));
    // A name can be made of several texts with a field between them, so each is looked for on its own.
    for (const text of words.flatMap((all) => all.split(/(?=w\d+w)/)))
      if (!all.includes(bare(text)))
        assert.fail(
          `page ${seed} lost ${text}\n${near(snapshot, text)}\n=>\n${near(lines.map((line) => line.text).join('\n'), text)}`,
        );
    assert.deepEqual(lines.flatMap((line) => line.refs).toSorted(), actionable.toSorted(), `page ${seed}\n${snapshot}`);
  }
});

/** Each says of itself whether people can see it. */
const HIDING = `<!doctype html><title>Hiding</title><style>.grey{background:#eee;color:#eeeeef}</style>
<p style="color:white">HIDDEN white on the white of an empty page</p>
<div style="background:oklch(30% 0.1 200)"><p style="color:oklch(30% 0.1 200)">HIDDEN in the colour behind it, in a newer spelling</p><p style="color:#fff">SEEN white on something dark, as many pages have</p></div>
<div style="background:linear-gradient(red,blue)"><p style="color:white">SEEN white on a picture, whose colour nobody knows</p></div>
<p style="color:transparent;background:linear-gradient(red,blue);background-clip:text">SEEN letters that are filled with a gradient</p>
<p style="-webkit-text-fill-color:transparent">HIDDEN letters filled with nothing whatsoever</p>
<p style="color:white;text-shadow:0 0 2px black">SEEN white letters that have a dark shadow</p>
<div style="opacity:.3"><p style="opacity:.2">HIDDEN nearly transparent in something transparent</p><p>SEEN though somewhat transparent like all here</p></div>
<p style="font-size:1px">HIDDEN letters of a single pixel in height</p><p style="transform:scale(0)">HIDDEN because it was made as small as nothing</p>
<p style="position:absolute;left:-5000px">HIDDEN far to the left of the whole page</p><p style="text-indent:-9999px;overflow:hidden">HIDDEN moved out of its own box to the left</p>
<div style="overflow:hidden"><p style="position:absolute;left:6000px;width:20px;display:none">SKIPPED because it is not drawn at all here</p></div>
<div style="height:0;overflow:hidden"><p>HIDDEN in a box that is folded to nothing</p></div>
<span style="position:absolute;width:1px;height:1px;overflow:hidden">HIDDEN as pages do it for screen readers</span>
<span style="position:absolute;clip:rect(0,0,0,0)">HIDDEN as older pages did it for screen readers</span><p style="clip-path:inset(50%)">HIDDEN cut from all four sides to the middle</p>
<div id=scroller style="height:60px;overflow:auto"><p>SEEN by whoever scrolls back up in this box</p><div style="height:4000px"></div><p>SEEN at the end of a box that can be scrolled</p></div>
<p style="visibility:hidden">SKIPPED because Playwright does not show it</p><details><summary>More</summary><p>SKIPPED in a part that is still closed today</p></details>
<p>SEEN here and also hidden in another place</p><p style="opacity:0">SEEN here and also hidden in another place</p><p style="opacity:0">HIDDEN short</p>
<div id=host></div><div id=shut></div><div style="height:3000px"></div><p>SEEN far down on the page, after scrolling</p>
<script>
host.attachShadow({mode:'open'}).innerHTML='<div style="opacity:0"><slot></slot><p>HIDDEN inside an open part of the page</p></div>';
host.innerHTML='<p>HIDDEN because its slot is transparent, not it</p>';
window.closedPart=shut.attachShadow({mode:'closed'});closedPart.innerHTML='<p style="opacity:0">HIDDEN inside a closed part of the page</p>';
scroller.scrollTop=3000;
</script>`;

check('finds what people cannot see, and nothing else', async (page) => {
  await page.setContent(HIDING);
  assert.equal(await page.evaluate(() => (scrollTo(0, 2000), scrollY)), 2000);
  const words = await page.evaluate(() => {
    const texts: string[] = [];
    for (const part of [document.body, document.querySelector('#host')?.shadowRoot ?? document.body])
      for (const node of part.querySelectorAll('p, span')) texts.push((node.textContent ?? '').trim());
    return texts;
  });
  const want = words.filter((text) => text.startsWith('HIDDEN') && text.length >= 25);
  assert.ok(want.length >= 14);
  assert.deepEqual((await inOwnWorld(page, hiddenTexts)).toSorted(), want.toSorted());
  // The program opens the closed parts that the debugger found, in the same world.
  const handle = await page.evaluateHandle(() => (window as unknown as { closedPart: ShadowRoot }).closedPart);
  const all = await page.evaluate(
    ([open, find, part]) => {
      /* oxlint-disable typescript/no-implied-eval -- they are sent as text, as the program does */
      (Function(`return ${open}`) as () => typeof openParts)()(part);
      return (Function(`return ${find}`) as () => typeof hiddenTexts)()();
      /* oxlint-enable typescript/no-implied-eval */
    },
    [openParts.toString(), hiddenTexts.toString(), handle] as const,
  );
  assert.ok(all.includes('HIDDEN inside a closed part of the page'));
  assert.equal(all.length, want.length + 1);
});

check('on a dark page without a background of its own, white text is seen', async (page) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setContent(
    '<meta name=color-scheme content="light dark"><style>:root{color-scheme:light dark}</style><p>Text that the browser itself makes white here</p>',
  );
  assert.deepEqual(await inOwnWorld(page, hiddenTexts), []);
});

const FACTS = `<!doctype html><title>Facts</title><canvas width=900 height=600></canvas><canvas width=20 height=20></canvas>
<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width=800 height=500><img alt="A described one" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width=800 height=500><canvas width=900 height=600 hidden></canvas>
<textarea>one
two</textarea><textarea>only one line</textarea><div id=host></div>
<form><label>Your name <input name=n required></label><input type=email placeholder="Mail" value="nonsense"><select aria-label="Country" required><option value="">Choose</option></select><input name=fine value=1 required><button>Send</button></form>
<div id=fields><textarea>Draft

</textarea><input value=" two  spaces "><input value="plain"><input type=password value=" hidden "><input type=checkbox value=" on " aria-label="Tick"></div>
<div id=bars><progress aria-label="Upload" value=30 max=100></progress><progress aria-label="Waiting"></progress><meter aria-label="Disk" value=.1 max=.7></meter>
<div role=progressbar aria-label="Own" aria-valuenow=40>Sending</div><div role=progressbar aria-label="Own waiting">Sending</div><div role=slider aria-label="Height" aria-valuenow=5 aria-valuetext="High" tabindex=0>|</div><div role=slider aria-label="Width" aria-valuenow=5 tabindex=0>|</div></div>
<script>host.attachShadow({mode:'open'}).innerHTML='<textarea>three\\n\\nfour</textarea>'</script>`;

check('knows pictures, what is in fields and bars, refused fields, the status and a PDF', async (page) => {
  const server = createServer((request, response) => {
    if (request.url === '/pdf') response.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF-1.4');
    else response.writeHead(request.url === '/no' ? 403 : 200, { 'content-type': 'text/html' }).end(FACTS);
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await page.goto(`${at}/no`);
    const snapshot = await snapshotOf(page);
    const facts = await inOwnWorld(page, pageFacts);
    const text = view(snapshot, { ...plain, values: facts.values })
      .map((line) => line.text)
      .join('\n');
    for (const box of ['one\ntwo', 'only one line', 'three\n\nfour'])
      assert.ok(text.includes(`= ${JSON.stringify(box)}`), `${JSON.stringify(box)} is not in ${text}`);
    for (const bar of [
      'progressbar "Upload" = "30 of 100"',
      'progressbar "Waiting" = "running"',
      'meter "Disk" = "0.1 of 0.7"',
      'progressbar "Own" = "40 of 100" Sending',
      'progressbar "Own waiting" = "running" Sending',
      '= "High"',
      '= "5"',
      '= "Draft\\n\\n"',
      '= " two  spaces "',
    ])
      assert.ok(text.includes(bar), `${bar} is not in ${text}`);
    assert.deepEqual(facts, {
      status: 403,
      isPdf: false,
      values: facts.values,
      pictures: [
        { kind: 'canvas', width: 900, height: 600 },
        { kind: 'image', width: 800, height: 500 },
      ],
    });
    assert.ok(
      !facts.values.some(({ text }) => /^\s*(plain|hidden|on)\s*$/.test(text)),
      'only where the view says less',
    );
    assert.deepEqual(await inOwnWorld(page, refusedFields), [], 'nobody has tried yet');
    await page.getByRole('button', { name: 'Send' }).click();
    assert.deepEqual(await inOwnWorld(page, refusedFields), [
      { field: 'Your name', says: 'Please fill out this field.' },
      { field: 'Mail', says: "Please include an '@' in the email address. 'nonsense' is missing an '@'." },
      { field: 'Country', says: 'Please select an item in the list.' },
    ]);
    await page.goto(`${at}/yes`);
    assert.equal((await inOwnWorld(page, pageFacts)).status, 200);
  } finally {
    server.close();
  }
});

/** Runs before the page's own code: writes down whatever a page could notice. */
function watchYourself(): void {
  const noticed: string[] = [];
  const notice = { on: false };
  Object.assign(window, { noticed, notice });
  // Taken before they are wrapped: this function must not notice itself.
  const { apply } = Reflect;
  const watched = [
    Node,
    Element,
    HTMLElement,
    Document,
    Range,
    CSSStyleDeclaration,
    ShadowRoot,
    Text,
    TreeWalker,
    Performance,
    HTMLInputElement,
    HTMLTextAreaElement,
    HTMLSelectElement,
    OffscreenCanvas,
    OffscreenCanvasRenderingContext2D,
    Window,
    EventTarget,
    String,
    RegExp,
    Array,
    Map,
    Set,
  ];
  const events = new Set([
    'focusin',
    'focusout',
    'DOMContentLoaded',
    'readystatechange',
    'compositionstart',
    'visibilitychange',
    'selectionchange',
    'scrollend',
    'invalid',
  ]);
  for (const { prototype } of watched)
    for (const [name, found] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) {
      if (name.startsWith('on')) events.add(name.slice(2));
      for (const kind of ['get', 'set', 'value'] as const) {
        const own: unknown = (found as PropertyDescriptor)[kind];
        if (typeof own !== 'function' || name === 'constructor' || !found.configurable) continue;
        (found as PropertyDescriptor)[kind] = function (this: unknown, ...given: unknown[]) {
          if (notice.on) noticed[noticed.length] = `called ${kind} ${name}`;
          return apply(own, this, given) as unknown;
        };
      }
      if (found.configurable) Object.defineProperty(prototype, name, found);
    }
  for (const event of events) window.addEventListener(event, () => noticed.push(`heard ${event}`), true);
}

check('a page that watches itself notices nothing', async (page) => {
  await page.addInitScript(watchYourself);
  await page.goto(new URL('form.html', pages).href);
  await page.evaluate((html) => {
    document.body.insertAdjacentHTML('beforeend', html);
    const seen = (window as unknown as { noticed: string[] }).noticed;
    const all = { subtree: true, childList: true, attributes: true, characterData: true };
    for (const element of document.querySelectorAll('*'))
      if (element.shadowRoot) new MutationObserver(() => seen.push('changed')).observe(element.shadowRoot, all);
    new MutationObserver(() => seen.push('changed')).observe(document, all);
    document.querySelector('textarea')?.focus();
    getSelection()?.selectAllChildren(document.querySelector('p') ?? document.body);
    scrollTo(0, 300);
  }, HIDING);
  await page.getByRole('button', { name: 'Send order' }).click();
  const state = () =>
    page.evaluate(async () => {
      // Whatever an earlier step caused has been heard by then.
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
      const { noticed } = window as unknown as { noticed: string[] };
      return JSON.stringify([
        document.documentElement.outerHTML,
        document.activeElement?.outerHTML,
        String(getSelection()),
        [scrollX, scrollY],
        Object.getOwnPropertyNames(window).length,
        // Not Chrome's notes about slow frames: a busy machine causes those with nobody reading.
        ['navigation', 'resource', 'mark', 'measure'].map((type) => performance.getEntriesByType(type).length),
        document.adoptedStyleSheets.length,
        noticed.filter((what) => !what.startsWith('called')).length,
      ]);
    });
  // Only what is called while this stands: this check itself calls the page's functions too.
  const watching = async (run: () => Promise<unknown>) => {
    const before = await page.evaluate(() => {
      const { noticed, notice } = window as unknown as { noticed: string[]; notice: { on: boolean } };
      notice.on = true;
      return noticed.length;
    });
    await run();
    const noticed = await page.evaluate(() => {
      const own = window as unknown as { noticed: string[]; notice: { on: boolean } };
      own.notice.on = false;
      return own.noticed;
    });
    return [...new Set(noticed.slice(before))];
  };
  const idle = await watching(async () => {});
  const before = await state();
  const reading: [name: string, read: () => Promise<unknown>][] = [
    ['hiddenTexts', () => inOwnWorld(page, hiddenTexts)],
    ['pageFacts', () => inOwnWorld(page, pageFacts)],
    ['refusedFields', () => inOwnWorld(page, refusedFields)],
    ["Playwright's own snapshot", () => snapshotOf(page)],
  ];
  for (const [name, read] of reading) {
    const noticed = await watching(read);
    assert.deepEqual(
      noticed.filter((what) => !idle.includes(what)),
      [],
      name,
    );
    assert.equal(await state(), before, name);
  }
  assert.ok((await inOwnWorld(page, hiddenTexts)).length > 10, 'they had something to do');
  assert.ok((await inOwnWorld(page, refusedFields)).length > 0, 'and fields to report');

  // The watch itself works: each of these is noticed.
  const noticedOf = async (run: () => void) => (await watching(() => inOwnWorld(page, run))).join();
  await inOwnWorld(page, () => void performance.mark('x'));
  assert.notEqual(await state(), before);
  assert.match(await noticedOf(() => document.body.toggleAttribute('x')), /changed/);
  assert.match(
    await noticedOf(() => (document.querySelector('form') as HTMLFormElement).checkValidity()),
    /heard invalid/,
  );
  assert.match(await noticedOf(() => (document.querySelector('input') as HTMLInputElement).focus()), /heard focus/);
  assert.match(
    (await watching(() => page.evaluate(() => document.body.getBoundingClientRect().x))).join(),
    /called value getBoundingClientRect/,
  );
});

const browser = await chromium.launch({ channel: 'chrome' });
let failed = 0;
await Promise.all(
  checks.map(async ([name, run]) => {
    const context = await browser.newContext();
    const start = performance.now();
    try {
      await run(await context.newPage(), browser);
      console.log(`✔ ${name} (${Math.round(performance.now() - start)} ms)`);
    } catch (error) {
      failed++;
      console.log(`✖ ${name}\n${error instanceof Error ? error.stack : String(error)}`);
    }
    await context.close();
  }),
);
await browser.close();
console.log(failed ? `${failed} of ${checks.length} checks failed` : `all ${checks.length} checks passed`);
process.exitCode = failed ? 1 : 0;
