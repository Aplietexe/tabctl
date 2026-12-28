// The one way for commands to the debugger.
import { isRead, stillAsks } from './debug.ts';
import { guard } from './frames.ts';

const INPUT = /^Input\./;

export type At = chrome.debugger.DebuggerSession;

const refuses = new Map<number, Promise<unknown>>();
const TRIES = 20;
export const isRefused = (error: unknown): boolean => String(error).includes('chrome-extension://');

/**
 * While a frame of another extension is in the page, such as a password manager's, the browser refuses all commands. None
 * of them was carried out. So the frame is emptied, and they go out again in the same order. In a tab of the person that
 * no script uses, the frame stays and the command fails.
 * The first try is made at once, because the page may not go on before some commands.
 * What is clicked and typed is not tried again here: the connection can be back between a press and its release, and then
 * the page would get only the second. The program knows their order (`once` in src/program/relay/line.ts).
 */
export async function send(
  at: At,
  method: string,
  params: object = {},
  heardThrough?: number,
): Promise<object | undefined> {
  if (INPUT.test(method)) return chrome.debugger.sendCommand(at, method, params);
  const tab = at.tabId ?? -1;
  for (let left = TRIES; ; left--) {
    const refusing = refuses.get(tab);
    if (refusing) await refusing;
    if (heardThrough !== undefined && !stillAsks(tab, heardThrough)) return;
    try {
      return await chrome.debugger.sendCommand(at, method, params);
    } catch (error) {
      if (left === 0 || !isRead(tab) || !isRefused(error)) throw error;
      if (refuses.has(tab)) continue;
      // Nobody waits for it: a page that the debugger holds runs it only later.
      void guard(tab);
      const over = new Promise((next) => setTimeout(next, 50)).then(() => refuses.delete(tab));
      refuses.set(tab, over);
    }
  }
}
/** For what fails only when the tab or the frame is gone. */
export const post = (at: At, method: string, params: object = {}): Promise<unknown> =>
  send(at, method, params).catch(() => {});
