// Run in a page, in a script world of their own, and only read. Each is sent as text, so it uses nothing from outside.

/** What password fields hold now. `around`: also those of all frames in the tab that code of this one can reach. */
export function typedPasswords(where?: 'around' | null): readonly string[] {
  const typed: string[] = [];
  const parts: (Document | ShadowRoot)[] = [document];
  const windows = where && top ? [top] : [];
  for (const one of windows) {
    for (let i = 0; i < one.length; i++) windows.push(one[i]!);
    try {
      if (one.document !== document) parts.push(one.document);
    } catch {
      // it is of another site
    }
  }
  for (const part of parts)
    for (const element of part.querySelectorAll('*')) {
      if (element.shadowRoot) parts.push(element.shadowRoot);
      // In another frame the classes are others.
      if (element.localName !== 'input') continue;
      const { value, type, autocomplete } = element as HTMLInputElement;
      // Some pages show it on demand: then its type is another one.
      if (value && (type === 'password' || autocomplete.includes('password'))) typed.push(value);
    }
  return typed;
}
