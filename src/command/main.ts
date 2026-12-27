import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import type { ParseArgsOptionsConfig } from 'node:util';
import { closeLinks } from '../connector/link.ts';
import { checked } from '../shared/reach.ts';
import { browserKind } from '../shared/wire-in.ts';
import { serve } from './serve.ts';

const HELP = `tabctl lets agents use the browsers of this person.

  tabctl setup                      installs or repairs it on this machine. Safe to repeat
    --machine pc="ssh pc"           also connects another machine. Can be given several times. With the name of this
                                    machine, it is how the others reach it
    --name mac                      what agents call this machine
    --browser chrome                where scripts start, instead of the default browser
    --login-key                     reads the key for the 1Password vault from standard input
    --remove                        undoes it
  tabctl update                     brings all machines to the newest version
    --from <archive>                to the one in this file
  tabctl run [--tab name] [--on name] [--file path] [script]
                                    runs a script, or the one on standard input
  tabctl list | collect <job> | stop <job>
  tabctl serve                      for other machines`;

const OPTIONS = {
  machine: { type: 'string', multiple: true, default: [] },
  name: { type: 'string' },
  browser: { type: 'string' },
  'login-key': { type: 'boolean', default: false },
  remove: { type: 'boolean', default: false },
  from: { type: 'string' },
  tab: { type: 'string' },
  on: { type: 'string' },
  file: { type: 'string', multiple: true, default: [] },
  help: { type: 'boolean', short: 'h', default: false },
} satisfies ParseArgsOptionsConfig;

/** Each part is loaded when it is needed: `serve` is what other machines wait for. False when something went wrong. */
async function main(): Promise<boolean> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: OPTIONS });
  const [command = 'help', first] = positionals;
  const script = async (input: object) => print(await (await import('./script.ts')).script(input));
  switch (values.help ? 'help' : command) {
    case 'serve':
      await serve();
      return true;
    case 'setup': {
      if (values.remove) return print(await (await import('./remove.ts')).remove());
      const browser = checked(browserKind, values.browser);
      if (values.browser !== undefined && !browser) throw new Error('--browser is chrome or vivaldi');
      const { name, machine: machines, 'login-key': loginKey } = values;
      return print(await (await import('./setup.ts')).setup({ name, machines, browser, loginKey }));
    }
    case 'update':
      return print(await (await import('./update.ts')).update(values.from));
    case 'run':
      return script({ code: first ?? (await text(process.stdin)), tab: values.tab, on: values.on, files: values.file });
    case 'list':
      return script({ job: 'list' });
    case 'collect':
      return script({ job: first ?? '' });
    case 'stop':
      return script({ stop: first ?? '' });
    case 'prepare':
      await (await import('./install.ts')).prepare();
      return true;
    case 'take-over':
      return print({
        text: JSON.stringify(await (await import('./install.ts')).takeOver(Number(first ?? Infinity))),
        ok: true,
      });
    case 'help':
      return print({ text: HELP, ok: true });
    default:
      throw new Error(`there is no "${command}". For help: tabctl --help`);
  }
}

function print({ text: words, ok }: { readonly text: string; readonly ok: boolean }): boolean {
  process.stdout.write(`${words}\n`);
  return ok;
}

let ok = false;
try {
  ok = await main();
} catch (error) {
  process.stderr.write(`tabctl: ${error instanceof Error ? error.message : 'unknown'}\n`);
}
closeLinks();
// What is written goes out first. Not with end(): that would close the output of the shell, too, when it is a socket.
// Requests of a connection that is gone may still be waiting for their answer, and nobody reads it.
process.stdout.write('', () => process.exit(ok ? 0 : 1));
