import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { fetchPast } from '../../../src/program/relay/past.ts';

test('behind a warning a name that ends in .localhost is this machine, also where the system does not know it', async (t) => {
  const server = createServer((request, response) => response.end(request.headers.host)).listen(0, 'localhost');
  t.after(() => server.close());
  await new Promise((listens) => server.once('listening', listens));
  const { port } = server.address() as AddressInfo;
  const asked = { url: `http://app.localhost:${port}/`, method: 'GET', headers: [], body: undefined };
  const { body } = await fetchPast(asked, 'en', AbortSignal.timeout(5000));
  assert.ok(typeof body === 'string');
  assert.equal(Buffer.from(body, 'base64').toString(), `app.localhost:${port}`);
});
