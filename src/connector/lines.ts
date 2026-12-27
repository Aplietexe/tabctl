import type { Readable } from 'node:stream';

/**
 * Only ASCII leaves. Where a Windows shell sits in between, it takes the bytes apart and writes them again in a character
 * set of its own.
 */
export const asLine = (message: object): string =>
  `${JSON.stringify(message).replace(/[\u007f-\uffff]/g, (odd) => `\\u${odd.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;

/** Shells greet, warn and set colours. A line without a message in it is theirs. */
export function eachMessage(from: Readable, take: (message: unknown) => void, broken: (why: string) => void): void {
  let chunks: Buffer[] = [];
  from.on('data', (data: Buffer) => {
    let rest = data;
    for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
      chunks.push(rest.subarray(0, end));
      rest = rest.subarray(end + 1);
      const line = Buffer.concat(chunks).toString();
      chunks = [];
      const start = line.indexOf('{"n":');
      if (start < 0) continue;
      let message: unknown;
      try {
        message = JSON.parse(line.slice(start));
      } catch {
        broken('a message arrived damaged');
        return;
      }
      take(message);
    }
    if (rest.length) chunks.push(rest);
  });
}
