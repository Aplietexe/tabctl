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
  /** Of where it can have brought them, the one that they were in longest. Nothing if they never got there, or not to the end. */
  readonly home: string | undefined;
  /** How long it took, or how long they stayed if they never got there. */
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
  /** Whoever goes on sooner than that can still have been on the way. Nobody can say then whether they would have got there. */
  readonly arrives: number;
}

/** `fronts`: in the order of time. */
export function stayOf(fronts: readonly Front[], { what, at, to, until }: Act, { soon, short, arrives }: Limits): Stay {
  const before = fronts.findLast((one) => one.at <= at);
  const during = [...(before ? [{ ...before, at }] : []), ...fronts.filter((one) => one.at > at && one.at < until)];
  const spans: { window: string; isTheirs: boolean; at: number; ms: number }[] = [];
  for (const [i, { window, at: from }] of during.entries()) {
    const ms = (during[i + 1]?.at ?? until) - from;
    const isTheirs = to.includes(window);
    const last = spans.at(-1);
    // One window of somebody else after the other is one time away.
    if (last && !isTheirs && !last.isTheirs) last.ms += ms;
    else spans.push({ window, isTheirs, at: from, ms });
  }
  const end = spans.at(-1);
  // The next thing can come in the very moment in which another window is in front.
  const last = end && !end.isTheirs && end.ms <= short && spans.length > 1 ? spans.at(-2) : end;
  const inAll = (window: string): number => spans.reduce((sum, one) => sum + (one.window === window ? one.ms : 0), 0);
  const home = last?.isTheirs ? to.toSorted((a, b) => inAll(b) - inAll(a))[0] : undefined;
  const first = spans.findIndex(({ window, isTheirs }) => (home === undefined ? isTheirs : window === home));
  const came = first < 0 ? until - at : spans[first]!.at - at;
  const away = first < 0 ? [] : spans.slice(first).filter(({ window }) => window !== home);
  const long = away.find(({ ms }) => ms > short);
  const wrong =
    first < 0
      ? until - at > arrives && `never got there: ${end?.window} is in front`
      : home === undefined
        ? `was taken to ${last?.window}`
        : came > soon
          ? `got there after ${came} ms`
          : long && `${long.window} was in front for ${long.ms} ms`;
  return {
    what,
    home,
    came,
    away: away.map(({ window, at: from, ms }) => ({ window, at: from, ms })),
    ...(wrong && { wrong }),
  };
}
