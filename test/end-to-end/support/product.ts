// How a browser gets tabctl, and how an agent reaches it. Nothing else here knows how it is built.
import type { Command } from './agent.ts';

export interface Place {
  /** The person's home folder, made for this set. */
  readonly home: string;
  /** The command that stands for 1Password's. */
  readonly op: readonly string[];
  /** Where the product under test is, if not where it always is. For copies that were broken on purpose. */
  readonly from?: string;
  /** What test/harness/gate.ts is told. It stands between the browser and the program. */
  readonly gate?: string;
  /** A file that says how far the program's clock is ahead, such as `+3h`. */
  readonly clock?: string;
}

export interface Product {
  /** Folder of the extension the browser loads. */
  readonly extension: string;
  /** Of the person's programs. */
  readonly env: Record<string, string>;
  /** The `tabctl` command. */
  readonly command: readonly string[];
  /** Its published code, which any site can read too. */
  readonly code: string;
  /** Everything tabctl writes is in here. */
  readonly folder: string;
  /** Lets a browser with this folder start the program. Gives what must be in that browser's environment. */
  connectTo(browserFolder: string): Record<string, string>;
  /** The program runs and can take a script. */
  ready(): Promise<void>;
  connector(): Command;
  /** The program's own log, and what of it is an error. */
  errors(): string[];
  /** The program ends at once, as when the system ends it. */
  killProgram(): void;
  /** An error in the program that no script has to do with (fault.ts). */
  fail(): Promise<void>;
  /** Another machine. `command` runs its `tabctl` command there, with what is added to it. */
  addMachine(name: string, command: readonly string[]): void;
  /** What an agent runs to update all machines. The new version differs in its number, and in the extension if asked. */
  update(o?: { extension?: boolean }): Promise<{ ok: boolean; text: string }>;
  version(): string;
  /** What a script returns to say in which version it runs. */
  readonly versionInScript: string;
}
