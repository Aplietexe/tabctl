// What differs between Linux, Windows and macOS. One file for each.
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
  readonly watchFront?: () => FrontWatch;
}

export interface Process {
  readonly pid: number;
  readonly began: number;
  readonly text: string;
}

export interface FrontWatch {
  /** Before that it sees nothing. Never late by more than 15 s, whatever happens to it. */
  readonly ready: Promise<void>;
  /**
   * The window for the tabs of agents has opened or came up, or one of this size that a page of theirs opened. From then on it
   * lies under all others, unless it is in front.
   */
  putsUnder?(popup?: { readonly width: number; readonly height: number }): void;
  /**
   * Nobody wants the browser that comes to the front within 3 seconds, or that came less than a second ago. If the person
   * goes somewhere else meanwhile, they stay there.
   */
  giveBack(): void;
  stop(): void;
}

export const system: System = { linux, win32: windows, darwin: macos }[process.platform as string] ?? linux;
