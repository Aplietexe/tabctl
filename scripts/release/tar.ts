// Packs a folder so that the same files always give the same bytes. The tar programs of the systems differ.
// https://pubs.opengroup.org/onlinepubs/9799919799/utilities/pax.html#tag_20_94_13_06
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const BLOCK = 512;
const LAST_CHANGED = Date.UTC(2020, 0, 1) / 1000;

const padded = (data: Buffer): Buffer => Buffer.concat([data, Buffer.alloc(-data.length & (BLOCK - 1))]);

/** The name goes into 100 bytes, and what is before a slash into 155 more. */
function split(name: string): readonly [name: string, before: string] {
  if (Buffer.byteLength(name) <= 100) return [name, ''];
  for (let at = name.indexOf('/'); at !== -1; at = name.indexOf('/', at + 1)) {
    const [before, rest] = [name.slice(0, at), name.slice(at + 1)];
    if (rest && Buffer.byteLength(rest) <= 100 && Buffer.byteLength(before) <= 155) return [rest, before];
  }
  throw new Error(`The name is too long for a tar archive: ${name}`);
}

function header(full: string, mode: number, size: number, type: '0' | '5'): Buffer {
  const block = Buffer.alloc(BLOCK);
  const number = (value: number, at: number, digits: number): number =>
    block.write(value.toString(8).padStart(digits, '0'), at);
  const [name, before] = split(full);
  block.write(name, 0);
  number(mode, 100, 7);
  number(0, 108, 7);
  number(0, 116, 7);
  number(size, 124, 11);
  number(LAST_CHANGED, 136, 11);
  block.write(' '.repeat(8), 148);
  block.write(type, 156);
  block.write('ustar\u000000', 257);
  block.write(before, 345);
  number(
    block.reduce((sum, byte) => sum + byte, 0),
    148,
    6,
  );
  block.write('\0', 154);
  return block;
}

/** The folder `name` in `from`, with everything in it. */
export function tar(from: string, name: string): Buffer {
  const packed: Buffer[] = [];
  const add = (one: string): void => {
    const file = path.join(from, one);
    const about = statSync(file);
    if (about.isDirectory()) {
      packed.push(header(`${one}/`, 0o755, 0, '5'));
      // not by the rules of a language, which differ between computers
      for (const inside of readdirSync(file).toSorted((a, b) => (a < b ? -1 : 1))) add(`${one}/${inside}`);
    } else {
      const data = readFileSync(file);
      packed.push(header(one, about.mode & 0o100 ? 0o755 : 0o644, data.length, '0'), padded(data));
    }
  };
  add(name);
  return Buffer.concat([...packed, Buffer.alloc(2 * BLOCK)]);
}
