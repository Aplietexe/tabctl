// What the parts of the program are to each other. Each stands on browser.ts, is built and tested without the others, and
// is put together in main.ts. A part says what happened as typed facts; it never writes a sentence.
import type { Download, Page } from 'playwright-core';
import type { Name } from '../shared/answer.ts';
import type { Fact } from '../shared/facts.ts';
import type { JobId, TabId } from '../shared/names.ts';
import type { Browser, Owner } from './browser.ts';

export interface Script {
  readonly job: JobId;
  /** Ends when the script is stopped. What waits for the script gives up then. */
  readonly stopped: AbortSignal;
  /** Goes into its answer. After the script's end only until the answer is out. */
  tell(fact: Fact): void;
}

export interface Around {
  readonly browser: Browser;
  /** Who uses the tab now, or used it last if its answer is not out yet. */
  userOf(tab: TabId): Script | undefined;
  nameOf(tab: TabId): Name;
  /** Marked by a script. Nothing its page shows may reach the disk. */
  isSecret(tab: TabId): boolean;
  /** Taken out of everything that is said from now on. To be called before the text goes anywhere else. */
  secret(text: string, tab: TabId): void;
  /**
   * A file for the agent, whole at this path. The path alone is not enough: the agent can be on another machine, and then
   * the file goes there with the answer.
   */
  gives(script: Script, path: string): void;
}

export interface Windows {
  /** A script is about to use this connected tab. Resolves when nothing its page does can open a window. */
  begin(tab: TabId, owner: Owner): Promise<void>;
  /** No script uses it any more. One of the person's is then as it was before. */
  end(tab: TabId): Promise<void>;
  /** The script is over. Resolves when all that its tabs printed until then is told: a PDF takes about a second. */
  over(script: Script): Promise<void>;
}

/** Resolves when the whole file is at this path. */
export type Write = (path: string) => Promise<unknown>;

/** `src/program/files`. Paths are those of the machine the browser runs on. */
export interface Files {
  /** `give(file)`. Resolves once the file is there, whole. */
  give(script: Script, file: Download | string): Promise<string>;
  /**
   * The page of a tab saved a file, and the browser does not call that a download: with one of the newer file windows.
   * From here on it is one like any other. `write` puts it at a path and fails when it is not whole. Never fails.
   */
  saved(tab: TabId, file: { readonly url: string; readonly name: string }, write: Write): Promise<void>;
  /** The script is over: what it had half finished goes. Resolves when its folder will not change any more. */
  over(script: Script): Promise<void>;
}

/**
 * `src/program/login`. What it did is told as a fact, also when nothing was filled in. Fails when it is certain that
 * nobody is signed in now, so that the script does not go on as if someone were.
 */
export interface Login {
  login(script: Script, page: Page, name?: string): Promise<void>;
}
