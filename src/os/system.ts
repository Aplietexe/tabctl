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
  readonly stopped?: boolean;
  /** Before that it sees nothing. Never late by more than 15 s, whatever happens to it. */
  readonly ready: Promise<void>;
  /** On Windows and X11, remember the windows that are already there. Call the returned function when the tab is made. */
  creating?(): Promise<() => void>;
  /** A popup may have taken focus before Chrome reported it. Leave a deliberate switch alone. */
  giveBack(at?: number): void;
  focused?(at: number | 'person', started?: number): void;
  /** Call `release` after the pointer action. `guardedUntil` is a Unix timestamp in ms, or 0 if unconfirmed. */
  pressing?(title: string | null): Promise<{ readonly guardedUntil: number; readonly release: () => void }>;
  stop(): void;
}

export const system: System = { linux, win32: windows, darwin: macos }[process.platform as string] ?? linux;
