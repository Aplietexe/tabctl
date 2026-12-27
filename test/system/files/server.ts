// Sends files in every way that a server can, and writes down what it sent to whom.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { note } from '../../harness/record.ts';

export const hashOf = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

export interface Upload {
  readonly page: string;
  readonly trusted: boolean;
  readonly files: readonly { readonly name: string; readonly path: string; readonly hash: string }[];
}

const PAGE = (search: URLSearchParams): string => `<!doctype html><title>${search.get('page') ?? ''}</title>
<a id="same" href="/same">same</a> <a id="saved" href="/same" download>saved</a>
<a id="blank" href="/same?blank" target="_blank">blank</a> <a id="sent-on" href="/sent-on" download>sent on</a>
<a id="drip" href="/drip">drip</a> <a id="big" href="/big">big</a> <a id="crx" href="/tool.crx">crx</a>
<a id="cut" href="/cut?length=1">cut</a> <a id="cut-open" href="/cut">cut</a> <a id="cut-zip" href="/cut?gzip=1">cut</a>
<a id="gone" href="/gone">gone</a>
<form action="/same" method="post"><button id="post">post</button></form>
<button id="blob">blob</button> <button id="data">data</button> <button id="links">links</button> <button id="frames">frames</button>
<form id="form" action="/received" method="post" enctype="multipart/form-data" target="answer">
  <input type="file" id="one" name="one"><input type="file" id="many" name="many" multiple>
  <input type="file" id="folder" name="folder" webkitdirectory><button id="send">send</button></form>
<iframe name="answer" id="answer"></iframe>
${search.has('around') ? `<iframe id="other" src="http://127.0.0.1:${search.get('around')}/page?page=${search.get('page')}-inner"></iframe>` : ''}
<script>
  const page = new URLSearchParams(location.search).get('page');
  const link = (href, name) => Object.assign(document.createElement('a'), { href, download: name }).click();
  const on = (id, run) => (document.getElementById(id).onclick = run);
  on('blob', () => link(window.URL.createObjectURL(new Blob(['blob of ' + page])), 'blob.txt'));
  on('data', () => link('data:application/octet-stream,' + 'x'.repeat(3_000_000), 'data.bin'));
  on('links', () => { for (let i = 0; i < 14; i++) link('/paper?i=' + i, ''); });
  on('frames', () => { for (let i = 0; i < 14; i++) document.body.append(Object.assign(document.createElement('iframe'), { src: '/paper?i=' + i })); });
  addEventListener('change', async (event) => {
    const files = [];
    for (const file of event.target.files) {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
      files.push({ name: file.name, path: file.webkitRelativePath, hash: hash.toHex() });
    }
    fetch('/uploaded', { method: 'POST', body: JSON.stringify({ page, trusted: event.isTrusted, files }) });
  }, true);
</script>`;

export class FileServer {
  /** The content of each file, by the page that asked for it. */
  readonly sent = new Map<string, string[]>();
  readonly uploads: Upload[] = [];
  /** The names of files as a form sent them. */
  readonly received: string[][] = [];
  readonly requests: string[] = [];
  readonly big = Buffer.alloc(60_000_000, 'all of it is needed ');
  readonly #server = createServer((request, response) => void this.#answer(request, response).catch(() => {}));
  #port = 0;
  #count = 0;

  static async start(): Promise<FileServer> {
    const made = new FileServer();
    await new Promise<void>((done) => made.#server.listen(0, '127.0.0.1', done));
    const address = made.#server.address();
    made.#port = typeof address === 'object' && address ? address.port : 0;
    return made;
  }
  stop(): void {
    this.#server.close();
    this.#server.closeAllConnections();
  }
  /** `around`: with a frame of another site in it. `localhost` and `127.0.0.1` are two, and browsers trust both. */
  page = (name: string, around = false): string =>
    this.url(`/page?page=${name}${around ? `&around=${this.#port}` : ''}`);
  url = (path: string, host = 'localhost'): string => `http://${host}:${this.#port}${path}`;

  /** A new content for each request, so that nobody can have the file of another and look right. */
  #content(request: IncomingMessage): string {
    const page = URL.parse(request.headers.referer ?? '')?.searchParams.get('page') ?? 'nobody';
    const content = `file ${++this.#count} for ${page}`;
    this.sent.set(page, [...(this.sent.get(page) ?? []), content]);
    return content;
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://x');
    this.requests.push(request.url ?? '');
    note('site', `${request.method} ${request.url}`);
    const file = (name: string, more: Record<string, string | number> = {}): void =>
      void response.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="${name}"`,
        ...more,
      });
    const body = async (): Promise<string> => {
      const pieces: Buffer[] = [];
      for await (const piece of request) pieces.push(piece as Buffer);
      return Buffer.concat(pieces).toString();
    };
    switch (pathname) {
      case '/page':
        response.setHeader('content-type', 'text/html; charset=utf-8');
        return void response.end(PAGE(searchParams));
      case '/uploaded':
        this.uploads.push(JSON.parse(await body()) as Upload);
        return void response.writeHead(204).end();
      case '/received':
        this.received.push([...(await body()).matchAll(/filename="([^"]*)"/g)].map(([, name]) => name ?? ''));
        return void response.end('received');
      case '/same': {
        const content = this.#content(request);
        await sleep(Math.random() * 300);
        file('report.txt');
        return void response.end(content);
      }
      case '/sent-on':
        return void response.writeHead(302, { location: '/same' }).end();
      case '/paper':
        file('paper.pdf', { 'content-type': 'application/pdf' });
        return void response.end(`paper ${searchParams.get('i')}`);
      case '/tool.crx':
        file('tool.crx', { 'content-type': 'application/x-chrome-extension' });
        return void response.end('not an extension');
      case '/big':
        file('big.bin', { 'content-length': this.big.length });
        return void response.end(this.big);
      case '/drip':
        file('drip.bin');
        for (let i = 0; i < 8; i++) {
          response.write(Buffer.alloc(10_000, String(i)));
          await sleep(250);
        }
        return void response.end();
      case '/cut': {
        const whole = Buffer.alloc(700_000, 'c');
        if (searchParams.has('length')) file('cut.zip', { 'content-length': 2_000_000 });
        else if (searchParams.has('gzip')) file('cut.zip', { 'content-encoding': 'gzip' });
        else file('cut.zip');
        // `gzip` ends in the middle of its content
        response.write(searchParams.has('gzip') ? gzipSync(whole).subarray(0, 300) : whole);
        await sleep(300);
        return void response.destroy();
      }
      default:
        return void response.writeHead(404, { 'content-disposition': 'attachment; filename="gone.txt"' }).end('gone');
    }
  }
}
