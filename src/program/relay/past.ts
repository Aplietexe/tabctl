// Behind a full-page warning. The browser does not let an extension go on there, and what the person allows it remembers
// for all their tabs. So the program asks the server itself, whatever its certificate says, and the browser shows what it
// is given. Cookies stay the browser's: it sends its own along with the request, and takes those of the answer.
import { lookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import type { JsonObject } from '../../shared/channel.ts';

export interface Asked {
  readonly url: string;
  readonly method: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Buffer | undefined;
}

const UNPACK: Readonly<Record<string, (packed: Buffer) => Promise<Buffer>>> = {
  gzip: promisify<Buffer, Buffer>(zlib.gunzip),
  deflate: promisify<Buffer, Buffer>(zlib.inflate),
  br: promisify<Buffer, Buffer>(zlib.brotliDecompress),
  zstd: promisify<Buffer, Buffer>(zlib.zstdDecompress),
};
/** To the browser every name that ends so is this machine. Not every system knows that. */
const asTheBrowser: LookupFunction = (name, options, done) =>
  lookup(/\.localhost\.?$/.test(name) ? 'localhost' : name, options, done);
const OF_THE_WAY = /^(content-encoding|content-length|transfer-encoding|connection|keep-alive)$/i;

export async function fetchPast(asked: Asked, languages: string, signal: AbortSignal): Promise<JsonObject> {
  const { body } = asked;
  // What the browser adds only when a request leaves it.
  const headers = {
    'accept-encoding': Object.keys(UNPACK).join(', '),
    'accept-language': languages,
    ...Object.fromEntries(asked.headers),
    ...(body && { 'content-length': body.length }),
  };
  const answer = await new Promise<http.IncomingMessage>((done, failed) => {
    const options = { method: asked.method, headers, signal, lookup: asTheBrowser };
    const request = asked.url.startsWith('https:')
      ? https.request(asked.url, { ...options, rejectUnauthorized: false })
      : http.request(asked.url, options);
    request.on('response', done).on('error', failed).end(body);
  });
  const pieces: Buffer[] = [];
  for await (const piece of answer) pieces.push(piece as Buffer);
  const packed = Buffer.concat(pieces);
  const unpack = packed.length ? UNPACK[answer.headers['content-encoding'] ?? ''] : undefined;
  const { rawHeaders: raw, statusCode = 502, statusMessage = '' } = answer;
  const pairs = raw.flatMap((name, i) => (i % 2 ? [] : [{ name, value: raw[i + 1] ?? '' }]));
  return {
    responseCode: statusCode,
    ...(statusMessage && { responsePhrase: statusMessage }),
    responseHeaders: pairs.filter(({ name }) => !OF_THE_WAY.test(name)),
    body: (unpack ? await unpack(packed) : packed).toString('base64'),
  };
}

/** As Chrome writes it: `it,en-US;q=0.9,en;q=0.8`. */
export const languagesAsSent = (languages: readonly string[]): string =>
  languages.map((one, i) => (i ? `${one};q=${Math.max(0.1, 1 - i / 10).toFixed(1)}` : one)).join(',');
