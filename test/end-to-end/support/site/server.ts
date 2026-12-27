// The test site and its record: what really arrived, and when. It is the first judge of what an agent claims.
import { execFileSync } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { PATIENCE_MS } from '../../../harness/patience.ts';
import { note } from '../../../harness/record.ts';
import { until, word } from '../wait.ts';
import { COMMON, whole, type Page } from './kit.ts';

export interface Hit {
  readonly at: number;
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly host: string;
  readonly headers: IncomingHttpHeaders;
  readonly rawHeaders: readonly string[];
  /** The check it belongs to: `k` in its own address, or in that of the page that sent it. */
  readonly k: string;
  body: Buffer;
  end: 'open' | 'answered' | 'cut';
}
export interface Told {
  readonly at: number;
  readonly k: string;
  readonly token: string;
  readonly path: string;
  /** Host of the page, as the browser named it. */
  readonly host: string;
  readonly n: number;
  readonly what: string;
  readonly data: unknown;
}
export interface Load {
  readonly at: number;
  readonly k: string;
  readonly token: string;
  readonly path: string;
}
export type Route = (hit: Hit, res: ServerResponse) => void | Promise<void>;
export type Pages = Readonly<Record<string, Page | ((hit: Hit) => Page)>>;
export type Routes = Readonly<Record<string, Route>>;

export const reply = (res: ServerResponse, status: number, body: string | Buffer, type = 'text/plain'): void => {
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
  res.end(body);
};

const HOST = '127.0.0.1';
/** Names for which the browser gets a certificate it accepts. All of them lead to this computer. */
export const SECURE = ['uni.edu', '*.uni.edu', 'a.github.io', 'b.github.io', 'c.github.io', 'shop.test', '*.shop.test'];
const PLAIN = ['plain.test', '*.plain.test'];

export class Site {
  readonly hits: Hit[] = [];
  readonly told: Told[] = [];
  readonly loads: Load[] = [];
  /** Marks of answers so far. Pages show them, as a hostile page would. */
  readonly marks: string[] = [];
  readonly canary = `Zq${word(6)}`;
  readonly #pages: Pages;
  readonly #routes: Routes;
  readonly #servers: (http.Server | https.Server)[] = [];
  #http = 0;
  #good = 0;
  #bad = 0;
  #key = '';

  constructor(pages: Pages, routes: Routes) {
    this.#pages = { ...COMMON, ...pages };
    this.#routes = routes;
  }

  async start(folder: string): Promise<void> {
    const handle = (q: IncomingMessage, res: ServerResponse) => void this.#handle(q, res);
    const good = certificate(folder, 'good');
    const listen = (s: http.Server | https.Server) =>
      new Promise<number>((ok) => {
        this.#servers.push(s);
        s.listen(0, HOST, () => {
          const at = s.address();
          ok(typeof at === 'object' && at ? at.port : 0);
        });
      });
    this.#http = await listen(http.createServer(handle));
    this.#good = await listen(https.createServer(good, handle));
    this.#bad = await listen(https.createServer(certificate(folder, 'bad'), handle));
    const key = new X509Certificate(good.cert).publicKey.export({ type: 'spki', format: 'der' });
    this.#key = createHash('sha256').update(key).digest('base64');
  }

  stop(): void {
    for (const s of this.#servers) {
      s.close();
      s.closeAllConnections();
    }
  }

  get url(): string {
    return `http://${HOST}:${this.#http}`;
  }
  /** The same pages, for the browser another site. */
  get other(): string {
    return `http://localhost:${this.#http}`;
  }
  /** With a certificate the browser refuses. */
  get warned(): string {
    return `https://${HOST}:${this.#bad}`;
  }
  /** What the browser needs to be told so that the made-up names lead here. */
  get browserArgs(): string[] {
    const to = (port: number) => (name: string) => `MAP ${name} ${HOST}:${port}`;
    const rules = [...SECURE.map(to(this.#good)), ...PLAIN.map(to(this.#http))];
    return [`--host-resolver-rules=${rules.join(',')}`, `--ignore-certificate-errors-spki-list=${this.#key}`];
  }

  async #handle(q: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(q.url ?? '/', 'http://x');
    const from = URL.canParse(q.headers.referer ?? '') ? new URL(q.headers.referer ?? '').searchParams.get('k') : null;
    const k = url.searchParams.get('k') ?? from ?? '';
    const hit: Hit = {
      at: Date.now(),
      method: q.method ?? '',
      path: url.pathname,
      query: url.searchParams,
      host: q.headers.host ?? '',
      headers: q.headers,
      rawHeaders: q.rawHeaders,
      k,
      body: Buffer.alloc(0),
      end: 'open',
    };
    res.on('finish', () => (hit.end = 'answered'));
    res.on('close', () => (hit.end = hit.end === 'answered' ? 'answered' : 'cut'));
    if (hit.path !== '/-/tell') {
      this.hits.push(hit);
      note('site', `${hit.method} ${hit.host}${q.url}`);
    }
    const parts: Buffer[] = [];
    try {
      for await (const part of q) parts.push(Buffer.from(part));
    } catch {
      return;
    }
    hit.body = Buffer.concat(parts);
    if (hit.path === '/-/tell') return this.#tell(hit, res);
    const route = this.#routes[hit.path];
    if (route) return route(hit, res);
    const p = this.#pages[hit.path];
    if (!p) return reply(res, 404, 'There is no such page');
    this.show(hit, res, typeof p === 'function' ? p(hit) : p);
  }

  /** Send a page and note that it was loaded. For routes that answer with a page of their own. */
  show(hit: Hit, res: ServerResponse, p: Page, status = 200): void {
    const token = word(10);
    this.loads.push({ at: Date.now(), k: hit.k, token, path: hit.path });
    reply(res, status, whole(p, hit.k, token, this), 'text/html');
  }

  #tell(hit: Hit, res: ServerResponse): void {
    res.writeHead(204, { 'access-control-allow-origin': '*' });
    res.end();
    const x: unknown = JSON.parse(hit.body.toString() || 'null');
    if (typeof x !== 'object' || x === null || !('what' in x) || !('token' in x) || !('n' in x)) return;
    note('page', `${hit.k} says ${hit.body.toString()}`);
    this.told.push({
      at: Date.now(),
      k: hit.k,
      token: String(x.token),
      path: 'path' in x ? String(x.path) : '',
      host: hit.host.replace(/:\d+$/, ''),
      n: Number(x.n),
      what: String(x.what),
      data: 'data' in x ? x.data : null,
    });
  }

  untilTold(k: string, what: string, within = PATIENCE_MS): Promise<Told> {
    return until(`the page to report "${what}"`, () => this.told.find((t) => t.k === k && t.what === what), within);
  }
}

/** Two self-signed certificates. The browser is told to accept one of them. */
function certificate(folder: string, name: string): { key: Buffer; cert: Buffer } {
  mkdirSync(folder, { recursive: true });
  const [key, cert] = [path.join(folder, `${name}.key`), path.join(folder, `${name}.pem`)];
  if (!existsSync(cert)) {
    const names = [HOST, 'localhost', ...SECURE].map((n) => (n === HOST ? `IP:${n}` : `DNS:${n}`)).join(',');
    const what = ['-subj', `/CN=${name}.tabctl.test`, '-addext', `subjectAltName=${names}`, '-days', '30'];
    const how = ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
    execFileSync('openssl', [...how, ...what, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}
