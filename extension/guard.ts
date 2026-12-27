// Runs in pages that a script has, in the extension's own script world: the page can see neither this code nor what it does.
//
// 1. Chrome cuts the debugger off as soon as a page holds a frame of another extension, such as a password manager's.
//    Those frames are emptied before they load. The page's document stays as it is: the element and its address remain,
//    only what is inside the frame goes.
// 2. What is typed into password fields is told to the program, so that it never appears in an answer.
((world: { tabctlLooks?: () => void; tabctlRests?: boolean }) => {
  world.tabctlRests = false;
  // Put in again when the browser refuses the debugger, so there is something to find.
  if (world.tabctlLooks) return world.tabctlLooks();

  const seen = new WeakSet<Node>();

  function empty(frame: HTMLIFrameElement): void {
    if (world.tabctlRests || !frame.src.startsWith('chrome-extension://')) return;
    try {
      frame.contentWindow?.location.replace('about:blank');
    } catch {
      // it is on its way out already
    }
  }

  function look(element: Element): void {
    if (element instanceof HTMLIFrameElement) empty(element);
    else if (element instanceof HTMLElement) {
      const root = chrome.dom.openOrClosedShadowRoot(element);
      if (root) watch(root);
    }
  }

  const observer = new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === 'attributes') look(change.target as Element);
      for (const node of change.addedNodes)
        if (node instanceof Element) {
          look(node);
          for (const inside of node.querySelectorAll('*')) look(inside);
        }
    }
  });

  /** Also what was looked at before: a frame that was emptied while it still loaded fills again. */
  function watch(root: Document | ShadowRoot): void {
    if (!seen.has(root)) {
      seen.add(root);
      observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    }
    for (const element of root.querySelectorAll('*')) look(element);
  }
  watch(document);

  // Nobody tells an observer of a shadow root that an element gets later. Extensions put such elements directly into the
  // body or beside it, mostly when a field is used.
  const lookAgain = () => {
    for (const parent of [document.documentElement, document.body])
      for (const element of parent?.children ?? []) look(element);
  };
  world.tabctlLooks = lookAgain;
  addEventListener('focusin', () => [0, 20, 60, 150, 400].forEach((ms) => setTimeout(lookAgain, ms)), true);

  function typedInto(event: Event): EventTarget | null | undefined {
    let field = event.composedPath()[0];
    while (field instanceof HTMLElement) {
      const inside: Element | null | undefined = chrome.dom.openOrClosedShadowRoot(field)?.activeElement;
      if (!inside) break;
      field = inside;
    }
    return field;
  }
  const typed = (event: Event) => {
    const field = typedInto(event);
    if (!(field instanceof HTMLInputElement) || !field.value) return;
    if (field.type === 'password' || field.autocomplete.includes('password'))
      chrome.runtime.sendMessage({ password: field.value }).catch(() => {});
  };
  addEventListener('input', typed, true);
  addEventListener('change', typed, true);
})(globalThis as { tabctlLooks?: () => void; tabctlRests?: boolean });
