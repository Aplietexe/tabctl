// References to elements, such as e14, as Playwright's own script world notes them on its side of an element. The page
// sees nothing of that. These run in that world.

export interface Reference {
  readonly role: string;
  readonly name: string;
  readonly ref: string;
}
/** An element that has a reference. */
export type Noted = Element & { _ariaRef?: Reference };

/** The elements of this document that have one of these references. */
export function withReference(wanted: readonly string[]): Element[] {
  const refs = new Set(wanted);
  const found: Element[] = [];
  const search = (root: Document | ShadowRoot): void => {
    for (const element of root.querySelectorAll<Noted>('*')) {
      if (element._ariaRef && refs.has(element._ariaRef.ref)) found.push(element);
      if (element.shadowRoot) search(element.shadowRoot);
    }
  };
  search(document);
  return found;
}

/** Called on what `withReference` gave. When the document began says which one it is. */
export function describeReferences(this: Noted[]): { began: number; references: (Reference | undefined)[] } {
  return { began: performance.timeOrigin, references: this.map(({ _ariaRef }) => _ariaRef) };
}

/** Notes them again, in a new world of the same document. */
export function giveReferences(references: readonly Reference[], ...elements: (Noted | null)[]): void {
  elements.forEach((element, at) => {
    const reference = references[at];
    if (element && reference) element._ariaRef = reference;
  });
}
