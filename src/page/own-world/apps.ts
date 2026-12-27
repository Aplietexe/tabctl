// Links that open an app, when the page follows them by itself. The browser would ask the person, and its window keeps
// clicks from the page.
import type { Tell } from './parts.ts';

/** Whether an address belongs to an app, such as zoommtg: or mailto:, and not to anything that browsers show. */
export function opensApp(url: string): boolean {
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  return scheme !== undefined && !noApps().includes(scheme);
}
/** The browser shows these or refuses them, and asks nobody. */
export function noApps(): readonly string[] {
  return 'http https ws wss data blob about file filesystem javascript view-source devtools vivaldi chrome chrome-extension chrome-untrusted chrome-search chrome-error chrome-native chrome-distiller chrome-devtools chrome-guest'.split(
    ' ',
  );
}

export function apps(tell: Tell): void {
  // The page hears `navigateerror` of it, as when somebody presses Stop. The browser tells that to no other script world.
  navigation.addEventListener('navigate', (event) => {
    const { url } = event.destination;
    // In a tab of the person where no script acts, the browser asks them (relay/use.ts).
    const isTheirs = (globalThis as { tabctlActs?: boolean }).tabctlActs === false;
    if (isTheirs || !event.cancelable || !opensApp(url)) return;
    event.preventDefault();
    tell('app', url);
  });
  // The extension forbids frames to go to an app (extension/apps.ts), and the browser tells the page. Our world listens
  // before the page does.
  const ours = `frame-src ${noApps()
    .map((scheme) => `${scheme}:`)
    .join(' ')}`;
  addEventListener(
    'securitypolicyviolation',
    (event) => {
      if (event.originalPolicy.startsWith(ours)) event.stopImmediatePropagation();
    },
    true,
  );
}
