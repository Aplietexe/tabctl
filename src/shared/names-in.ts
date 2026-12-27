// Names as agents write them: mac/chrome:812, pc/chrome/Work:812, mac/chrome/job-57ab@3, chrome, 812. They copy names as
// they saw them, so [mac/chrome:812 "Inbox"] is the same as mac/chrome:812.
import type { JobId, Place, TabId } from './names.ts';

export type Target =
  | { readonly is: 'browser'; readonly place: Place }
  | { readonly is: 'tab'; readonly place: Place; readonly tab: TabId }
  | { readonly is: 'job'; readonly place: Place; readonly job: JobId; readonly had: number };

export const placeIn = ({ machine, browser, profile }: Place): string =>
  [machine, browser, profile].filter(Boolean).join('/');

export function parseName(written: string, machines: readonly string[]): Target | undefined {
  const name = withoutTitle(written.trim());
  const job = /^(?:(.*)\/)?job-(\w+)(?:@(\d+))?$/s.exec(name);
  if (job) {
    const place = parsePlace(job[1] ?? '', machines);
    return place && { is: 'job', place, job: job[2] as JobId, had: Number(job[3] ?? 0) };
  }
  const tab = /^(?:(.*):)?(\d+)$/s.exec(name);
  if (tab) {
    const place = parsePlace(tab[1] ?? '', machines);
    return place && { is: 'tab', place, tab: Number(tab[2]) as TabId };
  }
  const place = name ? parsePlace(name, machines) : undefined;
  return place && { is: 'browser', place };
}

/** [name "title"] without the brackets and the title. A title can hold anything, also something like a name. */
function withoutTitle(written: string): string {
  const copied = /^\[(.*?(?::\d+|job-\w+(?:@\d+)?))(?: ".*|\]?$)/s.exec(written);
  return copied?.[1] ?? written.replace(/(:\d+) ".*"\]?$/s, '$1').replace(/^\[(.*)\]$/s, '$1');
}

/** Everything after the browser is the profile, whatever is in it: people put slashes and colons in names. */
function parsePlace(name: string, machines: readonly string[]): Place | undefined {
  const [first, ...others] = name.split('/');
  if (!first) return name ? undefined : {};
  const machine = machines.find((known) => known.toLowerCase() === first.toLowerCase());
  const [browser, ...profile] = machine ? others : [first, ...others];
  if (!browser) return machine ? { machine } : undefined;
  const kind = browser.toLowerCase();
  if (kind !== 'chrome' && kind !== 'vivaldi') return undefined;
  const rest = profile.join('/');
  return { ...(machine && { machine }), browser: kind, ...(rest && { profile: rest }) };
}
