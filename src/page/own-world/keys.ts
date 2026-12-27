/**
 * Whether the page hears what is typed, for relay/keyboard.ts: Vivaldi can give the keyboard to another tab at any moment.
 * A page that must be deaf gets none of it. This is the first of all listeners, so the page cannot tell.
 *
 * `tabctlKeys(deafFor, isText)` gives how many events it has heard, those of Shift apart, or null where one could come
 * without being heard here. Without `deafFor` it hears or not as before.
 */
export interface Heard {
  /** Shift goes out right before a capital letter and right after it, and can arrive where the letter does not. */
  readonly shift: number;
  readonly rest: number;
  /** How often the focus came to this document or left it, such as from a card number into a frame with the next field. */
  readonly moved: number;
}
/** The frame that has the focus hears it, not this document. */
export interface InFrame {
  readonly isInFrame: true;
  readonly moved: number;
}
export function keys(): void {
  const here = globalThis as {
    tabctlCameFirst?: true | undefined;
    tabctlKeys?: (deafFor?: number, isText?: boolean) => Heard | InFrame | null;
  };
  const TAKES_MS = 100;
  const heard = { shift: 0, rest: 0, moved: 0 };
  let deafUntil = 0;
  let isDeafToText = false;
  let ending: ReturnType<typeof setTimeout> | undefined;
  const hear = (event: Event): void => {
    if (!event.isTrusted) return;
    // A page that is stuck gets a key late, but it says when that was pressed. A text says when the page took it.
    const isDeaf = event.timeStamp < deafUntil || (event.type === 'beforeinput' && isDeafToText);
    // While we are connected every page counts as visible. In one that is not, nobody types.
    if (isDeaf || document.visibilityState === 'hidden') {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    heard[event instanceof KeyboardEvent && event.key === 'Shift' ? 'shift' : 'rest']++;
    // The letter that it writes comes right behind.
    if (event.type === 'keydown') isDeafToText = false;
  };
  const move = ({ target, isTrusted }: Event): void => {
    if (isTrusted && target === globalThis) heard.moved++;
  };
  const beDeaf = (ms: number): void => {
    deafUntil = ms && performance.now() + ms;
    isDeafToText = ms > 0;
    clearTimeout(ending);
    // If the page was stuck then, it takes the text that waited before this ends.
    if (ms) ending = setTimeout(() => (ending = setTimeout(() => void (isDeafToText = false), TAKES_MS)), ms);
  };
  // Somebody wants to type right here. After a touch it comes late, when others may be typing already.
  const hearAgain = (event: Event & { sourceCapabilities?: { firesTouchEvents: boolean } | null }): void => {
    if (event.isTrusted && !event.sourceCapabilities?.firesTouchEvents) beDeaf(0);
  };
  const sign = String(Math.random());
  let isListening = false;
  const listens = (): void => void (isListening = true);
  const listen = (): void => {
    for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput']) addEventListener(type, hear, true);
    for (const type of ['blur', 'focus']) addEventListener(type, move, true);
    addEventListener('mousedown', hearAgain, true);
    addEventListener(sign, listens);
  };
  listen();

  const takesText = (at: Element | null): boolean => {
    if (at instanceof HTMLTextAreaElement) return !at.readOnly && !at.disabled;
    if (at instanceof HTMLInputElement)
      return !at.readOnly && !at.disabled && /^(text|search|url|tel|email|password|number)$/.test(at.type);
    return at instanceof HTMLElement && at.isContentEditable;
  };
  /**
   * Of a part that is closed to scripts only the element around it is known, and in it a frame can have the focus. That
   * element does not have it then, or could not have it by itself.
   */
  const isClosed = (at: Element | null): boolean =>
    at instanceof HTMLElement &&
    at !== document.body &&
    !at.shadowRoot &&
    ((document.hasFocus() && !at.matches(':focus')) ||
      (at.tabIndex < 0 && !at.hasAttribute('tabindex') && !at.isContentEditable));
  here.tabctlKeys = (deafFor, isText = false) => {
    if (deafFor !== undefined) beDeaf(deafFor);
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    if (at?.matches('iframe, frame, embed, object, fencedframe')) return { isInFrame: true, moved: heard.moved };
    isListening = false;
    dispatchEvent(new Event(sign));
    // `document.open` takes all listeners off. From now on others can come before ours.
    if (!isListening) {
      here.tabctlCameFirst = undefined;
      listen();
    }
    const isPdf = document.contentType === 'application/pdf';
    // The listeners of a page that was there before us come first, and can keep an event from ours.
    if (!here.tabctlCameFirst || isPdf || isClosed(at) || (isText && !takesText(at))) return null;
    return { ...heard };
  };
}
