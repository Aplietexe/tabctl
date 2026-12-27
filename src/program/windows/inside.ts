import type { Json, JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { Browser, World } from '../browser.ts';
import { objectIn, textIn } from '../messages.ts';

export const command = (
  browser: Browser,
  tab: TabId,
  session: string | null,
  method: string,
  params: JsonObject = {},
): Promise<JsonObject> => browser.call('cdp', { tab, ...(session === null ? {} : { session }), method, params });

export async function inside(
  browser: Browser,
  tab: TabId,
  { session, world }: World,
  expression: string,
  waits = false,
): Promise<Json> {
  const { result = null, exceptionDetails } = await command(browser, tab, session, 'Runtime.evaluate', {
    contextId: world,
    expression,
    awaitPromise: waits,
    returnByValue: true,
  });
  if (exceptionDetails !== undefined) {
    const { exception } = exceptionDetails as { exception?: JsonObject };
    throw Error(textIn(exception ?? {}, 'description') || 'Our own code failed in a page.');
  }
  return objectIn({ result }, 'result')['value'] ?? null;
}

export async function topFrame(browser: Browser, tab: TabId): Promise<{ readonly id: string; readonly url: string }> {
  const frame = objectIn(objectIn(await command(browser, tab, null, 'Page.getFrameTree'), 'frameTree'), 'frame');
  return { id: textIn(frame, 'id'), url: textIn(frame, 'url') };
}

/** Our world in the page itself. One without our own parts if the page was there before them. */
export async function topWorld(browser: Browser, tab: TabId): Promise<World> {
  const known = browser.ownWorld(tab);
  if (known) return known;
  const params = { frameId: (await topFrame(browser, tab)).id, worldName: 'tabctl' };
  const { executionContextId } = await command(browser, tab, null, 'Page.createIsolatedWorld', params);
  return { session: null, world: Number(executionContextId) };
}

/** Undefined when it does not come in time. For what a page that stands still never answers. */
export function soon<T>(ms: number, work: Promise<T>): Promise<T | undefined> {
  const late = Promise.withResolvers<undefined>();
  const timer = setTimeout(late.resolve, ms, undefined);
  return Promise.race([work, late.promise]).finally(() => clearTimeout(timer));
}
