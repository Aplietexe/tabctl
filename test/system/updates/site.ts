// The web site of this test. It knows which scripts ran, when, and how often.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Hit {
  readonly id: string;
  readonly at: number;
}
export interface Site {
  readonly url: string;
  readonly hits: Hit[];
  close(): void;
}

/** What a page marked secret shows, so that nobody may see it. */
export const HIDDEN = 'only for the person';

const PAGE = `<!doctype html><meta charset="utf-8"><title>Shop</title>
<h1>A shop</h1><p>${'It sells many fine things. '.repeat(10)}</p><p>${HIDDEN}</p>
<button id="count" onclick="out.textContent = Number(out.textContent) + 1">Count</button> <output id="out">0</output>
<label>Password <input id="secret" type="password"></label>`;

export async function startSite(): Promise<Site> {
  const hits: Hit[] = [];
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://x');
    if (pathname === '/ran') hits.push({ id: searchParams.get('id') ?? '', at: Date.now() });
    response.setHeader('content-type', 'text/html');
    response.end(pathname === '/page' ? PAGE : '');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    hits,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
