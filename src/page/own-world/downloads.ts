import type { Tell } from './parts.ts';

/**
 * What the page asks the browser to download through a link with `download`. The browser drops some of them and tells
 * nobody. An address can have the whole file in it, so only its beginning is told.
 */
export const downloads = (tell: Tell): void =>
  navigation.addEventListener('navigate', (event) => {
    // later, because a listener of the page can still call it off
    if (event.downloadRequest !== null)
      setTimeout(() => event.defaultPrevented || tell('download', event.destination.url.slice(0, 2_000)));
  });
