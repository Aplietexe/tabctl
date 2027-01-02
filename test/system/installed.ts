// tabctl as a person has it: an archive, a shell, the browser they use, the files of their harnesses. It is installed, used,
// updated twice, survives restarts and is removed, and then everything is as it was. On a machine of your own, 3 minutes:
//   TABCTL_THROWAWAY=1 node test/system/installed.ts [chrome]
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { writeRecord } from '../harness/record.ts';
import { otherRelease } from '../harness/releases.ts';
import type { Agent, Said } from '../end-to-end/support/agent.ts';
import { Display } from '../end-to-end/support/system.ts';
import { happens, until } from '../end-to-end/support/wait.ts';
import { askingAllTheTime, counted, js, startAgent } from './installed/agent.ts';
import { PersonsBrowser } from './installed/browser.ts';
import { Checks } from './installed/checks.ts';
import { FIRST_START, installedCommand, SHELLS } from './installed/shells.ts';
import { REPORT, Site } from './installed/site.ts';
import { clean, harnessFiles, processes, putBack, registered, traces, writeHarnessFiles } from './installed/traces.ts';
import { onlyOnThrowawayMachines, run } from './person.ts';

onlyOnThrowawayMachines(['linux', 'win32', 'darwin']);
if (process.argv.length > 3 || (process.argv[2] ?? 'chrome') !== 'chrome')
  throw Error('Usage: node test/system/installed.ts [chrome]');

const home = path.join(homedir(), '.tabctl');
const checks = new Checks();
const { is } = checks;
const display = process.platform === 'linux' ? await Display.start() : undefined;
/** What a harness gives to its tools, beside what the system needs. */
const forTools: Record<string, string> = display ? { DISPLAY: display.name } : {};
const browser = new PersonsBrowser({ ...process.env, ...forTools });
const site = await Site.start();
const answers: Said[] = [];
const start = (): Promise<Agent> => startAgent(forTools, (said) => answers.push(said));
const version = (): string => readFileSync(path.join(home, 'current'), 'utf8').trim();
const programs = (): readonly string[] =>
  existsSync(path.join(home, 'run'))
    ? readdirSync(path.join(home, 'run')).filter((name) => name.endsWith('.json'))
    : [];

/** Where the person unpacks it. Their own folder may have a plain name, so this one has not. */
const downloads = mkdtempSync(path.join(tmpdir(), "Zoë's 漢字 "));
const archives = {
  first: otherRelease('1.0.0', downloads),
  same: otherRelease('1.1.0', downloads),
  other: otherRelease('1.2.0', downloads, { otherExtension: true }),
  unannounced: otherRelease('1.3.0', downloads),
};

await browser.makeNew();
await clean();
writeHarnessFiles();
const before = { files: harnessFiles(), registry: await registered() };
const [shell] = SHELLS;
if (!shell) throw Error('no shell');
let extension = '';

if (display)
  await checks.part('The person visits the shop before installing tabctl', async () => {
    browser.open(site.page('before-setup'));
    await until('the shop to open', () => site.open('before-setup') === 1, 20_000);
    await browser.remembers(site.page('before-setup'));
    // Signing out can lose the last visit before Chrome writes its history.
    await display.xdotool('key', 'ctrl+l');
    await display.xdotool('type', 'chrome://quit');
    await display.xdotool('key', 'Return');
    await until('the browser to close', async () => !(await browser.main()), 20_000);
  });
if (checks.failed) await finish();

await checks.part('It is installed from an archive, and removed again, in every shell', async () => {
  for (const one of SHELLS.toReversed()) {
    const folder = mkdtempSync(path.join(downloads, 'unpacked '));
    const unpacked = await one.does(`tar -xf ${path.join('..', path.basename(archives.first))}`, folder);
    is(unpacked.code === 0, `${one.name}: tar unpacks it`, unpacked.text);
    const setup = await one.does(`${FIRST_START} setup --name here`, path.join(folder, 'tabctl-1.0.0'));
    is(
      setup.code === 0 && /^tabctl 1\.0\.0 is installed on here\.$/m.test(setup.text),
      `${one.name}: setup`,
      setup.text,
    );
    for (const harness of ['Claude Code', 'Codex', 'Antigravity'])
      is(
        setup.text.includes(`${harness}: got the tool "browser"`),
        `${one.name}: ${harness} gets the tool`,
        setup.text,
      );
    // On Linux nobody is asked to load it. The checks still do.
    extension = display
      ? path.join(home, 'extension')
      : (/and choose (.*?)\.(?: The folder is hidden.*)?$/m.exec(setup.text)?.[1] ?? '');
    is(
      existsSync(path.join(extension, 'manifest.json')),
      `${one.name}: it names the folder of the extension`,
      setup.text,
    );
    if (display)
      is(
        /^tabctl does not support Chrome on Linux\. Set tabctl up on/m.test(setup.text) &&
          !setup.text.includes('chrome://extensions'),
        `${one.name}: it offers no Chrome on Linux`,
        setup.text,
      );
    rmSync(folder, { recursive: true, force: true });
    const again = await one.does(`${installedCommand(home, one)} setup`, homedir());
    is(again.code === 0 && /^Codex: has the tool/m.test(again.text), `${one.name}: a second time`, again.text);
    if (one !== shell)
      await removed(one.name, () => one.does(`${installedCommand(home, one)} setup --remove`, homedir()));
  }
});

async function removed(where: string, remove: () => ReturnType<typeof run>): Promise<void> {
  const { text, code } = await remove();
  is(code === 0, `${where}: setup --remove`, text);
  // The connector of a harness that is open ends with it.
  const left = async () => (await traces()).filter((one) => !/connector.mcp\.ts/.test(one));
  is(
    await happens(async () => (await left()).length === 0, 20_000),
    `${where}: nothing of tabctl is left`,
    await left(),
  );
  const after = { files: harnessFiles(), registry: await registered() };
  is(JSON.stringify(after) === JSON.stringify(before), `${where}: all files and keys are as before`, { before, after });
}

const programEnds = (): Promise<boolean> => happens(() => programs().length === 0, 10_000);

await checks.part('The person loads the extension, and the browser starts the program by itself', async () => {
  await browser.load(extension);
  is(await happens(() => programs().length === 1, 20_000), 'at once');
  await browser.close();
  is(await programEnds(), 'the program ends with the browser', programs());
  browser.open();
  is(await happens(() => programs().length === 1, 40_000), 'when it is opened without any option');
  browser.open(site.page('persons'));
  is(await happens(() => site.open('persons') === 1, 20_000), "the person's page is there");
});

if (checks.failed) await finish();

const agent = await start();
const everywhere = { site, on: 'here/chrome', agent, start };
const ask = (code: string, more: { tab?: string; files?: string[] } = {}): Promise<Said> =>
  agent.ask({ code, ...(more.tab === undefined && { on: everywhere.on }), ...more });
const count = (name: string): string => `await page.goto(${js(site.page(name))}); await page.click('#count');`;

await checks.part('An agent works in it', async () => {
  const mine = path.join(downloads, 'für Zoë, 漢字.txt');
  writeFileSync(mine, REPORT.text);
  const said = await ask(
    `${count('work')}
     const [download] = await Promise.all([page.waitForEvent('download'), page.click('#file')]);
     const same = fs.readFileSync(files[0], 'utf8').length;
     await give(download); await page.close(); return 'letters: ' + same`,
    { files: [mine] },
  );
  is(said.ok && site.times('/count', 'work') === 1, 'it opens a page and clicks', said.text);
  is(said.rest.includes(`letters: ${REPORT.text.length}`), 'a file of the agent reaches the script', said.text);
  const file = /File: "([^"]+)"/.exec(said.text)?.[1] ?? '';
  is(path.basename(file) === REPORT.name, 'a download has its name', said.text);
  is(existsSync(file) && readFileSync(file, 'utf8') === REPORT.text, 'and is whole', file);
});

/** Is it where the person sees it, and as when they open it themselves? */
async function onDesktop(): Promise<void> {
  const pid = await browser.main();
  if (process.platform !== 'win32' || pid === undefined) return;
  const script = `$p = Get-Process -Id ${pid}; "$($p.SessionId) $($p.PriorityClass) $($p.MainWindowHandle -ne 0)"`;
  const { text } = await run('powershell.exe', ['-NoProfile', '-Command', script]);
  is(/^[1-9]\d* Normal True$/.test(text.trim()), 'it is on the desktop, and as fast as any other', text);
}

await checks.part('The browser is closed, and an agent needs it', async () => {
  await browser.remembers(site.page('persons'));
  await browser.close();
  await programEnds();
  const said = await ask(counted(site, 'opened'));
  is(said.ok && site.times('/ran', 'opened') === 1, 'it is opened, and the script runs', said.text);
  await onDesktop();
  is(await happens(() => site.open('persons') === 1, 20_000), "the person's page has come back");
  if (!display) return;
  const shop = await ask(`
    await page.goto(${js(site.page('shop'))});
    const visits = await chrome('history.search', { text: 'before-setup' });
    const seen = visits.some(v => v.url === ${js(site.page('before-setup'))});
    const cart = await page.evaluate(() => localStorage.cart);
    await page.close();
    return [seen, cart].join()`);
  is(site.times('/page', 'before-setup') === 1, 'the shop did not fill the cart again');
  is(shop.ok && /^true,apples$/m.test(shop.rest), 'the earlier visit and shopping cart survived', shop.text);
});

const password = 'correct horse battery';
for (const [archive, to] of [
  [archives.same, '1.1.0'],
  [archives.other, '1.2.0'],
] as const)
  await checks.part(`An update to ${to} while agents work`, async () => {
    const left = await ask(
      `${count(to)} await page.fill('#secret', ${js(password)}); store.n = 41; page.on('request', () => {}); return 'ready'`,
    );
    is(left.ok, 'a script leaves a tab, a listener and something in `store`', left.text);
    const long = ask(`await sleep(4000); ${counted(site, `${to}-long`)}`);
    // One that is younger than an hour stays, because another update may be about to use it.
    const old = new Date(Date.now() - 2 * 3600_000);
    for (const name of readdirSync(path.join(home, 'versions')))
      utimesSync(path.join(home, 'versions', name), old, old);
    let ran = { text: '', code: 1 };
    const sent = await askingAllTheTime(everywhere, to, async () => {
      ran = await shell.does(`${installedCommand(home, shell)} update --from "${archive}"`, homedir());
    });
    is(ran.code === 0 && version() === to, 'the command works', ran.text);
    is(
      (await long).rest.includes('ran in') && site.times('/ran', `${to}-long`) === 1,
      'the running one ends',
      (await long).text,
    );
    const wrong = sent.filter(
      ({ name, ok, text }) => !ok || !text.includes('ran in') || site.times('/ran', name) !== 1,
    );
    is(wrong.length === 0, `each of ${sent.length} scripts sent meanwhile ran once`, wrong.slice(0, 3));

    const after = await ask(`return [await page.innerText('#out'), store.n, await page.inputValue('#secret')].join()`, {
      tab: left.tab,
    });
    is(after.rest.trim().startsWith('1,41,'), 'the tab and `store` are as they were', after.text);
    is(/listening to there has ended/.test(after.told), 'the end of the listener is told', after.text);
    is(!answers.some(({ text }) => text.includes(password)), 'no answer has the password');
    const next = await ask(counted(site, `${to}-after`));
    is(next.rest.includes(`ran in ${to}`), 'the next script runs in the new version', next.text);
    const code = /"service_worker": "([^"/]+)/.exec(
      readFileSync(path.join(home, 'extension/manifest.json'), 'utf8'),
    )?.[1];
    is(code !== undefined && readdirSync(path.join(home, 'extension')).includes(code), 'the extension is whole');
  });

await checks.part('What the updates leave', async () => {
  const versions = readdirSync(path.join(home, 'versions'));
  is(versions.toSorted().join() === '1.1.0,1.2.0', 'the version before the last is gone', versions);
  const own = async () => (await processes()).filter(({ text }) => /keeper\.ts|versions.1\.[01]/.test(text));
  is(await happens(async () => (await own()).length === 0, 10_000), 'no process of an older one', await own());
});

await checks.part('A version comes into use, and nobody tells the program', async () => {
  const folder = mkdtempSync(path.join(downloads, 'unpacked '));
  await shell.does(`tar -xf ${path.join('..', path.basename(archives.unannounced))}`, folder);
  const main = path.join(folder, 'tabctl-1.3.0', 'src', 'command', 'main.ts');
  for (const step of ['prepare', 'take-over']) {
    const { text, code } = await run(process.execPath, [main, step], '', {
      env: { ...process.env, TABCTL_HOME: home },
    });
    is(code === 0, step, text);
  }
  const ran = async () => (await ask(counted(site, 'followed'))).rest.includes('ran in 1.3.0');
  is(await happens(ran, 30_000), 'it finds out by itself and follows');
});

await checks.part('The browser dies, and is started again', async () => {
  const left = await ask(`${count('left')} return 'ready'`);
  await browser.kill();
  const ours = async () => (await processes()).filter(({ text }) => /\.tabctl.*src.program.main\.ts/.test(text));
  is(await happens(async () => (await ours()).length === 0, 10_000), 'the program notices', await ours());
  browser.open();
  await until('the program', () => programs().length === 1, 40_000).catch(() => {});
  const said = await ask(`return await page.innerText('h1')`, { tab: left.tab });
  is(/browser restarted/.test(said.told), 'an agent is told about its tab', said.text);
  const same = await ask(
    `return (await chrome('tabs.query', {})).filter(({ url }) => url === ${js(site.page('left'))}).length`,
  );
  is(same.rest.trim() === '1', 'its page is there once', same.text);
});

await checks.part('The harnesses read their files', async () => {
  const ours = harnessFiles();
  for (const [name, command] of [
    ['Claude Code', 'claude mcp list'],
    ['Codex', 'codex mcp list'],
  ] as const) {
    const { text } = await shell.does(command, homedir());
    if (/not (found|recognized)/.test(text))
      console.log(`     --  ${name} is not on this machine: ${text.trim().split('\n')[0]}`);
    else is(/tabctl.*(Connected|enabled)/.test(text), `${name} lists the tool`, text);
  }
  putBack(ours);
});

await checks.part('It is removed while the browser and an agent are open', async () => {
  await removed(shell.name, () => shell.does(`${installedCommand(home, shell)} setup --remove`, homedir()));
  is((await browser.main()) !== undefined, "the person's browser stays open");
});

await agent.close();
await finish();

async function finish(): Promise<never> {
  if (checks.failed) {
    const logs = path.join(home, 'log');
    const words = existsSync(logs) ? readdirSync(logs).map((file) => readFileSync(path.join(logs, file), 'utf8')) : [];
    console.log(writeRecord('chrome', 'installed', 0, [], words.join('\n')));
  }
  if ((await browser.main()) !== undefined) await browser.kill();
  display?.stop();
  rmSync(downloads, { recursive: true, force: true });
  console.log(`\nchrome: ${checks.failed ? `${checks.failed} things do not hold` : 'all of it holds'}`);
  process.exit(checks.failed ? 1 : 0);
}
