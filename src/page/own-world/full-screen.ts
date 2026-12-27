import type { Tell } from './parts.ts';

/**
 * A page that a click told to fill the screen and that the browser refused, as it does in a tab behind. The page hears it
 * by this event too. Without a click the browser would say no to a person as well.
 */
export function fullScreen(tell: Tell): void {
  const refused = ({ isTrusted }: Event): void => {
    if (isTrusted && navigator.userActivation.hasBeenActive) tell('no full screen');
  };
  for (const name of ['fullscreenerror', 'webkitfullscreenerror']) addEventListener(name, refused, true);
}
