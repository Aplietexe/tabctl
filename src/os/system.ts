// What differs between Linux, Windows and macOS. One file for each.
import type { Cause, LastInput as SeenInput, SeenPerson, SeenWindow } from '../shared/channel.ts';
import { linux } from './linux.ts';
import { macos } from './macos.ts';
import { windows } from './windows.ts';

export interface System {
  readonly kind: 'linux' | 'windows' | 'macos';
  dataFolder(): string;
  find(): Promise<string | undefined>;
  hostFile(name: string): string;
  /** On Windows Chrome finds that file only through the registry. */
  readonly registry?: {
    add(name: string): Promise<void>;
    remove(name: string): Promise<void>;
  };
  open(at?: { readonly data?: string; readonly folder?: string }): Promise<void>;
  /** When the process began, in ms, only to be compared with another one. Undefined when there is none with this number. */
  began(pid: number): Promise<number | undefined>;
  lineage(pid: number): Promise<readonly Process[]>;
  readonly watchFront?: (extension: AboutFront) => FrontWatch;
  /** The one that watches also decides, and knows more than the browser does. */
  readonly isFrontKept?: boolean;
}

export interface Process {
  readonly pid: number;
  readonly began: number;
  readonly text: string;
}

/** What the one that watches needs of the extension. */
export interface AboutFront {
  /** As in `Ops`. Both end when the extension is through with that, or can't be reached. */
  readonly reasons: (window: number | null) => Promise<SeenInput | null>;
  readonly persons: (seen: SeenPerson | null) => Promise<void>;
}
export type { Cause, SeenInput, SeenPerson, SeenWindow };
export interface FrontWatch {
  /** Before that it sees nothing. Never late by more than 15 s, whatever happens to it. */
  readonly ready: Promise<void>;
  /**
   * Before a tab of an agent is made, which can open a window for it. Nobody sees that then. Call the returned function when
   * the tab is made.
   */
  creating?(): Promise<() => void>;
  /**
   * Nobody wants the browser that comes to the front within 3 seconds, or that came less than a second ago. If the person
   * goes somewhere else meanwhile, they stay there.
   */
  giveBack(): void;
  /** These are as in `BrowserEvent`. */
  uses?(windows: readonly SeenWindow[]): void;
  hears?(cause: Cause): void;
  /** Ends when the browser wants none of the windows in front any more that agents use now. */
  settled?(): Promise<void>;
  /** Windows of the agents' are there, and have to be kept out of the person's way also when no agent works. */
  isNeeded?(): boolean;
  stop(): void;
}
/** What `front.linux.ts` is told, one line of JSON for each. It answers `uses` with `done` and its `id`. */
export type FrontNews =
  /** `isOpening`: the window for the tabs of agents is about to open. */
  | {
      readonly on: 'uses';
      readonly windows: readonly SeenWindow[];
      readonly isOpening: boolean;
      readonly id: number;
    }
  | Cause
  /** The answer to `asks` with this number: all reasons were told. `last` is about the window that was asked about. */
  | { readonly on: 'passed'; readonly round: number; readonly last: SeenInput | null };

export const system: System = { linux, win32: windows, darwin: macos }[process.platform as string] ?? linux;
