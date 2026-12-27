// A tab of the person in which a script has not acted yet, and one that a script has just left: whatever its page asks the
// person for, they are asked, just as in a tab that no script ever had. The connection is still there.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import type { TabId } from '../../../src/shared/names.ts';
import { happens } from '../../end-to-end/support/wait.ts';
import { until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import { LIMIT, windowsWorld } from './start.ts';

const here = windowsWorld();
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

function xdotool(...words: string[]): string {
  const env = { ...process.env, ...here.agent.test.display.env };
  return execFileSync('xdotool', words, { env, encoding: 'utf8' });
}
/** On the screen. A window for files is one of the system. None are seen on Windows and the Mac. */
function windows(): string[] {
  if (process.platform !== 'linux') return [];
  return xdotool('search', '--onlyvisible', '--name', '.').trim().split('\n');
}

const BEFORE = {
  'no script': async () => {},
  'a script reads': async (tab: TabId) => {
    const page = await here.agent.browser.connect(tab, 'person');
    await here.windows.begin(tab, 'person');
    assert.equal(await page.locator('button').textContent(), 'Click');
  },
  'a script has left': async (tab: TabId) => {
    const page = await here.agent.browser.connect(tab, 'person');
    await here.windows.begin(tab, 'person');
    await page.locator('button').click();
    await page.getByText('Clicked').waitFor();
    await here.windows.end(tab);
  },
  'a script was told no': async (tab: TabId) => {
    const page = await here.agent.browser.connect(tab, 'person');
    await here.windows.begin(tab, 'person');
    await page.evaluate(`start('passkey')`);
    assert.match(String(await page.evaluate('heard.splice(0)')), /^NotAllowedError: /);
    await here.fact(page, 'only a person');
    await here.windows.end(tab);
  },
} as const;

/** What the page and the person see of it. */
async function asked(what: string, before: keyof typeof BEFORE): Promise<object> {
  // Whether a question is answered for the person is decided further up: see test/end-to-end/person/persons-tabs.ts.
  here.agent.answers = null;
  const name = here.name();
  const url = here.site.url(`windows/person.html?page=${name}`).replace('site.test', 'localhost');
  // In a window of its own, because a box of the browser can outlive its tab, and nobody can click beside it.
  const own = `chrome.windows.create({ url: '${url}' }).then(({ id }) => id)`;
  const window = Number(await here.inExtension(own));
  const loaded = `chrome.tabs.query({ windowId: ${window}, url: '${url}', status: 'complete' }).then(([tab]) => tab?.id)`;
  const tab = (await until('the page is loaded', () => here.inExtension(loaded))) as TabId;
  await BEFORE[before](tab);
  const told = here.factsOf(tab).length;
  const page = await until('it is there', () => here.agent.test.outside.session((target) => target.url === url));
  await page.send('Page.enable');
  const atFirst = new Set(windows());
  // The browser itself hears of this click later than the page. So it is told of one that is a moment older.
  await page.send('Runtime.evaluate', { expression: '0', userGesture: true });
  const start = { expression: `void start('${what}')`, userGesture: true };
  const waits = page.send('Runtime.evaluate', start).catch(() => {});
  await sleep(1_200);
  const heard = await Promise.race([
    page.run('[...heard]').catch(() => 'nothing'),
    // On a Mac the browser itself can stand still for a while when it opens a window of the system.
    sleep(process.platform === 'darwin' || IS_SLOW ? 5_000 : 500).then(() => 'it stands still'),
  ]);
  // The one for a passkey takes the keyboard from the page. A page only says so when nothing is connected to its tab.
  if (what === 'passkey') await here.agent.browser.letGo(tab);
  // On a Mac it can come later than this.
  const hasFocus = what === 'passkey' && !(await happens(async () => !(await page.run('document.hasFocus()')), 5_000));
  const opened = windows().filter((window) => !atFirst.has(window));
  // The browser does not close a tab that asks something. Whoever is connected to it last can answer.
  const answer = ['Page.handleJavaScriptDialog', { accept: true }] as const;
  await Promise.allSettled([page.send(...answer), here.agent.browser.cdp(tab, ...answer)]);
  await here.inExtension(`chrome.windows.remove(${window}).then(() => 0)`);
  await waits;
  page.close();
  // Vivaldi leaves them open when their tab is gone.
  for (const window of opened) if (windows().includes(window)) xdotool('windowclose', window);
  await until('its windows are gone', () => windows().every((window) => atFirst.has(window)));
  assert.deepEqual(here.factsOf(tab).slice(told), [], `${before}: no agent hears of it`);
  return { heard, windows: opened.length, hasFocus };
}

for (const what of [
  'print',
  'app',
  'question',
  'leaving',
  'file',
  'open',
  'save',
  'screen',
  'camera',
  'notifications',
  'passkey',
  'device',
  'full',
])
  test(`the person is asked: ${what}`, LIMIT, async () => {
    const byHand = await asked(what, 'no script');
    console.log('SEEN', what, JSON.stringify(byHand));
    for (const before of [
      'a script reads',
      'a script has left',
      ...(what === 'passkey' ? (['a script was told no'] as const) : []),
    ] as const)
      try {
        assert.deepEqual(await asked(what, before), byHand, before);
      } catch (error) {
        // While the window of the check before still closes, the next one can be refused or closed with it, also by hand.
        await sleep(3_000);
        const again = await asked(what, 'no script');
        const isOfWindows = what === 'passkey' && process.platform === 'win32';
        if (!isOfWindows && isDeepStrictEqual(again, byHand)) throw error;
        assert.deepEqual(await asked(what, before), again, before);
      }
  });
