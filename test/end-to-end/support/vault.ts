// Every password and secret of a test is made here, for that test. Afterwards no answer and no file may hold one.
import { readFileSync } from 'node:fs';
import { allFiles, size } from './system.ts';
import { word } from './wait.ts';

/** How a text can look once something has packed it: JSON, an address, a form, a page, base64 at any of its three offsets. */
export function disguises(text: string): string[] {
  const inBase64 = [0, 1, 2].map((offset) => {
    const packed = Buffer.concat([Buffer.alloc(offset), Buffer.from(text)]).toString('base64');
    // The first and last letters also depend on what is next to the text.
    return packed.slice(offset ? 4 : 0, Math.floor((offset + Buffer.byteLength(text)) / 3) * 4);
  });
  const inJson = JSON.stringify(text).slice(1, -1);
  const inAddress = encodeURIComponent(text);
  const inPage = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  const forms = [
    text,
    inJson,
    JSON.stringify(inJson).slice(1, -1),
    inAddress,
    inAddress.replaceAll('%20', '+'),
    inPage,
  ];
  return [...new Set([...forms, ...inBase64, Buffer.from(text).toString('hex')])];
}

export class Vault {
  readonly #secrets = new Map<string, string>();
  readonly #private = new Set<string>();

  /** `what`: how the report calls it, should it turn up somewhere. */
  fresh(what: string, shape: (random: string) => string = (r) => `Pw-${r}`): string {
    const secret = shape(word(12));
    this.#secrets.set(secret, what);
    return secret;
  }

  /** Part of an address that only the person visits. */
  privateWord(): string {
    const w = `mine${word(12)}`;
    this.#private.add(w);
    return w;
  }

  /** Which secrets are in this text, by what they are called. */
  in(text: string): string[] {
    return [...this.#secrets].filter(([s]) => disguises(s).some((d) => text.includes(d))).map(([, what]) => what);
  }

  /** What is in tabctl's folder and should not be. `also`: files next to it, such as its log. */
  onDisk(folder: string): string[] {
    const found: string[] = [];
    for (const file of allFiles(folder)) {
      if (size(file) > 50_000_000) continue;
      let text: string;
      try {
        text = readFileSync(file, 'latin1');
      } catch {
        continue;
      }
      for (const what of this.in(text)) found.push(`${what} in ${file}`);
      for (const w of this.#private) if (text.includes(w)) found.push(`an address of the person's own in ${file}`);
    }
    return found;
  }
}
