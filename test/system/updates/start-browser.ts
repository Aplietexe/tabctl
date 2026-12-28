// Runs as a person of the test: starts their browser with a screen of its own, and stays for as long as it does.
//   node start-browser.ts <address, or nothing to get the last tabs back>
import { cpSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { Browser } from '../../end-to-end/support/browser.ts';
import { Display, plainEnv } from '../../end-to-end/support/system.ts';

const address = process.argv[2];
if (process.argv.length > 3 || (address !== undefined && !URL.canParse(address)))
  throw Error('Usage: node start-browser.ts [url]');
const home = homedir();
const folder = path.join(home, 'browser');
// `tabctl setup` has registered the program in the browser's usual folder. There no test may look into the browser.
const usual = path.join(home, '.config', 'google-chrome', 'NativeMessagingHosts');
cpSync(usual, path.join(folder, 'NativeMessagingHosts'), { recursive: true });

const display = await Display.start();
const browser = await Browser.start(
  {
    folder,
    profileName: 'Main',
    downloads: path.join(home, 'downloads'),
    extensions: [
      path.join(home, '.tabctl/extension'),
      path.join(import.meta.dirname, '../../end-to-end/support/other-extension'),
    ],
    env: { ...plainEnv(), HOME: home, DISPLAY: display.name },
    args: [],
  },
  address,
);
const { webSocketDebuggerUrl } = (await (await fetch(`${browser.address}/json/version`)).json()) as {
  webSocketDebuggerUrl: string;
};
browser.process.once('exit', () => {
  display.stop();
  process.exit();
});
console.log(webSocketDebuggerUrl);
