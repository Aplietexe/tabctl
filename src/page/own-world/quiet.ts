// A link that opens a new tab, when an agent follows it. Chrome brings the window of a page to the front when that opens
// something after a click, on a Mac also over other apps, and no extension can keep it from that. Without a click it does not
// (Chrome 159, `MaybeBlockPopupOrGetDelegate`). So the page hears the click as always, and then its link is followed from here
// as with Command or Ctrl, after the click was used up. Chrome uses it up too when it opens a tab.

/** What the program asks for in this world, right before it presses. */
export interface Quiet {
  /** Whether such a link is at this point, or has the keyboard. Also in frames of the same site. */
  tabctlLinkAt?: (x?: number, y?: number) => boolean;
  /** The next click there is an agent's, if it comes before then. Nobody else's is touched. */
  tabctlArms?: (until: number) => void;
}

export function quietLinks(): void {
  const here = globalThis as Quiet;
  let armedUntil = 0;
  /** The frame that has the link that was found last. */
  let inner: Quiet | undefined;
  here.tabctlArms = (until) => (inner?.tabctlArms ? inner.tabctlArms(until) : void (armedUntil = until));
  const isMac = navigator.platform.startsWith('Mac');
  type Link = HTMLAnchorElement | HTMLAreaElement;
  const isLink = (one: unknown): one is Link =>
    (one instanceof HTMLAnchorElement || one instanceof HTMLAreaElement) && one.hasAttribute('href');

  /** Those that need the page they come from, or that go into a tab with a name, are followed by Chrome itself. */
  function opensTab(link: Link, { ctrlKey = false, metaKey = false, shiftKey = false, altKey = false } = {}): boolean {
    if (!/^https?:$/.test(link.protocol) || link.hasAttribute('download') || shiftKey || altKey) return false;
    if (isMac ? metaKey : ctrlKey) return true;
    const target = link.target || document.querySelector<HTMLBaseElement>('base[target]')?.target || '';
    return target.toLowerCase() === '_blank' && !link.relList.contains('opener');
  }

  const around = (one: Element | null): Link | undefined => {
    for (let at: Node | null = one; at; at = at.parentNode ?? (at as Partial<ShadowRoot>).host ?? null)
      if (isLink(at)) return at;
    return undefined;
  };
  here.tabctlLinkAt = (x, y) => {
    inner = undefined;
    let found: Element | null = null;
    for (let root: Document | ShadowRoot | null = document; root;) {
      const next: Element | null = x === undefined ? root.activeElement : root.elementFromPoint(x, y!);
      if (!next || next === found) break;
      found = next;
      root = next.shadowRoot;
    }
    if (found instanceof HTMLIFrameElement && found.contentDocument) {
      const { left, top } = found.getBoundingClientRect();
      const at = x === undefined ? [] : [x - left - found.clientLeft, y! - top - found.clientTop];
      inner = found.contentWindow as Quiet;
      return inner.tabctlLinkAt?.(...at) ?? false;
    }
    const link = around(found);
    // With which keys it will be pressed is known only then.
    return link !== undefined && (opensTab(link) || opensTab(link, { ctrlKey: true, metaKey: true }));
  };

  /** False: Chrome has to follow it itself. */
  function follow(link: Link): boolean {
    // Uses up the click, and shows nothing: a field for text has no list to pick from.
    try {
      document.createElement('input').showPicker();
    } catch {
      return false;
    }
    if (navigator.userActivation.isActive) return false;
    // In no document, so nothing of the page hears of it.
    const own = document.createElement('a');
    own.href = link.href;
    own.target = '_blank';
    own.rel = link.rel;
    own.referrerPolicy = link.referrerPolicy;
    own.ping = link.ping;
    own.dispatchEvent(new MouseEvent('click', { cancelable: true, view: window, ctrlKey: !isMac, metaKey: isMac }));
    return true;
  }

  addEventListener(
    'click',
    (click) => {
      if (!click.isTrusted || Date.now() > armedUntil) return;
      armedUntil = 0;
      const path = click.composedPath();
      const link = path.find(isLink);
      if (!link || !opensTab(link, click)) return;
      // Behind all that the page listens with, where the click ends: at the window, or where the page stops it.
      const ends = (event: Event): void => {
        if (event !== click || !(event.cancelBubble || event.currentTarget === window)) return;
        for (const at of path) at.removeEventListener('click', ends);
        if (!event.defaultPrevented && follow(link)) event.preventDefault();
      };
      for (const at of path) at.addEventListener('click', ends);
    },
    true,
  );
}
