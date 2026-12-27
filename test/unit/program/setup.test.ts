// What is said to the browser again when a tab is connected again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Setup, setsUp } from '../../../src/program/relay/setup.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';

const COMMANDS: readonly [string, JsonObject][] = [
  ['Page.enable', {}],
  ['Emulation.setTimezoneOverride', { timezoneId: 'Europe/Rome' }],
  ['DOM.setFileInputFiles', { objectId: '1', files: ['/one.txt'] }],
  ['Network.setCookies', { cookies: [] }],
  ['Page.setDocumentContent', { html: '' }],
  ['Input.dispatchMouseEvent', { type: 'mousePressed' }],
  ['Network.setExtraHTTPHeaders', { headers: { a: '1' } }],
  ['Network.setExtraHTTPHeaders', { headers: { a: '2' } }],
];

async function again(setup: Setup): Promise<string[]> {
  const said: string[] = [];
  const send = async (method: string, params: JsonObject): Promise<JsonObject> => {
    said.push(`${method} ${JSON.stringify(params)}`);
    return {};
  };
  await setup.sayAgain(send, []);
  return said;
}

test('only what stays in force is said again, each with its last value', async () => {
  const setup = new Setup();
  for (const [method, params] of COMMANDS) await setup.send(method, params, async () => ({}));
  assert.deepEqual(await again(setup), [
    'Page.enable {}',
    'Emulation.setTimezoneOverride {"timezoneId":"Europe/Rome"}',
    'Network.setExtraHTTPHeaders {"headers":{"a":"2"}}',
  ]);
});

test('what does something once is not repeated either when the connection breaks in the middle', () => {
  assert.deepEqual(
    COMMANDS.map(([method]) => method).filter((method) => !setsUp(method)),
    ['DOM.setFileInputFiles', 'Network.setCookies', 'Page.setDocumentContent', 'Input.dispatchMouseEvent'],
  );
});

test('what the browser refused is not said again, but what a broken connection kept from it is', async () => {
  const setup = new Setup();
  const zone = 'Emulation.setTimezoneOverride';
  await setup.send(zone, { timezoneId: 'Europe/Rome' }, async () => ({}));
  const no = (why: string) => () => Promise.reject(Error(why));
  await assert.rejects(
    setup.send(zone, { timezoneId: 'Nowhere' }, no('{"code":-32602,"message":"Invalid timezone ID"}')),
  );
  assert.deepEqual(await again(setup), [`${zone} {"timezoneId":"Europe/Rome"}`]);
  await assert.rejects(setup.send(zone, { timezoneId: 'Asia/Tokyo' }, no('Detached while handling command.')));
  assert.deepEqual(await again(setup), [`${zone} {"timezoneId":"Asia/Tokyo"}`]);
});
