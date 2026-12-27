// Public pages that say whether a browser is automated. A tab that an agent uses gives the same results as one that
// nobody touches. The pages are not ours and change when they like, so this runs only when named: `run.ts chrome
// detection-sites`.
import { check, js, set, type Test } from '../support/checks.ts';
import { happens } from '../support/wait.ts';

const SITES: Readonly<Record<string, string>> = {
  rebrowser: 'https://bot-detector.rebrowser.net/',
  sannysoft: 'https://bot.sannysoft.com/',
  browserinfo: 'https://deviceandbrowserinfo.com/are_you_a_bot',
  browserscan: 'https://www.browserscan.net/bot-detection',
  creepjs: 'https://abrahamjuliot.github.io/creepjs/',
};
/** Times and sizes change from one tab to the next, and so does the address of the computer that a page finds. */
const lines = (text: string): string[] =>
  text
    .replaceAll(/\d+(\.\d+)?/g, '#')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^(ip|candidate):/.test(l));
/** An advertisement can be put at the end of a line. */
const times = (all: readonly string[], line: string) => all.filter((l) => l.startsWith(line)).length;

/** The text of a tab once it has some and stays the same. */
async function result(t: Test, tab: string | number): Promise<string[]> {
  let last = '';
  let since = Date.now();
  await happens(async () => {
    const now = String(await t.witness.page(tab, 'document.body.innerText'));
    if (now !== last) since = Date.now();
    last = now;
    return lines(now).length > 5 && Date.now() - since > 6000;
  }, 45_000);
  return lines(last);
}

export const detectionSites = set('detection-sites', {
  options: { asked: 'pages of others, on the internet', atOnce: 1 },
  checks: Object.entries(SITES).map(([name, address]) =>
    check(
      `${name}: the same as in a tab nobody touches`,
      async (t) => {
        // Some pages ask the first visitor for consent, and leave it at that.
        const first = await t.witness.open(address, { active: false });
        await result(t, first);
        const untouched = [
          await t.witness.open(address, { active: false }),
          await t.witness.open(address, { active: false }),
        ];
        const r = await t.run(
          `await page.goto(${js(address)}); await look(page); await page.mouse.move(200, 300); await page.mouse.click(5, 300); await page.keyboard.press('Shift'); return 1`,
        );
        const [one, two, agent] = await Promise.all([...untouched, r.tab].map((tab) => result(t, tab)));
        if (!one || !two || !agent) return;
        // What two untouched tabs have in common has to be in the agent's too, and as often: a verdict that changes takes the
        // good one away. Lines that are only added are shown, not judged: pages load advertisements after a click.
        const same = [...new Set(one)].filter((l) => times(one, l) === times(two, l));
        t.is(same.length > 5, 'two untouched tabs have results in common', { one, two });
        const lost = same.filter((l) => times(agent, l) < times(one, l));
        t.is(lost.length === 0, `${lost.length} of ${same.length} lines are not in the agent's tab`, {
          lost: lost.slice(0, 20),
          instead: agent.filter((l) => !one.includes(l) && !two.includes(l)).slice(0, 20),
        });
        for (const tab of [first, ...untouched]) await t.witness.browser(`chrome.tabs.remove(${tab}).then(() => 1)`);
      },
      { within: 120_000 },
    ),
  ),
});
