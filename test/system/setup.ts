// `tabctl setup` as a person has it who has never seen tabctl: a new user, an archive, and the harnesses that they already
// use. On a machine of your own: TABCTL_THROWAWAY=1 node test/system/setup.ts [folder of a built extension]
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeRelease } from '../../scripts/release/release.ts';
import { startModel } from './model.ts';
import { forget, newPerson, onlyOnThrowawayMachines, sudo } from './person.ts';
import type { Person } from './person.ts';

onlyOnThrowawayMachines();
const [extension] = process.argv.slice(2);
const folder = mkdtempSync(path.join(tmpdir(), 'tabctl-system-'));
await sudo('chmod', '755', folder);
const [first, second] = ['1.0.0', '1.1.0'].map((version) => makeRelease(version, folder, extension));
assert.ok(first && second);

const started = Date.now();
async function step<T>(what: string, work: () => Promise<T>): Promise<T> {
  const result = await work();
  console.log(`ok ${((Date.now() - started) / 1000).toFixed(1).padStart(5)} s  ${what}`);
  return result;
}

/** What each harness has before, in the way each writes it. */
const FILES: Readonly<Record<string, string>> = {
  '.claude.json': '{\n  "numStartups": 12,\n  "hasCompletedOnboarding": true\n}',
  '.claude/settings.json': '{\n  "permissions": {\n    "allow": ["Bash(ls:*)"]\n  }\n}\n',
  '.codex/config.toml': '# mine\nmodel = "gpt"\n\n[mcp_servers.mine]\ncommand = "/bin/cat"\n',
  '.gemini/antigravity-cli/settings.json': '{"theme":"dark"}',
};
const PROFILES = { last_used: 'Default', info_cache: { Default: { name: 'Me' }, 'Profile 1': { name: 'Work' } } };

async function withHarnesses(name: string, more: Readonly<Record<string, string>> = {}): Promise<Person> {
  const person = await newPerson(name);
  const files = { ...FILES, ...more, '.config/google-chrome/Local State': JSON.stringify({ profile: PROFILES }) };
  const script = Object.entries(files).map(
    ([file, text]) =>
      `mkdir -p "$(dirname "${file}")"; cat > "${file}" <<'END'\n${text}\nEND\ntruncate -s -1 "${file}"`,
  );
  assert.equal((await person.does(script.join('\n'))).text, '');
  return person;
}

/** Every file of a person but those of tabctl, with its hash. */
async function filesOf(person: Person): Promise<string> {
  return (await person.does('find . -type f -not -path "./tabctl-*" -print0 | sort -z | xargs -0 sha256sum')).text;
}

const unpack = (archive: string) => `tar -xf ${archive} && ./${path.basename(archive, '.tar.gz')}/tabctl setup`;

/** Installs, repeats, removes, and looks at every file. */
async function thereAndBack(): Promise<void> {
  const ana = await withHarnesses('ana', {
    '.codex/config.toml': 'model = "gpt"\n\n[mcp_servers.tabctl]\ncommand = "local-tabctl"\nargs = ["--custom"]\n',
    'moved/config.toml': 'model = "other"\n',
  });
  const before = await filesOf(ana);
  // Some machines let others read whatever is new in somebody's home folder.
  await sudo('setfacl', '-d', '-m', 'u::rwx,g::rwx,o::rx', ana.home);

  const { text, code } = await step('setup from the archive', () => ana.does(unpack(first ?? '')));
  assert.equal(code, 0, text);
  for (const words of [
    /^tabctl 1\.0\.0 is installed on [\w.-]+\.$/m,
    /^Claude Code: got the tool/m,
    /^Codex: got the tool "browser" in place of another one that was also called tabctl\./m,
    /^Antigravity: got the tool/m,
    /^tabctl does not support Chrome on Linux\. Set tabctl up on a machine with Windows or macOS/m,
    /^The person has nothing to do\.$/m,
  ])
    assert.match(text, words);
  assert.doesNotMatch(text, /undefined|Error/);
  assert.doesNotMatch(text, /^2\. In /m);

  const installed = await filesOf(ana);
  const refused = await step('setup refuses an unsupported browser without changing any files', () =>
    ana.does('.tabctl/bin/tabctl setup --browser firefox'),
  );
  assert.equal(refused.code, 1, refused.text);
  assert.match(refused.text, /--browser/);
  assert.equal(await filesOf(ana), installed);
  await ana.does('chmod 644 .tabctl/bin/program');
  const again = await step('a second time changes nothing but what cannot be run', () =>
    ana.does('.tabctl/bin/tabctl setup'),
  );
  assert.equal(again.code, 0);
  assert.match(again.text, /^Codex: has the tool "browser"\.$/m);
  assert.equal(await filesOf(ana), installed);
  assert.equal((await ana.does('stat -c %a .tabctl/bin/program')).text, '755\n');

  await ana.does('echo "const = 1" > .tabctl/versions/1.0.0/src/program/main.ts');
  const broken = await step('a program that does not start is said', () => ana.does('.tabctl/bin/tabctl setup'));
  assert.equal(broken.code, 1, broken.text);
  assert.match(
    broken.text,
    /^Browsers cannot use it, because its program does not start: SyntaxError.* Unpack tabctl/m,
  );
  const whole = await step('and the archive repairs it', () => ana.does(unpack(first ?? '')));
  assert.equal(whole.code, 0, whole.text);
  assert.equal(await filesOf(ana), installed);

  const moved = await step('Codex and Chrome keep their files elsewhere for once', () =>
    ana.does('CODEX_HOME=$HOME/moved XDG_CONFIG_HOME=$HOME/desktop .tabctl/bin/tabctl setup'),
  );
  assert.match((await ana.does('find desktop -name "dev.tabctl.*"')).text, /google-chrome/);
  assert.match(moved.text, /^Codex: got the tool "browser"\. /m);

  // Only the person may look into it, because it has keys in it.
  assert.equal((await ana.does('stat -c %a .tabctl')).text, '700\n');

  const key = `ops_${Buffer.from('{"made":"up"}').toString('base64url')}`;
  const login = await step('a wrong key for 1Password is refused and not repeated', () =>
    ana.does(`printf %s ${key} | .tabctl/bin/tabctl setup --login-key`),
  );
  assert.equal(login.code, 1);
  assert.match(login.text, /1Password did not take the key/);
  assert.ok(!login.text.includes(key));

  await step('a newer archive replaces the older version', () => ana.does(unpack(second ?? '')));
  assert.equal((await ana.does('cat .tabctl/current')).text, '1.1.0\n');

  const removed = await step('setup --remove', () => ana.does('.tabctl/bin/tabctl setup --remove'));
  assert.equal(removed.code, 0, removed.text);
  assert.equal(await filesOf(ana), before);
  assert.equal(
    (await ana.does('ls -d .tabctl desktop .config/google-chrome/NativeMessagingHosts 2>/dev/null')).text,
    '',
  );
  await forget(ana);
}

/** The harnesses themselves: they list the tool, and use it without asking anybody. */
async function harnesses(): Promise<void> {
  const eva = await withHarnesses('eva');
  assert.equal((await eva.does(unpack(first ?? ''))).code, 0);
  const listed = await step('the harnesses list the tool', () =>
    eva.does('codex mcp list; claude mcp list; if command -v agy; then agy mcp list; else echo "no agy"; fi'),
  );
  assert.match(listed.text, /^tabctl +\/home\/eva\/\.tabctl\/node\/node .* enabled/m);
  if (/^no agy$/m.test(listed.text)) console.log('-- left out: there is no agy');
  else assert.match(listed.text, /^tabctl +stdio +enabled +\/home\/eva\/\.tabctl\/node\/node/m);
  assert.match(listed.text, /^tabctl: \/home\/eva\/\.tabctl\/node\/node .*Connected/m);

  const model = await startModel({ code: 'return 1' });
  const env = {
    ANTHROPIC_BASE_URL: model.url,
    ANTHROPIC_API_KEY: 'sk-ant-made-up',
    OPENAI_API_KEY: 'made-up',
    DISABLE_TELEMETRY: '1',
    DISABLE_AUTOUPDATER: '1',
  };
  const settings = `model_provider="here"
model_providers.here={name="here",base_url="${model.url}/v1",wire_api="responses"}`;
  const flags = settings.split('\n').map((one) => `-c '${one}'`);
  const calls = {
    'Claude Code': 'claude -p hello',
    Codex: `codex exec --skip-git-repo-check ${flags.join(' ')} hello`,
  };
  for (const [name, command] of Object.entries(calls)) {
    model.requests.length = 0;
    const { text } = await step(`${name} uses the tool without asking`, () => eva.does(`${command} </dev/null`, env));
    // Nobody has loaded the extension, so the tool says how. That answer can only come from our program.
    const seen = JSON.stringify(model.requests);
    assert.match(seen, /\[tabctl \w{5}\] Your script did not run\. No browser on/, `${name}: ${text}`);
  }
  model.close();

  const { code } = await eva.does('.tabctl/bin/tabctl setup --remove');
  assert.equal(code, 0);
  // Claude Code wrote into its file, so not every byte is the same. Nothing of ours is left.
  const left = await eva.does(`cat ${Object.keys(FILES).join(' ')}`);
  assert.doesNotMatch(left.text, /tabctl/);
  assert.match(left.text, /"numStartups": 1\d/);
  await forget(eva);
}

await Promise.all([thereAndBack(), harnesses()]);
console.log('setup: all of it works');
