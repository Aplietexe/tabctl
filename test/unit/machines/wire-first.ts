// FIXTURE: wire.ts as it was first. Never change this file: machines that were off for months speak it.
// What connectors and programs say to each other, on one machine and between two.
//
// STABLE: a machine that was off for months still speaks its old version of this. Fields may be added and must be optional.
// None may be removed, renamed or change its meaning. Only `run` needs the same version on both sides; everything else
// works between any two versions.
import type { Place } from '../../../src/shared/names.ts';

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
  | { readonly ask: 'hold'; readonly forMs: number }
  | { readonly ask: 'sure' }
  | { readonly ask: 'release' }
  | { readonly ask: 'switch'; readonly reloadExtension: boolean }
  /** Secrets from the program that ended, through memory only. */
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
  /** The script goes on. `had`: notes given so far, for the next `collect`. */
  readonly running?: { readonly job: string; readonly had: number };
  /** The script did not run, and is safe to send again after a moment: an update, or a browser that is coming back. */
  readonly again?: 'updating' | 'starting';
  /** This program does not know the job. Another profile may. */
  readonly unknownJob?: boolean;
  readonly version?: string;
  readonly secrets?: string;
}

/** Between machines, one JSON object on each line, both ways. */
export type ToMachine =
  | { readonly n: number; readonly place: Place; readonly ask: Ask }
  | { readonly n: number; readonly step: UpdateStep }
  | { readonly n: number; readonly browsers: true }
  | { readonly n: number; readonly file: FileStep };
export type FromMachine =
  | { readonly n: number; readonly answer: Answer; readonly browser?: string }
  | { readonly n: number; readonly step: { readonly ok: boolean; readonly why: string } }
  | { readonly n: number; readonly browsers: readonly string[] }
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

export type UpdateStep =
  | { readonly do: 'receive'; readonly version: string; readonly path: string; readonly sha256: string }
  | { readonly do: 'hold'; readonly forMs: number }
  | { readonly do: 'sure' }
  | { readonly do: 'release' }
  | { readonly do: 'switch'; readonly version: string };

/** A file crosses in chunks and counts as complete only when its size and hash agree. */
export type FileStep =
  | { readonly do: 'begin'; readonly name: string }
  | { readonly do: 'chunk'; readonly path: string; readonly at: number; readonly base64: string }
  | { readonly do: 'end'; readonly path: string; readonly size: number; readonly sha256: string }
  | { readonly do: 'stat'; readonly path: string }
  | { readonly do: 'read'; readonly path: string; readonly at: number; readonly length: number };
