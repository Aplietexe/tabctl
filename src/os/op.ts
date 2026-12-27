// Starts 1Password's own command-line tool: the only place that does, so that it is always asked in the same way. What it
// answers stays in memory: it is in no file, no log and no error.
import { spawn } from 'node:child_process';
import { inHome } from '../shared/home.ts';

export class VaultFailed extends Error {}

/** What the tool takes from the surroundings before it looks at our key, such as the person's own account. */
const ITS_OWN = /^OP_/i;

export interface How {
  readonly program: readonly string[];
  /** In ms. The tool itself gives up after 30 s when nobody answers. */
  readonly patience: number;
  readonly stopped?: AbortSignal;
}

/** Asks as the owner of this key and of nothing else. */
export async function askOp(key: string, args: readonly string[], how: How): Promise<unknown> {
  const [command = '', ...first] = how.program;
  // Without the cache nothing stays behind, neither on the disk nor in a process of the tool's. Its settings are not
  // those of a copy that the person uses.
  const all = [...first, ...args, '--format', 'json', '--cache=false', '--config', inHome('op', 'config')];
  const surroundings = Object.fromEntries(Object.entries(process.env).filter(([name]) => !ITS_OWN.test(name)));
  const said = await run(command, all, { ...surroundings, OP_SERVICE_ACCOUNT_TOKEN: key }, how.patience, how.stopped);
  if (!said.ok) throw new VaultFailed(why(said.text.replaceAll(key, '…')));
  try {
    return JSON.parse(said.text) as unknown;
  } catch {
    // The error of JSON.parse has a piece of the text in it.
    throw new VaultFailed("1Password's tool gave an answer that cannot be read.");
  }
}

interface Said {
  readonly ok: boolean;
  readonly text: string;
}

function run(
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  patience: number,
  stopped: AbortSignal | undefined,
): Promise<Said> {
  return new Promise((done, failed) => {
    stopped?.throwIfAborted();
    const tool = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const pieces = { out: [] as Buffer[], error: [] as Buffer[] };
    tool.stdout.on('data', (piece: Buffer) => pieces.out.push(piece));
    tool.stderr.on('data', (piece: Buffer) => pieces.error.push(piece));
    const end = (error?: Error): void => {
      clearTimeout(late);
      stopped?.removeEventListener('abort', stop);
      // Whoever it started may still hold on to its end of the pipes.
      for (const pipe of [tool.stdout, tool.stderr]) pipe.destroy();
      tool.kill('SIGKILL');
      if (error) failed(error);
    };
    const stop = (): void => end(new Error('The script was stopped.'));
    const late = setTimeout(
      () => end(new VaultFailed(`1Password did not answer within ${Math.round(patience / 1000)} seconds.`)),
      patience,
    );
    stopped?.addEventListener('abort', stop, { once: true });
    tool.once('error', () =>
      end(new VaultFailed("1Password's tool is not there or does not start. `tabctl setup` installs it again.")),
    );
    tool.once('close', (code) => {
      const { out, error } = pieces;
      done({ ok: code === 0, text: Buffer.concat(code === 0 ? out : error).toString() });
      end();
    });
  });
}

/** Seen in version 2.44: `[ERROR] 2026/12/25 03:06:00 failed to request.DoUnencrypted: Post "/api/v3/auth/start": …` */
function why(error: string): string {
  const says = error
    .replace(/^Using configuration at .*$/gm, '')
    .replace(/^\[ERROR\]\s+[\d/]+\s+[\d:]+\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  if (/dial tcp|no such host|i\/o timeout|network is unreachable|connection (refused|reset)|TLS handshake/i.test(says))
    return `1Password could not be reached: ${says}`;
  if (/DecodeSACredentials|credentials|unauthori[sz]ed|forbidden|\b40[13]\b|token/i.test(says))
    return `1Password did not take the key: ${says}`;
  return `1Password's tool says: ${says || 'nothing'}`;
}
