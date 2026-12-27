// What is left of a script that has ended: what it listens to, and pages that it put into `store`. A tab can belong to
// another script by then, or to the person again. So its listeners go on to record, and nothing of it acts any more.
import { kindOf } from '../relay/inside.ts';
import { meaningOf } from './calls.ts';
import type { Call } from './membrane.ts';

const ALL = /./;
const BROUGHT: Readonly<Record<string, RegExp>> = {
  Request: ALL,
  Response: ALL,
  ConsoleMessage: ALL,
  WebError: ALL,
  WebSocket: ALL,
  JSHandle: /^jsonValue$/,
  Download: /^(url|suggestedFilename|page|path|saveAs|failure|createReadStream)$/,
  Worker: /^url$/,
  Dialog: /^(type|message|defaultValue|page)$/,
  Route: ALL,
  WebSocketRoute: ALL,
};
const LISTENS = /^(on|once|off|(add|prepend|prependOnce|remove)Listener|removeAllListeners)$/;

export function mayAfterEnd({ real, name }: Pick<Call, 'real' | 'name'>): boolean {
  const kind = kindOf(real);
  return LISTENS.test(name) || meaningOf(kind, name) === 'names' || (BROUGHT[kind ?? '']?.test(name) ?? false);
}

export const ENDED =
  'The script that this belongs to has ended. What it listens to goes on only to record: it can read what an event brought and put that into `store`. One that should act on it has to keep running until then, which has no time limit. Another script gets the page anew, as `page` or with tab().';
