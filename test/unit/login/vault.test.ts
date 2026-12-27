// The stand-ins answer as 1Password's tool 2.44 does. What was seen of the real one, and what still has to be tried with
// a real key, stands in SPEC-EXTENDED.md, "Logins".
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test, { after, before, type TestContext } from 'node:test';
import { saveLoginKey } from '../../../src/command/login-key.ts';
import { VaultFailed } from '../../../src/os/op.ts';
import { openVault, type Vault } from '../../../src/program/login/vault.ts';

const KEY = 'ops_made-up-key-of-nobody';
const PASSWORD = 'correct horse battery';
const running = new AbortController().signal;
let folder = '';

before(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'tabctl-vault-'));
  process.env['TABCTL_HOME'] = folder;
});
after(() => rm(folder, { recursive: true, force: true }));

/** A tool that does what `body` says. It can write down what it was asked in `seen`. */
async function standIn(body: string, { key = JSON.stringify({ key: KEY }), patience = 5_000 } = {}): Promise<Vault> {
  await writeFile(path.join(folder, 'login.json'), key);
  const program = await tool(body);
  return openVault(() => program, patience);
}
async function tool(body: string): Promise<readonly string[]> {
  const file = path.join(folder, `op-${Math.random()}.mjs`);
  await writeFile(
    file,
    `import { writeFileSync } from 'node:fs';
     const seen = { args: process.argv.slice(2), env: process.env };
     writeFileSync(${JSON.stringify(path.join(folder, 'seen'))}, JSON.stringify(seen));
     ${body}`,
  );
  return [process.execPath, file];
}
const seen = async (): Promise<{ args: string[]; env: Record<string, string> }> =>
  // Written by the stand-in above.
  JSON.parse(await readFile(path.join(folder, 'seen'), 'utf8')) as { args: string[]; env: Record<string, string> };
const answers = (value: unknown): string => `console.log(${JSON.stringify(JSON.stringify(value))});`;

const ITEM = { id: 'i1', title: 'University', vault: { id: 'v1', name: 'agents' } };
const LOGIN = { id: 'i1', name: 'University', vault: 'v1', user: 'ada', addresses: ['https://uni.example'] };
const fields = [
  { id: 'username', type: 'STRING', purpose: 'USERNAME', label: 'username', value: 'ada' },
  { id: 'password', type: 'CONCEALED', purpose: 'PASSWORD', label: 'password', value: PASSWORD },
  { id: 'old', type: 'CONCEALED', label: 'old password', value: 'not this one' },
  { id: 'c', type: 'OTP', label: 'one-time password', value: 'otpauth://totp/x?secret=y', totp: '123456' },
];

async function failure(run: Promise<unknown>): Promise<string> {
  const error: unknown = await run.then(
    () => assert.fail('it did not fail'),
    (why: unknown) => why,
  );
  assert.ok(error instanceof VaultFailed, `another error: ${String(error)}`);
  // Everything that a log could show of it.
  const all = `${error.stack ?? ''} ${JSON.stringify(error)} ${String(error.cause)}`;
  for (const secret of [KEY, PASSWORD]) assert.ok(!all.includes(secret), `shows a secret: ${all}`);
  return error.message;
}

test('lists the logins with their user and addresses, and with what is missing', async () => {
  const vault = await standIn(
    answers([
      { ...ITEM, additional_information: 'ada', urls: [{ primary: true, href: 'https://uni.example' }] },
      { ...ITEM, id: 'i2', title: 'Without a user', additional_information: '—' },
    ]),
  );
  assert.deepEqual(await vault.list(running), [
    LOGIN,
    { ...LOGIN, id: 'i2', name: 'Without a user', user: undefined, addresses: [] },
  ]);
});

test('reads the password and the code of one login, and says when there is none', async () => {
  const whole = await standIn(answers({ ...ITEM, fields }));
  assert.equal(await whole.password(LOGIN, running), PASSWORD);
  assert.equal(await whole.code(LOGIN, running), '123456');
  const { args } = await seen();
  assert.deepEqual(args.slice(0, 5), ['item', 'get', 'i1', '--vault', 'v1']);
  const empty = await standIn(answers({ ...ITEM, fields: [{ ...fields[1], value: '' }, fields[2]] }));
  assert.equal(await empty.password(LOGIN, running), undefined);
  assert.equal(await empty.code(LOGIN, running), undefined);
});

const ways: readonly [when: string, ask: () => Promise<unknown>][] = [
  ['login()', async () => (await standIn(answers([]))).list(running)],
  // As the person gives it to `tabctl setup --login-key`.
  ['the setup', async () => saveLoginKey(Readable.from([`${KEY}\n`]), await tool(answers([])))],
];
for (const [when, ask] of ways)
  test(`only the tool gets the key, and nothing of the person's own 1Password, in ${when}`, async (t: TestContext) => {
    const others = { OP_SESSION_me: 'x', OP_CONNECT_HOST: 'x', OP_CONNECT_TOKEN: 'x', OP_SERVICE_ACCOUNT_TOKEN: 'x' };
    Object.assign(process.env, others);
    t.after(() => Object.keys(others).forEach((name) => delete process.env[name]));
    await ask();
    const { env, args } = await seen();
    const own = Object.entries(env).filter(([name]) => name.startsWith('OP_'));
    assert.deepEqual(own, [['OP_SERVICE_ACCOUNT_TOKEN', KEY]]);
    assert.ok(!args.join(' ').includes(KEY), 'every program of this computer sees arguments');
    assert.ok(!JSON.stringify(process.env).includes(KEY), 'scripts can read process.env');
    assert.equal(args[args.indexOf('--config') + 1], path.join(folder, 'op', 'config'));
    assert.ok(args.includes('--cache=false'), 'what the vault holds stays in a process of the tool');
  });

const failures: readonly [why: string, body: string, says: RegExp][] = [
  [
    'no network',
    `console.error('[ERROR] 2026/12/25 03:06:00 failed to request.DoUnencrypted: Post "/start": dial tcp: lookup x: no such host'); process.exit(4);`,
    /^1Password could not be reached: failed to request/,
  ],
  [
    'a key that is none',
    `console.error('[ERROR] 2026/12/25 03:06:00 failed to DecodeSACredentials: failed to parseToken, format is invalid'); process.exit(9);`,
    /^1Password did not take the key: failed to Decode/,
  ],
  [
    'a key that is not valid any more',
    `console.error('[ERROR] 2026/12/25 03:06:00 Signin credentials are not compatible with the provided user auth from server'); process.exit(1);`,
    /^1Password did not take the key: Signin/,
  ],
  ['an error that repeats the key', `console.error('bad: ${KEY}'); process.exit(1);`, /says: bad: …$/],
  ['an error without a word', 'process.exit(1);', /says: nothing$/],
  ['half an answer', `console.log('{"fields":[{"value":"${PASSWORD}"');`, /cannot be read/],
  ['another answer', answers({ fields: [{ value: { deep: PASSWORD } }] }), /does not know/],
  ['no answer', 'setInterval(() => {}, 1000);', /did not answer within 1 seconds?/],
  [
    'no answer, and a helper of its own that keeps the line open',
    `const { spawn } = await import('node:child_process');
     spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit' }); setInterval(() => {}, 1000);`,
    /did not answer within 1 seconds?/,
  ],
];
for (const [why, body, says] of failures)
  test(`says what is wrong: ${why}`, async () => {
    const vault = await standIn(body, { patience: 1_000 });
    assert.match(await failure(vault.password(LOGIN, running)), says);
  });

test('says when there is no key and when the tool is not there', async () => {
  const vault = await standIn(answers([]));
  await rm(path.join(folder, 'login.json'));
  assert.match(await failure(vault.list(running)), /there is no key.*tabctl setup/);
  await standIn(answers([]));
  assert.match(await failure(openVault(() => [path.join(folder, 'nothing')]).list(running)), /not there.*tabctl setup/);
});

test('ends at once when the script is stopped', async () => {
  const vault = await standIn('setInterval(() => {}, 1000);', { patience: 60_000 });
  const script = new AbortController();
  const list = vault.list(script.signal);
  setTimeout(() => script.abort(), 200);
  await assert.rejects(list, /stopped/);
});
