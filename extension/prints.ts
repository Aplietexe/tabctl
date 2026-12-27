// In Vivaldi the browser's print window brings the agents' window over the person's, when it opens and again when it closes.
import { takeBack } from './focus.ts';

// document.open removes the frame's beforeprint listener. Vivaldi can show the preview seconds before
// the media query reports the print. The browser lists previews for the entire profile, including the person's.
let written = 0;
export async function previewAfterWrite(at: number): Promise<boolean> {
  if (at - written > 1_000) return false;
  return (await chrome.debugger.getTargets()).some(({ url }) => url.startsWith('chrome://print/'));
}

export function hearsPrint(method: string, params: object = {}): void {
  if (method === 'Page.documentOpened') written = Date.now();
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
