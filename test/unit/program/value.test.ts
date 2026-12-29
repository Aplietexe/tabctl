// What an agent reads of the value that its script returned.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { piecesOf } from '../../../src/program/report/value.ts';

const PNG = Buffer.from('\u0089PNG\r\n\u001a\n.', 'latin1');
const texts = (value: unknown): unknown[] =>
  piecesOf(value, () => undefined).map((piece) => ('text' in piece ? piece.text : Object.keys(piece)[0]));

void test('a text is itself, data is JSON, and what JSON does not know has words', () => {
  const round: Record<string, unknown> = { a: 1 };
  round['again'] = round;
  const CASES: [unknown, string[]][] = [
    [undefined, []],
    ['as it is\n"so"', ['as it is\n"so"']],
    [{ a: [1, null, true] }, ['{"a":[1,null,true]}']],
    [0, ['0']],
    [null, ['null']],
    [12n, ['"12"']],
    [new Map([['a', new Set([1])]]), ['{"a":[1]}']],
    [new Error('no'), ['"Error: no"']],
    [{ file: Promise.resolve('ready') }, ['{"file":"(Promise, use await before returning this value)"}']],
    [{ constructor: 'test', _type: 'Page', _connection: 1 }, ['{"constructor":"test","_type":"Page","_connection":1}']],
    [round, ['{"a":1,"again":"(the same again)"}']],
    [{ at: new Date(0), like: /a/g }, ['{"at":"1970-01-01T00:00:00.000Z","like":"/a/g"}']],
  ];
  for (const [value, wanted] of CASES) assert.deepEqual(texts(value), wanted);
});

void test('long texts inside of data can be read', () => {
  const long = 'one\ntwo\nthree';
  assert.deepEqual(texts({ url: 'a', text: long }), [`url: a\ntext:\n${long}`]);
});

void test('pictures are pictures, other bytes a file, and both have their place in the data', () => {
  assert.deepEqual(texts(PNG), ['image']);
  assert.deepEqual(texts([PNG, PNG]), ['image', 'image']);
  assert.deepEqual(texts({ shot: PNG }), ['{"shot":"(bytes 1, 9 long)"}', 'image']);
  assert.deepEqual(
    piecesOf(Buffer.from('%PDF-1.7'), () => undefined),
    [{ bytes: Buffer.from('%PDF-1.7'), name: 'data.pdf' }],
  );
});

void test('bytes are what their start says, and only if all of it is there', () => {
  const CASES: Readonly<Record<string, string>> = {
    '\u0089PNG\r\n\u001a\n....': 'image/png',
    '\u00ff\u00d8\u00ff\u00e0........': 'image/jpeg',
    'GIF87a......': 'image/gif',
    'GIF89a......': 'image/gif',
    'RIFF....WEBPVP8 ': 'image/webp',
    'RIFF....WAVEfmt ': 'data.bin',
    'RIFF....AVI LIST': 'data.bin',
    RIFF: 'data.bin',
    'GIF8 or not': 'data.bin',
    '\u0089PNG, says a text': 'data.bin',
    '%PDF-1.7': 'data.pdf',
    '%PDF is a format': 'data.bin',
    'PK\u0003\u0004........': 'data.zip',
    '': 'data.bin',
  };
  for (const [start, wanted] of Object.entries(CASES)) {
    const [piece] = piecesOf(Buffer.from(start, 'latin1'), () => undefined);
    assert.equal(piece && ('image' in piece ? piece.image.mime : 'bytes' in piece && piece.name), wanted, start);
  }
});
