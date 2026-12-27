// What observe.html wrote down, and what of it an agent may not say differently from a person.
import { setTimeout as sleep } from 'node:timers/promises';
import { until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import type { Site } from '../../site/server.ts';
import type { World } from './start.ts';

export type Seen = Readonly<Record<string, unknown>> & { readonly n: number; readonly type: string };

export const seen = (site: Site, page: string): Seen[] =>
  site
    .of(page, 'seen')
    .flatMap(({ more }) => more as readonly Seen[])
    .toSorted((a, b) => a.n - b.n);

/**
 * When and where, which is never the same twice. `steps` compares what it was on, and `fromScreen` is compared by itself.
 * `focus`: by hand a page has it from the first click on, in an agent's tab always.
 */
const VARIES = new Set(['n', 'at', 'on', 'lag', 'focus', 'x', 'y', 'top', 'movementX', 'movementY', 'fromScreen']);
/** Of the way there, and of the page itself. */
const WAY = /^(pointer|mouse)(move|over)$|^(scroll|scrollend|resize|mutation|ready|mark|look|focus|blur)$/;

/** Everything that an event says, without when and where. */
const says = (event: Seen): string =>
  JSON.stringify(
    Object.entries(event)
      .filter(([field]) => !VARIES.has(field))
      .toSorted(([a], [b]) => (a < b ? -1 : 1)),
  );

/**
 * After a click or a key a page counts as used for 5 s. On a slow computer that can be over before the next event. Then
 * `active` says how much time went by, and not who clicked. The browser begins to count before a slow page hears of it.
 */
const USED_MS = IS_SLOW ? 4_000 : 5_000;
const USES = /^(mousedown|pointerdown|pointerup|keydown|touchend)$/;
function asIfInTime(events: readonly Seen[]): Seen[] {
  let used = Infinity;
  return events.map((event) => {
    const isOver = event['ever'] === true && Number(event['at']) - used > USED_MS;
    if (USES.test(event.type) && event['key'] !== 'Escape') used = Number(event['at']);
    return isOver ? { ...event, active: true } : event;
  });
}

/** Events of the agent that say something which none of the person's says. */
export function onlyOf(own: readonly Seen[], hand: readonly Seen[]): string[] {
  const agent = asIfInTime(own);
  const known = new Set(hand.map(says));
  const like = (event: Seen) => new Set(hand.filter(({ type }) => type === event.type).map(says));
  const strange = agent.filter((event) => !known.has(says(event)));
  return [...new Set(strange.map((event) => `${says(event)}\n  by hand: ${[...like(event)].join('\n           ')}`))];
}

/** The order of what was done, without the way there. What the wheel turns over depends on how far it went before. */
export const steps = (events: readonly Seen[]): string[] =>
  events
    .filter(({ type }) => !WAY.test(type))
    .map(({ type, on, code, data }) => [type, type === 'wheel' ? '' : on, code, data].filter(Boolean).join(' '));

/** A window that loses the focus for a moment, as at the start of a browser, takes it from the field and gives it back. */
export const withoutFlicker = (events: readonly Seen[]): Seen[] => {
  const focus = events.filter(({ type }) => /^focus(in|out)$/.test(type));
  const flicker = focus.filter((event, at) => {
    const pair = event.type === 'focusout' ? focus[at + 1] : focus[at - 1];
    return pair !== undefined && pair.type !== event.type && pair.on === event.on;
  });
  return events.filter((event) => !flicker.includes(event));
};

/**
 * Where the page in front begins on the screen: a real mouse moves over it until the page hears of it. Twice, because
 * right after the start the window can still be on its way to its place.
 */
export async function cornerOfFront(here: World, page: string): Promise<{ x: number; y: number }> {
  const its = await here.agent.test.outside.session(({ type, url }) => type === 'page' && url.includes(`page=${page}`));
  // the window can be larger than the screen
  const place = `[screenX + outerWidth / 4, Math.min(screenY + outerHeight, screen.availTop + screen.availHeight) - 60]`;
  let step = 0;
  const corner = async (): Promise<readonly number[]> => {
    const from = seen(here.site, page).length;
    const moved = await until('the page in front hears the mouse', async () => {
      const [left = 0, low = 0] = (await its.run(place)) as number[];
      // On a Mac a page of Vivaldi behind another window hears only that the mouse comes, and nothing while it is there.
      if (process.platform === 'darwin') await here.agent.test.display.hands.move(1, 1);
      // low and on the left: there is no other frame
      await here.agent.test.display.hands.move(left + (step++ % 9), low);
      return seen(here.site, page)
        .slice(from)
        .findLast(({ type }) => type === 'mousemove');
    });
    return moved['fromScreen'] as number[];
  };
  let last = await corner();
  const [x = 0, y = 0] = await until('the page stays where it is', async () => {
    await sleep(200);
    const before = last;
    last = await corner();
    return String(last) === String(before) && last;
  }).finally(() => its.close());
  return { x, y };
}
