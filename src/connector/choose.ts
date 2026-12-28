// Which browser an agent means. Nothing is guessed about a tab: a script runs in exactly the one that was named.
import type { Place } from '../shared/names.ts';
import { browserName } from '../os/profiles.ts';
import type { Known } from '../os/profiles.ts';

export type Choice =
  | { readonly is: 'one'; readonly profile: Known }
  | { readonly is: 'several'; readonly names: readonly string[] }
  | { readonly is: 'none'; readonly names: readonly string[] };

const fits = (place: Place, one: Known): boolean =>
  !place.profile || one.labels.some((label) => label.toLowerCase() === place.profile?.toLowerCase());

export function exactly(place: Place, all: readonly Known[]): Choice {
  const found = all.filter((one) => fits(place, one));
  const [first, second] = found;
  if (!first) return { is: 'none', names: all.map((one) => browserName(one, all)) };
  if (second) return { is: 'several', names: found.map((one) => browserName(one, all)) };
  return { is: 'one', profile: first };
}

export function best(place: Place, all: readonly Known[], usedAt: (one: Known) => number): Choice {
  const found = all.filter((one) => fits(place, one));
  const [profile] = found.toSorted((a, b) => usedAt(b) - usedAt(a));
  return profile ? { is: 'one', profile } : { is: 'none', names: all.map((one) => browserName(one, all)) };
}
