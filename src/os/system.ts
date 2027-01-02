// What differs between Linux, Windows and macOS. One file for each.
import type { Kind, Ops, Place } from '../shared/channel.ts';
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
  /** It was stopped, or something happened to it. */
  readonly ended: Promise<void>;
  /**
   * A window of the browser is in front. Is the person there? If not, and they are in another app, that gets the front back.
   * As in `inFront` and `whose` of the channel.
   */
  whose?(kind: Kind, at: Place): Promise<Omit<Ops['whose']['give'], 'id'> | undefined>;
  /** The person clicked on a window of an agent that had just come over theirs. That one is to come back. */
  onBring?(listener: (at: Place | null) => void): void;
  /** A window of the browser is in front, and nobody has asked about it. */
  onUnknown?(listener: () => void): void;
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
