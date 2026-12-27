// Adding the tool to the three harnesses of a made-up person, and giving their files back.
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { register, unregister } from '../../../src/command/browsers.ts';
import { addTool, removeTool } from '../../../src/command/harnesses.ts';
import { system } from '../../../src/os/system.ts';
import { assertMode, newFolder } from './connector.ts';

let home = '';
beforeEach(() => {
  home = newFolder('person');
  process.env['HOME'] = home;
  process.env['USERPROFILE'] = home;
  process.env['TABCTL_HOME'] = path.join(home, '.tabctl');
  process.env['PATH'] = '/nowhere';
  delete process.env['CLAUDE_CONFIG_DIR'];
  delete process.env['CODEX_HOME'];
  delete process.env['XDG_CONFIG_HOME'];
});

const CLAUDE = '.claude.json';
const RULES = '.claude/settings.json';
const CODEX = '.codex/config.toml';
const AGY = '.gemini/config/mcp_config.json';
const AGY_RULES = '.gemini/antigravity-cli/settings.json';

/** As they are on a computer that is in use, each with something odd in it. */
const USED: Readonly<Record<string, string>> = {
  [CLAUDE]: '{"numStartups": 12,"mcpServers":{"mine":{"command":"x"}},"projects":{"/a":{"history":[1e3,"\\u00e9"]}}}',
  [RULES]:
    '{\n    "model": "opus",\n    "permissions": {\n        "allow": ["Bash(ls:*)"],\n        "deny": []\n    }\n}',
  [CODEX]: '# mine\r\nmodel = "gpt"\r\n\r\n[mcp_servers.mine]\r\ncommand = \'x\' # why\r\n',
  [AGY]: '{\n\t"mcpServers": {}\n}\n',
  [AGY_RULES]: '',
};

const EXE = process.platform === 'win32' ? '.exe' : '';
const full = (file: string) => path.join(home, file);
const read = (file: string) => readFileSync(full(file), 'utf8');
function write(files: Readonly<Record<string, string>>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(full(file)), { recursive: true });
    writeFileSync(full(file), text);
  }
}
const now = (files: Readonly<Record<string, string>>) =>
  Object.fromEntries(Object.keys(files).map((file) => [file, existsSync(full(file)) ? read(file) : undefined]));
const state = async () => (await addTool()).map(({ name, is }) => `${name} ${is}`);

test('the tool is added next to what is there, a second time changes nothing, and removing gives every byte back', async () => {
  write(USED);
  chmodSync(full(RULES), 0o644);
  assert.deepEqual(await state(), ['Claude Code changed', 'Codex changed', 'Antigravity changed']);

  const node = path.join(home, '.tabctl/node/node') + EXE;
  const args = [path.join(home, '.tabctl/connector/mcp.ts')];
  const claude = JSON.parse(read(CLAUDE));
  assert.deepEqual(claude.mcpServers.tabctl, { type: 'stdio', command: node, args, env: {} });
  assert.deepEqual(claude.mcpServers.mine, { command: 'x' });
  assert.deepEqual(JSON.parse(read(RULES)).permissions, { allow: ['Bash(ls:*)', 'mcp__tabctl__browser'], deny: [] });
  assertMode(full(RULES), 0o644);
  assert.ok(read(CODEX).startsWith(USED[CODEX] ?? '?'));
  assert.match(read(CODEX), /\[mcp_servers\.tabctl\.tools\.browser\]\r\napproval_mode = "approve"\r\n$/);
  assert.deepEqual(JSON.parse(read(AGY)).mcpServers.tabctl, { command: node, args, disabled: false, env: {} });
  assert.deepEqual(JSON.parse(read(AGY_RULES)), { permissions: { allow: ['mcp(tabctl/browser)'] } });

  const after = now(USED);
  assert.deepEqual(await state(), ['Claude Code ready', 'Codex ready', 'Antigravity ready']);
  assert.deepEqual(now(USED), after);

  assert.deepEqual(await removeTool(), []);
  assert.deepEqual(now(USED), USED);
  assert.deepEqual(readdirSync(path.join(home, '.tabctl/backup')), ['files.json']);
});

test('a harness that never ran has no files yet, and has none again afterwards', async () => {
  // Codex and Claude Code have their folder. Antigravity is only known by its program.
  for (const folder of ['.claude', '.codex', 'bin']) mkdirSync(full(folder), { recursive: true });
  write({ [`bin/agy${EXE}`]: '' });
  process.env['PATH'] = full('bin');
  assert.deepEqual(await state(), ['Claude Code changed', 'Codex changed', 'Antigravity changed']);
  assert.equal(JSON.parse(read(CLAUDE)).mcpServers.tabctl.type, 'stdio');
  assert.deepEqual(await removeTool(), []);
  const all = readdirSync(home, { recursive: true }).map((file) => String(file).replaceAll('\\', '/'));
  assert.deepEqual(all.toSorted(), [
    '.claude',
    '.codex',
    '.tabctl',
    '.tabctl/backup',
    '.tabctl/backup/files.json',
    'bin',
    `bin/agy${EXE}`,
  ]);
});

test('a new file in a folder that is kept elsewhere is taken away again', async () => {
  mkdirSync(full('dotfiles/claude'), { recursive: true });
  symlinkSync(full('dotfiles/claude'), full('.claude'));
  assert.deepEqual(await state(), ['Claude Code changed', 'Codex missing', 'Antigravity missing']);
  assert.ok(existsSync(full('dotfiles/claude/settings.json')));
  assert.deepEqual(await removeTool(), []);
  assert.deepEqual(readdirSync(full('dotfiles/claude')), []);
});

test('Claude Code ran in between and wrote its new file as a whole: nothing of ours is left in it', async () => {
  write({ [CLAUDE]: '{"numStartups":3}' });
  await addTool();
  writeFileSync(full(CLAUDE), JSON.stringify({ ...JSON.parse(read(CLAUDE)), userID: 'x' }, null, 2));
  await addTool();
  assert.deepEqual(await removeTool(), []);
  assert.equal(read(CLAUDE), JSON.stringify({ numStartups: 3, userID: 'x' }, null, 2));
});

test('a harness that is not there gets no files', async () => {
  write({ [CODEX]: '' });
  assert.deepEqual(await state(), ['Claude Code missing', 'Codex changed', 'Antigravity missing']);
  assert.deepEqual(readdirSync(home).toSorted(), ['.codex', '.tabctl']);
});

test('what was written into the files since then stays, also when the tool is removed', async () => {
  write(USED);
  await addTool();
  // Claude Code writes its file as a whole all the time. The person changes things too.
  const claude = JSON.parse(read(CLAUDE));
  writeFileSync(full(CLAUDE), JSON.stringify({ ...claude, numStartups: 13 }, null, 2));
  writeFileSync(full(CODEX), `${read(CODEX).replace('"approve"', '"prompt"')}\r\n[mine]\r\na = 1\r\n`);
  const agy = read(AGY)
    .replace('"disabled": false', '"disabled": true')
    .replace(/\.tabctl(\/|\\\\)node/, 'old/node');
  writeFileSync(full(AGY), agy);

  assert.deepEqual(await state(), ['Claude Code ready', 'Codex changed', 'Antigravity changed']);
  assert.match(read(CODEX), /approval_mode = "approve"/);
  assert.equal(JSON.parse(read(AGY)).mcpServers.tabctl.disabled, true);
  assert.equal(JSON.parse(read(AGY)).mcpServers.tabctl.command, path.join(home, '.tabctl/node/node') + EXE);

  assert.deepEqual(await removeTool(), []);
  assert.equal(read(CLAUDE), JSON.stringify({ ...JSON.parse(USED[CLAUDE] ?? ''), numStartups: 13 }, null, 2));
  assert.equal(read(CODEX), `${USED[CODEX]}\r\n[mine]\r\na = 1\r\n`);
  assert.equal(read(AGY), USED[AGY]);
});

test('a file that its harness cannot read either is left alone, and the others are done', async () => {
  const broken = {
    ...USED,
    [RULES]: '{"permissions": {"allow": [}',
    [CODEX]: 'mcp_servers = { mine = { command = "x" } }\n',
  };
  write(broken);
  const [claude, codex, agy] = await addTool();
  assert.ok(claude?.is === 'refused' && codex?.is === 'refused');
  assert.deepEqual([claude.file, claude.why], [full(RULES), 'it is not JSON at line 1']);
  assert.match(claude.add, /mcp__tabctl__browser/);
  assert.match(codex.why, /^mcp_servers in line 1 is written in another form than the table \[mcp_servers\.tabctl\]$/);
  assert.match(codex.add, /^\[mcp_servers\.tabctl\]\ncommand = /);
  assert.equal(agy?.is, 'changed');
  assert.equal(read(RULES), broken[RULES]);
  assert.equal(read(CODEX), broken[CODEX]);
});

test('Claude Code writes its file at the same moment: neither change is lost', { timeout: 20_000 }, async (t) => {
  write(USED);
  mkdirSync(full(`${CLAUDE}.lock`));
  const adding = addTool();
  // It holds its lock, and has not written yet. Codex is done before that, so setup had time to do it wrong.
  while (!read(CODEX).includes('approval_mode')) await nextTurn(undefined, { signal: t.signal });
  assert.ok(!read(CLAUDE).includes('tabctl'));
  writeFileSync(full(CLAUDE), '{"numStartups": 13}');
  rmdirSync(full(`${CLAUDE}.lock`));
  await adding;
  const { numStartups, mcpServers } = JSON.parse(read(CLAUDE));
  assert.equal(numStartups, 13);
  assert.ok(mcpServers.tabctl);
  assert.ok(!existsSync(full(`${CLAUDE}.lock`)));
});

test('settings that are a link to another folder stay a link', async () => {
  write({ ...USED, 'dotfiles/settings.json': '{}' });
  mkdirSync(full('.other'));
  symlinkSync(full('dotfiles/settings.json'), full('.other/settings.json'));
  process.env['CLAUDE_CONFIG_DIR'] = full('.other');
  await addTool();
  assert.ok(lstatSync(full('.other/settings.json')).isSymbolicLink());
  assert.match(read('dotfiles/settings.json'), /mcp__tabctl__browser/);
  assert.ok(JSON.parse(read('.other/.claude.json')).mcpServers.tabctl);
  assert.equal(read(CLAUDE), USED[CLAUDE]);
  await removeTool();
  assert.equal(read('dotfiles/settings.json'), '{}');
});

/** The person had a tool with our name, allowed it, and wrote something odd around it. */
const THEIRS: Readonly<Record<string, string>> = {
  [CLAUDE]:
    '{"mcpServers":{"tabctl":{"command":"node","args":["/old/tabctl/mcp.mjs"] },"mine":{"command":"x"}}, "n":1}',
  [RULES]: '{"permissions": {"allow": ["mcp__tabctl__browser" , "Bash(ls:*)"]}}',
  [CODEX]:
    'model = \'gpt\'\n\n[mcp_servers.tabctl] # the old one\ncommand = "local-tabctl"\nargs = ["--custom"]\n\n[mcp_servers.tabctl.env]\nA = \'1\'\n\n[mine]\na = 1\n',
  [AGY]: '{\n\t"mcpServers": {\n\t\t"tabctl": {"serverUrl": "http://localhost:1/mcp"}\n\t}\n}\n',
  [AGY_RULES]: '{"permissions": {"allow": ["mcp(tabctl/browser)"]}}',
};

test('a tool of the person with our name gives way, is said to, and comes back with every byte', async () => {
  write(THEIRS);
  assert.deepEqual(await state(), [
    'Claude Code took the place of another',
    'Codex took the place of another',
    'Antigravity took the place of another',
  ]);
  const { command, args, ...others } = JSON.parse(read(CLAUDE)).mcpServers.tabctl;
  assert.deepEqual(
    [command, args],
    [path.join(home, '.tabctl/node/node') + EXE, [path.join(home, '.tabctl/connector/mcp.ts')]],
  );
  assert.deepEqual(others, { type: 'stdio', env: {} });
  assert.equal(JSON.parse(read(AGY)).mcpServers.tabctl.serverUrl, undefined);
  assert.doesNotMatch(read(CODEX), /custom|local-tabctl|A = '1'/);
  assert.deepEqual(await state(), ['Claude Code ready', 'Codex ready', 'Antigravity ready']);
  assert.deepEqual(await removeTool(), []);
  assert.deepEqual(now(THEIRS), THEIRS);
});

test('a tool of the person comes back also into files that were changed since then', async () => {
  write(THEIRS);
  await addTool();
  for (const file of [CLAUDE, RULES, AGY, AGY_RULES])
    write({ [file]: JSON.stringify({ ...JSON.parse(read(file)), since: 1 }) });
  write({ [CODEX]: `since = 1\n${read(CODEX)}` });
  // Setup runs again after something had changed our entries.
  write({ [CLAUDE]: read(CLAUDE).replace('.tabctl/node', 'old/node') });
  await state();
  assert.deepEqual(await removeTool(), []);
  for (const file of [CLAUDE, RULES, AGY, AGY_RULES])
    assert.deepEqual(JSON.parse(read(file)), { ...JSON.parse(THEIRS[file] ?? ''), since: 1 }, file);
  const tool =
    '[mcp_servers.tabctl] # the old one\ncommand = "local-tabctl"\nargs = ["--custom"]\n\n[mcp_servers.tabctl.env]\nA = \'1\'\n';
  assert.equal(read(CODEX), `since = 1\nmodel = 'gpt'\n\n[mine]\na = 1\n\n${tool}`);
});

test('a tool with our name that the person made after setup is theirs', async () => {
  write(USED);
  await addTool();
  // Not the rules: nobody can see whose one is.
  const { [CLAUDE]: claude = '', [CODEX]: codex = '', [AGY]: agy = '' } = THEIRS;
  const theirs = { [CLAUDE]: claude, [CODEX]: codex, [AGY]: agy };
  write(theirs);
  assert.deepEqual(await removeTool(), []);
  assert.deepEqual(now(theirs), theirs);
});

test('setup is undone where it was done, and not where a harness would have its files today', async () => {
  const moved = { 'c/.claude.json': USED[CLAUDE] ?? '', 'c/settings.json': '{}', 'x/config.toml': USED[CODEX] ?? '' };
  write({ ...USED, ...moved });
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: full('c'), CODEX_HOME: full('x') });
  await addTool();
  // Another time without them, and a folder that is gone when it is undone.
  delete process.env['CLAUDE_CONFIG_DIR'];
  process.env['CODEX_HOME'] = full('gone');
  mkdirSync(full('gone'));
  await addTool();
  rmSync(full('gone'), { recursive: true });
  delete process.env['CODEX_HOME'];
  for (const file of Object.keys(moved)) assert.match(read(file), /tabctl/);
  assert.deepEqual(await removeTool(), []);
  assert.deepEqual(now({ ...USED, ...moved }), { ...USED, ...moved });
  assert.ok(!existsSync(full('gone')));
});

test('what the person added by hand, where setup could not, is taken out or named with its line', async () => {
  const server = `{ command = "node", args = [${JSON.stringify(path.join(home, '.tabctl/connector/mcp.ts'))}] }`;
  for (const [text, where] of [
    [`[mcp_servers]\nmine = { command = "x" }\ntabctl = ${server}\n`, 'mcp_servers.tabctl in line 3'],
    [`mcp_servers = { mine = { command = "x" }, tabctl = ${server} }\n`, 'mcp_servers in line 1'],
  ] as const) {
    write({ [CODEX]: text });
    const refused = await removeTool();
    assert.deepEqual(refused, [
      `${full(CODEX)}: ${where} is written in another form than the table [mcp_servers.tabctl]`,
    ]);
    assert.equal(read(CODEX), text);
  }
  // Somebody else's in that form is none of ours, and what setup tells to add is.
  write({ [CODEX]: '[mcp_servers]\ntabctl = { command = "local-tool" }\n' });
  const codex = (await addTool()).find(({ name }) => name === 'Codex');
  assert.ok(codex?.is === 'refused');
  assert.deepEqual(await removeTool(), []);
  write({ [CODEX]: `[mcp_servers]\nmine = { command = "x" }\n\n${codex.add}` });
  assert.deepEqual(await removeTool(), []);
  assert.equal(read(CODEX), '[mcp_servers]\nmine = { command = "x" }\n');
});

test(
  'the file that tells a browser of tabctl is written anew when nobody can read it, and it can be removed',
  { skip: process.platform !== 'linux' && 'the place is that of Linux' },
  async () => {
    const file = full('.config/google-chrome/NativeMessagingHosts/dev.tabctl.program.json');
    await register(['chrome']);
    const right = readFileSync(file, 'utf8');
    chmodSync(file, 0);
    await register(['chrome']);
    assert.equal(readFileSync(file, 'utf8'), right);
    chmodSync(file, 0);
    assert.deepEqual(await unregister(), []);
    assert.ok(!existsSync(file));
  },
);

test(
  'browsers are told of tabctl where they look at the time of setup, and it is undone there',
  { skip: process.platform !== 'linux' && 'only on Linux a variable moves that place' },
  async () => {
    const [chrome, vivaldi] = (['chrome', 'vivaldi'] as const).map((browser) => () => system.hostFile(browser, 'x'));
    const name = 'dev.tabctl.program.json';
    // Another program has its file in the folder of one of them.
    write({ 'desktop/google-chrome/NativeMessagingHosts/other.json': '{}' });
    process.env['XDG_CONFIG_HOME'] = full('desktop');
    const moved = [chrome, vivaldi].map((at) => path.join(path.dirname(at?.() ?? ''), name));
    await register(['chrome', 'vivaldi']);
    process.env['XDG_CONFIG_HOME'] = full('second');
    await register(['vivaldi']);
    delete process.env['XDG_CONFIG_HOME'];
    await register(['chrome']);
    for (const file of [...moved, full(`second/vivaldi/NativeMessagingHosts/${name}`)])
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).path, path.join(home, '.tabctl/bin/program'));

    assert.deepEqual(await unregister(), []);
    assert.deepEqual(readdirSync(home).toSorted(), ['.tabctl', 'desktop']);
    const left = readdirSync(full('desktop'), { recursive: true }).map(String);
    assert.deepEqual(left.toSorted(), [
      'google-chrome',
      'google-chrome/NativeMessagingHosts',
      'google-chrome/NativeMessagingHosts/other.json',
    ]);
  },
);

test('a file that cannot be given back is named with its copy', async () => {
  write(THEIRS);
  await addTool();
  write({ [CODEX]: `${read(CODEX)}broken\n` });
  const [refused, ...others] = await removeTool();
  assert.deepEqual(others, []);
  const [, copy = ''] = /config\.toml: it is not TOML at line \d+\. As it was before: (.+)$/.exec(refused ?? '') ?? [];
  assert.equal(readFileSync(copy, 'utf8'), THEIRS[CODEX]);
});
