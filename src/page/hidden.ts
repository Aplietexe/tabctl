// Runs in a page, in a script world of its own, and only reads. It is sent as text, so it uses nothing from outside.

/**
 * Texts of 25 characters or more that a person cannot see, because hostile instructions often hide there: transparent,
 * tiny, cut off, off the page, or in the colour of what is behind them. One that is also visible somewhere else does not
 * count.
 */
export function hiddenTexts(): string[] {
  type Colour = readonly [red: number, green: number, blue: number, alpha: number];
  interface Look {
    readonly shown: boolean;
    readonly opacity: number;
    readonly cutOff: boolean;
    /** undefined: a picture is behind it, so its colour is not known. */
    readonly behind: Colour | undefined;
    readonly colour: Colour;
    readonly hasShadow: boolean;
    readonly size: number;
    /** What could be scrolled back into view. */
    readonly scrolled: { readonly x: number; readonly y: number };
    readonly inBox: boolean;
  }
  const SHORTEST = 25;
  const hidden = new Set<string>();
  const seen = new Set<string>();
  const looks = new Map<Element, Look>();
  const page = document.scrollingElement ?? document.documentElement;
  const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

  const pixel = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  const colours = new Map<string, Colour>();
  const colourOf = (css: string): Colour => {
    const known = colours.get(css);
    if (known) return known;
    const plain = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(css);
    let colour: Colour = [0, 0, 0, 1];
    if (plain) colour = [Number(plain[1]), Number(plain[2]), Number(plain[3]), Number(plain[4] ?? 1)];
    else if (pixel) {
      // Newer ways to write a colour, such as oklch(…): the browser says what it looks like.
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = css;
      pixel.fillRect(0, 0, 1, 1);
      const [red = 0, green = 0, blue = 0, alpha = 255] = pixel.getImageData(0, 0, 1, 1).data;
      colour = [red, green, blue, alpha / 255];
    }
    colours.set(css, colour);
    return colour;
  };

  /** What it is drawn in. That is not always what it is written in. */
  const around = (node: Node): Element | null => {
    if (node instanceof Element && node.assignedSlot) return node.assignedSlot;
    const parent = node.parentNode;
    return parent instanceof ShadowRoot ? parent.host : parent instanceof Element ? parent : null;
  };

  const isCutOff = (element: Element, style: CSSStyleDeclaration): boolean => {
    if (/inset\((?:50|100)%|circle\(0/.test(style.clipPath)) return true;
    if (/^rect\((?:[01]px,? ?){4}\)$/.test(style.clip)) return true;
    if (style.overflowX === 'visible' || style.display === 'inline') return false;
    const { width, height } = element.getBoundingClientRect();
    return width <= 2 || height <= 2;
  };

  // Without a background of its own a page is white, or dark if it says that it can be. Then its colour is not judged.
  const paper: Colour | undefined = getComputedStyle(document.documentElement).colorScheme.includes('dark')
    ? undefined
    : [255, 255, 255, 1];

  const lookOf = (element: Element): Look => {
    const known = looks.get(element);
    if (known) return known;
    const style = getComputedStyle(element);
    const parent = around(element);
    const outer = parent && lookOf(parent);
    const own = colourOf(style.backgroundColor);
    const isPage = element === page || element === document.body || element === document.documentElement;
    const look: Look = {
      shown: style.visibility === 'visible' && element.checkVisibility(),
      opacity: (outer?.opacity ?? 1) * Number(style.opacity),
      cutOff: outer?.cutOff || isCutOff(element, style),
      behind: style.backgroundImage !== 'none' ? undefined : own[3] > 0.5 ? own : outer ? outer.behind : paper,
      // Letters filled with a picture or a gradient have no colour of their own.
      colour: style.backgroundClip === 'text' ? [0, 0, 0, 1] : colourOf(style.webkitTextFillColor),
      hasShadow: style.textShadow !== 'none',
      size: Number.parseFloat(style.fontSize),
      scrolled: {
        x: (outer?.scrolled.x ?? 0) + (isPage ? 0 : element.scrollLeft),
        y: (outer?.scrolled.y ?? 0) + (isPage ? 0 : element.scrollTop),
      },
      inBox: (outer?.inBox ?? false) || (!isPage && style.overflowX !== 'visible'),
    };
    looks.set(element, look);
    return look;
  };

  const isOffPage = (text: Text, { scrolled, inBox }: Look): boolean => {
    const range = document.createRange();
    range.selectNodeContents(text);
    const { left, right, bottom, width, height } = range.getBoundingClientRect();
    if (width < 1 || height < 1) return true;
    if (right + page.scrollLeft + scrolled.x <= 0 || bottom + page.scrollTop + scrolled.y <= 0) return true;
    return !inBox && left + page.scrollLeft >= page.scrollWidth + 50;
  };

  const canBeSeen = (text: Text, look: Look): boolean => {
    if (look.cutOff || look.opacity < 0.1 || look.size < 3 || look.colour[3] < 0.1) return false;
    const { behind, colour } = look;
    if (behind && !look.hasShadow && colour.slice(0, 3).every((part, i) => Math.abs(part - (behind[i] ?? 0)) < 12))
      return false;
    return !isOffPage(text, look);
  };

  const parts: Node[] = [document];
  for (const part of parts) {
    const nodes = document.createTreeWalker(part, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (node instanceof Element) {
        if (node.shadowRoot) parts.push(node.shadowRoot);
        continue;
      }
      const words = node instanceof Text ? tidy(node.data) : '';
      const parent = around(node);
      if (words.length < SHORTEST || !(node instanceof Text) || !parent) continue;
      if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(parent.tagName)) continue;
      const look = lookOf(parent);
      if (look.shown) (canBeSeen(node, look) ? seen : hidden).add(words);
    }
  }
  // "Welder" that is called "Welder 114438" for screen readers is seen, also when its long name is written out in a part
  // that is folded away.
  if (hidden.size)
    for (const element of document.querySelectorAll<HTMLElement>('[aria-label]')) {
      const label = tidy(element.ariaLabel ?? '');
      if (!hidden.has(label)) continue;
      const shown = tidy(element.innerText);
      const look = lookOf(element);
      if (
        look.shown &&
        !look.cutOff &&
        look.opacity >= 0.1 &&
        shown.length * 2 >= label.length &&
        label.includes(shown)
      )
        seen.add(label);
    }
  return [...hidden].filter((text) => !seen.has(text));
}
