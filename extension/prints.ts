// In Vivaldi the browser's print window brings the agents' window over the person's, when it opens and again when it closes.
import { takeBack } from './focus.ts';

export async function previews(): Promise<string[]> {
  const targets = await chrome.debugger.getTargets();
  return targets.filter(({ url }) => url.startsWith('chrome://print/')).map(({ id }) => id);
}

export function hearsPrint(method: string, params: object = {}): void {
  if (method !== 'Runtime.bindingCalled') return;
  const { payload } = params as { payload?: string };
  const at = /^\["prints",(\d+)\]$/.exec(payload ?? '')?.[1];
  if (at) void takeBack(Number(at));
}

/** This command of the program closes the window (src/program/windows/print.ts). */
export function closesPrint(method: string, params: object): void {
  const { expression } = params as { expression?: string };
  if (method === 'Runtime.evaluate' && expression?.startsWith('globalThis.tabctlMoves')) void takeBack(Date.now());
}
