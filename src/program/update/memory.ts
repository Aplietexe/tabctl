// What a program knows by heart, packed for the one that follows it in an update: passwords and secrets, and `store` of each
// tab. It never gets on disk. What was in there by name does (note.ts), so that a loss can be told.
import v8 from 'node:v8';
import type { TabId } from '../../shared/names.ts';
import { checked } from '../../shared/reach.ts';
import type { Secrets } from '../../shared/secrets.ts';
import { list, number, object, text } from '../../shared/wire-in.ts';
import { canMove } from './plain.ts';

interface Store {
  readonly tabs: readonly TabId[];
  readonly store: object;
}
export interface Packed {
  readonly tabs: readonly TabId[];
  readonly kept: readonly string[];
  readonly lost: readonly string[];
}

/** A line to a program can have 256 MB, and there is more in it than this. */
const MOST = 150 * 1024 * 1024;

const memory = object({ secrets: text, stores: list(object({ tabs: list(number), data: text })) });

export function pack(
  secrets: Secrets,
  stores: readonly Store[],
): { readonly text: string; readonly all: readonly Packed[] } {
  let size = 0;
  const packed = stores.map(({ tabs, store }) => {
    const names = Object.keys(store);
    const values = store as Readonly<Record<string, unknown>>;
    const kept = names.filter((name) => canMove([name, values[name]], (one) => secrets.holds(one)));
    const data = v8.serialize(Object.fromEntries(kept.map((name) => [name, values[name]]))).toString('base64');
    size += data.length;
    if (size > MOST) return { tabs, data: '', kept: [], lost: names };
    return { tabs, data, kept, lost: names.filter((name) => !kept.includes(name)) };
  });
  const text = JSON.stringify({
    secrets: secrets.export(),
    stores: packed.flatMap(({ tabs, data }) => (data ? [{ tabs, data }] : [])),
  });
  return { text, all: packed.map(({ tabs, kept, lost }) => ({ tabs, kept, lost })) };
}

export function unpack(packed: string): { readonly secrets: string; readonly stores: readonly Store[] } | undefined {
  try {
    const given = checked(memory, JSON.parse(packed));
    return (
      given && {
        secrets: given.secrets,
        stores: given.stores.map(({ tabs, data }) => ({
          tabs: tabs as TabId[],
          store: v8.deserialize(Buffer.from(data, 'base64')) as object,
        })),
      }
    );
  } catch {
    return undefined;
  }
}
