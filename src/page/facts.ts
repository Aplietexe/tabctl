// Run in a page, in a script world of their own, and only read. Each is sent as text, so it uses nothing from outside.
// Parts that the page keeps closed to scripts are open there (closed-parts.ts).
import type { Noted } from './references.ts';

export interface PageFacts {
  /** What the server answered. undefined: the browser does not say, as for a file or a page made by a script. */
  readonly status: number | undefined;
  readonly isPdf: boolean;
  /**
   * What fields hold and bars stand at, by the reference that Playwright's view gave them last, where that says less. It has
   * the text of a field in one line and without spaces around it, and no number of a progress bar or a meter, nor of a
   * slider that the page made itself.
   */
  readonly values: readonly { readonly ref: string; readonly text: string }[];
  /** Large areas that no text describes. */
  readonly pictures: readonly { readonly kind: string; readonly width: number; readonly height: number }[];
}

export function pageFacts(): PageFacts {
  // 0.1 + 0.2 is 0.3 here, and all else is as it is
  const short = (number: number): string => String(Number(number.toPrecision(15)));
  const valueOf = (element: Element): string | undefined => {
    // What is in a password field is told by nobody, and a box that is ticked holds no text.
    if (element.matches('textarea, input:not([type=password], [type=checkbox], [type=radio], [type=file])')) {
      const { value } = element as HTMLTextAreaElement | HTMLInputElement;
      return /^\s|\s$|\s\s|[^\S ]/.test(value) ? value : undefined;
    }
    if (element instanceof HTMLProgressElement)
      return element.position < 0 ? 'running' : `${short(element.value)} of ${short(element.max)}`;
    if (element instanceof HTMLMeterElement) return `${short(element.value)} of ${short(element.max)}`;
    if (!element.matches('[role=progressbar], [role=meter], [role=slider], [role=spinbutton]')) return undefined;
    const { role, ariaValueText: words, ariaValueNow: now, ariaValueMax: max } = element;
    const isBar = role === 'progressbar' || role === 'meter';
    if (words || now === null) return words || (role === 'progressbar' ? 'running' : undefined);
    return isBar ? `${now} of ${max ?? 100}` : now;
  };
  const values: { ref: string; text: string }[] = [];
  const pictures: { kind: string; width: number; height: number }[] = [];
  const parts: (Document | ShadowRoot)[] = [document];
  for (const part of parts)
    for (const element of part.querySelectorAll('*')) {
      if (element.shadowRoot) parts.push(element.shadowRoot);
      const { ref } = (element as Noted)._ariaRef ?? {};
      const text = ref === undefined ? undefined : valueOf(element);
      if (ref !== undefined && text !== undefined) values.push({ ref, text });
      if (!element.matches('canvas, video, embed, object, img:not([alt])') || !element.checkVisibility()) continue;
      const { width, height } = element.getBoundingClientRect();
      if (width * height >= (innerWidth * innerHeight) / 5)
        pictures.push({
          kind: element.localName === 'img' ? 'image' : element.localName,
          width: Math.round(width),
          height: Math.round(height),
        });
    }
  const [navigation] = performance.getEntriesByType('navigation');
  const status = navigation instanceof PerformanceNavigationTiming ? navigation.responseStatus : 0;
  return { status: status || undefined, isPdf: document.contentType === 'application/pdf', values, pictures };
}

interface Arrived {
  readonly address: string;
  /** As in PageFacts. */
  readonly status: number | undefined;
  readonly says: string;
}

/** What the server gave a tab, once all of it is there, or after a second. */
export async function whatArrived(): Promise<Arrived> {
  if (document.readyState === 'loading')
    await new Promise<unknown>((done) => {
      document.addEventListener('DOMContentLoaded', done);
      setTimeout(done, 1_000);
    });
  const [navigation] = performance.getEntriesByType('navigation');
  const status = navigation instanceof PerformanceNavigationTiming ? navigation.responseStatus : 0;
  return { address: location.href, status: status || undefined, says: document.body?.innerText.slice(0, 1_000) ?? '' };
}

/**
 * Fields that the browser itself does not accept after someone tried, with the words of its bubble ("Please fill out this
 * field"). The bubble is in no text and in no picture of the page.
 */
export function refusedFields(): { readonly field: string; readonly says: string }[] {
  const refused: { field: string; says: string }[] = [];
  const parts: (Document | ShadowRoot)[] = [document];
  for (const part of parts)
    for (const element of part.querySelectorAll('*')) {
      if (element.shadowRoot) parts.push(element.shadowRoot);
      if (!element.matches(':is(input, select, textarea):user-invalid')) continue;
      if (!(
        element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
      ))
        continue;
      const label = element.labels?.[0]?.innerText || element.ariaLabel || element.getAttribute('placeholder');
      refused.push({ field: (label || element.name || element.type).trim(), says: element.validationMessage });
    }
  return refused;
}
