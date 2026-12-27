// A script that takes longer than one call: its notes so far, its answer for whoever asks later, and the list of jobs.
// Three agents read the same notes, because the first one could always be right.
import { check, js, set } from '../support/checks.ts';
import { textIn } from '../support/system.ts';
import { sleep, until } from '../support/wait.ts';

/** The numbers of the notes in an answer. */
const notes = (text: string): number[] => [...text.matchAll(/note (\d+) of/g)].map((m) => Number(m[1]));
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i);
const same = (a: readonly number[], b: readonly number[]) => a.join() === b.join();

export const jobs = set('jobs', {
  options: { atOnce: 6 },
  checks: [
    check(
      'after 50 seconds: the notes so far and the name of the job; every reader gets each note once',
      async (t) => {
        // 13 notes, one every 5 seconds. The answer that comes after 50 seconds has about ten of them.
        const r = await t.run(
          `for (let i = 0; i < 13; i++) { log('note ' + i + ' of ${t.k}'); await sleep(5000) } return 'the end of ${t.k}'`,
        );
        const [job = '', at] = (r.job ?? '').split('@');
        t.is(r.ms > 40_000 && r.ms < 58_000, 'after about 50 seconds', r.ms);
        t.is(r.running && job !== '', 'it says that it still runs, and how to go on', r.told);
        const seen = notes(r.text);
        t.is(seen.length >= 8 && seen.length < 13 && same(seen, upTo(seen.length)), 'the notes so far', seen);
        const [second, third] = await Promise.all([t.agent(), t.agent()]);
        const [all, rest] = await Promise.all([second.ask({ job }), t.ask({ job: r.job ?? '' })]);
        t.is(same(notes(all.text), upTo(13)), 'a second reader gets all of them', notes(all.text));
        const missing = notes(rest.text);
        t.is(
          at === undefined || same([...seen, ...missing], upTo(13)),
          'the first reader gets the ones that were missing',
          { seen, missing },
        );
        for (const x of [all, rest]) t.has(x.rest, new RegExp(`the end of ${t.k}`), 'and the end');
        const later = await third.ask({ job });
        t.is(same(notes(later.text), upTo(13)), 'a third one, after it ended, gets all too', notes(later.text));
        t.has(later.rest, new RegExp(`the end of ${t.k}`), 'with the end');
        t.is(later.ms < 5000, 'at once', later.ms);
      },
      { within: 100_000 },
    ),
    check(
      'a script may run for minutes, and its tab stays open',
      async (t) => {
        const r = await t.run(
          `await page.goto(${js(t.page('/plain'))}); await sleep(80_000); await page.click('#count'); return 'clicked after a while'`,
        );
        let end = r;
        for (let i = 0; i < 3 && end.running; i++) end = await t.ask({ job: r.job ?? '' });
        t.has(end.rest, /clicked after a while/, 'its end');
        t.is(t.told('says').length === 1, 'and its click', t.told('says'));
      },
      { within: 120_000 },
    ),
    check(
      'one that fails later: the job has the error, and how far it got',
      async (t) => {
        const r = await t.run(
          `await page.goto(${js(t.page('/plain'))}); log('got to one'); await sleep(52_000); log('got to two'); throw new Error('broken on purpose')`,
        );
        t.is(r.running, 'it runs', r.told);
        const other = await t.agent();
        const end = await other.ask({ job: (r.job ?? '').replace(/@.*/, '') });
        t.has(end.text, /broken on purpose/, 'the error');
        t.has(end.text, /got to one[\s\S]*got to two/, 'its notes');
        t.is(!end.ok, 'marked as a failure', end.text);
        const again = await other.ask({ job: (r.job ?? '').replace(/@.*/, '') });
        t.has(again.text, /broken on purpose/, 'the same the next time');
      },
      { within: 100_000 },
    ),
    check(
      'pictures, files and tabs of a job arrive when it is collected',
      async (t) => {
        const r = await t.run(
          `await page.goto(${js(t.page('/plain'))}); await sleep(51_000);
          const [file] = await Promise.all([page.waitForEvent('download'), page.evaluate((text) => {
            const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text])); a.download = 'late.txt'; a.click();
          }, 'the file of ${t.k}')]);
          log(await give(file)); return page.screenshot({ type: 'jpeg' })`,
        );
        t.is(r.running, 'it was not done after 50 seconds', r.told);
        const end = await t.ask({ job: r.job ?? '' });
        t.is(end.images.length === 1 && (end.images[0]?.data.length ?? 0) > 2000, 'the picture', end.text);
        t.is(end.tabs.length === 1, 'its tab', end.told);
        t.is(end.files.map(textIn).join() === `the file of ${t.k}`, 'its file', end.text);
      },
      { within: 100_000 },
    ),
    check('the list has recent jobs with their state, and one that does not exist is said to be unknown', async (t) => {
      const slow = t.run(`await sleep(20_000); return 'slow'`);
      await t.run(`return 'quick'`);
      const other = await t.agent();
      const list = await other.ask({ job: 'list' });
      t.has(list.text, /job-\w+[^\n]*runn/i, 'one that runs');
      t.is((list.text.match(/job-\w+/g) ?? []).length >= 2, 'several', list.text);
      const [name = ''] = /[\w.-]+\/\w+(?:\/[^\s"']+)?\/job-\w+/.exec(list.text) ?? [];
      const none = await other.ask({ job: name.replace(/job-\w+/, 'job-zzzz') });
      t.is(!none.ok && none.ms < 5000, 'an unknown one is an error, at once', none.text);
      t.has(none.text, /zzzz/, 'with its name');
      await slow;
    }),
    check(
      'two agents wait for one job, one goes away: the other gets it',
      async (t) => {
        const [first, second] = await Promise.all([t.agent(), t.agent()]);
        const lost = first.tryTo({ code: `log('note 0 of ${t.k}'); await sleep(8000); return 'the end of ${t.k}'` });
        const list = await until('its first note', async () => {
          const now = await second.ask({ job: 'list' });
          return now.text.includes(`note 0 of ${t.k}`) ? now : undefined;
        });
        const running = [...list.text.matchAll(/([\w.-]+\/\w+(?:\/[^\s"']+)?\/job-\w+)[^\n]*runn/gi)].map(
          (m) => m[1] ?? '',
        );
        const both = running.map((job) => second.tryTo({ job }));
        const gone = await t.agent();
        const waiting = running.map((job) => gone.tryTo({ job }));
        await sleep(500);
        gone.kill();
        first.kill();
        await Promise.all([lost, ...waiting]);
        const texts = (await Promise.all(both)).map((x) => (typeof x === 'string' ? x : x.text));
        t.is(
          texts.some((x) => x.includes(`the end of ${t.k}`)),
          'the end arrives',
          texts,
        );
      },
      { within: 80_000 },
    ),
  ],
});
