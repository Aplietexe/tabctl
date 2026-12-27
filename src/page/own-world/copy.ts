// The page as it is at this moment, as one text without scripts, to be printed in another tab. Sent into our own script
// world. It writes nothing to the page and asks the network for nothing.

export function copy(): string {
  // Nothing in this document runs or loads, and elements that the page made its own kind of stay plain ones.
  const paper = document.implementation.createHTMLDocument('');
  /** By name: an element of a frame is not of the classes that this world of the page has. */
  const is = <K extends keyof HTMLElementTagNameMap>(node: Element, name: K): node is HTMLElementTagNameMap[K] =>
    node.localName === name && node.namespaceURI === 'http://www.w3.org/1999/xhtml';
  /** Points of pictures that are written out, so that a page full of photos does not take seconds. */
  let points = 8_000_000;

  function pictureOf(from: CanvasImageSource, width: number, height: number): string | undefined {
    if (!width || !height || (points -= width * height) < 0) return undefined;
    const canvas = paper.createElement('canvas');
    Object.assign(canvas, { width, height });
    try {
      canvas.getContext('2d')?.drawImage(from, 0, 0, width, height);
      return width * height < 250_000 ? canvas.toDataURL() : canvas.toDataURL('image/webp', 0.9);
    } catch {
      // from another site: the browser gives its points to nobody
      return undefined;
    }
  }

  /** In place of something that only a script can fill. */
  function drawn(from: HTMLCanvasElement | HTMLVideoElement, clone: Element, width: number, height: number): void {
    const image = paper.createElement('img');
    for (const { name, value } of clone.attributes) if (name !== 'src') image.setAttribute(name, value);
    const src = pictureOf(from, width, height) ?? (is(from, 'video') ? from.poster : '');
    const box = from.getBoundingClientRect();
    image.setAttribute('style', `${clone.getAttribute('style') ?? ''};width:${box.width}px;height:${box.height}px`);
    if (src) image.src = src;
    clone.replaceWith(image);
  }

  const isImport = (rule: CSSRule): rule is CSSImportRule => 'styleSheet' in rule;
  /** What is in force, also what a script put there. Undefined for a sheet of another site, which only the browser reads. */
  function rulesOf(sheet: CSSStyleSheet): string | undefined {
    if (sheet.disabled) return '';
    try {
      return [...sheet.cssRules]
        .map((rule) => {
          if (!isImport(rule)) return rule.cssText;
          const inside = rule.styleSheet && rulesOf(rule.styleSheet);
          return inside ? `@media ${rule.media.mediaText || 'all'} { ${inside} }` : rule.cssText;
        })
        .join('\n')
        .replace(/url\("((?:[^"\\]|\\.)*)"\)/g, (whole, at: string) => {
          const to = /^(#|data:)/.test(at) ? null : URL.parse(at, sheet.href ?? document.baseURI);
          return to ? `url("${to.href}")` : whole;
        });
    } catch {
      return undefined;
    }
  }
  function sheet(text: string, media = ''): HTMLStyleElement {
    const style = paper.createElement('style');
    if (media) style.media = media;
    style.textContent = text;
    return style;
  }

  function field(from: Element, clone: Element): void {
    if (is(from, 'input')) {
      const { type, value } = from;
      clone.toggleAttribute('checked', from.checked);
      if (type === 'password') clone.setAttribute('value', '•'.repeat(value.length));
      else if (type !== 'file') clone.setAttribute('value', value);
    } else if (is(from, 'textarea')) clone.textContent = from.value;
    else if (is(from, 'option')) clone.toggleAttribute('selected', from.selected);
  }

  /** `from` is in the page, `clone` the same element in the copy. */
  function one(from: Element, clone: Element): void {
    field(from, clone);
    if (/^(script|noscript|base|source)$/i.test(from.localName) || (is(from, 'meta') && from.httpEquiv)) clone.remove();
    else if (is(from, 'style') || is(from, 'link')) {
      const rules = from.sheet && rulesOf(from.sheet);
      if (rules !== null && rules !== undefined) clone.replaceWith(sheet(rules, from.media));
    } else if (is(from, 'canvas')) drawn(from, clone, from.width, from.height);
    else if (is(from, 'video')) drawn(from, clone, from.videoWidth, from.videoHeight);
    else if (is(from, 'img')) {
      const src = from.currentSrc && pictureOf(from, from.naturalWidth, from.naturalHeight);
      for (const name of ['srcset', 'sizes', 'loading']) clone.removeAttribute(name);
      if (from.currentSrc) clone.setAttribute('src', src || from.currentSrc);
    } else if (is(from, 'iframe')) {
      clone.removeAttribute('src');
      // null for one of another site
      const inside = from.contentDocument;
      if (inside) clone.setAttribute('srcdoc', whole(inside));
    }
    if (from.shadowRoot) {
      const template = paper.createElement('template');
      template.setAttribute('shadowrootmode', 'open');
      children(from.shadowRoot, template.content);
      clone.prepend(template);
    }
  }

  function children(from: Document | ShadowRoot, to: ParentNode): void {
    to.append(
      ...[...from.childNodes].filter(({ nodeType }) => nodeType !== 10).map((node) => paper.importNode(node, true)),
    );
    const all = [...from.querySelectorAll('*')];
    const clones = [...to.querySelectorAll('*')];
    all.forEach((element, at) => {
      const clone = clones[at];
      if (clone) one(element, clone);
    });
    (to.querySelector('head') ?? to).append(
      ...from.adoptedStyleSheets.map((adopted) => sheet(rulesOf(adopted) ?? '', adopted.media.mediaText)),
    );
  }

  function whole(from: Document): string {
    const to = paper.createElement('template');
    children(from, to.content);
    const base = paper.createElement('base');
    base.href = from.baseURI;
    to.content.querySelector('head')?.prepend(base);
    return `${from.doctype ? '<!doctype html>' : ''}${to.innerHTML}`;
  }
  return whole(document);
}
