// The web site of these checks, and the second judge of what happened: the browser runs as a person has it, so nothing else
// can look into it. The site knows which of its pages are open now, what was clicked and which scripts ran.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Hit {
  readonly path: string;
  readonly name: string;
  readonly at: number;
}

/** `EventSource` keeps a line open for as long as the page is there. */
const page = (name: string): string => `<!doctype html><meta charset="utf-8"><title>${name}</title>
<h1>${name}</h1><p>${'It sells many fine things. '.repeat(10)}</p>
<button id="count" onclick="out.textContent = Number(out.textContent) + 1; fetch('/count?name=${name}')">Count</button>
<output id="out">0</output> <a id="file" href="/file?name=${name}">The report</a>
<label>Password <input id="secret" type="password"></label>
<script>
  if (location.search === '?name=before-setup') localStorage.cart = 'apples';
  new EventSource('/open?name=${name}');
</script>`;

/** What the browser downloads. The name is one that people have, and that no shell and no character set may damage. */
export const REPORT = { name: "Zoë's report (1).txt", text: 'nine lives: ñ, Ł, 漢字\n'.repeat(5000) };

export class Site {
  readonly hits: Hit[] = [];
  readonly #open: string[] = [];
  readonly #server = createServer((request, response) => {
    const { pathname: path, searchParams } = new URL(request.url ?? '/', 'http://x');
    const name = searchParams.get('name') ?? '';
    this.hits.push({ path, name, at: Date.now() });
    if (path === '/open') {
      this.#open.push(name);
      request.once('close', () => this.#open.splice(this.#open.indexOf(name), 1));
      response.writeHead(200, { 'content-type': 'text/event-stream' }).write('\n');
      return;
    }
    if (path === '/file')
      response.setHeader(
        'content-disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(REPORT.name).replaceAll("'", '%27')}`,
      );
    response.setHeader('content-type', path === '/page' ? 'text/html' : 'text/plain; charset=utf-8');
    response.end(path === '/page' ? page(name) : path === '/file' ? REPORT.text : '');
  });

  /** `host`: how the browser reaches this computer. */
  static async start(host = '127.0.0.1'): Promise<Site> {
    const site = new Site(host);
    site.#server.listen(0, '127.0.0.1');
    await once(site.#server, 'listening');
    return site;
  }
  readonly #host: string;
  private constructor(host: string) {
    this.#host = host;
  }

  get url(): string {
    return `http://${this.#host}:${(this.#server.address() as AddressInfo).port}`;
  }
  page = (name: string): string => `${this.url}/page?name=${name}`;
  times = (path: string, name: string): number =>
    this.hits.filter((hit) => hit.path === path && hit.name === name).length;
  /** Pages with this name that are open in a browser now. */
  open = (name: string): number => this.#open.filter((one) => one === name).length;

  stop(): void {
    this.#server.closeAllConnections();
    this.#server.close();
  }
}
