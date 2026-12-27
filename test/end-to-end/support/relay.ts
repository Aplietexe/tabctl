// Stands for the SSH connection to another machine. It passes every line on, writes it down, and can break at a chosen one:
// - a word on the way there: that line still arrives, then the connection breaks. "The script runs and nobody knows."
// - a word on the way back: that line is lost. "The answer was ready and got lost."
// For the new tool, the lines are those of src/shared/wire.ts: `ask: run` on the way there, `answer` on the way back.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

type Way = 'there' | 'back';
interface Line {
  readonly way: Way;
  readonly text: string;
}
interface Cut {
  readonly way: Way;
  readonly word: string;
}

export class Relay {
  readonly #folder: string;
  /** What the product runs in place of `ssh machine`. It adds what is to run there. */
  readonly command: readonly string[];

  constructor(folder: string, env: Record<string, string>) {
    this.#folder = folder;
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'env.json'), JSON.stringify(env));
    this.command = [process.execPath, import.meta.filename, folder];
  }
  #file(name: string): string {
    return path.join(this.#folder, name);
  }
  lines(way: Way): string[] {
    if (!existsSync(this.#file('lines'))) return [];
    const all = readFileSync(this.#file('lines'), 'utf8').split('\n').filter(Boolean);
    return all.map((l): Line => JSON.parse(l) as Line).flatMap((l) => (l.way === way ? l.text : []));
  }
  cutAt(way: Way, word: string): void {
    writeFileSync(this.#file('cut.json'), JSON.stringify({ way, word } satisfies Cut));
  }
  get wasCut(): boolean {
    return existsSync(this.#file('was-cut.json'));
  }
  /** The machine is off: nobody answers. */
  turn(on: boolean): void {
    if (on) rmSync(this.#file('off'), { force: true });
    else writeFileSync(this.#file('off'), '');
  }
}

function main([folder = '', command = '', ...args]: readonly string[]): void {
  const at = (name: string) => path.join(folder, name);
  if (existsSync(at('off'))) {
    console.error('ssh: connect to host: No route to host');
    process.exit(255);
  }
  // Written by the constructor above.
  const env = JSON.parse(readFileSync(at('env.json'), 'utf8')) as Record<string, string>;
  const far = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const end = () => (far.kill('SIGHUP'), process.exit(255));
  let deaf = false;
  const pass = (way: Way, from: NodeJS.ReadableStream, to: NodeJS.WritableStream) => {
    let rest = '';
    from.setEncoding('utf8').on('data', (d: string) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop() ?? '';
      for (const text of lines) {
        const cut = existsSync(at('cut.json')) ? (JSON.parse(readFileSync(at('cut.json'), 'utf8')) as Cut) : undefined;
        const now = cut?.way === way && text.includes(cut.word);
        appendFileSync(at('lines'), `${JSON.stringify({ way, text } satisfies Line)}\n`);
        if (now) renameSync(at('cut.json'), at('was-cut.json'));
        if (deaf) return;
        if (now && way === 'back') return end();
        to.write(`${text}\n`);
        // The other side reads it before it learns that nobody is there any more.
        if (now) setTimeout(end, 500);
        deaf ||= now;
      }
    });
  };
  pass('there', process.stdin, far.stdin);
  pass('back', far.stdout, process.stdout);
  process.stdin.on('end', end);
  far.on('exit', (code) => process.exit(code ?? 255));
}
if (process.argv[1] === import.meta.filename) main(process.argv.slice(2));
