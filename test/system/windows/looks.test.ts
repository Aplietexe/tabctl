// A page that looks for us: in what it gives the browser, in the functions it shares with it, in the names of what calls it
// and in what it is told. By hand and with an agent it must see the same.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../harness/outside.ts';
import { LIMIT, windowsWorld } from './start.ts';

const here = windowsWorld();
/** What browsers count as secure without a certificate. */
const secure = (name: string, more = ''): string =>
  here.site.url(`windows/looks.html?page=${name}${more}`).replace('site.test', 'localhost');

/** Asks the page from outside, in the same way in both cases. Nothing here may use what the page listens to. */
async function ask<T>(name: string, expression: string): Promise<T> {
  const session = await here.agent.test.outside.session(({ url }) => url.includes(`page=${name}`));
  try {
    return JSON.parse(String(await session.run(`JSON.stringify(${expression})`))) as T;
  } finally {
    session.close();
  }
}

for (const more of ['', '&listens'])
  test(
    `what the page gives the browser is read by the browser alone${more && ', and by its own functions'}`,
    LIMIT,
    async () => {
      const hand = here.name();
      const tab = await here.persons('form.html');
      // In front, as by hand: on a Mac Chrome lets no page behind ask for the screen.
      await here.inExtension(
        `chrome.tabs.update(${tab}, { active: true, url: ${JSON.stringify(secure(hand, more))} })`,
      );
      await here.site.wait(hand, 'ready');
      const name = here.name();
      const page = await here.agent.open(secure(name, more));
      // Now all stops are there (extension/stops.ts), and nothing counts as clicked.
      await page.locator('#count').hover();
      const [seen = {}, expected = {}] = await Promise.all(
        [name, hand].map(async (one) => {
          // A page behind waits long for a timer, and what it saw is too long for a request that may outlive it.
          await ask(one, `(void look().then((seen) => (window.seen = seen)), 1)`);
          return until(
            `${one} has looked`,
            () => ask<Record<string, unknown> | null>(one, 'window.seen ?? null'),
            15_000,
          );
        }),
      );
      assert.ok(Object.keys(expected).length > 40);
      assert.deepEqual(expected['told'], []);
      for (const [what, all] of Object.entries(expected)) {
        const own = seen[what] as { got?: string };
        // The agent's page can be behind, and there Chrome on a Mac says no by itself, also by hand.
        const isBehind =
          process.platform === 'darwin' && what.startsWith('screen') && own.got?.startsWith('InvalidState');
        assert.deepEqual(isBehind ? { ...own, got: 'waits' } : own, all, what);
      }
      // What nobody can know unless code of the page runs is told all the same.
      const facts = (): string[] => {
        const all = here.factsOf(here.tabOf(page)).map((fact) => {
          if (fact.is !== 'only a person') return fact.is;
          return `${fact.asks}${fact.waits ? ' waits' : ''}`;
        });
        return [...new Set(all)].toSorted();
      };
      await until('it is told', () => facts().length >= 3).catch(() => {});
      assert.deepEqual(facts(), ['passkey', 'permission', 'screen waits']);
      await page.close();
      await here.agent.browser.close(tab);
    },
  );

test('a refusal has nothing of us in it, and calls nothing of the page', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(secure(name, '&listens'));
  for (const [want, error] of [
    ['passkey', /^NotAllowedError: The operation either timed out or was not allowed\. See: \S+ with $/],
    ['screen', /^NotAllowedError: Permission denied by user with $/],
    [
      'serial',
      /^NotFoundError: Failed to execute 'requestPort' on 'Serial': No port selected by the user\. with stack$/,
    ],
  ] as const) {
    await page.locator(`#${want}`).click();
    const { more } = await until(`${want} is told no`, () =>
      here.site.of(name, 'got').find(({ more }) => (more as string[])[0] === want),
    );
    const [, said, heard] = more as [string, string, string[]];
    assert.match(said, error);
    assert.deepEqual(heard, []);
  }
  await page.close();
});

test('a tab of the person whose page has a Promise of its own asks nobody, and hears nothing', LIMIT, async () => {
  const name = here.name();
  const tab = await here.persons('form.html');
  await here.inExtension(`chrome.tabs.update(${tab}, { url: ${JSON.stringify(secure(name, '&angular'))} })`);
  await here.site.wait(name, 'ready');
  const page = await here.agent.browser.connect(tab, 'person');
  for (const [want, error] of [
    ['passkey', /^NotAllowedError: The operation either timed out or was not allowed\./],
    ['bare', /^SecurityError: .*user gesture/],
  ] as const) {
    await page.locator(`#${want}`).click();
    const { more } = await until(`${want} is told no`, () =>
      here.site.of(name, 'got').find(({ more }) => (more as string[])[0] === want),
    );
    const [, said, heard] = more as [string, string, string[]];
    assert.match(said, error);
    assert.deepEqual(heard, []);
  }
  await here.agent.browser.close(tab);
});

test('no name helps the page to find a debugger', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(secure(name));
  await page.locator('#count').hover();
  for (const guess of ['tabctl:asks', 'tabctl:inside', 'tabctl', 'x']) {
    const ms = await ask<number>(name, `stopIn('${guess}')`);
    assert.ok(ms < 0.5, `${guess}: ${ms} ms`);
  }
  await page.close();
});

test('a function of the page that a script calls finds no name of a tool in the stack', LIMIT, async () => {
  const page = await here.agent.open(secure(here.name()));
  await page.evaluate('window.who = () => { window.stack = new Error().stack; }');
  const stacks = [];
  for (const call of [
    () => page.evaluate('who()'),
    () => page.locator('#count').evaluate(() => (globalThis as unknown as { who(): void }).who()),
    async () => {
      await page.evaluate("document.querySelector('#count').addEventListener('click', who)");
      await page.dispatchEvent('#count', 'click');
    },
  ]) {
    await call();
    stacks.push(await page.evaluate('window.stack'));
  }
  for (const stack of stacks) assert.doesNotMatch(String(stack), /playwright|tabctl|(Utility|Injected)Script/i);
  await page.close();
});
