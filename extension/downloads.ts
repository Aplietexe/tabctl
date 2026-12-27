// Every change of a download, whole. Which of them belong to an agent is known only to the program.
//
// And the permission to start several: without it the browser takes one download from a page and drops the others until
// somebody clicks there again. Sites have it only while an agent uses a tab.
import type { JsonObject } from '../src/shared/channel.ts';
import { isUsed, onUsed } from './debug.ts';
import { tell } from './port.ts';

// The browser's object has only plain fields, some of them missing.
const plain = (item: chrome.downloads.DownloadItem): JsonObject => JSON.parse(JSON.stringify(item));

const allowed = new Set<string>();

/** It counts for the site of the frame that starts the download, not for that of the page around it. */
function allow(url: string): void {
  const origin = URL.parse(url)?.origin ?? '';
  if (!/^https?:/.test(origin) || allowed.has(origin)) return;
  allowed.add(origin);
  void chrome.contentSettings.automaticDownloads.set({ primaryPattern: `${origin}/*`, setting: 'allow' });
}

function takeBack(): void {
  allowed.clear();
  void chrome.contentSettings.automaticDownloads.clear({});
}

/** Chrome cannot save under a name above 255 bytes, and asks the person for another. Room for a number and its own ending. */
const LONGEST = 200;
const bytes = (text: string): number => new TextEncoder().encode(text).length;

function shorter(name: string): string {
  const dot = name.lastIndexOf('.');
  const ending = dot > 0 && bytes(name.slice(dot)) <= 20 ? name.slice(dot) : '';
  let stem = ending ? name.slice(0, dot) : name;
  while (bytes(stem + ending) > LONGEST) stem = stem.slice(0, -1);
  return stem.toWellFormed() + ending;
}

/** Only of sites that an agent uses now. The browser asks for the names of all downloads, and the others keep theirs. */
function nameIt(
  { filename, referrer, finalUrl }: chrome.downloads.DownloadItem,
  suggest: (to: { filename: string }) => void,
): void {
  const from = [referrer, finalUrl].some((url) => allowed.has(URL.parse(url)?.origin ?? ''));
  if (from && bytes(filename) > LONGEST) suggest({ filename: shorter(filename) });
}

export function listen(): void {
  chrome.downloads.onCreated.addListener((item) => tell({ on: 'download', item: plain(item), created: true }));
  chrome.downloads.onChanged.addListener(({ id, state, filename, danger, error }) => {
    if (!state && !filename && !danger && !error) return;
    void chrome.downloads
      .search({ id })
      .then(([item]) => item && tell({ on: 'download', item: plain(item), created: false }));
  });

  // a worker that was ended had no time for it
  takeBack();
  const before = new Set<number>();
  onUsed((used) => {
    if (!used.length && before.size) {
      takeBack();
      chrome.downloads.onDeterminingFilename.removeListener(nameIt);
    }
    if (used.length && !before.size) chrome.downloads.onDeterminingFilename.addListener(nameIt);
    for (const tabId of used)
      if (!before.has(tabId))
        // a tab that closed meanwhile has no frames
        void chrome.webNavigation.getAllFrames({ tabId }).then((frames) => frames?.forEach(({ url }) => allow(url)));
    before.clear();
    for (const tab of used) before.add(tab);
  });
  for (const event of [chrome.webNavigation.onBeforeNavigate, chrome.webNavigation.onCommitted])
    event.addListener(({ tabId, url }) => {
      if (isUsed(tabId)) allow(url);
    });
}
