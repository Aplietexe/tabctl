// What the page of a window asks servers for before Playwright knows that page. The extension is connected to a window as
// soon as a page opens it, and Playwright some time later. So what the browser says of these requests waits here.
import type { TabId } from '../../shared/names.ts';
import { textIn } from '../messages.ts';
import type { Heard } from './line.ts';

export class EarlyRequests {
  readonly #waiting = new Map<TabId, Heard[]>();

  opened(tab: TabId): void {
    this.#waiting.set(tab, []);
  }
  over(tab: TabId): void {
    this.#waiting.delete(tab);
  }

  hear(tab: TabId, heard: Heard): boolean {
    const waiting = this.#waiting.get(tab);
    if (!waiting || heard.child !== null || !heard.method.startsWith('Network.')) return false;
    waiting.push(heard);
    return true;
  }

  /**
   * Playwright knows the page now, and gets them in the order in which they came. Not what was asked for pages themselves:
   * it has read which ones are there, and would wait for another one.
   */
  known(tab: TabId): readonly Heard[] {
    const all = this.#waiting.get(tab) ?? [];
    this.over(tab);
    const id = ({ params }: Heard): string => textIn(params, 'requestId');
    const pages = new Set(all.filter(({ params }) => textIn(params, 'type') === 'Document').map(id));
    return all.filter((heard) => !pages.has(id(heard)));
  }
}
