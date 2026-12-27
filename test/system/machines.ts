// Machines that reach each other over real SSH, and a 60 MB file each way: whole, once, and also when the connection is cut
// in the middle. Each machine is a user of this one. One of them has PowerShell as its shell, as Windows can have.
// On a machine of your own: TABCTL_THROWAWAY=1 node test/system/machines.ts [folder of a built extension]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeRelease } from '../../scripts/release/release.ts';
import { forget, newPerson, onlyOnThrowawayMachines, run, sudo } from './person.ts';
import type { Person } from './person.ts';

onlyOnThrowawayMachines();
const PORT = 2022;
const POWERSHELL = '/opt/pwsh/pwsh';
const repository = path.resolve(import.meta.dirname, '../..');
const folder = mkdtempSync(path.join(tmpdir(), 'tabctl-system-'));
const archive = makeRelease('1.0.0', folder, process.argv[2]);
for (const part of ['src', 'scripts', 'test', 'package.json'])
  cpSync(path.join(repository, part), path.join(folder, 'repository', part), { recursive: true });
await sudo('chmod', '-R', 'a+rX', folder);

const started = Date.now();
const say = (what: string) => console.log(`ok ${((Date.now() - started) / 1000).toFixed(1).padStart(5)} s  ${what}`);
const good = async (person: Person, script: string): Promise<string> => {
  const { text, code } = await person.does(script);
  assert.equal(code, 0, `${person.name}: ${script}\n${text}`);
  return text;
};

const shells: Readonly<Record<string, string>> = { near: '/bin/bash', far: '/bin/bash', win: POWERSHELL };
const names = Object.keys(shells).filter((name) => existsSync(shells[name] ?? ''));
if (!names.includes('win')) console.log(`-- left out: there is no ${POWERSHELL}`);
const people = new Map(await Promise.all(names.map(async (name) => [name, await newPerson(name)] as const)));
const the = (name: string): Person => {
  const person = people.get(name);
  assert.ok(person, name);
  return person;
};

/** Everybody can log in as everybody, without a question. */
await sudo('mkdir', '-p', '/run/sshd');
const sshd = spawn('sudo', ['-n', '/usr/sbin/sshd', '-D', '-p', String(PORT), '-o', 'MaxStartups=100'], {
  stdio: 'ignore',
});
const keys = await Promise.all(
  [...people.values()].map((person) =>
    good(person, 'mkdir -m 700 .ssh; ssh-keygen -q -t ed25519 -N "" -f .ssh/id_ed25519; cat .ssh/id_ed25519.pub'),
  ),
);
const hosts = names.map((name) => `Host ${name}\n  HostName 127.0.0.1\n  User ${name}\n  Port ${PORT}`).join('\n');
await Promise.all(
  [...people.values()].map(async (person) => {
    const files = { authorized_keys: keys.join(''), config: `StrictHostKeyChecking accept-new\n${hosts}\n` };
    for (const [file, text] of Object.entries(files)) await good(person, `cat > .ssh/${file} <<'END'\n${text}\nEND`);
    await good(person, `tar -xf ${archive} && ./tabctl-1.0.0/tabctl setup --name ${person.name}`);
    await sudo('usermod', '-s', shells[person.name] ?? '', person.name);
  }),
);
say('three machines are set up');

const others = names.map((name) => `--machine ${name}="ssh ${name}"`).join(' ');
const connected = await good(the('near'), `.tabctl/bin/tabctl setup ${others}`);
for (const name of names.slice(1)) assert.match(connected, new RegExp(`^${name}: connected\\.$`, 'm'));
assert.doesNotMatch(connected, /cannot reach/);
// Said once, on one of them, and each knows all the others.
for (const person of people.values()) {
  const { machines } = JSON.parse(await good(person, 'cat .tabctl/config.json'));
  assert.deepEqual(Object.keys(machines).toSorted(), names.filter((name) => name !== person.name).toSorted());
}
say('each knows all the others');

const browsers = [...people.values()].map((person) => {
  const main = path.join(folder, 'repository/test/system/far-browser.ts');
  const as = [
    '-n',
    '-u',
    person.name,
    '-H',
    `TABCTL_HOME=${person.home}/.tabctl`,
    `${person.home}/.tabctl/node/node`,
    main,
  ];
  const child = spawn('sudo', as, { cwd: '/', stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise<void>((ready) => child.stdout.once('data', () => ready()));
});
await Promise.all(browsers);
const ran = async (name: string): Promise<number> =>
  JSON.parse(await good(the(name), 'cat .tabctl/ran-p1.json 2>/dev/null || echo "[]"')).length;

await good(the('near'), 'head -c 60000000 /dev/urandom > big.bin');
const copy = (name: string) =>
  the('near').does(`
    .tabctl/bin/tabctl run --on ${name} --file big.bin x > ${name}.txt || { cat ${name}.txt; exit 1; }
    file=$(sed -n 's/.*File: "\\(.*\\)"$/\\1/p' ${name}.txt)
    case $file in /home/near/*) cmp "$file" big.bin;; *) cat ${name}.txt; exit 1;; esac`);

for (const name of names.slice(1)) {
  const before = Date.now();
  const { text, code } = await copy(name);
  assert.equal(code, 0, text);
  assert.equal(await ran(name), 1);
  say(`60 MB to ${name} and back in ${((Date.now() - before) / 1000).toFixed(1)} s`);
}

/** Cuts every connection to `far` when a file of `who` is about half there. Gives back how much of it was there then. */
async function cutInTheMiddle(who: string): Promise<number> {
  const script = `
    touch /tmp/before-cut
    size() { find /home/${who}/.tabctl/files -type f -newer /tmp/before-cut -printf '%s\\n' | sort -n | tail -1; }
    for i in $(seq 3000); do
      now=$(size)
      if [ "\${now:-0}" -gt 10000000 ]; then pkill -KILL -u far -f '^sshd' && size; exit; fi
      sleep 0.005
    done`;
  const { text } = await run('sudo', ['-n', 'bash', '-s'], script);
  return Number(text);
}

for (const [way, who] of [
  ['there', 'far'],
  ['back', 'near'],
] as const) {
  const count = await ran('far');
  const cutting = cutInTheMiddle(who);
  const { text, code } = await copy('far');
  const size = await cutting;
  assert.ok(size > 0 && size < 60_000_000, `${size} bytes were there when it was cut`);
  assert.equal(code, 0, text);
  assert.equal(await ran('far'), count + 1);
  say(`cut on the way ${way} after ${Math.round(size / 1e6)} MB: the file is whole, and the script ran once`);
}

sshd.kill();
await run('sudo', ['-n', 'pkill', '-f', `sshd .*-p ${PORT}`]);
await Promise.all([...people.values()].map(forget));
console.log('machines: all of it works');
process.exit();
