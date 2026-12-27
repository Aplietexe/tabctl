// A page opens a window only for a download. On a slow computer the download has begun before the debugger is there. Then
// the page's word for it never comes, and nobody can tell whose the file is (files/downloads.ts): on a slow Windows with
// one of ten. But the browser still says three things right after one another: that the window opened, that its address
// was a file, and that a download from there is new on its list. With these the word is given from here.
import { randomUUID } from 'node:crypto';
import type { JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { TabEvent } from '../browser.ts';
import { wasFile } from '../files/asked.ts';
import { sameAddress } from '../files/item.ts';
import { textIn } from '../messages.ts';

/** The list has it in the same moment. What comes later is somebody else's, or the person was asked about it. */
const SAME_MOMENT_MS = 2_000;

interface File {
  readonly url: string;
  readonly name: string;
  readonly since: number;
}

export class EarlyDownloads {
  readonly #windows = new Map<TabId, File | null>();

  opened(tab: TabId): void {
    this.#windows.set(tab, null);
  }
  over(tab: TabId): void {
    this.#windows.delete(tab);
  }
  refused({ tab, url, error, answer }: TabEvent & { on: 'refused' }): void {
    if (!answer || !this.#windows.has(tab) || !wasFile(error, answer)) return;
    this.#windows.set(tab, { url, name: nameOf(url, answer.disposition), since: Date.now() });
  }

  wordFor(item: JsonObject): (TabEvent & { on: 'pageDownload' }) | undefined {
    for (const [tab, file] of this.#windows) {
      if (!file || !sameAddress(file.url, textIn(item, 'finalUrl'))) continue;
      this.over(tab);
      if (Date.now() - file.since > SAME_MOMENT_MS) continue;
      return { on: 'pageDownload', tab, guid: randomUUID(), url: file.url, name: file.name };
    }
    return undefined;
  }
}

function nameOf(url: string, disposition: string): string {
  const coded = /filename\*\s*=\s*[^']*'[^']*'([^;\s]+)/i.exec(disposition)?.[1] ?? '';
  const plain = /filename\s*=\s*("(?:[^"\\]|\\.)*"|[^;\s]+)/i.exec(disposition)?.[1]?.replace(/^"|"$|\\(?=.)/g, '');
  return decoded(coded) || plain || decoded(URL.parse(url)?.pathname.split('/').at(-1) ?? '') || 'download';
}
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
