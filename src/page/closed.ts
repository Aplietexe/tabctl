/**
 * What browsers show in a small window of its own: their menu, the options of a list, the pickers of dates and colours.
 * Vivaldi shows those of any tab over the one in front, where they take the person's clicks and keys. This keeps them
 * closed for one click or key, the agent's next.
 *
 * The listeners are added right before it, so they come after all of the page's own. The page's own menus work, and it
 * cannot tell.
 */
export function keepClosed(): void {
  // Of those that do not fire now, none may be left for the person's own click.
  const how = { once: true, signal: AbortSignal.timeout(2_000) };
  const shows = (event: Event): HTMLElement | null => {
    const [at] = event.composedPath();
    if (!(at instanceof Element) || event.defaultPrevented) return null;
    const inside = at.closest<HTMLElement>(
      'select:not([multiple]), input:is([type="color"], [type="date"], [type="time"], [type="month"], [type="week"], [type="datetime-local"])',
    );
    return inside instanceof HTMLSelectElement && inside.size > 1 ? null : inside;
  };
  addEventListener('contextmenu', (event) => event.preventDefault(), how);
  addEventListener(
    'mousedown',
    (event) => {
      const list = shows(event);
      if (!(list instanceof HTMLSelectElement)) return;
      event.preventDefault();
      list.focus();
    },
    how,
  );
  addEventListener('click', (event) => shows(event)?.matches('input') && event.preventDefault(), how);
  addEventListener(
    'keydown',
    (event) => {
      const opens = event.altKey ? event.key.startsWith('Arrow') : [' ', 'Enter', 'F4'].includes(event.key);
      const onMac = navigator.platform.startsWith('Mac') && event.key.startsWith('Arrow');
      if ((opens || onMac) && shows(event)) event.preventDefault();
    },
    how,
  );
}
