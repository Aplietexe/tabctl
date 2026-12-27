// The person's 1Password vault for agents, read with 1Password's own command-line tool. What it answers stays in memory:
// it is in no file, no log and no error.
import { askOp, VaultFailed } from '../../os/op.ts';
import { inHome, readJson, toolFile } from '../../shared/home.ts';
import { list, object, text } from '../../shared/wire-in.ts';
import type { Login } from './choose.ts';

export interface Vault {
  /** Asked anew each time, so that a login which was just added is there. */
  list(stopped: AbortSignal): Promise<readonly Login[]>;
  password(login: Login, stopped: AbortSignal): Promise<string | undefined>;
  code(login: Login, stopped: AbortSignal): Promise<string | undefined>;
}

const PATIENCE_MS = 12_000;

const keyFile = object({ key: text });
const listed = list(
  object(
    { id: text, title: text, vault: object({ id: text }) },
    { additional_information: text, urls: list(object({ href: text })) },
  ),
);
const item = object({ fields: list(object({}, { purpose: text, type: text, value: text, totp: text })) });

export function openVault(program: () => readonly string[] = () => [toolFile('op')], patience = PATIENCE_MS): Vault {
  const ask = async (args: readonly string[], stopped: AbortSignal): Promise<unknown> =>
    askOp(await readKey(), args, { program: program(), patience, stopped });
  const fields = async ({ id, vault }: Login, stopped: AbortSignal) =>
    // Service accounts have to name the vault. Without --reveal passwords are left out.
    checked(item, await ask(['item', 'get', id, '--vault', vault, '--reveal'], stopped)).fields;
  return {
    list: async (stopped) =>
      checked(listed, await ask(['item', 'list', '--categories', 'Login'], stopped)).map(
        ({ id, title, vault, additional_information: user = '', urls = [] }) => ({
          id,
          name: title,
          vault: vault.id,
          // It shows a dash where there is none.
          user: /^[\s—–-]*$/.test(user) ? undefined : user,
          addresses: urls.map(({ href }) => href),
        }),
      ),
    password: async (login, stopped) =>
      (await fields(login, stopped)).find(({ purpose }) => purpose === 'PASSWORD')?.value || undefined,
    code: async (login, stopped) =>
      (await fields(login, stopped)).find(({ type }) => type === 'OTP')?.totp || undefined,
  };
}

/** Read each time and only here, so that no script finds it among the program's own things. */
async function readKey(): Promise<string> {
  const file: unknown = await readJson(inHome('login.json'));
  if (file === undefined)
    throw new VaultFailed(
      'there is no key for a vault on the machine of this browser. The person makes one, as `tabctl setup` there explains.',
    );
  return checked(keyFile, file).key;
}

function checked<T>(check: (value: unknown) => T, value: unknown): T {
  try {
    return check(value);
  } catch {
    throw new VaultFailed("1Password's tool gave an answer that tabctl does not know.");
  }
}
