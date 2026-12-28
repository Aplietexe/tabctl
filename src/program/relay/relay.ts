// What Playwright takes for a browser with a debugging port: it speaks the debugging protocol, and the extension carries
// it out tab by tab. https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ConnectOverCDPTransport } from 'playwright-core';
import { loaded } from '../../page/loaded.ts';
import { opensApp } from '../../page/own-world/apps.ts';
import type { BrowserEvent, Does, Hello, Json, JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { Owner, TabEvent } from '../browser.ts';
import { type Channel, TabGone } from '../channel.ts';
import type { Front } from '../front.ts';
import { objectIn, textIn } from '../messages.ts';
import { Boxes } from './boxes.ts';
import { credentialsIn } from './credentials.ts';
import { EarlyRequests } from './early-requests.ts';
import { EarlyDownloads } from './early.ts';
import { Drawn } from './drawn.ts';
import { folderIn, handOver } from './folder.ts';
import { Input } from './input.ts';
import { Line } from './line.ts';
import { Numbers } from './numbers.ts';
import { languagesAsSent } from './past.ts';
import { Questions } from './questions.ts';
import { within } from '../within.ts';
import { Trust } from './trust.ts';
import { Visits } from './visits.ts';
import { isBehindWarning, Warnings } from './warnings.ts';
import type { Child } from './worlds.ts';

interface Command {
  readonly id: number;
  readonly method: string;
  readonly params?: JsonObject;
  readonly sessionId?: string;
}

/** Of all tabs, though Playwright means one of many: there is only the person's. */
const CONTEXT = 'the-only-one';

/** What browsers allow a page only after a click. */
const NEEDS_CLICK =
  /\.(click|play|showPicker|share|vibrate|request(Fullscreen|PictureInPicture|PointerLock))\s*\(|(window\.|[^.\w])open\s*\(|\.clipboard\b|\.execCommand\b/;

const nothing: JsonObject = {};
const quiet = new AsyncLocalStorage<true>();
export const quietly = <T>(run: () => T): T => quiet.run(true, run);

export class Relay implements ConnectOverCDPTransport {
  onmessage?: (message: object) => void;
  onclose?: (reason?: string) => void;
  readonly #channel: Channel;
  readonly #hello: Hello;
  readonly #report: (event: TabEvent) => void;
  /** What has to be done in the page of an agent's tab as long as it is there. */
  beforeClosing: (tab: TabId) => Promise<unknown> | undefined = () => undefined;
  readonly #input: Input;
  readonly #drawn: Drawn;
  readonly #front: Front;
  readonly #lines = new Map<TabId, Line>();
  readonly #known = new WeakSet<Line>();
  readonly #opening = new Map<TabId, Promise<Line>>();
  readonly #closing = new Map<TabId, Promise<void>>();
  readonly #also = new Map<string, Line>();
  readonly questions: Questions;
  readonly trust: Trust;
  readonly numbers = new Numbers();
  readonly #visits: Visits;
  readonly #warnings: Warnings;
  readonly #boxes: Boxes;
  readonly #early = new EarlyDownloads();
  readonly #requests = new EarlyRequests();
  readonly mark = `_${randomUUID().replaceAll('-', '')}`;
  #languages: Promise<string> | undefined;
  #sessions = 0;

  constructor(channel: Channel, hello: Hello, report: (event: TabEvent) => void, front: Front) {
    this.#channel = channel;
    this.#hello = hello;
    this.#report = report;
    this.#front = front;
    this.questions = new Questions(report);
    this.trust = new Trust(
      (tab) => this.#lines.get(tab),
      (tab) => report({ on: 'wentPast', tab }),
    );
    this.#visits = new Visits(channel);
    void this.#visits.start().catch(() => {});
    this.#warnings = new Warnings(channel, report);
    this.#boxes = new Boxes(channel, (tab) => this.questions.get(tab) !== undefined);
    const isConnected = (tab: TabId): boolean => this.#lines.get(tab)?.connected === true || this.#opening.has(tab);
    this.#drawn = new Drawn(channel);
    const lines = (): Iterable<Line> => this.#lines.values();
    this.#input = new Input({ vivaldi: hello.vivaldi, channel, isConnected, lines, drawn: this.#drawn, report });
    channel.onEvent((event) => this.#hear(event));
    // Everything that still waits inside Playwright ends with it.
    void channel.closed.then(() => this.onclose?.('The browser is gone.'));
  }

  line(tab: TabId | undefined): Line | undefined {
    return tab === undefined ? undefined : this.#lines.get(tab);
  }

  tabWith(target: string | undefined): TabId | undefined {
    for (const line of this.#lines.values()) if (line.target === target) return line.tab;
    return undefined;
  }

  offer(tab: TabId, question: number): void {
    const open = this.questions.get(tab, question);
    const line = this.#lines.get(tab);
    if (open && line) this.#emit(line.session, 'Page.javascriptDialogOpening', open.params);
  }

  choose(tab: TabId, node: number): void {
    const line = this.#lines.get(tab);
    if (line) this.#emit(line.session, 'Page.fileChooserOpened', { frameId: line.target, backendNodeId: node });
  }

  downloadStarted(tab: TabId, { guid, url, name }: { guid: string; url: string; name: string }): void {
    const frameId = this.#lines.get(tab)?.target ?? '';
    this.#emit(null, 'Browser.downloadWillBegin', { frameId, guid, url, suggestedFilename: name });
  }
  downloadEnded(guid: string, complete: boolean): void {
    const state = complete ? 'completed' : 'canceled';
    this.#emit(null, 'Browser.downloadProgress', { guid, totalBytes: 0, receivedBytes: 0, state });
  }

  async draws(tab: TabId): Promise<void> {
    const line = this.#lines.get(tab);
    if (line && this.#hello.vivaldi && line.owner === 'agents') await this.#drawn.mustDraw(line);
  }

  async pastWarning(tab: TabId, address: string): Promise<() => Promise<void>> {
    const line = this.#lines.get(tab);
    if (!line) throw new TabGone(tab);
    this.trust.knowPast(tab);
    return line.pastWarning(address);
  }

  prints(until: Promise<unknown> | undefined): void {
    this.#input.prints(until);
  }
  callOffInput(tab: TabId): void {
    const line = this.#lines.get(tab);
    if (line) this.#input.callOff(line);
  }
  /** What has not come into the tab yet never does. */
  async stopLoading(tab: TabId): Promise<void> {
    this.#visits.callOff(tab);
    const line = this.#lines.get(tab);
    await line?.whenConnected(() => line.cdp('Page.stopLoading'));
  }
  inputSent(tab: TabId): number {
    const line = this.#lines.get(tab);
    return line ? this.#input.sent(line) : 0;
  }

  openTab(tab: TabId, owner: Owner): Promise<Line> {
    const known = this.#lines.get(tab);
    // While nobody used it, another extension may have put a frame there that would cut the connection each time.
    void known?.use.now('reads');
    if (known) return Promise.resolve(known);
    const now = this.#opening.get(tab);
    if (now) return now;
    const wanted = (): boolean => this.#opening.get(tab) === opening;
    const opening: Promise<Line> = this.#open(tab, owner, wanted).finally(() => {
      if (wanted()) this.#opening.delete(tab);
    });
    this.#opening.set(tab, opening);
    return opening;
  }

  async #open(tab: TabId, owner: Owner, wanted: () => boolean): Promise<Line> {
    // What a page opens while a script acts in it is that script's too.
    const opener = this.#lines.get(this.trust.openerOf(tab) ?? tab);
    const does: Does = opener?.use.does ?? 'reads';
    const { target } = await this.#channel
      .ask('attach', { tab, agents: owner === 'agents', does, mark: this.mark })
      .catch((error: unknown) => {
        if (isBehindWarning(error))
          throw Error('The browser shows a full-page warning there, and only a person can answer it.');
        throw error;
      });
    await this.#boxes.looked(tab);
    if (!wanted()) throw Error('The tab was let go of while it was being connected.');
    const line = new Line(tab, owner, does, target, `tab-${tab}-${++this.#sessions}`, {
      channel: this.#channel,
      report: this.#report,
      askAgain: (tab) => this.questions.again(tab),
      asks: (tab) => this.questions.comes(tab),
      notAfter: (line, method, params) => this.#input.notAfter(line, method, params),
      emit: (session, method, params) => this.#emit(session, method, params),
      languages: () => (this.#languages ??= this.#askLanguages()),
      numbers: this.numbers,
      mark: this.mark,
      push: async (line) => {
        if (this.#hello.vivaldi && owner === 'agents') await this.#drawn.push(line);
      },
    });
    this.#lines.set(tab, line);
    this.#emit(null, 'Target.attachedToTarget', {
      sessionId: line.session,
      waitingForDebugger: false,
      targetInfo: {
        targetId: target,
        type: 'page',
        title: '',
        url: '',
        attached: true,
        canAccessOpener: false,
        browserContextId: CONTEXT,
        ...(opener && opener !== line ? { openerId: opener.target } : {}),
      },
    });
    return line;
  }

  async #askLanguages(): Promise<string> {
    const given = await this.#channel.ask('api', { name: 'i18n.getAcceptLanguages', args: [] });
    return languagesAsSent((Array.isArray(given) ? given : []).map(String));
  }

  known(tab: TabId): void {
    const line = this.#lines.get(tab);
    if (line) this.#known.add(line);
    this.questions.known(tab);
    for (const heard of this.#requests.known(tab)) {
      if ('on' in heard) this.#report(heard);
      else line?.hear(heard);
    }
  }

  /** A tab that Playwright never got to see. It starts from the beginning the next time. */
  forget(tab: TabId): void {
    this.#opening.delete(tab);
    this.#drop(tab, Error('The tab was let go of while it was being connected.'));
  }

  /**
   * A page of an agent does not have to agree, and closing never asks the person. One of the person's does: what is typed
   * there is not ours to give up. Closing it twice is once, and one that is gone is closed: the browser can say that before
   * it replies.
   */
  closeTab(tab: TabId): Promise<void> {
    const isGone = (error: unknown): void => {
      if (!(error instanceof TabGone)) throw error;
    };
    const closing =
      this.#closing.get(tab) ??
      this.#close(tab)
        .catch(isGone)
        .finally(() => this.#closing.delete(tab));
    this.#closing.set(tab, closing);
    return closing;
  }
  async #close(tab: TabId): Promise<void> {
    const line = this.#lines.get(tab);
    if (line?.owner === 'person') {
      // The page is asked. If it wants to ask in turn, the answer decides, and that is not the person's to give.
      void line.use.now('acts');
      await line.whenConnected(() => line.cdp('Page.close'));
      return;
    }
    const opening = this.questions.leaving(tab);
    if (line && !(opening && this.#hello.vivaldi)) {
      const isReady = line.whenConnected(async () => this.beforeClosing(tab));
      await within(2_000, isReady);
      await this.#empty(line);
    }
    await this.#channel.ask('close', { tab });
  }

  /**
   * Vivaldi crashes when it closes a tab whose page asks "Leave?" for the second time. A blank page never asks. It has to
   * be there with all that belongs to it: a tab that is still on its way is not closed at all, or the browser crashes. A
   * page that is stuck does not make room for it. Then the tab is closed as it is.
   */
  async #empty(line: Line): Promise<void> {
    if (this.questions.get(line.tab)) await line.cdp('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    let failed = false;
    line.send(null, 'Page.navigate', { url: 'about:blank' }).catch(() => (failed = true));
    for (const end = Date.now() + 2_000; !failed && line.url !== 'about:blank' && Date.now() < end;) await sleep(10);
    if (line.url === 'about:blank')
      await within(1_000, line.cdp('Runtime.evaluate', { expression: `(${String(loaded)})()`, awaitPromise: true }));
  }

  #hear(event: BrowserEvent): void {
    if (event.on === 'cdp') return this.#heard(event);
    if (event.on === 'came' && this.#requests.hear(event.tab, event)) return;
    if (event.on === 'front') return;
    if (event.on === 'detached') {
      this.#lines.get(event.tab)?.cut();
      return this.#report({ on: 'cut', tab: event.tab });
    }
    if (event.on === 'popup') {
      this.trust.opened(event.tab, event.opener);
      this.questions.opened(event.tab);
      this.#early.opened(event.tab);
      const line = this.#lines.get(event.tab);
      if (line && this.#known.has(line)) this.questions.known(event.tab);
      else if (event.attached) {
        this.#requests.opened(event.tab);
        if (!this.#hello.vivaldi) this.#boxes.opened(event.tab);
      }
    } else if (event.on === 'removed') this.#removed(event.tab);
    else if (event.on === 'refused') {
      if (this.#boxes.isNowhere(event.url)) return;
      this.#early.refused(event);
    } else if (event.on === 'download' && event.created) {
      const word = this.#early.wordFor(event.item);
      if (word) this.#report(word);
    }
    this.#report(event);
    if (event.on !== 'refused') return;
    const line = this.#lines.get(event.tab) ?? this.#opening.get(event.tab);
    if (line) void this.#warnings.refused(line, event.url, event.error);
  }

  #heard({ tab, session, method, params }: BrowserEvent & { on: 'cdp' }): void {
    // Connecting to a popup can take a second. Its opener tells us before the window takes the keyboard.
    if (method === 'Page.windowOpen' && this.#lines.get(tab)?.use.acts) {
      this.#front.used()?.giveBack();
      if (params['userGesture'] === true) this.#report({ on: 'opening', tab });
    }
    // These count also while the tab is still being connected.
    if (method === 'Page.javascriptDialogOpening') {
      if (this.questions.asked(tab, params) === 'yes')
        void this.#channel
          .ask('cdp', { tab, method: 'Page.handleJavaScriptDialog', params: { accept: true } })
          .catch(() => {});
      return;
    }
    if (method === 'Page.downloadWillBegin') {
      const [guid, url, name] = [textIn(params, 'guid'), textIn(params, 'url'), textIn(params, 'suggestedFilename')];
      this.#early.over(tab);
      return this.#report({ on: 'pageDownload', tab, guid, url, name });
    }
    if (this.#boxes.hear(tab, method, params)) return;
    if (method === 'Page.javascriptDialogClosed') this.questions.closed(tab, params);
    if (method === 'Log.entryAdded') this.questions.noted(tab, params);
    this.trust.hear(tab, session, method, params);
    const heard = { method, params, child: session ?? null };
    if (!this.#requests.hear(tab, heard)) this.#lines.get(tab)?.hear(heard);
    const frame = method === 'Page.frameNavigated' ? objectIn(params, 'frame') : undefined;
    if (!frame || session !== undefined || frame['parentId'] !== undefined) return;
    const failed = textIn(frame, 'unreachableUrl');
    this.#visits.came(tab, failed || textIn(frame, 'url'));
    if (!failed) this.#warnings.came(tab);
  }

  #removed(tab: TabId): void {
    this.questions.gone(tab);
    this.#visits.gone(tab);
    this.#early.over(tab);
    this.#requests.over(tab);
    this.trust.gone(tab);
    this.#drop(tab, new TabGone(tab));
  }

  #drop(tab: TabId, why: Error): void {
    const line = this.#lines.get(tab);
    if (!line) return;
    this.#lines.delete(tab);
    line.end(why);
    for (const session of line.also) this.#also.delete(session);
    this.#emit(null, 'Target.detachedFromTarget', { sessionId: line.session, targetId: line.target });
  }

  send = (command: object): void => {
    const { id, method, params = nothing, sessionId } = command as Command;
    const session = sessionId === undefined ? {} : { sessionId };
    // Not async up to the channel: commands have to leave in the order in which Playwright gave them.
    let work: Promise<Json | void>;
    try {
      work =
        sessionId === undefined || sessionId === CONTEXT
          ? this.#asBrowser(method, params)
          : this.#asTab(sessionId, method, params);
    } catch (error) {
      work = Promise.reject(error instanceof Error ? error : Error(String(error)));
    }
    work.then(
      (result) => this.onmessage?.({ id, ...session, result: result ?? nothing }),
      (error: Error) => this.onmessage?.({ id, ...session, error: { message: said(error) } }),
    );
  };

  /** The browser ends when the person closes it, not when Playwright has had enough. */
  close(): void {}

  #emit(session: string | null, method: string, params: JsonObject): void {
    this.onmessage?.({ method, params, ...(session === null ? {} : { sessionId: session }) });
  }

  #asTab(session: string, method: string, params: JsonObject): Promise<JsonObject> {
    const own = this.#also.get(session);
    const [line, child] = own ? [own, null] : this.#lineOf(session);
    this.#front.used();
    if (method === 'Page.bringToFront') return Promise.resolve(nothing);
    for (const text of credentialsIn(method, params)) this.#report({ on: 'password', tab: line.tab, text });
    const to = method === 'Page.navigate' ? textIn(params, 'url') : '';
    // Browsers refuse it to extensions, and only say "aborted".
    if (/^data:/i.test(to))
      return Promise.resolve({
        errorText: 'The browser opens no data: address here. Use page.setContent(html) instead',
      });
    // The browser would ask the person, and its window keeps clicks from the page.
    if (opensApp(to))
      return Promise.resolve({ errorText: 'This address opens an app and not a page. That was not done' });
    // With a page that it comes from, it is no address that somebody typed.
    if (method === 'Page.navigate' && !params['referrer'] && (params['frameId'] ?? line.target) === line.target)
      return this.#warnings.visit(line.tab, () => this.#visits.go(line.tab, () => line.send(child, method, params)));
    if (method === 'Page.reload') return this.#visits.again(line.tab, line.url, () => line.send(child, method, params));
    if (method.startsWith('Input.dispatch') || method === 'Input.insertText')
      return line.whenConnected(() => this.#input.send(line, child, method, params));
    if (method === 'Page.captureScreenshot' && this.#hello.vivaldi)
      return this.#drawn.picture(line, () => line.send(child, method, params));
    const folder = folderIn(method, params);
    if (folder !== undefined)
      return handOver((does, given) => line.send(child, does, given), folder, textIn(params, 'objectId'));
    // Playwright learns of script worlds from relay/worlds.ts. A script that asks for itself gets the real thing.
    if (method === 'Runtime.enable') return own ? line.hearConsole(true).then(() => nothing) : Promise.resolve(nothing);
    return line.send(child, method, this.#withoutClick(line, child, params));
  }

  enter(tab: TabId, may: () => Promise<boolean>): Promise<void> {
    const line = this.#lines.get(tab);
    if (!line) throw Error('Session closed: this tab is gone.');
    return line.whenConnected(() => this.#input.enter(line, may));
  }

  #lineOf(session: string): [Line, Child] {
    for (const line of this.#lines.values()) {
      if (line.session === session) return [line, null];
      if (line.isFrame(session)) return [line, session];
    }
    throw Error('Session closed: this tab or frame is gone.');
  }

  /**
   * Playwright runs everything as if the person had just clicked. Reading a page is not a click, and the page can see the
   * difference. It stays one where a script does by itself, in the page's own world, what needs a click. The field is left
   * out where nothing of the page can run: so the extension knows whether a script acts (extension/stops.ts).
   */
  #withoutClick(line: Line, child: Child, params: JsonObject): JsonObject {
    const { userGesture, ...rest } = params;
    if (userGesture !== true) return params;
    if (!line.isMainWorld(child, params)) return rest;
    // Playwright puts the script's own code into the text of the function.
    const code = JSON.stringify([params['functionDeclaration'] ?? '', params['arguments'] ?? '']);
    return !quiet.getStore() && NEEDS_CLICK.test(code) ? params : { ...rest, userGesture: false };
  }

  #asBrowser(method: string, params: JsonObject): Promise<Json | void> {
    const does = this.#browser[method];
    return does
      ? does(params)
      : Promise.reject(Error(`${method} is not possible: there is only the person's browser.`));
  }

  readonly #browser: { readonly [method: string]: (params: JsonObject) => Promise<Json | void> } = {
    'Browser.getVersion': async () => {
      const { userAgent } = this.#hello;
      const product = `Chrome/${/Chrome\/([\d.]+)/.exec(userAgent)?.[1] ?? '0'}`;
      return { protocolVersion: '1.3', product, userAgent, revision: '', jsVersion: '' };
    },
    'Browser.setDownloadBehavior': async () => {},
    'Browser.cancelDownload': async (params) => this.#report({ on: 'cancelDownload', guid: textIn(params, 'guid') }),
    'Target.setAutoAttach': async () => {},
    'Target.getTargetInfo': async () => {},
    'Target.attachToBrowserTarget': async () => ({ sessionId: CONTEXT }),
    'Target.createTarget': async () => {
      const tab = await this.#front.create();
      this.#report({ on: 'made', tab });
      return { targetId: (await this.openTab(tab, 'agents')).target };
    },
    'Target.closeTarget': async (params) => {
      const line = this.#withTarget(params);
      this.#report({ on: 'closing', tab: line.tab });
      await this.closeTab(line.tab);
      return { success: true };
    },
    'Target.attachToTarget': async (params) => {
      const line = this.#withTarget(params);
      const sessionId = `script-${++this.#sessions}`;
      line.also.add(sessionId);
      await line.use.now('acts');
      this.#also.set(sessionId, line);
      return { sessionId };
    },
    'Target.detachFromTarget': async (params) => {
      const session = textIn(params, 'sessionId');
      this.#also.get(session)?.also.delete(session);
      this.#also.delete(session);
    },
    'Storage.getCookies': (params) => this.#inAnyTab('Storage.getCookies', params),
    'Storage.setCookies': (params) => this.#inAnyTab('Storage.setCookies', params),
    'Storage.clearCookies': (params) => this.#inAnyTab('Storage.clearCookies', params),
  };

  #withTarget(params: JsonObject): Line {
    for (const line of this.#lines.values()) if (line.target === params['targetId']) return line;
    throw Error('No target with given id found');
  }

  /** The cookies of the whole browser, which it only hands out through a tab. */
  async #inAnyTab(method: string, from: JsonObject): Promise<JsonObject> {
    const { browserContextId: _, ...params } = from;
    const lines = [...this.#lines.values()];
    const line = lines.find(({ connected }) => connected) ?? lines[0];
    if (line) return line.send(null, method, params);
    const tab = await this.#front.create();
    try {
      await this.#channel.ask('attach', { tab, agents: true });
      return await this.#channel.ask('cdp', { tab, method, params });
    } finally {
      await this.#channel.ask('close', { tab }).catch(() => {});
    }
  }
}

/** The debugger's errors come as JSON inside a text. */
function said({ message }: Error): string {
  const inside = /^\{.*"message":\s*("(?:[^"\\]|\\.)*").*\}$/s.exec(message)?.[1];
  return inside ? (JSON.parse(inside) as string) : message;
}
