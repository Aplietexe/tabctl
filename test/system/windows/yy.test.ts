import { test } from 'node:test';
import { film } from '../../harness/outside.ts';
import { windowsWorld } from './start.ts';
const here = windowsWorld();
test('place', { timeout: 100_000 }, async () => {
  const url = here.site.url('form.html').replace('site.test', 'localhost');
  await here.agent.browser.call('api', {
    name: 'contentSettings.location.set',
    args: [{ primaryPattern: here.site.url('*').replace('site.test', 'localhost'), setting: 'allow' }],
  });
  const page = await here.agent.open(url);
  const look = () =>
    page.evaluate(async () => {
      const { state } = await navigator.permissions.query({ name: 'geolocation' });
      const got = await Promise.race([
        new Promise<string>((done) =>
          navigator.geolocation.getCurrentPosition(
            ({ coords }) => done(`at ${coords.latitude}`),
            ({ code, message }) => done(`${code} ${message}`),
            { timeout: 4000 },
          ),
        ),
        new Promise<string>((done) => setTimeout(done, 8000, 'nothing')),
      ]);
      return `${state}: ${got}`;
    });
  console.log('SAYS behind', await look());
  await page.context().setGeolocation({ latitude: 1, longitude: 2 });
  console.log('SAYS with a place', await look());
  await here.inExtension(
    `chrome.tabs.update(${here.tabOf(page)}, { active: true }).then(({ windowId }) => chrome.windows.update(windowId, { focused: true })).then(() => 0)`,
  );
  console.log('SAYS in front', await look());
  film('place');
});
