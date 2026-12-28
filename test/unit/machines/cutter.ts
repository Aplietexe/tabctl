// Stands between two machines, as the network does, and cuts the connection where a test wants it.
//   node cutter.ts <orders.json> <command…>
// The orders are read anew for each connection.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { FileStep } from '../../../src/shared/wire.ts';

export type Where = 'before it is sent' | 'after it was sent' | 'before the answer' | 'in the middle of the answer';
export interface Orders {
  readonly cut: Where;
  readonly match: string | { readonly do: 'chunk' | 'read'; readonly at: number };
  /** How often still. */
  readonly times: number;
  /** Afterwards nobody gets through at all, as when a laptop is closed. */
  readonly stays?: boolean;
  /** A file that is there once the message has arrived. */
  readonly arrived: string;
}

if (import.meta.main) {
  const [file = '', program = '', ...args] = process.argv.slice(2);
  const orders = JSON.parse(readFileSync(file, 'utf8')) as Orders;
  if (orders.stays && orders.times === 0) {
    console.error('the network is down');
    process.exit(1);
  }
  const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdin.on('error', () => {});
  child.on('close', () => process.exit(1));
  const watched = new Set<unknown>();
  const cut = () => {
    writeFileSync(file, JSON.stringify({ ...orders, times: orders.times - 1 }));
    console.error('the network is down');
    child.stdin.end();
    process.exit(1);
  };
  const active = orders.times > 0;
  const matches = (line: string): boolean => {
    const { match } = orders;
    if (typeof match === 'string') return line.includes(match);
    const { file: step } = JSON.parse(line) as { file?: FileStep };
    return step?.do === match.do && step.at === match.at;
  };
  const numberOf = (line: string): unknown => (JSON.parse(line) as { n: unknown }).n;

  createInterface({ input: process.stdin })
    .on('line', (line) => {
      const hit = active && matches(line);
      if (hit && orders.cut === 'before it is sent') return cut();
      child.stdin.write(`${line}\n`);
      if (hit) watched.add(numberOf(line));
      if (hit && orders.cut === 'after it was sent') setInterval(() => existsSync(orders.arrived) && cut(), 10);
    })
    .on('close', () => child.stdin.end());
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (line.startsWith('{"n":') && watched.has(numberOf(line))) {
      if (orders.cut === 'after it was sent') return;
      if (orders.cut === 'before the answer') return cut();
      process.stdout.write(line.slice(0, line.length / 2), cut);
      return;
    }
    process.stdout.write(`${line}\n`);
  });
}
