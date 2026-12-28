// What the page of a window asks servers for before Playwright knows that page. The extension is connected to a window as
// soon as a page opens it, and Playwright some time later. So what the browser says of these requests waits here.
import type { BrowserEvent } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import { textIn } from '../messages.ts';
import type { Heard } from './line.ts';

/** If the page never reads the answer, only the extension tells us when it ended. */
type News = Heard | (BrowserEvent & { on: 'came' });

export class EarlyRequests {
  readonly #waiting = new Map<TabId, News[]>();

  opened(tab: TabId): void {
    this.#waiting.set(tab, []);
  }
  over(tab: TabId): void {
    this.#waiting.delete(tab);
  }

  hear(tab: TabId, heard: News): boolean {
    const waiting = this.#waiting.get(tab);
    if (!waiting || ('child' in heard && (heard.child !== null || !heard.method.startsWith('Network.')))) return false;
    waiting.push(heard);
    return true;
  }

  /**
   * Playwright knows the page now, and gets them in the order in which they came. Not what was asked for pages themselves:
   * it has read which ones are there, and would wait for another one.
   */
  known(tab: TabId): readonly News[] {
    const all = this.#waiting.get(tab) ?? [];
    this.over(tab);
    const id = ({ params }: Heard): string => textIn(params, 'requestId');
    const pages = new Set<string>();
    for (const one of all) if ('params' in one && textIn(one.params, 'type') === 'Document') pages.add(id(one));
    return all.filter((one) => 'on' in one || !pages.has(id(one)));
  }
}
