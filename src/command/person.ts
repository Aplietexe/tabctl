// What only the person can do. An agent passes it on, so it is short, in simple English, and has nothing else in it.
import { browserLabel } from './browsers.ts';
import type { System } from '../os/system.ts';
import type { BrowserKind } from '../shared/names.ts';

export interface Left {
  readonly kind: System['kind'];
  readonly missing: ReadonlyMap<BrowserKind, readonly string[]>;
  readonly extension: string;
  readonly hasLogins: boolean;
  readonly command: string;
}

/** The folder starts with a dot, so the windows for choosing one do not show it. */
const HIDDEN: Readonly<Record<System['kind'], string>> = {
  linux: ' The folder is hidden: press Ctrl+L in the window that opens and paste it.',
  macos: ' The folder is hidden: press Command+Shift+G in the window that opens and paste it.',
  windows: '',
};

export function forPerson({ kind, missing, extension, hasLogins, command }: Left): string {
  const steps = [...missing].map(([browser, profiles]) => {
    const where = profiles.length > 1 ? `, in each profile that agents should use (${profiles.join(', ')})` : '';
    const own = [
      `In ${browserLabel[browser]}${where}:`,
      `   - Open ${browser}://extensions and switch on "Developer mode". It has to stay on.`,
      `   - Click "Load unpacked" and choose ${extension}.${HIDDEN[kind]}`,
      '   - Only if agents should also use private windows: click "Details" at tabctl and allow them there.',
    ];
    // Vivaldi comes with it off, and then it tells nobody that a page wanted to download something.
    if (browser === 'vivaldi')
      own.push(
        '   - In the settings of Vivaldi, under Downloads, "Save Files to Default Location Without Asking" has to be on.',
      );
    if (kind === 'macos') own.push('   - When macOS asks about the folder Downloads, click "Allow".');
    return own.join('\n');
  });
  const all = steps.length
    ? ['Only the person can do this, once:', ...steps.map((step, i) => `${i + 1}. ${step}`)]
    : ['The person has nothing to do.'];
  if (!hasLogins)
    all.push(
      '',
      'Only if agents should sign in to sites by themselves, the person also does this:',
      '- In 1Password, make a vault named tabctl and copy the logins for agents into it.',
      '- On 1password.com, under Developer, make a service account that can only read this vault, and copy its key.',
      `- Put the key into: ${command} setup --login-key. It is read from standard input, never from the command line.`,
    );
  return all.join('\n');
}
