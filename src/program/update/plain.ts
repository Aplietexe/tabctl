// What of `store` can move to another program: plain data without a password or a marked secret in it.
import { types } from 'node:util';

function textsIn(value: unknown, seen: Set<object>, texts: string[]): boolean {
  if (value === null || value === undefined || typeof value === 'boolean') return true;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint')
    return texts.push(String(value)) > 0;
  if (typeof value !== 'object' || types.isProxy(value)) return false;
  if (seen.has(value)) return true;
  seen.add(value);
  const all = (inside: Iterable<unknown>): boolean => [...inside].every((one) => textsIn(one, seen, texts));

  if (Object.getOwnPropertySymbols(value).length) return false;
  if (types.isDate(value)) return true;
  if (types.isRegExp(value)) return texts.push(value.source) > 0;
  if (types.isMap(value)) return all([...value].flat());
  if (types.isSet(value)) return all(value);
  if (types.isArrayBuffer(value) || ArrayBuffer.isView(value)) {
    const bytes = ArrayBuffer.isView(value)
      ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
      : Buffer.from(value);
    return texts.push(bytes.toString('utf8'), bytes.toString('utf16le')) > 0;
  }
  const from: unknown = Object.getPrototypeOf(value);
  if (from !== Object.prototype && from !== Array.prototype && from !== null) return false;
  return all(Object.entries(value).flat());
}

export function canMove(value: unknown, holds: (text: string) => boolean): boolean {
  const texts: string[] = [];
  try {
    return textsIn(value, new Set(), texts) && !texts.some(holds);
  } catch {
    return false;
  }
}
