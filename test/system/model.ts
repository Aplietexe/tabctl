// A stand-in for the models behind Claude Code and Codex, so that a check needs no login: it asks for our tool once, after
// loading it if it is only named, then ends the turn. What the harness sent is kept, because that is what a real model would have read.
import http from 'node:http';
import type { AddressInfo } from 'node:net';

type Message = { [key: string]: unknown };
const isMessage = (value: unknown): value is Message => typeof value === 'object' && value !== null;

export interface Model {
  readonly url: string;
  readonly requests: Message[];
  close(): void;
}

const sse = (res: http.ServerResponse, events: readonly Message[]) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of events) res.write(`event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();
};

function claude(asksTool: string | undefined, input: Message): Message[] {
  const block = asksTool
    ? { type: 'tool_use', id: `toolu_${asksTool}`, name: asksTool, input: {} }
    : { type: 'text', text: '', citations: null };
  const delta = asksTool
    ? { type: 'input_json_delta', partial_json: JSON.stringify(input) }
    : { type: 'text_delta', text: 'done' };
  const usage = { input_tokens: 1, output_tokens: 1 };
  return [
    {
      type: 'message_start',
      message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'stand-in', content: [], usage },
    },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: asksTool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ];
}

function codex(tool: Message | undefined, input: Message): Message[] {
  const item = tool
    ? { type: 'function_call', id: 'fc_1', call_id: 'call_1', arguments: JSON.stringify(input), ...tool }
    : {
        type: 'message',
        id: 'msg_1',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'done', annotations: [] }],
      };
  const response = { id: 'resp_1', object: 'response', status: 'completed', output: [item] };
  const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
  return [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { ...response, usage } },
  ];
}

/** `input` is what the stand-in gives our tool. */
export async function startModel(input: Message): Promise<Model> {
  const requests: Message[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString();
      const path = req.url ?? '';
      if (req.method !== 'POST' || !/\/(messages|responses)(\?|$)/.test(path)) {
        res.writeHead(404).end('{}');
        return;
      }
      const body: unknown = JSON.parse(text);
      if (!isMessage(body)) return void res.writeHead(400).end();
      requests.push(body);
      const answered = /"type":"(tool_result|function_call_output)"/.test(text);
      const tools = Array.isArray(body['tools']) ? body['tools'].filter(isMessage) : [];
      if (path.includes('/messages')) {
        const ours = 'mcp__tabctl__browser';
        const next = [ours, 'ToolSearch'].find((name) => tools.some((tool) => tool['name'] === name));
        const isDone = !next || text.includes(`"tool_use_id":"toolu_${next}"`);
        sse(res, claude(isDone ? undefined : next, next === ours ? input : { query: `select:${ours}` }));
        return;
      }
      const space = tools.find((tool) => tool['name'] === 'mcp__tabctl' || tool['name'] === 'mcp__tabctl__');
      const flat = tools.find((tool) => tool['name'] === 'mcp__tabctl__browser');
      const call = space ? { name: 'browser', namespace: space['name'] } : flat && { name: flat['name'] };
      sse(res, codex(answered ? undefined : call, input));
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, requests, close: () => server.close() };
}
