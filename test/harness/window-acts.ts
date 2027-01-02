// What people, apps and the program do on a screen, real or imitated, and what can be seen and heard there. The acts of the
// program are its own functions of src/os/x11.ts.
import { NONE, type Win } from '../../src/core/names.ts';
import type { Screen } from '../../src/os/front-helper.ts';
import type { ScreenEvent } from '../../src/os/x11.ts';
import type { WindowManager } from './window-manager.ts';
import {
  DESK,
  HINTS,
  LIST,
  SAYS_KEYS,
  screenOf,
  SHOWN_DESK,
  STACK,
  STATE,
  URGENT,
  USER_TIME,
  WM_STATE,
} from './x11-imitation.ts';

export interface OfApps {
  /** `isQuiet`: it does not want the keyboard now. `isUnder`: it is under all others from the start. */
  opens(win: Win, app: number, isQuiet: boolean, takesKeys: boolean, isUnder: boolean): void;
  closes(win: Win): void;
  /** NONE is what is behind all windows. */
  clicks(win: Win): void;
  /** Alt+Tab, so many times. */
  switches(times: number): void;
  /** Its own app wants it in front. */
  asks(win: Win): void;
}
export interface OfProgram {
  /** As with a taskbar. */
  wants(win: Win): void;
  /** Without asking the window manager. NONE: nobody has it then. */
  gives(win: Win): void;
  /** Under all others of its layer. */
  lowers(win: Win): void;
  /** Right over that one, or right under it, if the window manager does that. */
  putsOver(win: Win, other: Win): void;
  putsUnder(win: Win, other: Win): void;
  sets(win: Win, layer: 'over' | 'under', isOn: boolean): void;
  accepts(win: Win, takesKeys: boolean): void;
  /** Its app wants somebody to look there, or not any more. */
  urges(win: Win, isOn: boolean): void;
  /** It is hidden, and does not say so any more. */
  veils(win: Win): void;
  minimises(win: Win): void;
  marks(win: Win, calls: boolean): void;
  sends(win: Win, desk: number): void;
  goes(desk: number): void;
}
export type Acts = OfApps & OfProgram;
export type Act = { [Name in keyof Acts]: readonly [Name, ...Parameters<Acts[Name]>] }[keyof Acts];

/** The windows by the names that a test gives them, which are the smallest numbers that are free. */
export type All = ReadonlyMap<Win, Win>;

export const ofProgram = (x: Screen, idOf: (win: Win) => Win): OfProgram => ({
  wants: (win) => x.activate(idOf(win)),
  gives: (win) => x.focus(idOf(win)),
  lowers: (win) => x.lower(idOf(win)),
  putsOver: (win, other) => x.putOver(idOf(win), idOf(other)),
  putsUnder: (win, other) => x.putUnder(idOf(win), idOf(other)),
  sets: (win, layer, isOn) => x.setState(idOf(win), `${STATE}_${layer === 'over' ? 'ABOVE' : 'BELOW'}`, isOn),
  accepts(win, takesKeys) {
    const [flags = 0, , ...rest] = x.numbers(idOf(win), HINTS);
    x.write(idOf(win), HINTS, [flags | SAYS_KEYS, takesKeys ? 1 : 0, ...rest]);
  },
  urges(win, isOn) {
    const [flags = 0, ...rest] = x.numbers(idOf(win), HINTS);
    x.write(idOf(win), HINTS, [isOn ? flags | URGENT : flags & ~URGENT, ...rest]);
  },
  veils(win) {
    const states = x.names(idOf(win), STATE);
    x.write(
      idOf(win),
      STATE,
      states.filter((state) => state !== `${STATE}_HIDDEN`),
    );
  },
  minimises: (win) => x.minimise(idOf(win)),
  marks: (win, calls) => x.setState(idOf(win), `${STATE}_DEMANDS_ATTENTION`, calls),
  sends: (win, desk) => x.moveTo(idOf(win), desk),
  goes: (desk) => x.showDesk(desk),
});
/** Here the names of the test are those of the server. */
export function onImitation({ server, name }: WindowManager): Acts {
  return {
    ...ofProgram(screenOf(server, name), (win) => win),
    opens(win, app, isQuiet, takesKeys, isUnder) {
      server.makes(win);
      server.write(win, '_NET_WM_PID', [100_000 + app]);
      server.write(win, HINTS, [SAYS_KEYS, takesKeys ? 1 : 0, 0, 0, 0, 0, 0, 0, 0]);
      if (isUnder) server.write(win, STATE, [`${STATE}_BELOW`]);
      if (isQuiet) server.write(win, USER_TIME, [0]);
      server.listens(win);
      server.maps(win, app);
    },
    closes: (win) => server.drops(win),
    clicks: (win) => server.presses(win),
    switches: (times) => server.switches(times),
    asks: (win) => server.asks(win, 'app'),
  };
}

export interface View {
  readonly desk: number;
  readonly front: Win;
  /** The lowest first. */
  readonly stack: readonly Win[];
  readonly looks: readonly {
    readonly desk: number;
    readonly isIconic: boolean;
    readonly states: string;
    /** Its app says so. */
    readonly isUrgent: boolean;
  }[];
}
export function viewOf(x: Screen, all: All): View {
  const nameOf = (id: Win | undefined): Win => [...all].find(([, one]) => one === id)?.[0] ?? NONE;
  // Xfwm4 leaves out the first window of a screen in one of them.
  const listed = [STACK, LIST].flatMap((name) => x.numbers(x.root, name));
  const stack = [...new Set(listed.map((id) => nameOf(id as Win)))].filter((win) => win !== NONE);
  return {
    desk: x.numbers(x.root, SHOWN_DESK)[0] ?? 0,
    front: nameOf(x.focused()),
    stack,
    looks: stack.map((win) => {
      const id = all.get(win)!;
      const states = x.names(id, STATE).map((state) => state.slice(STATE.length + 1));
      const [desk = 0] = x.numbers(id, DESK);
      const [hints = 0] = x.numbers(id, HINTS);
      return {
        desk,
        isIconic: x.numbers(id, WM_STATE)[0] === 3,
        states: states.toSorted().join(' '),
        isUrgent: (hints & URGENT) !== 0,
      };
    }),
  };
}

/** What the helper could hear, in its order: where the keyboard went, and what was written on a window or on the screen. */
export function storyOf(events: readonly ScreenEvent[], root: Win, all: All): readonly string[] {
  const words: Readonly<Record<string, string>> = { [DESK]: 'desk', [WM_STATE]: 'kind', [STATE]: 'state' };
  const ofScreen: Readonly<Record<string, string>> = { [SHOWN_DESK]: 'desktop', [STACK]: 'order' };
  return events.flatMap((event): readonly string[] => {
    if (event.is === 'grab') return [event.isOver ? 'keys are back' : 'keys are gone'];
    if (!['changed', 'focus', 'left', 'unmapped'].includes(event.is) || !('win' in event)) return [];
    const ofRoot = event.win === root && event.is === 'changed' && ofScreen[event.name];
    if (ofRoot) return [ofRoot];
    const word = event.is === 'changed' ? words[event.name] : event.is;
    const name = [...all].find(([, one]) => one === event.win)?.[0];
    return word && name ? [`${name} ${word}`] : [];
  });
}
/** Can this be how it went? Window managers also write what is there already. The imitation tells only what is new. */
export function isToldBy(real: readonly string[], imitated: readonly string[]): boolean {
  let at = 0;
  for (const word of imitated) {
    at = real.indexOf(word, at) + 1;
    if (at === 0) return false;
  }
  const ofKeys = (words: readonly string[]): string => words.filter((word) => /(focus|left)$/.test(word)).join();
  return ofKeys(real) === ofKeys(imitated);
}
