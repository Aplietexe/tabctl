import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { download, LIMIT, oneWorld, read } from './start.ts';

const here = oneWorld();

test(
  'a name that is too long for a file: the browser does not ask the person, and the file is right',
  LIMIT,
  async () => {
    const script = here.script();
    const page = await script.open(here.name());
    for (const [name, ending] of [
      ['long'.repeat(80), '.txt'],
      ['né🙂'.repeat(60), '.pdf'],
      [`${'long'.repeat(80)}`, ''],
    ]) {
      await page.evaluate((download) => {
        const link = Object.assign(document.createElement('a'), { id: 'long', textContent: 'long', download });
        link.href = URL.createObjectURL(new Blob([`in ${download}`]));
        document.querySelector('#long')?.remove();
        document.body.prepend(link);
      }, `${name}${ending}`);
      const file = await here.files.give(script, await download(page, '#long'));
      assert.equal(read(file), `in ${name}${ending}`);
      // without one the browser gives it one
      if (ending) assert.equal(path.extname(file), ending);
    }
    assert.deepEqual(script.facts, []);
  },
);
