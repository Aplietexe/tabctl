// The pages that tests use. The server writes down what each page tells it: it judges, not the tool that is tested.
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { until } from '../harness/outside.ts';
import { note } from '../harness/record.ts';

const HERE = new URL('./', import.meta.url);
const TYPES: Readonly<Record<string, string>> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript',
  css: 'text/css',
};

/** What a page said. `page` is the name that the test gave it in its address: `?page=…`. */
export interface Said {
  readonly page: string;
  readonly what: string;
  readonly more: unknown;
}

export class Site {
  before?: (url: URL) => Promise<unknown> | undefined;
  readonly said: Said[] = [];
  readonly requests: {
    readonly method: string;
    readonly path: string;
    readonly headers: IncomingMessage['headers'];
  }[] = [];
  readonly #server = createServer((request, response) => void this.#answer(request, response));
  #port = 0;

  static async start(): Promise<Site> {
    const site = new Site();
    await new Promise<void>((done) => site.#server.listen(0, '127.0.0.1', done));
    const address = site.#server.address();
    site.#port = typeof address === 'object' && address ? address.port : 0;
    return site;
  }
  stop(): void {
    this.#server.close();
    this.#server.closeAllConnections();
  }

  /** `host`: without `.test`. Two hosts are two sites. */
  url = (path: string, host = 'site'): string => `http://${host}.test:${this.#port}/${path}`;

  of = (page: string, what?: string): Said[] =>
    this.said.filter((said) => said.page === page && (what === undefined || said.what === what));
  wait = (page: string, what: string): Promise<Said> =>
    until(`page "${page}" says "${what}"`, () => this.of(page, what).at(-1));

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://site.test');
    if (url.pathname === '/said') {
      let body = '';
      for await (const piece of request) body += String(piece);
      this.said.push(JSON.parse(body) as Said);
      note('page', `says ${body}`);
      response.writeHead(204, { 'access-control-allow-origin': '*' }).end();
      return;
    }
    note('site', `${request.method} ${request.headers.host}${request.url}`);
    if (url.pathname === '/go') {
      response.writeHead(302, { location: url.searchParams.get('to') ?? '/' }).end();
      return;
    }
    if (url.pathname === '/slow') {
      const text = String(url.searchParams.get('text'));
      setTimeout(() => response.writeHead(200, { 'content-type': 'text/plain' }).end(text), 700);
      return;
    }
    const late = Number(url.searchParams.get('late') ?? 0);
    if (late > 0) await new Promise((next) => setTimeout(next, late));
    this.requests.push({ method: request.method ?? '', path: url.pathname + url.search, headers: request.headers });
    // as from a server that is far away
    if (url.searchParams.has('far')) await new Promise((next) => setTimeout(next, 300));
    try {
      await this.before?.(url);
      const file = readFileSync(new URL(`.${url.pathname}`, HERE), 'utf8');
      const type = TYPES[url.pathname.split('.').pop() ?? ''] ?? 'text/plain';
      response.writeHead(200, {
        'content-type': type,
        'cache-control': 'no-store',
        ...(url.searchParams.has('save') && { 'content-disposition': 'attachment; filename="saved.txt"' }),
      });
      // {{other}}: the same server under another name, so another site
      response.end(file.replaceAll('{{other}}', this.url('', 'other').slice(0, -1)));
    } catch {
      response.writeHead(404).end('There is no such page.');
    }
  }
}
