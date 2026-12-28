// An agent as tabctl sees it: a harness that starts the connector and calls its one tool. Text comes back, nothing else is known.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SLOWER } from '../../harness/patience.ts';
import { note } from '../../harness/record.ts';
import { reason } from './wait.ts';

export interface Ask {
  readonly code?: string;
  readonly tab?: string;
  readonly on?: string;
  readonly files?: string[];
  readonly job?: string;
  readonly stop?: string;
}

const TAB = /\[([\w.-]+\/chrome(?:\/[^\n:"\]]+)?:\d+)(?: "|\])/g;
const JOB = /([\w.-]+\/chrome(?:\/[^\s"']+)?\/job-\w+)(?:@\d+)?/g;

/** One answer, read the way its first lines say it should be read. */
export class Said {
  readonly text: string;
  readonly ok: boolean;
  readonly images: readonly { readonly mime: string; readonly data: string }[];
  readonly ms: number;
  readonly asked: Ask;
  /** Made up for this answer, such as [tabctl x7q2m]. */
  readonly mark: string;

  constructor(asked: Ask, text: string, ok: boolean, images: Said['images'], ms: number) {
    this.asked = asked;
    this.text = text;
    this.ok = ok;
    this.images = images;
    this.ms = ms;
    this.mark = /^\[tabctl [^\]\s]+\]/.exec(text)?.[0] ?? '';
  }

  /** The lines that are from tabctl, without the mark. */
  get ours(): string[] {
    if (!this.mark) return [];
    const lines = this.text.split('\n').filter((l) => l.startsWith(this.mark));
    return lines.map((l) => l.slice(this.mark.length).trim());
  }
  get told(): string {
    return this.ours.join('\n');
  }
  /** What comes from the script or a page. */
  get rest(): string {
    return this.text
      .split('\n')
      .filter((l) => !this.mark || !l.startsWith(this.mark))
      .join('\n');
  }
  /** The tabs that this script left open, by name. */
  get tabs(): string[] {
    return this.ours.filter((l) => l.startsWith('[')).flatMap((l) => [...l.matchAll(TAB)].map((m) => m[1] ?? ''));
  }
  get tab(): string {
    const [first] = this.tabs;
    if (!first) throw new Error(`the answer names no tab:\n${this.text.slice(0, 600)}`);
    return first;
  }
  /** Names in a job list, without the position of a reader. */
  get listedJobs(): string[] {
    return [...this.text.matchAll(JOB)].map((m) => m[1] ?? '');
  }
  get job(): string | undefined {
    return this.told.match(JOB)?.[0];
  }
  get running(): boolean {
    return this.job !== undefined && /\brunning\b/i.test(this.told);
  }
  /** Paths of files named in the answer. */
  get files(): string[] {
    const found = this.text.matchAll(/(?:^|[\s"'(:])((?:\/|[A-Z]:[\\/])[^\n"']*?\.\w{1,8})(?=$|[\s"',)\]]|\.\s|\.$)/gm);
    return [...new Set([...found].map((m) => m[1] ?? ''))];
  }
}

export interface Command {
  readonly command: string;
  readonly args: string[];
  readonly env: Record<string, string>;
}

export class Agent {
  readonly #client: Client;
  readonly #transport: StdioClientTransport;
  readonly #heard: (s: Said) => void;

  private constructor(client: Client, transport: StdioClientTransport, heard: (s: Said) => void) {
    this.#client = client;
    this.#transport = transport;
    this.#heard = heard;
  }

  /** `heard` gets every answer, so that all of them can be searched later. */
  static async start(c: Command, heard: (s: Said) => void): Promise<Agent> {
    const transport = new StdioClientTransport({ command: c.command, args: c.args, env: c.env, stderr: 'ignore' });
    const client = new Client({ name: 'end-to-end', version: '1' });
    await client.connect(transport);
    return new Agent(client, transport, heard);
  }

  /** What the harness tells the agent before that asks for the tool. */
  get instructions(): string {
    return this.#client.getInstructions() ?? '';
  }

  async tools(): Promise<{ name: string; description: string; inputs: string[] }[]> {
    const { tools } = await this.#client.listTools();
    return tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      inputs: Object.keys(t.inputSchema.properties ?? {}),
    }));
  }

  /** `signal`: what happens when the person interrupts this agent. */
  async ask(ask: Ask, signal?: AbortSignal): Promise<Said> {
    const start = Date.now();
    note('agent', `asks ${JSON.stringify(ask)}`);
    const r = await this.#client.callTool({ name: 'browser', arguments: { ...ask } }, undefined, {
      timeout: 180_000 * SLOWER,
      ...(signal && { signal }),
    });
    const content = Array.isArray(r.content) ? r.content : [];
    const text = content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
    const images = content.flatMap((c) => (c.type === 'image' ? [{ mime: c.mimeType, data: c.data }] : []));
    const said = new Said(ask, text, r.isError !== true, images, Date.now() - start);
    note('agent', `is told after ${said.ms} ms: ${text}`);
    this.#heard(said);
    return said;
  }

  /** The same, for a call that may be lost on the way. */
  async tryTo(ask: Ask, signal?: AbortSignal): Promise<Said | string> {
    return this.ask(ask, signal).catch(reason);
  }

  get pid(): number {
    return this.#transport.pid ?? 0;
  }
  /** The harness goes away without a word. */
  kill(): void {
    if (this.pid) process.kill(this.pid, 'SIGKILL');
  }
  async close(): Promise<void> {
    await this.#client.close().catch(() => undefined);
  }
}
