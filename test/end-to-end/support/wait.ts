// How the sets wait. A wait only ends what is hopeless (test/harness/patience.ts).
import { PATIENCE_MS } from '../../harness/patience.ts';
import { note } from '../../harness/record.ts';

export const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

/** Wait for something to happen. Gives what `look` found, or fails and says what was waited for. */
export async function until<T>(
  what: string,
  look: () => T | Promise<T>,
  within = PATIENCE_MS,
  every = 50,
): Promise<Exclude<T, false | null | undefined | 0 | ''>> {
  const start = Date.now();
  let trouble = '';
  for (;;) {
    try {
      const x = await look();
      // The falsy ones are gone after this line; the compiler cannot say that of a T.
      if (x) {
        if (what && Date.now() - start > 100) note('test', `waited ${Date.now() - start} ms: ${what}`);
        return x as Exclude<T, false | null | undefined | 0 | ''>;
      }
    } catch (e) {
      trouble = ` (${e instanceof Error ? e.message : String(e)})`;
    }
    if (Date.now() - start > within) throw new Error(`waited ${within} ms for: ${what}${trouble}`);
    await sleep(every);
  }
}

/** The same, for something that may never happen. */
export const happens = (look: () => unknown, within: number): Promise<boolean> =>
  until('', look, within).then(
    () => true,
    () => false,
  );

export const word = (letters = 8): string =>
  Array.from({ length: letters }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 31)]).join('');

export const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));
