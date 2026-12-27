// The sites that people sign in to here. The server writes down what each of them got: it judges, not what login() says.
//
// uni.localhost and evil.localhost are two sites, and both count as secure, because they are on this machine.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { until } from '../../harness/outside.ts';
import { note } from '../../harness/record.ts';

export type Host = `${'uni' | 'www.uni' | 'evil' | 'shop' | 'bare'}.localhost` | 'uni.test';
export interface Got {
  readonly host: string;
  readonly path: string;
  /** The name that the test gave the page: `?page=…`. */
  readonly page: string;
  readonly fields: Readonly<Record<string, string>>;
}
type Answer = (url: URL, fields: Got['fields']) => string | Promise<string>;

export class LoginSite {
  readonly got: Got[] = [];
  readonly #pages: Readonly<Record<string, Answer>>;
  readonly #server = createServer((request, response) => void this.#answer(request, response));
  #port = 0;
  #names = 0;

  private constructor(pages: Readonly<Record<string, Answer>>) {
    this.#pages = pages;
  }

  static async start(pages: Readonly<Record<string, Answer>>): Promise<LoginSite> {
    const site = new LoginSite(pages);
    await new Promise<void>((done) => site.#server.listen(0, '127.0.0.1', done));
    const address = site.#server.address();
    site.#port = typeof address === 'object' && address ? address.port : 0;
    return site;
  }
  stop(): void {
    this.#server.close();
    this.#server.closeAllConnections();
  }

  readonly name = (): string => `p${++this.#names}`;
  readonly url = (host: Host, path: string, page = ''): string =>
    `http://${host}:${this.#port}${path}${path.includes('?') ? '&' : '?'}page=${page}`;
  /** What was sent to it from a page, in order. */
  readonly sent = (page: string): Got[] => this.got.filter((got) => got.page === page && got.path !== '/told');
  readonly told = (page: string): string[] =>
    this.got.filter((got) => got.page === page && got.path === '/told').map(({ fields }) => fields['what'] ?? '');
  /** The form was sent, so the page leaves, or has left already. */
  readonly isLeft = (page: string): boolean => this.sent(page).some(({ path }) => path === '/in');
  readonly wait = (page: string, what: string): Promise<true> =>
    until(`page ${page} says ${what}`, () => this.told(page).includes(what));

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const host = request.headers.host ?? '';
    const url = new URL(request.url ?? '/', `http://${host}`);
    let body = '';
    for await (const piece of request) body += String(piece);
    const fields = Object.fromEntries(new URLSearchParams(body));
    const page = url.searchParams.get('page') ?? '';
    if (request.method === 'POST') this.got.push({ host: url.hostname, path: url.pathname, page, fields });
    const about = `${request.method} ${url.hostname}${url.pathname}${url.search} ${body}`;
    note('site', about);
    const since = Date.now();
    const text = await this.#pages[url.pathname]?.(url, fields);
    if (Date.now() - since > 100) note('site', `answers after ${Date.now() - since} ms: ${about}`);
    const type = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    // {{evil}}, {{uni}}: the same server under another name
    const names = (all: string, name: string): string =>
      all.replaceAll(`{{${name}}}`, `http://${name}.localhost:${this.#port}`).replaceAll('{{page}}', page);
    if (text === undefined) response.writeHead(url.pathname === '/told' ? 204 : 404, type).end();
    else response.writeHead(200, type).end(['uni', 'evil'].reduce(names, text));
  }
}

/** `more`: into the page after its form. */
export const html = (title: string, body: string): string =>
  `<!doctype html><title>${title}</title><script>
     const page = new URLSearchParams(location.search).get('page');
     const tell = (what) => fetch('/told?page=' + page, { method: 'POST', body: new URLSearchParams({ what }), keepalive: true });
   </script><h1>${title}</h1>${body}`;
export const form = (to: string, inside: string, more = ''): string =>
  `<form method="post" action="${to}${to.includes('?') ? '&' : '?'}page={{page}}" ${more}>${inside}<button>Sign in</button></form>`;
export const USER = '<label>User name <input name="user" autocomplete="username"></label>';
export const PASSWORD = '<label>Password <input name="password" type="password"></label>';
export const CODE = '<label>Code <input name="code" autocomplete="one-time-code"></label>';
/** The other extension of the test takes this for a password field that is used, and adds its frame. */
export const LURE = `(() => {
  const lure = Object.assign(document.createElement('input'), { type: 'password', hidden: true });
  document.body?.append(lure);
  lure.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
})()`;
