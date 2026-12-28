// Started by the browser, once for each profile, and ends with it. The browser gives it the channel as its standard input
// and output, so nothing else may ever be written there.
import type { BrowserRun } from '../core/tabs.ts';
import { beganNow, endLeftover } from '../os/leftover.ts';
import { findProfile, remember } from '../os/profiles.ts';
import { system } from '../os/system.ts';
import type { Process } from '../os/system.ts';
import { inHome, privateFolder } from '../shared/home.ts';
import { announce, newKey, profileId, withdraw } from '../shared/reach.ts';
import { VERSION } from '../shared/version.ts';
import { openBrowser } from './browser.ts';
import { Channel } from './channel.ts';
import { comingFolder } from './files/files.ts';
import { Log } from './log.ts';
import { parts } from './parts.ts';
import { startProgram } from './program.ts';
import { catchEverything } from './scripts/process.ts';
import { serve } from './server.ts';
import type { Server } from './server.ts';
import { checkExtension, runsAnother } from './update/repair.ts';
import { within } from './within.ts';

/** On Windows there are shells between the browser and us. */
function runOf(above: readonly Process[]): BrowserRun | undefined {
  const browser = above.find(({ text }) => !/^"?([^"]*\\)?cmd(\.exe)?"?( |$)/i.test(text));
  return browser && { pid: browser.pid, began: browser.began };
}

/** A browser that was started with a folder of its own says so in its command line. */
function dataFolders(above: readonly Process[]): readonly string[] {
  const folders = above.flatMap(({ text }) => {
    // The value ends where the next option begins, or with the quotes.
    const found = /--user-data-dir=(?:"([^"]+)"|(.+?)(?="? --|"?$))/.exec(text);
    return (found?.[1] ?? found?.[2])?.trim() || [];
  });
  return [...folders, system.dataFolder()];
}

const log = new Log();

async function main(): Promise<void> {
  catchEverything((error) => log.error('nobody took care of', error));
  const channel = new Channel(process.stdin, process.stdout, (passed) => log.passed(passed));

  const downloads = comingFolder();
  await privateFolder(downloads);
  let lastHere = 0;
  channel.onEvent((event) => {
    if (event.on === 'front') lastHere = Date.now();
  });
  const browser = await openBrowser(channel, downloads);
  const { hello } = browser;
  const profile = profileId(hello.profile);
  log.begin(inHome('log', `${profile}.log`));
  log.note(`version ${VERSION} begins, process ${process.pid}, chrome`);

  const files = await checkExtension();
  if (files === 'other version') return log.note('another version is in use');
  if (files === 'load again' || (await runsAnother(browser))) {
    log.note('the browser has to load the extension that is there now');
    await browser.call('reload', {});
    return;
  }

  const key = newKey();
  let server: Server | undefined;
  const end = async (): Promise<void> => {
    // Whoever waits for an answer gets it first.
    if (server) await within(1000, server.close());
    log.note('another version follows');
    process.exit(0);
  };

  // Before anything of the last one is read, that one must have written its last.
  await endLeftover(profile, system);
  const above = system.lineage(process.ppid);
  const browserRun = above.then(runOf);
  const known = above
    .then((all) => findProfile(dataFolders(all), profile, hello.extension))
    .then((place) => remember(profile, place));
  const [program] = await Promise.all([
    startProgram({
      browser,
      browserRun,
      profile,
      labels: known.then(({ labels }) => labels),
      version: VERSION,
      key,
      log,
      parts,
      end: () => void end(),
    }),
    known,
  ]);
  server = await serve(
    key,
    VERSION,
    async (ask) => {
      if (ask.ask !== 'front') return program.handle(ask);
      // Chrome can focus a profile without sending the extension a window event.
      if ((await channel.ask('hello', {})).front) lastHere = Date.now();
      return { ok: true, parts: [], front: lastHere };
    },
    (what) => log.note(`error: ${what}`),
  );
  const { port } = server;
  const itsBrowser = await browserRun;
  await announce({
    pid: process.pid,
    began: beganNow(),
    port,
    key,
    browser: 'chrome',
    profile,
    version: VERSION,
    ...(itsBrowser && { browserRun: itsBrowser }),
  });
  log.note(`ready on port ${port}`);

  await channel.closed;
  if (program.isReplaced()) return end();
  log.note('the browser closed the channel');
  await Promise.all([withdraw(profile, key), program.ended()]);
}

try {
  await main();
} catch (error) {
  // The browser starts another one only when this one has ended.
  log.error('it did not get to work', error);
}
process.exit(0);
