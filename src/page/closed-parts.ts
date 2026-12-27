// Runs in Playwright's own script world, which has its own Element. The page's is not touched.

/**
 * Parts of the page that it keeps closed to scripts, as the debugger gives them, are from now on like the open ones for
 * everything that runs in this world.
 */
export function openParts(...closed: readonly ShadowRoot[]): void {
  type World = typeof globalThis & { tabctlParts?: WeakMap<Element, ShadowRoot> };
  const world = globalThis as World;
  const known = world.tabctlParts ?? new WeakMap<Element, ShadowRoot>();
  for (const part of closed) known.set(part.host, part);
  if (world.tabctlParts) return;
  world.tabctlParts = known;

  const own = (of: object, name: string) => Object.getOwnPropertyDescriptor(of, name);
  const partOf = own(Element.prototype, 'shadowRoot');
  Object.defineProperty(Element.prototype, 'shadowRoot', {
    configurable: true,
    get(this: Element) {
      return (partOf?.get?.call(this) as ShadowRoot | null) ?? known.get(this) ?? null;
    },
  });
  for (const kind of [Element, Text]) {
    const slotOf = own(kind.prototype, 'assignedSlot');
    Object.defineProperty(kind.prototype, 'assignedSlot', {
      configurable: true,
      get(this: Element | Text) {
        const slot = slotOf?.get?.call(this) as HTMLSlotElement | null;
        const part = slot || !this.parentElement ? undefined : known.get(this.parentElement);
        if (!part) return slot;
        return [...part.querySelectorAll('slot')].find((one) => one.assignedNodes().includes(this)) ?? null;
      },
    });
  }
}
