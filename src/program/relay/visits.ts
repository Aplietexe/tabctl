// An address that a script opens reaches the server as if the person had typed it. The browser only lets an extension ask
// in its own name, so it calls the visit one from another site. The one header that says so is put right on its way out.
// What the page itself opens is left as it is.
import type { Json, JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { Channel } from '../channel.ts';

/** Only there browsers send it. */
const SAFE = '^(https://|http://(localhost|[^/?#]*\\.localhost|127\\.[0-9.]+|\\[::1\\])[:/])';
/** Scripts can have rules of their own, with small numbers. */
const FIRST = 1_900_000_000;

export class Visits {
  readonly #channel: Channel;
  /** Rules last until the browser closes, so each goes as soon as its page has come. */
  readonly #rules = new Map<TabId, number>();
  /** The page in the tab, if a script opened it. Loading that again is the same visit. */
  readonly #opened = new Map<TabId, string>();
  /** How often what was on its way into a tab was called off. */
  readonly #calledOff = new Map<TabId, number>();
  #count = FIRST;

  constructor(channel: Channel) {
    this.#channel = channel;
  }

  async start(): Promise<void> {
    const rules = await this.#api('getSessionRules', {});
    const left = (Array.isArray(rules) ? rules : []).flatMap((rule) =>
      typeof rule === 'object' && rule !== null && 'id' in rule && typeof rule.id === 'number' && rule.id > FIRST
        ? [rule.id]
        : [],
    );
    if (left.length) await this.#api('updateSessionRules', { removeRuleIds: left });
  }

  async go(tab: TabId, send: () => Promise<JsonObject>): Promise<JsonObject> {
    await this.#asTyped(tab);
    try {
      const done = await send();
      // Without one there is no new page: the visit failed, became a download, or went to another place in the same page.
      if (!done['loaderId'] || done['errorText']) this.#letGo(tab);
      return done;
    } catch (error) {
      this.#letGo(tab);
      throw error;
    }
  }
  async again(tab: TabId, now: string | undefined, send: () => Promise<JsonObject>): Promise<JsonObject> {
    if (now !== undefined && this.#opened.get(tab) === now) await this.#asTyped(tab);
    return send();
  }

  /** A visit that has not gone out yet never does. */
  callOff(tab: TabId): void {
    this.#calledOff.set(tab, (this.#calledOff.get(tab) ?? 0) + 1);
  }

  came(tab: TabId, address: string): void {
    if (this.#rules.has(tab)) this.#opened.set(tab, address);
    else this.#opened.delete(tab);
    this.#letGo(tab);
  }
  gone(tab: TabId): void {
    this.#letGo(tab);
    this.#opened.delete(tab);
    this.#calledOff.delete(tab);
  }

  #letGo(tab: TabId): void {
    const rule = this.#rules.get(tab);
    this.#rules.delete(tab);
    if (rule !== undefined) void this.#api('updateSessionRules', { removeRuleIds: [rule] }).catch(() => {});
  }

  async #asTyped(tab: TabId): Promise<void> {
    this.#letGo(tab);
    const before = this.#calledOff.get(tab);
    const id = ++this.#count;
    this.#rules.set(tab, id);
    const condition = { tabIds: [tab], resourceTypes: ['main_frame'], regexFilter: SAFE };
    const requestHeaders = [{ header: 'Sec-Fetch-Site', operation: 'set', value: 'none' }];
    // A page that opens with a header too many is better than one that does not open.
    await this.#api('updateSessionRules', {
      addRules: [{ id, condition, action: { type: 'modifyHeaders', requestHeaders } }],
    }).catch(() => {});
    if (this.#calledOff.get(tab) === before) return;
    if (this.#rules.get(tab) === id) this.#letGo(tab);
    throw Error('Nobody waits for this any more.');
  }

  #api(name: string, give: Json): Promise<Json> {
    return this.#channel.ask('api', { name: `declarativeNetRequest.${name}`, args: [give] });
  }
}
