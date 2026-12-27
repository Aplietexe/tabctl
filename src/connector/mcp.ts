// What each harness starts: a small MCP server with one tool. `tabctl setup` copies this file once, and from then on it
// works with every version. So it knows nothing but how to find the current one, and imports nothing of tabctl.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

/** What every version of ask.ts exports. This can only grow. */
interface Connector {
  /** What harnesses tell the agent of this server before it asks for the tool. */
  instructions(): string;
  tool(): Promise<object>;
  /** `again`: the script did not run, for example because of an update. Call once more with it, in the version current then. */
  call(input: unknown, context: { call: string; again?: unknown }): Promise<object>;
  cancel(call: string): Promise<void>;
  close(): Promise<void>;
}
interface Loaded {
  readonly version: string;
  readonly connector: Promise<Connector>;
  calls: number;
}

const HOME = path.resolve(import.meta.dirname, '..');
process.env['TABCTL_HOME'] = HOME;
const BETWEEN_TRIES = 300;
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const NO_SUCH_METHOD = -32601;
const WRONG_INPUT = -32602;
const FAILED = -32603;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

let latest: Loaded | undefined;

function current(): Loaded {
  const version = readFileSync(path.join(HOME, 'current'), 'utf8').trim();
  if (latest?.version === version) return latest;
  const before = latest;
  const file = pathToFileURL(path.join(HOME, 'versions', version, 'src', 'connector', 'ask.ts'));
  const next: Loaded = { version, connector: import(file.href) as Promise<Connector>, calls: 0 };
  latest = next;
  next.connector.catch(() => {
    if (latest === next) latest = undefined;
  });
  if (before) retire(before);
  return next;
}

/** A call ends in the version it started with. When the last one has, that version closes its connections. */
function retire(old: Loaded): void {
  if (old.calls > 0 || old === latest) return;
  old.connector.then((connector) => connector.close()).catch(() => {});
}

async function using<T>(work: (connector: Connector) => Promise<T>): Promise<T> {
  const version = current();
  version.calls += 1;
  try {
    return await work(await version.connector);
  } finally {
    version.calls -= 1;
    retire(version);
  }
}

type Id = string | number;
type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null;
const isId = (value: unknown): value is Id => typeof value === 'string' || typeof value === 'number';

const me = randomUUID();
const running = new Set<string>();
const nameOf = (id: Id): string => `${me}-${typeof id}-${id}`;

const write = (message: object): void =>
  void process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

class Wrong extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

async function callTool(id: Id, params: Fields): Promise<object> {
  if (params['name'] !== 'browser') throw new Wrong(WRONG_INPUT, 'There is one tool here: browser');
  const call = nameOf(id);
  running.add(call);
  try {
    let again: unknown;
    for (;;) {
      const before = again;
      const result = await using((connector) =>
        connector.call(params['arguments'] ?? {}, { call, ...(before !== undefined && { again: before }) }),
      );
      if (!('again' in result)) return result;
      again = result.again;
      await sleep(BETWEEN_TRIES);
      if (!running.has(call)) return { content: [{ type: 'text', text: 'Interrupted before it ran.' }], isError: true };
    }
  } catch (error) {
    // Agents read this one. An error of the protocol would only reach the harness.
    const text = `tabctl does not work on this machine: ${messageOf(error)}. The command "tabctl setup" repairs it.`;
    return { content: [{ type: 'text', text }], isError: true };
  } finally {
    running.delete(call);
  }
}

async function answer(id: Id, method: string, params: Fields): Promise<object> {
  switch (method) {
    case 'initialize': {
      const wanted = PROTOCOLS.find((version) => version === params['protocolVersion']);
      const serverInfo = { name: 'tabctl', version: '1' };
      // Not reason enough to refuse the harness: if no version works, a call says what repairs it.
      const instructions = await using(async (connector) => connector.instructions()).catch(() => undefined);
      return { protocolVersion: wanted ?? PROTOCOLS[0], capabilities: { tools: {} }, serverInfo, instructions };
    }
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: [await using((connector) => connector.tool())] };
    case 'tools/call':
      return callTool(id, params);
    default:
      throw new Wrong(NO_SUCH_METHOD, `There is no ${method}`);
  }
}

async function take(line: string): Promise<void> {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return write({ id: null, error: { code: -32700, message: 'This is not JSON' } });
  }
  if (!isFields(message) || typeof message['method'] !== 'string') return;
  const { id, method } = message;
  const params = isFields(message['params']) ? message['params'] : {};
  if (!isId(id)) {
    if (method !== 'notifications/cancelled' || !isId(params['requestId'])) return;
    const call = nameOf(params['requestId']);
    if (running.delete(call)) await using((connector) => connector.cancel(call));
    return;
  }
  try {
    write({ id, result: await answer(id, method, params) });
  } catch (error) {
    write({ id, error: { code: error instanceof Wrong ? error.code : FAILED, message: messageOf(error) } });
  }
}

let rest = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (data: string) => {
  const lines = (rest + data).split('\n');
  rest = lines.pop() ?? '';
  for (const line of lines) if (line.trim()) void take(line).catch((error: unknown) => console.error(error));
});
// The harness is gone. What its scripts are doing in the browser goes on.
process.stdin.on('end', () => process.exit());
process.stdout.on('error', () => process.exit());
