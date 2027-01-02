// Is the person where they went? It goes by what the system says is in front, and by what they did. It knows nothing of
// tabctl, nor of what agents did.

/** From then on this window is in front. */
export interface Front {
  readonly at: number;
  readonly window: string;
}
/** What the person did, and the windows that it can have brought them to. */
export interface Act {
  readonly what: string;
  readonly at: number;
  readonly to: readonly string[];
  /** They do the next thing then, or are gone. */
  readonly until: number;
}
export interface Stay {
  readonly what: string;
  /** Where they are at the end. Nothing if they never got to where they went. */
  readonly home: string | undefined;
  /** How long it took. */
  readonly came: number;
  /** Each time that another window was in front after that, and for how long. */
  readonly away: readonly { readonly window: string; readonly at: number; readonly ms: number }[];
  readonly wrong?: string;
}
export interface Limits {
  /** To get there. */
  readonly soon: number;
  /** In front of them for no longer than that, each time. */
  readonly short: number;
}

/** `fronts`: in the order of time. */
export function stayOf(fronts: readonly Front[], { what, at, to, until }: Act, { soon, short }: Limits): Stay {
  const before = fronts.findLast((one) => one.at <= at);
  const during = [...(before ? [{ ...before, at }] : []), ...fronts.filter((one) => one.at > at && one.at < until)];
  const spans = during.map((one, i) => ({ ...one, ms: (during[i + 1]?.at ?? until) - one.at }));
  // The next thing can come in the very moment in which another window is in front.
  const end = spans.length > 1 && spans.at(-1)!.ms <= short ? -2 : -1;
  const last = (to.includes(spans.at(-1)?.window ?? '') ? spans.at(-1) : spans.at(end))?.window;
  const home = last !== undefined && to.includes(last) ? last : undefined;
  const first = spans.findIndex(({ window }) => (home === undefined ? to.includes(window) : window === home));
  const came = first < 0 ? until - at : spans[first]!.at - at;
  const away = first < 0 ? [] : spans.slice(first).filter(({ window }) => window !== home);
  const long = away.find(({ ms }) => ms > short);
  const wrong =
    first < 0
      ? `never got there: ${last} is in front`
      : home === undefined
        ? `was taken to ${last}`
        : came > soon
          ? `got there after ${came} ms`
          : long && `${long.window} was in front for ${long.ms} ms`;
  return { what, home, came, away, ...(wrong && { wrong }) };
}
