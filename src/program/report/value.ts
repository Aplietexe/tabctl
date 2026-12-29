import { inspect } from 'node:util';
import { kindOf } from '../relay/inside.ts';

export type Piece =
  | { readonly text: string }
  | { readonly image: { readonly mime: string; readonly base64: string } }
  | { readonly bytes: Uint8Array; readonly name: string };

export type Naming = (value: object) => string | undefined;

/** Those of one kind start with this, and have the other text from the ninth byte on. */
const KINDS: readonly [name: string, starts: string, ninth?: string][] = [
  ['image/png', '\u0089PNG\r\n\u001a\n'],
  ['image/jpeg', '\u00ff\u00d8\u00ff'],
  ['image/gif', 'GIF87a'],
  ['image/gif', 'GIF89a'],
  // Sound and video of Windows start with the same four.
  ['image/webp', 'RIFF', 'WEBP'],
  ['pdf', '%PDF-'],
  ['zip', 'PK\u0003\u0004'],
];

function ofBytes(bytes: Uint8Array): Piece {
  const start = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  const fits = ([, starts, ninth = '']: (typeof KINDS)[number]) =>
    start.startsWith(starts) && start.startsWith(ninth, 8);
  const kind = KINDS.find(fits)?.[0] ?? 'bin';
  if (kind.startsWith('image/')) return { image: { mime: kind, base64: Buffer.from(bytes).toString('base64') } };
  return { bytes, name: `data.${kind}` };
}

export function piecesOf(value: unknown, naming: Naming): readonly Piece[] {
  if (value === undefined) return [];
  if (typeof value === 'string') return [{ text: value }];
  if (value instanceof Uint8Array) return [ofBytes(value)];
  const others: Piece[] = [];
  const text = written(value, (inside) => {
    if (inside instanceof Uint8Array) {
      others.push(ofBytes(inside));
      return `(bytes ${others.length}, ${inside.length} long)`;
    }
    return naming(inside);
  });
  const onlyBytes = Array.isArray(value) && value.length > 0 && value.every((one) => one instanceof Uint8Array);
  return onlyBytes ? others : [{ text }, ...others];
}

const LONG = 400;

function written(value: unknown, stand: (inside: object) => string | undefined): string {
  let long = false;
  try {
    const plain = asData(value, stand, new Set(), (text) => (long ||= text.length > LONG || /\n.*\n/s.test(text)));
    if (long) return spread(plain, '');
    return JSON.stringify(plain) ?? String(value);
  } catch {
    return inspect(value, { depth: 4, breakLength: 120 });
  }
}

function asData(
  value: unknown,
  stand: (inside: object) => string | undefined,
  above: ReadonlySet<object>,
  met: (text: string) => void,
): unknown {
  if (typeof value === 'string') met(value);
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'function') return `(function ${value.name})`;
  if (typeof value !== 'object' || value === null) return value;
  if (above.has(value)) return '(the same again)';
  const named = stand(value);
  if (named !== undefined) return named;
  const kind = kindOf(value);
  if (kind !== undefined) return `(${kind})`;
  if (value instanceof Promise) return '(Promise, use await before returning this value)';
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  const inside = new Set([...above, value]);
  const next = (one: unknown): unknown => asData(one, stand, inside, met);
  if ('toJSON' in value && typeof value.toJSON === 'function') return next(value.toJSON());
  if (value instanceof Map) return Object.fromEntries([...value].map(([key, one]) => [String(key), next(one)]));
  if (value instanceof Set) return [...value].map(next);
  if (value instanceof RegExp) return String(value);
  if (Array.isArray(value)) return value.map(next);
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, next(one)]));
}

function spread(value: unknown, indent: string): string {
  if (typeof value === 'string') return value;
  if (typeof value !== 'object' || value === null) return String(JSON.stringify(value));
  const entries = Array.isArray(value) ? value.map((one, i) => [`[${i}]`, one] as const) : Object.entries(value);
  return entries
    .map(([key, one]) => {
      const text = spread(one, `${indent}  `);
      return `${indent}${key}:${text.includes('\n') || text.length > LONG ? '\n' : ' '}${text}`;
    })
    .join('\n');
}
