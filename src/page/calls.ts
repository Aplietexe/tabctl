// How a page calls a function that a script gave it. The browser has a way of its own for that, but puts it into new
// documents only while `Runtime.enable` is on, and a page can notice that. So the page's own script world speaks to ours,
// and ours to the program. Each half runs before the first script of the page.

/** In the page itself. `name`: what Playwright's script there calls, with one text. `link`: under it the two halves meet. */
export function speaks(name: string, link: string): void {
  // Not the document or the window: `document.open()` takes their listeners off.
  const way = new EventTarget();
  // As they are now: the page can change them later.
  const say = way.dispatchEvent.bind(way);
  const Word = CustomEvent;
  // The only thing of an event that both worlds get as the same object.
  dispatchEvent(new FocusEvent(link, { relatedTarget: way }));
  const call = (detail: string): void => void say(new Word(link, { detail }));
  Object.defineProperty(globalThis, name, { value: call, configurable: true, writable: true });
}

/** In our own script world, before the other half. */
export function hears(link: string): void {
  const { tabctlTell: tell } = globalThis as unknown as { tabctlTell: (what: string, more: string) => void };
  addEventListener(
    link,
    (event) => {
      event.stopImmediatePropagation();
      // At once, not by a message: the page can be gone right after its call.
      if (event instanceof FocusEvent)
        event.relatedTarget?.addEventListener(link, (word) => {
          if (word instanceof CustomEvent) tell('called', String(word.detail));
        });
    },
    true,
  );
}
