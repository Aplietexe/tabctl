// Requests of a tab that the program answers in place of the browser. The browser has one switch for everyone who wants to
// see requests, so what Playwright wants of them, for a script's `route`, and what tabctl wants are said to it together.
import type { JsonObject } from '../../shared/channel.ts';
import { isObject, objectIn, textIn } from '../messages.ts';
import { type Asked, fetchPast } from './past.ts';
import type { Child } from './worlds.ts';

interface Outside {
  cdp(method: string, params: JsonObject, child: Child): Promise<JsonObject>;
  setUp(method: string, params: JsonObject): Promise<JsonObject>;
  sessions(): readonly Child[];
  languages(): Promise<string>;
}
interface Host {
  readonly secure: boolean;
  readonly over: AbortController;
}
interface Paused {
  readonly id: string;
  readonly child: Child;
  readonly asked: Asked;
  readonly host: Host;
}

export class Fetched {
  readonly #outside: Outside;
  readonly #theirs = new Map<Child, JsonObject>();
  readonly #hosts = new Map<string, Host>();
  readonly #withPlaywright = new Map<string, Paused>();

  constructor(outside: Outside) {
    this.#outside = outside;
  }

  send(method: string, params: JsonObject, child: Child): Promise<JsonObject> {
    if (method === 'Fetch.enable' || method === 'Fetch.disable') {
      if (method === 'Fetch.enable') this.#theirs.set(child, params);
      else this.#theirs.delete(child);
      return this.#say(child);
    }
    const id = textIn(params, 'requestId');
    const paused = this.#withPlaywright.get(id);
    this.#withPlaywright.delete(id);
    if (!paused || method !== 'Fetch.continueRequest') return this.#outside.cdp(method, params, child);
    // It would go on to a server that the browser does not go to.
    return this.#answer({ ...paused, asked: changed(paused.asked, params) });
  }

  async past(address: string): Promise<() => Promise<void>> {
    const { host, protocol } = new URL(address);
    const over = new AbortController();
    this.#hosts.get(host)?.over.abort();
    this.#hosts.set(host, { secure: protocol === 'https:', over });
    await this.#sayAll();
    return async () => {
      over.abort();
      if (this.#hosts.get(host)?.over !== over) return;
      this.#hosts.delete(host);
      await this.#sayAll();
    };
  }

  isPast(address: string): boolean {
    return this.#hosts.has(URL.parse(address)?.host ?? '');
  }

  joined(child: string): void {
    // a frame can be gone already
    if (this.#hosts.size) void this.#say(child).catch(() => {});
  }

  hear(params: JsonObject, child: Child): boolean {
    const request = objectIn(params, 'request');
    const url = textIn(request, 'url');
    const host = this.#hosts.get(URL.parse(url)?.host ?? '');
    if (!host) return false;
    const paused = { id: textIn(params, 'requestId'), child, host, asked: askedIn(request, url) };
    if (this.#theirs.has(child)) {
      this.#withPlaywright.set(paused.id, paused);
      return false;
    }
    // the tab can be gone already
    void this.#answer(paused).catch(() => {});
    return true;
  }

  async #sayAll(): Promise<void> {
    await Promise.all(this.#outside.sessions().map((child) => this.#say(child)));
  }
  #say(child: Child): Promise<JsonObject> {
    const theirs = this.#theirs.get(child);
    const ours = [...this.#hosts.keys()].map((host) => ({ urlPattern: `*://${host}/*` }));
    const wanted = theirs?.['patterns'];
    // without patterns the browser takes it for all requests
    const patterns = [...(Array.isArray(wanted) ? wanted : theirs ? [{ urlPattern: '*' }] : []), ...ours];
    const [method, params] = patterns.length ? ['Fetch.enable', { ...theirs, patterns }] : ['Fetch.disable', {}];
    return child === null ? this.#outside.setUp(method, params) : this.#outside.cdp(method, params, child);
  }

  async #answer({ id: requestId, child, asked, host }: Paused): Promise<JsonObject> {
    // The browser tries https first, also where the agent wants to do without.
    const url = host.secure ? asked.url : asked.url.replace(/^https:/, 'http:');
    try {
      const languages = await this.#outside.languages();
      const got = await fetchPast({ ...asked, url }, languages, host.over.signal);
      return await this.#outside.cdp('Fetch.fulfillRequest', { requestId, ...got }, child);
    } catch {
      return this.#outside.cdp('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' }, child);
    }
  }
}

function askedIn(request: JsonObject, url: string): Asked {
  const named = objectIn(request, 'headers');
  const headers = Object.keys(named).map((name) => [name, textIn(named, name)] as const);
  const { postDataEntries: pieces } = request;
  const body = (Array.isArray(pieces) ? pieces : []).map((piece) =>
    Buffer.from(isObject(piece) ? textIn(piece, 'bytes') : '', 'base64'),
  );
  return {
    url,
    method: textIn(request, 'method'),
    headers,
    body: request['hasPostData'] ? Buffer.concat(body) : undefined,
  };
}

function changed(asked: Asked, params: JsonObject): Asked {
  const { headers, postData } = params;
  const named = (Array.isArray(headers) ? headers : []).flatMap((one) =>
    isObject(one) ? [[textIn(one, 'name'), textIn(one, 'value')] as const] : [],
  );
  return {
    url: textIn(params, 'url') || asked.url,
    method: textIn(params, 'method') || asked.method,
    headers: Array.isArray(headers) ? named : asked.headers,
    body: typeof postData === 'string' ? Buffer.from(postData, 'base64') : asked.body,
  };
}
