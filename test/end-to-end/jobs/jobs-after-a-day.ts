// An answer is kept for a day, and then it is gone. The program's clock is moved.
import { existsSync, readFileSync } from 'node:fs';
import { check, js, set } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { filesWith } from '../support/system.ts';
import { happens, word } from '../support/wait.ts';

const HOUR = 3600;
export const jobsAfterADay = set('jobs-after-a-day', {
  options: { atOnce: 1, clock: true },
  pages: { '/files': page('Files', `${FILLER}<a id="get" href="/file">File</a>`) },
  routes: {
    '/file': (hit, res) => {
      res.setHeader('content-disposition', 'attachment; filename="kept.txt"');
      reply(res, 200, `file of ${hit.k}`);
    },
  },
  checks: [
    check(
      'an answer and its notes are there after 23 hours, and nothing of it after 25 but the file it gave',
      async (t) => {
        const said = `answer-${word()}`;
        const first = await t.run(
          `log('a note'); await page.goto(${js(t.page('/files'))}); const [d] = await Promise.all([page.waitForEvent('download'), page.click('#get')]); return ${js(said)} + ' ' + await give(d)`,
        );
        const [file = ''] = first.files;
        const list = await t.ask({ job: 'list' });
        const job = /[\w.-]+\/\w+(?:\/[^\s"':]+)?\/job-\w+/.exec(list.text)?.[0] ?? '';
        t.is(existsSync(file) && job !== '', 'the file and the job are there', { first: first.text, list: list.text });

        t.bench.setClock(23 * HOUR);
        const later = await (await t.agent()).ask({ job });
        t.is(
          later.rest.includes(said) && /a note/.test(later.text),
          'another agent collects it after 23 hours',
          later.text,
        );
        t.is(existsSync(file) && readFileSync(file, 'utf8') === `file of ${t.k}`, 'and the file is still there');

        t.bench.setClock(25 * HOUR);
        await t.run('return 1');
        const gone = await (await t.agent()).ask({ job });
        t.is(!gone.text.includes(said) && !gone.ok, 'after 25 hours it is gone, which is said', gone.text);
        const kept = () => filesWith(t.bench.product.folder, (text) => text.includes(said));
        await happens(() => kept().length === 0, 20_000);
        t.is(kept().length === 0, 'also from the disk', kept());
        // The agent asked for it, and may have told the person where it is.
        t.is(existsSync(file), 'the file stays');
      },
      { within: 90_000 },
    ),
  ],
});
