// What would open a window of the browser or of the system. Nobody looks at the tab, so it would wait there for ever.
import { Address, Exact, line, PageText } from '../answer.ts';
import type { Draft, Name, Said } from '../answer.ts';
import type { EarlyPermission } from '../channel.ts';
import { withoutLogin } from '../login-in-address.ts';
import type { Known } from './common.ts';

export type WindowFact = { readonly about: 'window'; readonly tab: Name } & (
  | { readonly is: 'app'; readonly address: string; readonly possiblePrompt?: true }
  | { readonly is: 'missed prompt' }
  | { readonly is: 'permission'; readonly permission: Permission }
  | { readonly is: 'possible permission'; readonly permission: EarlyPermission }
  /** `waits`: we could not confirm dismissal. Chrome may still be waiting. */
  | { readonly is: 'only a person'; readonly asks: ForPerson; readonly waits?: true }
  | { readonly is: 'printed'; readonly pdf: Known<{ readonly path: string }> }
  /** `true`: a script waited but could not answer. `no click`: Chrome blocked the chooser. */
  | { readonly is: 'wants a file'; readonly cannot?: true | 'no click' | 'save' | 'copy' }
  | { readonly is: 'early file request'; readonly what: 'file' | 'save'; readonly refused: boolean }
  /** With the newer file windows, a page can write to a file it was given. */
  | { readonly is: 'file written' | 'file deleted'; readonly name: string }
  | {
      readonly is: 'download held back';
      readonly name: string;
      readonly danger: string;
      readonly url: string | undefined;
    }
  | {
      readonly is: 'warning';
      readonly why: Warning;
      readonly address: string;
      readonly error: string;
      /** The page of before is there again. Of a new tab there was none, and it may have a warning too. */
      readonly asBefore: boolean;
    }
  | { readonly is: 'past warning' }
  | { readonly is: 'asks for a password'; readonly address: string }
  | { readonly is: 'proxy asks for a password'; readonly address: string; readonly proxy: string }
  /**
   * `isThere`: the tab shows its page. If not, `address` is where it was sent. `isKnown`: a refusal of the server would
   * be told.
   */
  | {
      readonly is: 'new tab';
      readonly opened: Name;
      readonly address: string;
      readonly isThere: boolean;
      readonly isKnown: boolean;
    }
  | { readonly is: 'popup closed'; readonly opened: Name }
  /** A new window stopped responding before tabctl could connect. `tab` is its replacement. */
  | { readonly is: 'opened again'; readonly address: string; readonly trouble: string | undefined }
  | { readonly is: 'no full screen' }
  /** Chrome put this tab to sleep, and the person has not gone back to it yet. */
  | { readonly is: 'no input'; readonly address: string }
);
export type Warning = keyof typeof WARNS_OF;
export const PERMISSIONS = ['location', 'notifications', 'camera', 'microphone', 'clipboard'] as const;
export type Permission = (typeof PERMISSIONS)[number];

const PERSON = {
  passkey: 'a passkey or security key',
  signin: 'the sign-in window of the browser ("Continue as…"). The normal sign-in of the site still works',
  screen: 'which screen or window to share',
  usb: 'which USB device to use',
  serial: 'which serial device to use',
  bluetooth: 'which Bluetooth device to use',
  payment: 'a payment in the window of the browser',
  share: 'which app to share something with',
  certificate: 'one of the personal certificates on this computer',
} as const;
export type ForPerson = keyof typeof PERSON;
export const isForPerson = (what: string): what is ForPerson => Object.hasOwn(PERSON, what);

const WARNS_OF = {
  certificate: ', because of its certificate',
  'no https': ', because it has no https',
  other: '',
} as const;

const DIRECT =
  'pastWarning connects directly from tabctl. Chrome may use a proxy or its own DNS and reach a different server.';

export function sayWindow(fact: WindowFact): readonly Draft[] {
  const { tab } = fact;
  switch (fact.is) {
    case 'app':
      if (fact.possiblePrompt)
        return [
          line`A redirect from ${tab} led to ${new Exact(fact.address)}. Chrome may have asked to open an app. Check the result before trying again. If clicks are blocked, use the site's web option in a new tab.`,
        ];
      return [
        line`The page in ${tab} wants to open an app. That was not done. You can open this address yourself: ${new Exact(fact.address)}`,
      ];
    case 'missed prompt':
      return [
        line`tabctl lost its connection to ${tab} and may have missed a browser prompt. Check the page and what already happened before repeating an action. If the tab is blocked, use a new tab.`,
      ];
    case 'permission':
      return [
        line`The page in ${tab} asks for permission: ${fact.permission}. Nobody sees that question, so it waits. To allow it for this site from now on: await chrome('contentSettings.${fact.permission}.set', {primaryPattern: new URL(page.url()).origin + '/*', setting: 'allow'}). That does not answer this request, so then load the page again.`,
      ];
    case 'possible permission': {
      const paste = fact.permission === 'clipboard';
      const what = paste ? 'read the clipboard' : 'use the camera or microphone';
      const setting = paste
        ? 'contentSettings.clipboard.set'
        : 'contentSettings.camera.set or contentSettings.microphone.set';
      return [
        line`The page in ${tab} may have asked for permission to ${what} as it loaded. tabctl did not grant access or retry. Verify the site and what the task needs first. Only if authorized, use chrome() with ${setting} for that site, then reload the page to try again. The setting stays in effect until changed.`,
      ];
    }
    case 'only a person':
      return [
        fact.waits
          ? line`The page in ${tab} asked for something only a person can answer: ${PERSON[fact.asks]}. If a window blocks clicks, check for unsaved work before reloading the page.`
          : line`The page in ${tab} asked for something only a person can answer, so it was told no: ${PERSON[fact.asks]}.`,
      ];
    case 'printed':
      return [line`The page in ${tab} printed. Nothing came out of a printer. ${pdf(fact.pdf)}`];
    case 'early file request': {
      const answer = fact.refused ? line`The page got Cancel.` : line`tabctl did not choose a file.`;
      return [
        fact.what === 'save'
          ? line`The page in ${tab} asked to save a file before tabctl was ready. ${answer} Start page.waitForEvent('download') before the page asks again. Use give(download) to get the file.`
          : line`The page in ${tab} asked for a file or folder before tabctl was ready. ${answer} Start page.waitForEvent('filechooser') before the page asks again, then use chooser.setFiles('/path').`,
      ];
    }
    case 'wants a file':
      if (fact.cannot === 'save')
        return [
          line`tabctl could not prepare a temporary file for the page in ${tab} to save. Check for a download before retrying. Keep the page open to preserve unsaved work.`,
        ];
      if (fact.cannot === 'copy')
        return [
          line`tabctl could not prepare a copy of the file or folder for the page in ${tab}. The original is unchanged. Try the page's regular file input if it has one.`,
        ];
      if (fact.cannot === 'no click')
        return [
          line`Chrome blocked the file chooser in ${tab} because the page asked without a real click. No file was selected. Use page.locator('input[type=file]').setInputFiles('/path') or start page.waitForEvent('filechooser') before page.click('…').`,
        ];
      return [
        fact.cannot
          ? line`The page in ${tab} asked for a file or folder and got none. Your script waited for it, but could not get this one: a frame asked, or the page had kept the function of the browser from before. For a frame, open its address in a tab of its own. Else listen for 'filechooser' and 'download' first, then load the page again.`
          : line`The page in ${tab} asked for a file or folder. No window opened, and it got none. To give it one: const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('…')]); await chooser.setFiles('/path'). If it wants to save one, wait for 'download' in the same way.`,
      ];
    case 'file written':
      return [
        line`The page in ${tab} saved the file ${new PageText(fact.name)}. That comes out as a download. The file it was given is unchanged.`,
      ];
    case 'file deleted':
      return [
        line`The page in ${tab} deleted ${new PageText(fact.name)} from its copy of the folder. The folder it was given is unchanged.`,
      ];
    case 'download held back':
      return [
        line`The browser holds back the download ${new PageText(fact.name)} from ${tab} as dangerous, with the reason ${new PageText(fact.danger, 60)}. ${anyway(fact.url)}`,
      ];
    case 'warning': {
      const now = fact.asBefore ? line`went back to where it was` : line`is blank now`;
      return [
        line`The browser shows a warning instead of ${new Address(fact.address)}${WARNS_OF[fact.why]}: ${new PageText(fact.error)}. ${tab} ${now}. To go on anyway, for this tab and host only: open("${new Address(fact.address)}", {pastWarning: true}). ${DIRECT}`,
      ];
    }
    case 'past warning':
      return [line`In ${tab}, ${DIRECT}`];
    case 'asks for a password':
      return [
        line`The server of ${new Address(fact.address)} asks for a name and a password. tabctl chose Cancel so ${tab} would not wait for a person. This can override another extension's answer. To send them, open this address once with both in front of the host, and then without: open(${new Exact(withLogin(fact.address))}). The browser remembers them until it is closed.`,
      ];
    case 'proxy asks for a password':
      return [
        line`${tab} got no answer from ${new Address(fact.address)}: the proxy server ${new PageText(fact.proxy)}, through which this browser goes there, asks for a name and a password. The site has nothing to do with it. Only the person can give them, in a window of the browser: ask them to open that address.`,
      ];
    case 'new tab':
      return [
        fact.isThere
          ? line`The page in ${tab} opened a new tab: ${fact.opened}, at ${new Address(fact.address)}`
          : line`The page in ${tab} opened a new tab: ${fact.opened}. It does not show ${new Address(fact.address)} so far.`,
        ...(fact.isThere && !fact.isKnown ? [line`Whether the server refused that is not known yet.`] : []),
      ];
    case 'popup closed':
      return [line`The window ${fact.opened} that ${tab} opened has already closed.`];
    case 'opened again':
      return [
        fact.trouble === undefined
          ? line`A window stood still while it was loading. Its page has been opened again in ${tab} at ${new Address(fact.address)}. What it did before may have happened twice.`
          : line`A window stood still while it was loading. Opening ${new Address(fact.address)} again in ${tab} failed with ${new PageText(fact.trouble)}. Check the tab before trying again.`,
      ];
    case 'no full screen':
      return [
        line`The page in ${tab} asked for full screen and the browser refused, because the tab is not in front. The page goes on without it.`,
      ];
    case 'no input':
      return [
        line`Nothing was clicked or typed in ${tab}: Chrome had put this tab to sleep. Its page is loaded again and can be read, but takes no clicks and no keys until the person has gone to it. To act there now, use a tab of your own: open("${new Address(fact.address)}")`,
      ];
  }
}

function pdf(made: Extract<WindowFact, { is: 'printed' }>['pdf']): Said {
  if (made === 'pending') return line`A PDF of it is still being made.`;
  if (made === 'unknown') return line`A PDF of it could not be made. To make one of the page as it is now: page.pdf()`;
  return line`What would have been printed is in ${new Exact(made.known.path)}.`;
}

/** With words where the agent puts its own. */
const withLogin = (address: string): string =>
  withoutLogin(address)
    .replace(/[?#].*$/s, '')
    .replace('://', '://name:password@');

const anyway = (url: string | undefined): Said =>
  url && /^https?:/.test(url)
    ? line`Only a person can release it there. To get it anyway: await (await context.request.get("${new Address(url)}")).body()`
    : line`Only a person can release it there.`;
