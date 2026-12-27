// The program's own log, for whoever looks for a fault. It has no text of a page, no address and no password: only what
// happened and to which tab or job, and nothing about tabs that no script has used (channel.ts leaves them out). What goes
// through the channel is kept in memory, and written down when something fails.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Passed } from './channel.ts';

const LARGEST = 2_000_000;
const PASSED = 200;

export class Log {
  #file: string | undefined;
  #early: string[] = [];
  #passed: string[] = [];

  begin(file: string): void {
    this.#file = file;
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      if (statSync(file).size > LARGEST) renameSync(file, `${file}.old`);
    } catch {
      // There is none yet.
    }
    this.#write(this.#early.splice(0));
  }

  note(what: string): void {
    this.#write([`${now()} ${what}`]);
  }

  error(what: string, error: unknown): void {
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    const before = this.#passed.splice(0).map((one) => `  ${one}`);
    this.#write([...before, `${now()} error: ${what}: ${withoutPageText(text)}`]);
  }

  passed({ to, kind, id, tab, method, size }: Passed): void {
    const words = [to === 'extension' ? '>' : '<', kind, id, tab !== undefined && `tab ${tab}`, method, size];
    this.#passed.push(`${now()} ${words.filter((word) => word !== undefined && word !== false).join(' ')}`);
    if (this.#passed.length > PASSED) this.#passed.splice(0, PASSED / 2);
  }

  #write(lines: readonly string[]): void {
    if (this.#file === undefined) return void this.#early.push(...lines);
    if (!lines.length) return;
    try {
      // At once: the next line may be the one that ends the program.
      appendFileSync(this.#file, `${lines.join('\n')}\n`, { mode: 0o600 });
    } catch {
      // A full disk is no reason to stop working.
    }
  }
}

const now = (): string => new Date().toISOString();

/** Messages of Playwright and of the browser can quote a page or an address. */
const withoutPageText = (text: string): string =>
  text
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`/g, '"…"')
    .replace(/\b(?!node:|file:)[a-z][\w+.-]*:\/\/\S+/g, '(an address)');
