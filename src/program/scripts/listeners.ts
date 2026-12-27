// What scripts listen to. A listener goes on after the end of its script for as long as its tabs live, so that an agent
// can record something between two calls. The next script in a tab can take it off, and a stopped one takes its own along.
import type { JobId, TabId } from '../../shared/names.ts';
import { asGiven } from './membrane.ts';
import type { Script } from './script.ts';

type Listener = (...given: unknown[]) => unknown;
interface Emitter {
  on(event: string, listener: Listener): unknown;
  off(event: string, listener: Listener): unknown;
}

interface Heard {
  readonly script: Script;
  readonly from: object;
  readonly tab: TabId | undefined;
  readonly event: string;
  readonly run?: unknown;
  stop(): void;
}

export interface Around {
  tabOf(value: object): TabId | undefined;
  isOf(script: Script, tab: TabId): boolean;
  hearConsole(tab: TabId, on: boolean): Promise<void>;
  listened(tab: TabId, on: boolean): void;
}

/** The browser tells of these only when it is asked to, and some sites notice that. */
const CONSOLE = /^(console|pageerror|weberror)$/;

export class Listeners {
  readonly #around: Around;
  readonly #all = new Set<Heard>();
  readonly #console = new Map<TabId, Promise<void>>();
  readonly #listened = new Set<TabId>();

  constructor(around: Around) {
    this.#around = around;
  }

  /** `run` is told only of what the script's own tabs do, though `from` may be the context, which all scripts share. */
  add(script: Script, from: object, event: string, run: Listener, once: boolean): void {
    const tab = this.#around.tabOf(from);
    const emitter = from as Emitter;
    const heard = (...given: unknown[]): unknown => {
      if (tab === undefined && !this.#isAbout(script, given[0])) return undefined;
      if (once) one.stop();
      return run(...given);
    };
    const one = {
      script,
      from,
      tab,
      event,
      run,
      stop: () => {
        emitter.off(event, heard);
        this.#forget(one);
      },
    };
    emitter.on(event, heard);
    this.#note(one);
  }

  wait(script: Script, from: object, event: string): () => void {
    const one: Heard = { script, from, tab: this.#around.tabOf(from), event, stop: () => this.#forget(one) };
    this.#note(one);
    return () => one.stop();
  }

  /** Also one that another script left there. A script that has ended takes off only its own. */
  remove(script: Script, from: object, event: string, run: unknown): void {
    const isIt = (one: Heard): boolean => one.from === from && one.event === event && asGiven(one.run) === asGiven(run);
    [...this.#all].find((one) => isIt(one) && (one.script === script || !script.over))?.stop();
  }
  /** The same. What all scripts share, such as the context, keeps those of others. */
  removeAll(script: Script, from: object, event?: string): void {
    const onlyOwn = script.over || this.#around.tabOf(from) === undefined;
    for (const one of this.#all)
      if (one.from === from && (event === undefined || one.event === event) && (!onlyOwn || one.script === script))
        one.stop();
  }

  scriptOf(job: JobId): Script | undefined {
    return [...this.#all].find(({ script }) => script.job === job)?.script;
  }
  stopped(script: Script): void {
    for (const one of this.#all) if (one.script === script) one.stop();
  }
  joined(tab: TabId): void {
    this.#look(tab);
  }
  closed(tab: TabId): void {
    for (const one of this.#all) if (one.tab === tab || (one.tab === undefined && !one.script.tabs.size)) one.stop();
    this.#console.delete(tab);
    this.#listened.delete(tab);
  }

  has(tab: TabId, event: string | RegExp, by: (script: Script) => boolean = () => true): boolean {
    return [...this.#all].some(
      (one) =>
        by(one.script) &&
        (typeof event === 'string' ? one.event === event : event.test(one.event)) &&
        (one.tab === tab || (one.tab === undefined && this.#around.isOf(one.script, tab))),
    );
  }

  ready(tab: TabId): Promise<void> | undefined {
    return this.#console.get(tab);
  }

  #isAbout(script: Script, value: unknown): boolean {
    const tab = typeof value === 'object' && value !== null ? this.#around.tabOf(value) : undefined;
    return tab !== undefined && this.#around.isOf(script, tab);
  }

  #note(one: Heard): void {
    this.#all.add(one);
    this.#lookAt(one);
  }
  #forget(one: Heard): void {
    if (this.#all.delete(one)) this.#lookAt(one);
  }
  #lookAt({ tab, script }: Heard): void {
    for (const each of tab === undefined ? script.tabs : [tab]) this.#look(each);
  }

  #look(tab: TabId): void {
    const listened = this.has(tab, /./);
    if (listened !== this.#listened.has(tab)) {
      if (listened) this.#listened.add(tab);
      else this.#listened.delete(tab);
      this.#around.listened(tab, listened);
    }
    const console = this.has(tab, CONSOLE);
    if (console === this.#console.has(tab)) return;
    const done = this.#around.hearConsole(tab, console).catch(() => {});
    if (console) this.#console.set(tab, done);
    else this.#console.delete(tab);
  }
}
