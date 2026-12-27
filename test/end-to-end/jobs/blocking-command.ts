// A script waits for a command of the system that never ends, so the whole program stands still. After 2 minutes it
// starts again, and every agent hears what became of its script.
import { check, js, set } from '../support/checks.ts';
import { sleep, until } from '../support/wait.ts';

export const blockingCommand = set('blocking-command', {
  options: { atOnce: 1 },
  checks: [
    check(
      'a system command that never ends stops the others for about 2 minutes, and all are told',
      async (t) => {
        const [bad, other, third] = await Promise.all([t.agent(), t.agent(), t.agent()]);
        const tab = await t.run(`await page.goto(${js(t.page('/plain'))}); return 1`);
        const going = other.tryTo({
          code: `log('part one done'); await fetch(${js(`${t.site.url}/ran?k=${t.k}`)}); await sleep(300_000); return 'the end'`,
        });
        await until('the other script', () => t.hits('/ran').length > 0);
        const list = await t.ask({ job: 'list' });
        const job = /[\w.-]+\/\w+(?:\/[^\s"':]+)?\/job-\w+/.exec(list.text)?.[0] ?? '';
        const start = Date.now();
        const said = bad.tryTo({
          code: `log('calling'); await sleep(300); process.getBuiltinModule('node:child_process').execSync('sleep 600'); return 'the end'`,
        });
        const first = await said;
        t.is(typeof first !== 'string' && !/the end/.test(first.rest), 'its agent is told something', first);
        t.is(
          Date.now() - start < 60_000,
          'before its harness gives up, which some do after a minute',
          Date.now() - start,
        );
        await until(
          'a new script to run',
          async () => {
            const r = await third.tryTo({ code: `return 'works again'` });
            return typeof r !== 'string' && /works again/.test(r.rest);
          },
          150_000,
          1000,
        );
        const took = Date.now() - start;
        t.is(took > 90_000 && took < 170_000, 'after about 2 minutes', took);
        const ended = await going;
        const end = typeof ended !== 'string' && /part one done/.test(ended.text) ? ended : await third.ask({ job });
        t.has(end.text, /part one done/, 'the other agent learns how far its script got');
        t.is(!/the end/.test(end.rest) && !end.running, 'and that it ended', end.text);
        await sleep(500);
        const back = await t.run(`await page.click('#count'); return 'clicked'`, { tab: tab.tab });
        t.is(back.ok || /opened again/.test(back.told), 'the tab works, or its page was opened again', back.text);
      },
      { within: 240_000 },
    ),
  ],
});
