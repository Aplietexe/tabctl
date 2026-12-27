// What connectors and programs say to each other, on one machine and between two.
//
// STABLE: a machine that was off for months still speaks its old version of this. Fields may be added and must be optional.
// None may be removed, renamed or change its meaning. Only `run` needs the same version on both sides; everything else
// works between any two versions.
import type { Place } from './names.ts';

export interface AskRun {
  readonly ask: 'run';
  readonly version: string;
  /** Made by the connector before sending, so a lost answer can be asked for. The same number never runs twice. */
  readonly job: string;
  /** One call of a harness, to stop it when the person interrupts. */
  readonly call: string;
  readonly code: string;
  readonly tab?: string;
  /** On the browser's machine. */
  readonly files: readonly string[];
  /** How the agent names this browser, such as mac/chrome or pc/chrome/Work. */
  readonly at: string;
  readonly waitMs: number;
}
export type Ask =
  | AskRun
  /** `had`: how many notes the asker has already seen. */
  | {
      readonly ask: 'collect';
      readonly job: string;
      readonly had: number;
      readonly waitMs: number;
      readonly at: string;
    }
  | { readonly ask: 'list'; readonly at: string }
  | { readonly ask: 'stop'; readonly job: string; readonly at: string }
  | { readonly ask: 'interrupt'; readonly call: string }
  | { readonly ask: 'version' }
  /** When the person was in a window of this profile last. */
  | { readonly ask: 'front' }
  /**
   * `update`: which one it is. If two run at once, one cannot let go of what the other holds. A program that refuses
   * because scripts still run gives one `line` for each: the name of its job and nothing else. Another reason is `text`.
   */
  | { readonly ask: 'hold'; readonly forMs: number; readonly update?: string }
  | { readonly ask: 'sure'; readonly update?: string }
  | { readonly ask: 'release'; readonly update?: string }
  /**
   * The program promises to end, and does as soon as `to` is the version in use. If that takes longer than the `leftMs` of
   * its answer, it goes on as before. Without `to` it ends at once.
   */
  | { readonly ask: 'switch'; readonly reloadExtension: boolean; readonly update?: string; readonly to?: string }
  /** What the program that ended had in memory, secrets among it. Through memory only. */
  | { readonly ask: 'inherit'; readonly secrets: string };

/** One piece of an answer. Only the connector puts the mark on lines, and it does so for every line of `line`. */
export type Part =
  | { readonly line: string }
  /** From the script or a page. Never marked. */
  | { readonly text: string };

export interface Answer {
  readonly ok: boolean;
  readonly parts: readonly Part[];
  readonly files?: readonly string[];
  readonly images?: readonly { readonly mime: string; readonly base64: string }[];
  /** Its script had a page marked secret. What is too long is cut then, and the whole is saved nowhere. */
  readonly onlyInMemory?: true;
  /** The script goes on. `had`: notes given so far, for the next `collect`. */
  readonly running?: { readonly job: string; readonly had: number };
  /** The script did not run, and is safe to send again after a moment: an update, or a browser that is coming back. */
  readonly again?: 'updating' | 'starting';
  /** With `again`: the program it was sent to ended first. Whoever sent it sends it again, if they are still there. */
  readonly neverRan?: boolean;
  /** This program does not know the job. Another profile may. */
  readonly unknownJob?: boolean;
  readonly version?: string;
  readonly secrets?: string;
  /** To `front`. 0 if they were not since the program began. */
  readonly front?: number;
  /** To `switch`. */
  readonly leftMs?: number;
}

/** Between machines, one JSON object on each line, both ways. */
export type ToMachine =
  | { readonly n: number; readonly place: Place; readonly ask: Ask }
  | { readonly n: number; readonly step: UpdateStep }
  | { readonly n: number; readonly browsers: true }
  | { readonly n: number; readonly file: FileStep }
  /** Machines the other one should know too, each with the command that reaches it. It keeps those that answer it. */
  | { readonly n: number; readonly meet: Readonly<Record<string, readonly string[]>> };
export type FromMachine =
  | { readonly n: number; readonly answer: Answer; readonly browser?: string }
  | { readonly n: number; readonly step: Stepped }
  | { readonly n: number; readonly browsers: readonly string[] }
  /** `why` is empty for a machine that answered. */
  | { readonly n: number; readonly met: readonly { readonly name: string; readonly why: string }[] }
  | {
      readonly n: number;
      readonly file: {
        readonly path?: string;
        readonly base64?: string;
        readonly size?: number;
        readonly sha256?: string;
      };
    }
  | { readonly n: number; readonly failed: string };

export interface Stepped {
  readonly ok: boolean;
  readonly why: string;
  /** The one in use there after the step. */
  readonly version?: string;
  /** Names of the jobs because of which it refused to hold, such as chrome/job-57ab. */
  readonly running?: readonly string[];
}
export type UpdateStep =
  | { readonly do: 'receive'; readonly version: string; readonly path: string; readonly sha256: string }
  | { readonly do: 'hold'; readonly forMs: number; readonly update?: string }
  | { readonly do: 'sure'; readonly update?: string }
  | { readonly do: 'release'; readonly update?: string }
  | { readonly do: 'switch'; readonly version: string; readonly update?: string };

/** A file crosses in chunks and counts as complete only when its size and hash agree. */
export type FileStep =
  | { readonly do: 'begin'; readonly name: string }
  | { readonly do: 'chunk'; readonly path: string; readonly at: number; readonly base64: string }
  | { readonly do: 'end'; readonly path: string; readonly size: number; readonly sha256: string }
  | { readonly do: 'stat'; readonly path: string }
  | { readonly do: 'read'; readonly path: string; readonly at: number; readonly length: number };
