import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMIT, oneWorld } from './start.ts';

const here = oneWorld();

const FIELDS = `document.body.innerHTML = '<input id="number" type="number"><input id="mail" type="email">' +
  '<input id="secret" type="password"><input id="short" maxlength="3"><textarea id="long"></textarea>' +
  '<div id="rich" contenteditable></div><input id="fixed" readonly value="as it was"><button id="none">None</button>' +
  '<iframe id="frame" srcdoc="<input id=inside>"></iframe>'`;

test('every kind of field gets its text once, and what takes none is left alone', LIMIT, async () => {
  const page = await here.agent.open(here.site.url(`form.html?page=${here.name()}`));
  await page.evaluate(FIELDS);
  await page.evaluate(`globalThis.keys = []; addEventListener('keydown', (e) => keys.push(e.key), true)`);
  const texts = { number: '12', mail: 'a@b.test', secret: 'pass', long: 'one\ntwo' };
  for (const [id, text] of Object.entries(texts)) {
    await page.locator(`#${id}`).fill(text);
    assert.equal(await page.locator(`#${id}`).inputValue(), text);
  }
  await page.locator('#short').focus();
  await page.keyboard.insertText('abcdef');
  assert.equal(await page.locator('#short').inputValue(), 'abc');
  await page.locator('#rich').fill('rich');
  assert.equal(await page.locator('#rich').innerText(), 'rich');
  await page.frameLocator('#frame').locator('#inside').fill('inside');
  assert.equal(await page.frameLocator('#frame').locator('#inside').inputValue(), 'inside');
  for (const id of ['fixed', 'none']) {
    await page.locator(`#${id}`).focus();
    await page.keyboard.insertText('nothing');
    await page.keyboard.press('x');
  }
  assert.equal(await page.locator('#fixed').inputValue(), 'as it was');
  assert.equal(await page.evaluate("keys.filter((key) => key === 'x').length"), 2);
  // `setContent` takes all listeners off the page, ours too.
  await page.setContent('<input id="new">');
  await page.locator('#new').fill('written');
  await page.locator('#new').press('End');
  await page.keyboard.type(' on');
  assert.equal(await page.locator('#new').inputValue(), 'written on');
  await page.close();
});
