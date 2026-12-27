// The files of the harnesses belong to the person. One entry changes in them, and every other character stays.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { add, Broken, remove, removeItem, set, valueAt } from '../../../src/command/json-edit.ts';
import { removeTable, setTable, writtenAt } from '../../../src/command/toml-edit.ts';

const ENTRY = { command: 'node', args: ['mcp.ts'] };
const AT = ['mcpServers', 'tabctl'];

test('JSON: an entry is added in the way the file is laid out', () => {
  const cases: readonly (readonly [string, string])[] = [
    [
      '{\n  "a": 1,\n  "mcpServers": {\n    "x": {}\n  }\n}\n',
      '{\n  "a": 1,\n  "mcpServers": {\n    "x": {},\n    "tabctl": {\n      "command": "node",\n      "args": [\n        "mcp.ts"\n      ]\n    }\n  }\n}\n',
    ],
    ['{"a":1}', '{"a":1, "mcpServers": { "tabctl": { "command": "node", "args": [ "mcp.ts" ] } }}'],
    [
      '{\r\n\t"a": 1\r\n}',
      '{\r\n\t"a": 1,\r\n\t"mcpServers": {\r\n\t\t"tabctl": {\r\n\t\t\t"command": "node",\r\n\t\t\t"args": [\r\n\t\t\t\t"mcp.ts"\r\n\t\t\t]\r\n\t\t}\r\n\t}\r\n}',
    ],
  ];
  for (const [before, after] of cases) {
    assert.equal(set(before, AT, ENTRY), after);
    assert.equal(remove(after, AT.slice(0, before.includes('mcp') ? 2 : 1)), before);
  }
  assert.deepEqual(JSON.parse(set('{}', AT, ENTRY)), { mcpServers: { tabctl: ENTRY } });
});

test('JSON: comments, commas at the end, names that are there twice, and what is no JSON', () => {
  const text = '\uFEFF{\n  // mine\n  "a": [1, 2,], /* "a": 3 */\n  "a": ["x"],\n}';
  assert.deepEqual(valueAt(text, ['a']), ['x']);
  const added = add(text, ['a'], 'y');
  assert.equal(added, text.replace('["x"]', '["x", "y"]'));
  assert.equal(removeItem(added, ['a'], 'y'), text);
  assert.equal(set(text, ['b'], 1), text.replace('["x"],', '["x"],\n  "b": 1,'));
  for (const broken of ['', '{', '{"a" 1}', '{"a":1}}', '{"a":1 "b":2}', '{"a": tru}', '{a:1}', '<<<<<<< HEAD\n{}'])
    assert.throws(() => set(broken, AT, ENTRY), Broken, broken);
  assert.throws(() => set('{"mcpServers": 3}', AT, ENTRY), Broken);
  assert.throws(() => add('{"allow": "all"}', ['allow'], 'x'), Broken);
});

test('JSON: whatever is in the file, only the entry changes, and taking it out gives the same file again', async () => {
  const layouts = fc.constantFrom<string | number | undefined>(undefined, 2, 4, '\t');
  const objects = fc.dictionary(fc.string(), fc.jsonValue());
  await fc.assert(
    fc.property(objects, objects, layouts, fc.boolean(), (others, servers, layout, has) => {
      const { mcpServers: _, ...rest } = others;
      const { tabctl: __, ...mine } = servers;
      const file = has ? { ...rest, mcpServers: mine, last: 1 } : rest;
      const before = JSON.stringify(file, null, layout);
      const after = set(before, AT, ENTRY);
      const whole = { ...file, mcpServers: { ...(has && mine), tabctl: ENTRY } };
      assert.deepEqual(JSON.parse(after), JSON.parse(JSON.stringify(whole)));
      const again = remove(after, has ? AT : AT.slice(0, 1));
      assert.equal(again, before);
    }),
  );
});

const TABLE = ['mcp_servers', 'tabctl'];
const VALUES = { command: '"node"', args: '["mcp.ts"]' };

test('TOML: a table is added at the end, repaired in its place, and taken out again', () => {
  const mine = `# mine
model = "gpt"   # the big one
notes = """
[mcp_servers.tabctl]
"""

[projects."/home/me/[x]"]
trust = 'yes'
list = [ "a", # one ]
  "b" ]`;
  const added = setTable(mine, TABLE, VALUES);
  assert.equal(added, `${mine}\n\n[mcp_servers.tabctl]\ncommand = "node"\nargs = ["mcp.ts"]\n`);
  assert.equal(removeTable(added, TABLE), `${mine}\n`);

  // What the person added to it stays, also the comments. What we wrote is repaired.
  const edited =
    added.replace('command = "node"', 'command = "old" # me\nenabled = false') + '\n# about y\n[y]\na = 1\n';
  assert.equal(setTable(edited, TABLE, VALUES), edited.replace('"old"', '"node"'));
  assert.equal(writtenAt(edited, [...TABLE, 'enabled']), 'false');
  const more = setTable(edited, [...TABLE, 'tools', 'browser'], { approval_mode: '"approve"' });
  assert.equal(removeTable(more, TABLE), `${mine}\n\n# about y\n[y]\na = 1\n`);
  assert.equal(
    setTable(edited, TABLE, { ...VALUES, more: '1' }),
    edited.replace('"old"', '"node"').replace('tabctl]\ncommand', 'tabctl]\nmore = 1\ncommand'),
  );
});

test('TOML: where a table cannot be added after it, and what is no TOML', () => {
  for (const other of [
    'mcp_servers = { x = { command = "a" } }',
    '[mcp_servers]\ntabctl = { command = "a" }',
    'mcp_servers.tabctl.command = "a"',
    '[[mcp_servers]]\nname = "x"',
  ])
    assert.throws(() => setTable(other, TABLE, VALUES), Broken, other);
  for (const broken of ['[a', 'a = ', 'a = "x', 'a "x"', '[a] b', 'a = [1, 2', '<<<<<<< HEAD'])
    assert.throws(() => setTable(broken, TABLE, VALUES), Broken, broken);
  assert.equal(setTable('', TABLE, {}), '[mcp_servers.tabctl]\n');
  assert.match(setTable('[mcp_servers.x]\r\na = 1\r\n', TABLE, VALUES), /1\r\n\r\n\[mcp_servers.tabctl\]\r\ncommand/);
});
