import { test } from 'node:test';
import { windowsWorld } from './start.ts';
const here = windowsWorld();
test('many', { timeout: 300_000 }, async () => {
  const bad: string[] = [];
  let rounds = 0;
  for (const end = Date.now() + 150_000; Date.now() < end; rounds++) {
    const name = here.name();
    const page = await here.agent.open(
      here.site.url(`windows/wants.html?page=${name}&frame&late`).replace('site.test', 'localhost'),
    );
    await page.locator('#passkey').click();
    const facts = await here.fact(page, 'only a person').catch((e: Error) => e.message);
    if (typeof facts === 'string') {
      console.log(
        await here.inExtension(
          `globalThis.trace.filter((line) => line.split(' ')[1] === '${here.tabOf(page)}').join('\\n')`,
        ),
      );
    }
    if (typeof facts === 'string') bad.push(`${name} ${facts} ${JSON.stringify(here.site.of(name, 'got'))}`);
    await page.close().catch(() => {});
  }
  console.log(await here.inExtension(`globalThis.trace.slice(-60).join('\\n')`));
  console.log('ROUNDS', rounds, 'BAD', bad.length, bad.slice(0, 3));
});
