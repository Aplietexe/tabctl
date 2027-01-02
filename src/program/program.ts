import type { Download } from 'playwright-core';
import { start as startJobs } from '../core/jobs-saved.ts';
import { read as readTabs, sameBrowser } from '../core/tabs-saved.ts';
import { tabsOf } from '../core/tabs.ts';
import type { BrowserRun } from '../core/tabs.ts';
import { Name } from '../shared/answer.ts';
import type { Fact } from '../shared/facts.ts';
import { withoutLogin } from '../shared/login-in-address.ts';
import type { JobId, ProfileId, TabId } from '../shared/names.ts';
import { Secrets } from '../shared/secrets.ts';
import { system } from '../os/system.ts';
import type { Answer, Ask } from '../shared/wire.ts';
import type { Browser } from './browser.ts';
import { ChannelEnded } from './channel.ts';
import { parsers } from './kept.ts';
import type { Log } from './log.ts';
import { read, shown } from './look.ts';
import { Requests, settled } from './pages.ts';
import { learnIn } from './passwords.ts';
import { fileOf } from './pdf.ts';
import { Doings } from './report/doings.ts';
import { Hindered } from './report/hindered.ts';
import { tellNewTabs } from './report/new-tabs.ts';
import { Report } from './report/report.ts';
import { namesFor, ScriptTabs } from './script-tabs.ts';
import { pageKey, SecretPages } from './secret-pages.ts';
import type { Around as ForParts, Files, Login, Windows } from './seams.ts';
import { CalledOff } from './scripts/called-off.ts';
import { Guard } from './scripts/guard.ts';
import { protectProcess } from './scripts/process.ts';
import { Runner } from './scripts/runner.ts';
import type { Script } from './scripts/script.ts';
import { Shelf } from './scripts/shelf.ts';
import { toolsFor } from './scripts/tools.ts';
import { whose } from './scripts/whose.ts';
import { BLOCKED } from './shell/answers.ts';
import { Disk } from './shell/disk.ts';
import { JobShell } from './shell/jobs.ts';
import { Queue } from './shell/queue.ts';
import { Handover } from './update/handover.ts';
import { follow } from './update/follow.ts';
import { Leave } from './update/leave.ts';
import { NoteOnDisk } from './update/note.ts';

export interface Parts {
  readonly windows: Windows;
  readonly files: Files;
  readonly login: Login;
}

export interface Around {
  readonly browser: Browser;
  readonly browserRun: Promise<BrowserRun | undefined>;
  readonly profile: ProfileId;
  readonly labels: Promise<readonly string[]>;
  readonly version: string;
  readonly key: string;
  readonly log: Log;
  readonly parts: (around: ForParts) => Parts;
  end(): void;
}

export interface Program {
  handle(ask: Exclude<Ask, { ask: 'front' }>): Promise<Answer>;
  ended(): Promise<void>;
  isReplaced(): boolean;
}

const ACTION = 10_000;
const NAVIGATION = 30_000;

export async function startProgram(around: Around): Promise<Program> {
  const { browser, profile, version, key, log } = around;
  // The browser can end at any moment, and with it whatever was asked of it.
  const failed = (error: unknown): void => {
    if (!(error instanceof ChannelEnded)) log.error('in the program', error);
  };
  const { windows, files, login } = around.parts({
    browser,
    userOf: (tab) => tabs.userOf(tab),
    nameOf: (tab) => Name.tab(tabs.userOf(tab)?.order.at ?? 'here', tab),
    isSecret: (tab) => tabs.isSecret(tab),
    secret: (text, tab) => secrets.typed(text, tab),
    gives: ({ job }, path) => gives(job, path),
  });
  const queue = new Queue(failed);
  const disk = new Disk(profile, (what) => log.note(`error: ${what}`));
  const secrets = new Secrets(() => void handover.remember());
  const requests = new Requests();
  const shelf = new Shelf();
  browser.context.setDefaultTimeout(ACTION);
  browser.context.setDefaultNavigationTimeout(NAVIGATION);
  browser.context.on('page', (page) => requests.watch(page));
  browser.onEvent((event) => {
    const page = event.on === 'came' ? browser.pageOf(event.tab) : undefined;
    if (page && event.on === 'came') requests.came(page, event.method, event.url, event.at);
  });

  const onDisk = new NoteOnDisk(profile);
  const [left, savedTabs, savedPast, savedSecret, savedJobs, blocked, browserRun] = await Promise.all([
    onDisk.read(),
    disk.tabs().then(readTabs),
    disk.pastWarnings(),
    disk.secretPages(),
    disk.jobs(),
    disk.wasBlocked(),
    around.browserRun,
  ]);
  const same = sameBrowser(savedTabs, browserRun);
  // Before anybody asks which tabs are in the agents' window.
  await browser.call('begin', { same: same === true, isFrontKept: system.isFrontKept === true });
  const open = await browser.call('tabs', {});
  // Also those of the person. Another browser's numbers say nothing.
  const there = new Set(same === false ? [] : open.map(({ id }) => id));

  const seen = open.map(({ id, url, agents }) => ({
    tab: id,
    address: withoutLogin(url),
    agents,
    pageKey: pageKey(url),
  }));
  const tabs = new ScriptTabs(
    {
      browser,
      queue,
      disk,
      windows,
      secrets,
      requests,
      shelf,
      handover: { since: (tab) => handover.since(tab) },
      failed,
      scriptOf: (job) => runner.get(job),
      got: (script, tab) => hindered.got(script, tab),
    },
    savedTabs,
    seen,
    browserRun,
  );
  const handover = new Handover(
    {
      profile,
      secrets,
      shelf,
      listens: (tab) => tabs.listeners.has(tab, /./),
      isOpen: (tab) => there.has(tab) && !tabs.shell.state.again.has(tab),
      isSame: same,
      guard: (tab) => tabs.shell.send({ on: 'marked secret', tab }),
      numbers: browser.numbers,
      failed,
    },
    onDisk,
    left,
  );
  const past = new Set<TabId>();
  const secretPages = new SecretPages(
    { isSecret: tabs.isSecret, save: (known) => disk.saveSecretPages(known) },
    savedSecret,
  );
  for (const { id, url } of open) secretPages.went(id, url);
  browser.onEvent((event) => {
    if (event.on === 'address') secretPages.went(event.tab, event.url);
    if (event.on === 'pageDownload') secretPages.noted(event.tab, event.url);
    if (event.on === 'removed') secretPages.closed(event.tab);
    if (event.on === 'password') secrets.typed(event.text, event.tab);
    if (event.on === 'said' && event.what === 'password' && typeof event.more === 'string')
      secrets.typed(event.more, event.tab, 'page');
    if (event.on === 'sent password') {
      const { tabs: its } = whose() ?? {};
      if (its?.size) for (const tab of its) secrets.typed(event.text, tab);
      else secrets.mark(event.text);
    }
    if (event.on === 'removed') {
      there.delete(event.tab);
      handover.closed(event.tab);
    }
    if (event.on !== 'wentPast') return;
    past.add(event.tab);
    disk.savePastWarnings([...past]).catch(failed);
  });
  // Another browser counts its tabs anew.
  if (same === false) disk.savePastWarnings([]).catch(failed);
  else for (const { id } of open) if (savedPast.includes(id)) browser.knowPast(id);
  const hindered = new Hindered({
    browser,
    names: namesFor,
    userOf: (tab) => tabs.userOf(tab),
    needsLogin: (tab, url) => {
      const page = browser.pageOf(tab);
      return page !== undefined && requests.needsLogin(page, url);
    },
  });
  tellNewTabs({
    browser,
    names: namesFor,
    userOf: (tab) => tabs.userOf(tab),
    closedOutsideScript: (tab) => {
      const how = tabs.shell.state.gone.get(tab)?.how;
      return how?.is === 'closed' && how.by === 'person';
    },
    opened: (script, page, opener) => doings.opened(script, page, opener),
  });
  const calledOff = new CalledOff(browser, requests);
  const close = async (script: Script, tab: TabId): Promise<void> => {
    const page = browser.pageOf(tab);
    if (page) await doings.closing(script, page);
    await tabs.shell.close(tab);
  };
  const cleanFor = (script: Script) => (text: string) => secrets.clean(text, script.tabs);

  const doings = new Doings({
    browser,
    requests,
    clean: cleanFor,
    nameOf: (script, page) => {
      const tab = tabs.numberOf(page);
      return tab === undefined ? undefined : namesFor(script).tab(tab);
    },
    isSecret: (script, page) => {
      const tab = tabs.numberOf(page);
      return tab !== undefined && script.secretTabs.has(tab);
    },
  });
  const report = new Report({
    browser,
    secrets,
    names: namesFor,
    tabsOf: (job) => tabsOf(tabs.shell.state, job),
    doings,
    give: (script, file) => give(script, file),
    windowsOver: (script) => windows.over(script),
    filesOver: (script) => files.over(script),
  });
  const note = (script: Script, values: readonly unknown[]): void => {
    for (const one of report.notesOf(script, values)) jobs.send({ on: 'note', job: script.job, note: one });
  };
  const gives = (job: JobId, path: string): void => jobs.send({ on: 'note', job, note: { file: path } });
  const give = async (script: Script, file: Download | string): Promise<string> => {
    const path = await files.give(script, file);
    gives(script.job, path);
    return path;
  };
  const tools = toolsFor({
    browser,
    labels: around.labels,
    secrets,
    shelf,
    give,
    login: {
      login: (given, page, name) => {
        const script = given as Script;
        const its = { job: script.job, stopped: script.done, tell: (fact: Fact) => script.tell(fact) };
        return doings.act(script, page, () => login.login(its, page, name));
      },
    },
    use: tabs.use,
    make: tabs.make,
    close,
    load: async (script, page, url) => {
      script.uses(page);
      const left = doings.leaves(page);
      await calledOff.during(script.done, page, 'loads', () => page.goto(url, { waitUntil: 'commit' }));
      left();
      await browser.until(script.done, () => settled(browser, page, requests, script.done));
    },
    look: async (script, page, wanted) => {
      const clean = cleanFor(script);
      const seen = await calledOff.during(script.done, page, 'reads', () => read(browser, page, clean));
      const tab = browser.tabOf(page);
      const isSecret = tab !== undefined && script.secretTabs.has(tab);
      const { text, lines } = await shown(page, seen, wanted, { clean, isSecret });
      if (tab !== undefined) browser.shown(tab, text);
      if (seen.facts.isPdf && !isSecret) await give(script, await fileOf(browser, page));
      doings.looked(script, page, seen, { text, lines });
      return text;
    },
    usedBy: (script, tab) => tabs.usedBy(script, tab),
    note,
    keep: (tab, idle) => tabs.shell.send({ on: 'kept', tab, idle }),
    isSecret: tabs.isSecret,
    isSecretPage: (address) => secretPages.has(address),
    markSecret: (script, tab) => {
      script.secretTabs.add(tab);
      tabs.shell.send({ on: 'marked secret', tab });
      queue.add(() => secretPages.noted(tab));
    },
  });

  const guard = new Guard(disk.blocked, (job, line, forMs) => {
    log.note(`${job} never paused and was ended`);
    runner.frozen(job, line, forMs);
  });
  const runner = new Runner({
    watch: () => guard.watch(),
    hands: {
      browser,
      listeners: tabs.listeners,
      isOf: tabs.isOf,
      newTab: tabs.make,
      closeTab: close,
      answer: (tab, yes, text) => tabs.shell.answer(tab, yes, text),
      ask: (ends, page, does, run) => calledOff.during(ends, page, does, run),
      act: (script, page, run) => doings.act(script, page, () => calledOff.during(script.done, page, 'acts', run)),
      learn: (frames) => learnIn({ browser, secrets }, frames),
      runs: (script, page, run) => doings.runs(script, page, run),
      hasRead: (script, page, what) => doings.hasRead(script, page, what),
      leaves: (page) => doings.leaves(page),
    },
    tools,
    listeners: tabs.listeners,
    began: ({ job, done, tabs: its }) => {
      tabs.shell.send({ on: 'began', job });
      done.addEventListener('abort', () => its.forEach((tab) => browser.callOffInput(tab)));
    },
    use: (script, tab) => (tab === undefined ? tabs.make(script) : tabs.use(script, tab)),
    ended: (job, how) => jobs.send({ on: 'ended', job, how }),
    report: (script, end) => report.make(script, end),
    over: async (script) => {
      const unused = script.blank && browser.tabOf(script.blank);
      if (unused !== undefined) void tabs.shell.close(unused).catch(failed);
      await script.takeBack();
      tabs.shell.over(script.job);
      await handover.remember();
    },
    answered: (job, answer) => jobs.send({ on: 'answered', job, answer }),
  });

  protectProcess((text) => {
    const script = whose();
    if (script) note(script, [text]);
  });

  const jobs = new JobShell(
    {
      queue,
      disk,
      version,
      tabsOf: (job) => tabsOf(tabs.shell.state, job),
      run: (order) => void runner.run(order).catch(failed),
      stop: (job, by) => runner.stop(job, by),
      forget: () => {},
      promised: (how) => leave.promised(how),
      end: () => leave.end(key),
    },
    startJobs(savedJobs, parsers, Date.now(), blocked ? BLOCKED : undefined),
  );
  const leave = new Leave({
    handover,
    isLeaving: () => jobs.state.hold.is === 'leaving',
    replaced: () => jobs.send({ on: 'replaced' }),
    saved: () => disk.done(),
    reloadExtension: () => browser.call('reload', {}),
    end: () => around.end(),
    failed,
  });

  const handle: Program['handle'] = async (ask) => {
    if (ask.ask === 'inherit') return { ok: handover.takes(ask.secrets), parts: [], version };
    if (ask.ask === 'run' || ask.ask === 'hold') await handover.ready;
    return jobs.handle(ask);
  };
  void follow(handle).catch(failed);

  return {
    handle,
    ended: async () => {
      tabs.shell.send({ on: 'browser ended' });
      await Promise.all([disk.done(), leave.browserEnded().catch(failed)]);
    },
    isReplaced: () => leave.ends,
  };
}
