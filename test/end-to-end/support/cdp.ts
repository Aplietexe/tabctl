// A second connection to the browser, through its debugging port. Nothing of tabctl is involved.
import type { ProtocolMapping } from 'devtools-protocol/types/protocol-mapping.js';
import { PATIENCE_MS } from '../../harness/patience.ts';

type Commands = ProtocolMapping.Commands;
type Give<M extends keyof Commands> = Commands[M]['paramsType'][0];
type Get<M extends keyof Commands> = Commands[M]['returnType'];

export class Cdp {
  readonly #socket: WebSocket;
  readonly #waiting = new Map<number, { ok: (x: unknown) => void; no: (e: Error) => void }>();
  readonly #heard: { method: string; session: string | undefined; params: unknown }[] = [];
  #n = 0;
  closed = false;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.onmessage = (m) => this.#take(String(m.data));
    socket.onclose = () => {
      this.closed = true;
      for (const w of this.#waiting.values()) w.no(new Error('the browser closed the connection'));
      this.#waiting.clear();
    };
  }

  static async open(address: string): Promise<Cdp> {
    const socket = new WebSocket(address);
    await new Promise<void>((ok, no) => {
      socket.onopen = () => ok();
      socket.onerror = () => no(new Error(`no connection to ${address}`));
    });
    return new Cdp(socket);
  }

  #take(text: string): void {
    const m: unknown = JSON.parse(text);
    if (typeof m !== 'object' || m === null) return;
    if ('id' in m && typeof m.id === 'number') {
      const w = this.#waiting.get(m.id);
      this.#waiting.delete(m.id);
      if ('error' in m) w?.no(new Error(JSON.stringify(m.error)));
      else w?.ok('result' in m ? m.result : undefined);
    } else if ('method' in m && typeof m.method === 'string') {
      const session = 'sessionId' in m && typeof m.sessionId === 'string' ? m.sessionId : undefined;
      this.#heard.push({ method: m.method, session, params: 'params' in m ? m.params : undefined });
    }
  }

  /** `within`: a tab that stands still never answers, so every question has a limit. */
  async send<M extends keyof Commands>(
    method: M,
    give?: Give<M>,
    session?: string,
    within = PATIENCE_MS,
  ): Promise<Get<M>> {
    const id = ++this.#n;
    const answer = new Promise<unknown>((ok, no) => {
      const late = setTimeout(() => {
        this.#waiting.delete(id);
        no(new Error(`${method}: no answer in ${within} ms`));
      }, within);
      const done = () => clearTimeout(late);
      this.#waiting.set(id, { ok: (x) => (done(), ok(x)), no: (e) => (done(), no(e)) });
    });
    if (this.closed) throw new Error('the browser closed the connection');
    this.#socket.send(JSON.stringify({ id, method, params: give ?? {}, ...(session && { sessionId: session }) }));
    // The types come from the browser's own description of the protocol.
    return (await answer) as Get<M>;
  }

  heard(method: string, session?: string): unknown[] {
    return this.#heard.filter((e) => e.method === method && (!session || e.session === session)).map((e) => e.params);
  }

  close(): void {
    this.#socket.close();
  }
}

/** One page, frame or worker, looked at from outside. */
export class Target {
  readonly #cdp: Cdp;
  readonly id: string;
  readonly session: string;

  constructor(cdp: Cdp, id: string, session: string) {
    this.#cdp = cdp;
    this.id = id;
    this.session = session;
  }

  send<M extends keyof Commands>(method: M, give?: Give<M>, within?: number): Promise<Get<M>> {
    return this.#cdp.send(method, give, this.session, within);
  }

  heard(method: string): unknown[] {
    return this.#cdp.heard(method, this.session);
  }

  /** Never counts as a click of the person, unless `click`. */
  async evaluate(expression: string, { click = false, within = PATIENCE_MS } = {}): Promise<unknown> {
    const r = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: click },
      within,
    );
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'failed in the page');
    return r.result.value;
  }

  async leave(): Promise<void> {
    await this.#cdp.send('Target.detachFromTarget', { sessionId: this.session }).catch(() => undefined);
  }
}

export async function attach(cdp: Cdp, targetId: string, within?: number): Promise<Target> {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }, undefined, within);
  return new Target(cdp, targetId, sessionId);
}
