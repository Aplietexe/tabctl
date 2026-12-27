// In Vivaldi the browser's print window brings the agents' window over the person's, when it opens and again when it closes.
import { takeBack } from './focus.ts';

const isIn = (params: object, name: string, start: string): boolean =>
  String((params as Record<string, unknown>)[name]).startsWith(start);

/** Our script world says so a moment before the window comes, or 0.1 s after it when the frame that printed is gone. */
const LATE_MS = 500;
export function hearsPrint(method: string, params: object = {}): void {
  if (method === 'Runtime.bindingCalled' && isIn(params, 'payload', '["prints"')) void takeBack(Date.now() - LATE_MS);
}

/** This command of the program closes the window (src/program/windows/print.ts). */
export function closesPrint(method: string, params: object): void {
  if (method === 'Runtime.evaluate' && isIn(params, 'expression', 'globalThis.tabctlMoves')) void takeBack(Date.now());
}
