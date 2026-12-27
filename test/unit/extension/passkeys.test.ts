// Which passkeys a page asks for in a way that the browser surely likes. That the browser agrees is in
// test/system/windows/options.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { isPlainPasskey, Place } from '../../../extension/passkeys.ts';

const FILE = '_name';
const file = new URL('../../../extension/passkeys.ts', import.meta.url).href;
const { isPlainPasskey: isPlain } = (await import(file)) as { isPlainPasskey: typeof isPlainPasskey };

const bytes = (length: number): string => `${FILE} bytes ${length}`;
const PLACE: Place = {
  origin: 'https://accounts.shop.co.uk',
  domain: 'shop.co.uk',
  isAlone: true,
  mayGet: true,
  mayCreate: true,
};
const key = { type: 'public-key', id: bytes(64) };
/** As sites give them, and as the servers of common libraries do. */
const GET = {
  challenge: bytes(32),
  timeout: 60_000,
  rpId: 'shop.co.uk',
  allowCredentials: [{ ...key, transports: ['internal', 'hybrid'] }, key],
  userVerification: 'preferred',
  hints: [],
  extensions: { appid: 'https://accounts.shop.co.uk/u2f', uvm: true },
};
const CREATE = {
  challenge: bytes(32),
  rp: { name: 'Shop', id: 'shop.co.uk' },
  user: { id: bytes(16), name: 'a@shop.co.uk', displayName: '' },
  pubKeyCredParams: [-8, -7, -257].map((alg) => ({ type: 'public-key', alg })),
  timeout: 60_000,
  attestation: 'none',
  excludeCredentials: [],
  authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
  extensions: { credProps: true },
};
const get = (more: object = {}, beside: object = {}, place: Partial<Place> = {}): boolean =>
  isPlain('get', { publicKey: { ...GET, ...more }, ...beside }, { ...PLACE, ...place }, FILE);
const create = (more: object = {}, beside: object = {}, place: Partial<Place> = {}): boolean =>
  isPlain('create', { publicKey: { ...CREATE, ...more }, ...beside }, { ...PLACE, ...place }, FILE);

test('what sites give', () => {
  assert.ok(get());
  assert.ok(create());
  assert.ok(isPlain('get', { publicKey: { challenge: bytes(16) } }, PLACE, FILE));
  assert.ok(get({}, { mediation: 'optional', password: true }));
  assert.ok(get({ status: 'ok', errorMessage: '' }), 'fields that the browser does not know');
  assert.ok(get({ rpId: undefined, timeout: undefined, extensions: undefined }));
  assert.ok(get({ rpId: 'localhost' }, {}, { origin: 'http://localhost:3000', domain: '' }) === false, 'its appid');
  assert.ok(
    isPlain(
      'get',
      { publicKey: { challenge: bytes(16), rpId: 'localhost' } },
      { ...PLACE, origin: 'http://localhost:3000', domain: '' },
      FILE,
    ),
  );
});

test('whose site it is', () => {
  for (const rpId of ['accounts.shop.co.uk', 'shop.co.uk']) assert.ok(get({ rpId }), rpId);
  for (const rpId of [
    'co.uk',
    'uk',
    'hop.co.uk',
    'x.accounts.shop.co.uk',
    'other.co.uk',
    'shop.com',
    '',
    '.shop.co.uk',
    5,
  ])
    assert.ok(!get({ rpId }), String(rpId));
  assert.ok(!get({ rpId: 'shop.co.uk' }, {}, { domain: '' }), 'nobody knows its public ending');
  assert.ok(!get({ rpId: undefined }, {}, { origin: 'https://192.0.2.1' }));
  assert.ok(!get({ rpId: undefined }, {}, { origin: 'https://[2001:db8::1]' }));
  assert.ok(!get({}, {}, { origin: 'null' }));
});

test('where it may not ask, or only after a click', () => {
  assert.ok(!get({}, {}, { mayGet: false }));
  assert.ok(get({}, {}, { isAlone: false, mayCreate: false }));
  assert.ok(!create({}, {}, { mayCreate: false }));
  assert.ok(!create({}, {}, { isAlone: false }));
});

test('what the browser has to say something about, or may', () => {
  const wrong: Record<string, boolean> = {
    'no challenge': get({ challenge: undefined }),
    'a text for bytes': get({ challenge: 'bytes 16' }),
    'a file for bytes': get({ challenge: `${FILE} 16 0 ` }),
    'a time that is a text': get({ timeout: '1' }),
    'too many keys': get({ allowCredentials: Array(65).fill(key) }),
    'a key without id': get({ allowCredentials: [{ type: 'public-key' }] }),
    'the address of another': get({ extensions: { appid: 'https://shop.com' } }),
    'an extension for new ones': get({ extensions: { credProps: true } }),
    'an unknown extension': get({ extensions: { odd: 1 } }),
    'a signal': get({}, { signal: 5 }),
    'another kind too': get({}, { otp: { transport: ['sms'] } }),
    'only if there is one': get({}, { uiMode: 'immediate' }),
    'a long user': create({ user: { ...CREATE.user, id: bytes(65) } }),
    'a user without name': create({ user: { id: bytes(1), displayName: 'a' } }),
    'no site': create({ rp: undefined }),
    'an odd algorithm': create({ pubKeyCredParams: [{ type: 'public-key', alg: 'x' }] }),
    'a password too': create({}, { password: { id: 'a' } }),
    nothing: isPlain('get', {}, PLACE, FILE),
  };
  assert.deepEqual(
    Object.entries(wrong).filter(([, isPlain]) => isPlain),
    [],
  );
});
