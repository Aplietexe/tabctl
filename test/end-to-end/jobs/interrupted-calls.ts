// The harness goes away at any moment, or the person interrupts it. The script runs once or not at all, as the page's
// own server counts it.
import { check, js, set, type Test } from '../support/checks.ts';
import { reply } from '../support/site/server.ts';
import { sleep, until, word } from '../support/wait.ts';

/** A page tells the server when the script starts and when it ends. In between the script works for a while. */
const script = (t: Test, n: string, ms: number) => `
  await page.goto(${js(t.page('/plain'))});
  const mark = (what) => page.evaluate((u) => fetch(u, { method: 'POST' }).then((r) => r.text()), what + '?k=${t.k}&n=${n}');
  await mark('/start');
  log('note of ${n}');
  await sleep(${ms});
  await mark('/end');
  return 'value of ${n}'`;

const count = (t: Test, path: string, n: string) => t.hits(path).filter((h) => h.query.get('n') === n).length;

async function jobs(t: Test): Promise<string[]> {
  const list = await t.ask({ job: 'list' });
  return [...list.text.matchAll(/[\w.-]+\/(?:chrome|vivaldi)[^\s"']*\/job-\w+/g)].map(([name]) => name);
}

export const interruptedCalls = set('interrupted-calls', {
  options: { atOnce: 1 },
  routes: { '/start': (_, res) => reply(res, 200, 'ok'), '/end': (_, res) => reply(res, 200, 'ok') },
  checks: [
    check('the connector dies at any moment: the script runs once or not at all, and to its end', async (t) => {
      const before = new Set(await jobs(t));
      const agents = await Promise.all(Array.from({ length: 12 }, () => t.agent()));
      const names = agents.map(() => word());
      const began = agents.map(async (agent, i) => {
        const answer = agent.tryTo({ code: script(t, names[i] ?? '', 1200) });
        // From before the script was sent to after its answer has come.
        await new Promise((ok) => setTimeout(ok, i * 300));
        agent.kill();
        return answer;
      });
      await Promise.all(began);
      const started = () => names.filter((n) => count(t, '/start', n) > 0);
      const ended = () => names.filter((n) => count(t, '/end', n) > 0).length;
      const mine = async () => (await jobs(t)).filter((j) => !before.has(j));
      await until('every job to have run', async () => ended() > 0 && ended() === (await mine()).length, 30_000, 500);
      t.is(started().length >= 6, 'most had started when their connector died', started().length);
      for (const n of names) {
        const [start, end] = [count(t, '/start', n), count(t, '/end', n)];
        t.is(start === end && start <= 1, `${n} ran once or not at all`, { start, end });
      }
      const values = await Promise.all((await mine()).map((job) => t.ask({ job })));
      for (const n of started()) {
        const own = values.filter((v) => v.text.includes(`value of ${n}`));
        t.is(
          own.length === 1,
          `another agent can collect the answer of ${n}`,
          own.map((v) => v.text),
        );
        t.is(
          own.every((v) => v.text.includes(`note of ${n}`)),
          'with its note',
          own.map((v) => v.text),
        );
      }
    }),
    check('two agents collect the same job while it runs: it is not started again', async (t) => {
      const before = new Set(await jobs(t));
      const n = word();
      const [first, second] = await Promise.all([t.agent(), t.agent()]);
      const lost = first.tryTo({ code: script(t, n, 4000) });
      const job = await until('the job', async () => (await jobs(t)).find((j) => !before.has(j)));
      first.kill();
      await lost;
      const both = await Promise.all([second.ask({ job }), t.ask({ job })]);
      for (const r of both) t.has(r.text, new RegExp(`value of ${n}`), 'both get the value');
      t.is(count(t, '/start', n) === 1 && count(t, '/end', n) === 1, 'it ran once', t.hits('/start').length);
    }),
    // The spec does not say whether the script ends too. Either way its job must say which, and it must be true.
    check('the person interrupts the agent: the job says what became of the script', async (t) => {
      const before = new Set(await jobs(t));
      const n = word();
      const stop = new AbortController();
      const answer = t.bench.mainAgent.tryTo({ code: script(t, n, 3000) }, stop.signal);
      const job = await until('the job', async () => (await jobs(t)).find((j) => !before.has(j)));
      await until('its start', () => count(t, '/start', n));
      await sleep(300);
      stop.abort();
      await answer;
      const later = await t.ask({ job });
      await sleep(3500);
      const ended = count(t, '/end', n) === 1;
      t.has(
        later.text,
        ended ? new RegExp(`value of ${n}`) : /interrupt|stopped|cancel/i,
        ended ? 'it ended' : 'it was stopped',
      );
      t.has(later.text, new RegExp(`note of ${n}`), 'with its note');
      t.is(count(t, '/start', n) === 1, 'it ran once', count(t, '/start', n));
    }),
  ],
});
