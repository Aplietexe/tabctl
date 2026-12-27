import { typedPasswords } from '../passwords.ts';
import type { Tell } from './parts.ts';

/**
 * What password fields hold: at each change, and before the page is left. It is told in one line with what a script gets
 * out of the page, so it is known before that can say it. The one in guard.ts goes another way, comes later into a
 * document, and is needed for parts that a page keeps closed and for tabs that are let go.
 */
export function passwords(tell: Tell): void {
  const say = (text: string): void => tell('password', text);
  const changed = (event: Event): void => {
    const [field] = event.composedPath();
    if (!(field instanceof HTMLInputElement) || !field.value) return;
    if (field.type === 'password' || field.autocomplete.includes('password')) say(field.value);
  };
  const listen = (): void => ['input', 'change'].forEach((type) => addEventListener(type, changed, true));
  listen();
  // `document.open` takes them off.
  new MutationObserver(listen).observe(document, { childList: true });
  // A script or the page can have put one there without an event, and sends it off at once.
  navigation.addEventListener('navigate', ({ destination }) => {
    if (!destination.sameDocument) typedPasswords().forEach(say);
  });
}
