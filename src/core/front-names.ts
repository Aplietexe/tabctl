// Which window of the X server is which for the extension.
//
// Chrome numbers its windows in the order in which it makes them, and so does the X server. But the extension sees no window
// of a private session or of another profile. If there are such windows, the titles have to tell, and if two have the same
// one, nothing may.
import type { Win, WindowId } from './names.ts';

/** A window as the extension sees it, and all that have its title. */
export interface Titled {
  readonly window: WindowId;
  readonly titled: readonly Win[];
}
type Names = ReadonlyMap<Win, WindowId>;

/** `known`: those that are sure already. `windows`: the others. */
export function namesOf(windows: readonly Titled[], wins: readonly Win[], known: Names): Names {
  const theirs = windows.toSorted((a, b) => a.window - b.window);
  const all = wins.filter((win) => !known.has(win)).toSorted((a, b) => a - b);
  const seesAll = theirs.length === all.length;
  const fits = ({ window, titled }: Titled, win: Win): boolean =>
    (seesAll || titled.includes(win)) && [...known].every(([other, its]) => window < its === win < other);
  const first = inOrder(theirs, all, fits);
  const last = inOrder(theirs.toReversed(), all.toReversed(), fits).toReversed();
  // Each as early as it can be, and each as late. If that is the same one, there is no other.
  return new Map([
    ...known,
    ...theirs.flatMap(({ window }, i) =>
      first[i] !== undefined && first[i] === last[i] ? [[first[i], window] as const] : [],
    ),
  ]);
}
/** For each the next one that fits. Nothing if one finds none. */
function inOrder(windows: readonly Titled[], wins: readonly Win[], fits: (one: Titled, win: Win) => boolean): Win[] {
  const found: Win[] = [];
  for (const window of windows) {
    const from = found.length === 0 ? 0 : wins.indexOf(found.at(-1)!) + 1;
    const win = wins.slice(from).find((one) => fits(window, one));
    if (win === undefined) return [];
    found.push(win);
  }
  return found;
}
