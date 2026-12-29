// Chrome has one interception setting per session. Playwright's routes and tabctl's pastWarning hosts share it.
import type { JsonObject } from '../../shared/channel.ts';
import { isObject, objectIn, textIn } from '../messages.ts';
import { type Asked, fetchPast } from './past.ts';
import type { Child } from './worlds.ts';

interface Outside {
  cdp(method: string, params: JsonObject, child: Child): Promise<JsonObject>;
  setUp(method: string, params: JsonObject): Promise<JsonObject>;
  sessions(): readonly Child[];
  languages(): Promise<string>;
  sync(): Promise<null>;
}
interface Host {
  readonly secure: boolean;
  readonly over: AbortController;
}
interface Routes {
  readonly params: JsonObject;
  readonly pending: Map<string, { readonly owner: Routes; readonly network: string; readonly local: Asked | null }>;
}

export class Fetched {
  readonly #outside: Outside;
  readonly #theirs = new Map<Child, Routes>();
  readonly #hosts = new Map<string, Host>();

  constructor(outside: Outside) {
    this.#outside = outside;
  }

  async send(method: string, params: JsonObject, child: Child): Promise<JsonObject> {
    const routes = this.#theirs.get(child);
    const pending = routes?.pending;
    if (method === 'Fetch.enable') {
      this.#theirs.set(child, { params, pending: pending ?? new Map() });
      return this.#say(child);
    }
    const disabling = method === 'Fetch.disable';
    // Chrome can announce a cancellation after the page got AbortError. Playwright may continue the request
    // before disabling interception. Drain those events before the program itself could send anything.
    if (pending?.size && this.#hosts.size && (method === 'Fetch.continueRequest' || disabling)) {
      await this.#outside.sync();
      if (this.#theirs.get(child)?.pending !== pending) return {};
    }
    if (disabling) {
      const replaced = this.#theirs.get(child) !== routes;
      // Playwright can stop routing before Network announces the request.
      for (const [requestId, paused] of pending ?? []) {
        if (replaced && paused.owner !== routes) continue;
        pending?.delete(requestId);
        void this.#continue(child, { requestId }, paused.local).catch(() => {});
      }
      if (replaced) return {};
      this.#theirs.delete(child);
      return this.#say(child);
    }
    if (method !== 'Fetch.continueRequest' && method !== 'Fetch.fulfillRequest' && method !== 'Fetch.failRequest')
      return this.#outside.cdp(method, params, child);
    const id = textIn(params, 'requestId');
    const paused = pending?.get(id);
    if (!pending || !paused) throw Error('This request is no longer paused.');
    pending.delete(id);
    return method === 'Fetch.continueRequest'
      ? this.#continue(child, params, paused.local)
      : this.#outside.cdp(method, params, child);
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

  disconnected(): void {
    for (const [child, routes] of this.#theirs) {
      if (child === null) routes.pending.clear();
      else this.#theirs.delete(child);
    }
  }

  hear(method: string, params: JsonObject, child: Child): boolean {
    if (method === 'Target.detachedFromTarget') this.#theirs.delete(textIn(params, 'sessionId'));
    if (method === 'Network.loadingFailed') {
      const network = textIn(params, 'requestId');
      const pending = this.#theirs.get(child)?.pending;
      if (!pending) return false;
      for (const [id, paused] of pending) if (paused.network === network) pending.delete(id);
    }
    if (method !== 'Fetch.requestPaused') return false;
    const request = objectIn(params, 'request');
    const url = textIn(request, 'url');
    const local = this.isPast(url) ? askedIn(request, url) : null;
    const requestId = textIn(params, 'requestId');
    const routes = this.#theirs.get(child);
    if (routes) {
      routes.pending.set(requestId, { owner: routes, network: textIn(params, 'networkId'), local });
      return false;
    }
    // the tab can be gone already
    void this.#continue(child, { requestId }, local).catch(() => {});
    return true;
  }

  async #sayAll(): Promise<void> {
    await Promise.all(this.#outside.sessions().map((child) => this.#say(child)));
  }
  #say(child: Child): Promise<JsonObject> {
    const theirs = this.#theirs.get(child)?.params;
    const ours = [...this.#hosts.keys()].map((host) => ({ urlPattern: `*://${host}/*` }));
    const wanted = theirs?.['patterns'];
    // without patterns the browser takes it for all requests
    const patterns = [...(Array.isArray(wanted) ? wanted : theirs ? [{ urlPattern: '*' }] : []), ...ours];
    const [method, params] = patterns.length ? ['Fetch.enable', { ...theirs, patterns }] : ['Fetch.disable', {}];
    return child === null ? this.#outside.setUp(method, params) : this.#outside.cdp(method, params, child);
  }

  async #continue(child: Child, params: JsonObject, local: Asked | null): Promise<JsonObject> {
    const asked = local && changed(local, params);
    const host = asked && this.#hosts.get(URL.parse(asked.url)?.host ?? '');
    if (!asked || !host) return this.#outside.cdp('Fetch.continueRequest', params, child);
    const requestId = textIn(params, 'requestId');
    // The browser tries https first, also where the agent wants to do without.
    const url = host.secure ? asked.url : asked.url.replace(/^https:/, 'http:');
    try {
      const languages = await this.#outside.languages();
      const got = await fetchPast({ ...asked, url }, languages, host.over.signal);
      return await this.#outside.cdp('Fetch.fulfillRequest', { requestId, ...got }, child);
    } catch {
      // Even reading the answer can fail. ConnectionFailed would say the request never reached the server.
      return this.#outside.cdp('Fetch.failRequest', { requestId, errorReason: 'Failed' }, child);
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
