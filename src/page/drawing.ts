// Whether a page draws. None of this runs in the page's own script world.

/** In our own world: whether the page draws within `ms`. One that nobody looks at may do so seldom or not at all. */
export const draws = (ms: number): Promise<boolean> =>
  new Promise((done) => {
    requestAnimationFrame(() => done(true));
    setTimeout(() => done(false), ms);
  });

/**
 * In Playwright's own world. Playwright waits for the page to draw before it clicks. A tab that nobody looks at draws
 * seldom, and in Vivaldi sometimes not at all. In this world a drawing that does not come counts as done after 30 ms.
 *
 * In a frame not before the first one: until then the mouse goes past it, to what is behind. A frame out of sight is
 * never drawn, and has to be moved into sight by Playwright.
 */
export function drawAnyway(): void {
  const draw = globalThis.requestAnimationFrame.bind(globalThis);
  const later = globalThis.setTimeout.bind(globalThis);
  const isThere = (): boolean =>
    window === top || performance.getEntriesByType('paint').length > 0 || performance.now() > 2_000;
  globalThis.requestAnimationFrame = (done) => {
    let waits = true;
    const once = (): void => {
      if (!waits || !isThere()) return;
      waits = false;
      done(performance.now());
    };
    const anyway = (): void => {
      once();
      if (waits) later(anyway, 30);
    };
    later(anyway, 30);
    return draw(once);
  };
}
