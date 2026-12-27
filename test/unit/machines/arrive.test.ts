// The whole of what an agent gets for one call.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { toResult } from '../../../src/connector/arrive.ts';
import { LONGEST } from '../../../src/shared/fit.ts';
import type { Answer } from '../../../src/shared/wire.ts';
import { newFolder } from './connector.ts';

process.env['TABCTL_HOME'] = newFolder('home');

async function textOf(answer: Omit<Answer, 'ok'>): Promise<string> {
  const [first] = (await toResult({ ok: true, ...answer }, 'abc234')).content;
  return first?.type === 'text' ? first.text : '';
}

test('every answer starts with a mark, also one with only a picture', async () => {
  const image = { mime: 'image/png', base64: '' };
  assert.match(await textOf({ parts: [], images: [image] }), /^\[tabctl \w{5}\] From your script:$/);
  assert.match(await textOf({ parts: [{ text: 'a' }] }), /^\[tabctl \w{5}\] From your script:\na$/);
  assert.match(await textOf({ parts: [{ line: 'a' }, { text: 'b' }] }), /^\[tabctl \w{5}\] a\nb$/);
});

test('no answer is longer than the maximum, whatever we say in it', async () => {
  let cut = 0;
  for (let length = LONGEST - 60; length <= LONGEST + 5; length++) {
    const text = await textOf({ parts: [{ text: 'x'.repeat(length) }] });
    assert.ok(text.length <= LONGEST, `${text.length} for a text of ${length}`);
    const file = /is in "(.*)"\./.exec(text)?.[1];
    if (file === undefined) assert.ok(text.endsWith('x'.repeat(length)));
    else {
      cut += 1;
      assert.equal(readFileSync(file, 'utf8'), 'x'.repeat(length));
    }
  }
  assert.ok(cut > 5 && cut < 60, `${cut} were cut`);
});

test(
  'a long answer that cannot be saved still arrives, and says how to get the rest',
  { skip: process.platform === 'win32' },
  async () => {
    const folder = path.join(newFolder('full'), 'answers');
    // Nobody can make a folder in a file.
    writeFileSync(folder, '');
    const before = process.env['TABCTL_HOME'];
    process.env['TABCTL_HOME'] = path.dirname(folder);
    try {
      const text = await textOf({ parts: [{ text: `start${'x'.repeat(LONGEST)}end` }] });
      assert.match(
        text,
        /could not be saved on this machine: .*call with `job`: "job-abc234"\.\n.*From your script:\nstart/,
      );
      assert.ok(text.endsWith('end') && text.length <= LONGEST);
    } finally {
      process.env['TABCTL_HOME'] = before;
    }
  },
);
