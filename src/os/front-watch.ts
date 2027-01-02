// The helper that keeps the keyboard in the person's app on X11 (front-helper.ts), as the program sees it. The helper
// decides what is in front. Here it is only told what the extension knows, and started again when it ends.
import { READY_MS } from './run.ts';
import type { AboutFront, FrontNews, FrontWatch, SeenPerson, SeenWindow } from './system.ts';

/** A helper that runs. */
interface Helper {
  reads(line: string): void;
  /** It puts all windows back as they were, and ends. */
  ends(): void;
}
/** `hears` gets each line that it says, and `ends` is called when it is gone. */
export type Start = (hears: (line: string) => void, ends: () => void) => Helper;

/** A helper that does not answer holds up no agent for longer. */
const ANSWERS_MS = 1_000;
/** So many that end one after the other. One that has run for so long is no reason to give up. */
const STARTS = 5;
const RUNS_MS = 60_000;

export function watchFront({ reasons, persons }: AboutFront, starts: Start): FrontWatch {
  const ready = Promise.withResolvers<void>();
  setTimeout(ready.resolve, READY_MS).unref();
  let running: Helper | undefined;
  let isStopped = false;
  let isNeeded = false;
  const tell = (news: FrontNews, to = running): void => to?.reads(JSON.stringify(news));
  /** From now on the extension goes by what the helper says of the person, and no more by the browser. */
  const isHeard = persons({ windows: [], here: [], led: [] });
  /** The latest, and who waits until the helper is through with it. */
  let used = { windows: [] as readonly SeenWindow[], id: 0, done: Promise.withResolvers<void>() };
  /** So many tabs are about to be made for which a window has to open. Agents that wait go on after that. */
  let opening = 0;
  let canOpen = Promise.withResolvers<void>();
  /** The helper leads the browser astray where agents work. */
  const uses = (windows: readonly SeenWindow[]): void => {
    const [before, id, done] = [used.done, used.id + 1, Promise.withResolvers<void>()];
    used = { windows, id, done };
    void done.promise.then(before.resolve);
    void ready.promise.then(() => setTimeout(done.resolve, running ? ANSWERS_MS : 0).unref());
    void isHeard.then(() => used.id === id && tell({ on: 'uses', windows, isOpening: opening > 0, id }));
  };
  const start = (tries: number): void => {
    let [isReady, left] = [false, tries];
    setTimeout(() => (left = STARTS), RUNS_MS).unref();
    const hears = (line: string): void => {
      const [what, about = '', window] = line.split(' ');
      if (what === 'persons') return void persons(JSON.parse(about) as SeenPerson);
      if (what === 'done') {
        if (Number(about) === used.id) (opening > 0 ? canOpen : used.done).resolve();
        return;
      }
      if (what === 'needed') return void (isNeeded = about === 'true');
      if (what === 'asks') {
        const round = Number(about);
        return void reasons(window ? Number(window) : null).then((last) => tell({ on: 'passed', round, last }, one));
      }
      isReady = true;
      ready.resolve();
    };
    const ends = (): void => {
      if (running !== one) return;
      running = undefined;
      for (const one of [ready, used.done, canOpen]) one.resolve();
      // It may have left a window that takes no keys. The next one puts that right, and knows what this one said.
      if (isReady && !isStopped && left > 0) start(left - 1);
      else void persons(null);
    };
    const one = starts(hears, ends);
    running = one;
    if (used.id > 0) uses(used.windows);
  };
  start(STARTS);
  return {
    ready: ready.promise,
    async creating() {
      await ready.promise;
      if (!running || used.windows.some(({ isOurs }) => isOurs)) return () => {};
      if (opening++ === 0) {
        canOpen = Promise.withResolvers();
        uses(used.windows);
        setTimeout(canOpen.resolve, ANSWERS_MS).unref();
      }
      await canOpen.promise;
      return () => {
        if (--opening === 0) uses(used.windows);
      };
    },
    giveBack() {},
    uses,
    async settled() {
      await ready.promise;
      return used.done.promise;
    },
    hears: (cause) => tell(cause),
    isNeeded: () => isNeeded && running !== undefined,
    stop() {
      isStopped = true;
      running?.ends();
    },
  };
}
