// Runs in pages that a script has, in the extension's own script world: the page can see neither this code nor what it does.
//
// 1. Chrome cuts the debugger off as soon as a page holds a frame of another extension, such as a password manager's.
//    Those frames are emptied before they load. The page's document stays as it is: the element and its address remain,
//    only what is inside the frame goes.
// 2. What is typed into password fields is told to the program, so that it never appears in an answer.
export type GuardWorld = { tabctlLooks?: (rest: boolean) => void };
((world: GuardWorld) => {
  // Put in again when the browser refuses the debugger, so there is something to find.
  if (world.tabctlLooks) return world.tabctlLooks(false);

  const seen = new WeakSet<Node>();
  let resting = false;
  let emptied: WeakMap<HTMLIFrameElement, string> | undefined;

  function visit(frame: HTMLIFrameElement): void {
    const { src, contentWindow } = frame;
    if (!contentWindow || !src.startsWith('chrome-extension://')) return;
    try {
      if (!resting) {
        contentWindow.location.replace('about:blank');
        emptied ??= new WeakMap();
        emptied.set(frame, src);
      } else if (emptied?.get(frame) === src && !frame.hasAttribute('srcdoc')) {
        // Only a frame we emptied, still there and still blank. Leave the page and its history alone.
        const doc = frame.contentDocument;
        if (doc?.URL === 'about:blank' && !doc.body?.hasChildNodes()) contentWindow.location.replace(src);
      }
    } catch {
      // it is on its way out already
    }
  }

  function look(element: Element): void {
    if (element instanceof HTMLIFrameElement) visit(element);
    else if (element instanceof HTMLElement) {
      const root = chrome.dom.openOrClosedShadowRoot(element);
      if (root) watch(root);
    }
  }

  const observer = new MutationObserver((changes) => {
    if (resting) return;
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
    if (resting) return;
    for (const parent of [document.documentElement, document.body])
      for (const element of parent?.children ?? []) look(element);
  };
  world.tabctlLooks = (rest) => {
    const wasResting = resting;
    resting = rest;
    if (rest) {
      if (emptied) watch(document);
      emptied = undefined;
    } else if (wasResting) watch(document);
    else lookAgain();
  };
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
})(globalThis as GuardWorld);
