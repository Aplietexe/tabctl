// The key for the vault with the logins that agents may use. It is read from standard input, because a command line can be
// seen by every program of the machine.
import { text as readAll } from 'node:stream/consumers';
import { askOp } from '../os/op.ts';
import { inHome, replaceFile, toolFile } from '../shared/home.ts';
import { list, object, text } from '../shared/wire-in.ts';

const PATIENCE_MS = 60_000;

export async function saveLoginKey(
  given: NodeJS.ReadableStream = process.stdin,
  program: readonly string[] = [toolFile('op')],
): Promise<readonly string[]> {
  const key = (await readAll(given)).trim();
  if (!/^ops_[\w-]+=*$/.test(key))
    throw new Error('what came through standard input is not the key of a service account. Such keys start with ops_');
  const vaults = await askOp(key, ['vault', 'list'], { program, patience: PATIENCE_MS });
  const names = list(object({ name: text }))(vaults).map(({ name }) => name);
  await replaceFile(inHome('login.json'), `${JSON.stringify({ key })}\n`);
  return names;
}
