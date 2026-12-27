// An error in the program that no script has caused. It is thrown from outside, through Node's own debugger, so that the
// product needs no door for tests.
import { until } from './wait.ts';

/** In the log it is known by this, and it does not count as an error of the program's. */
export const FAULT = 'a fault made by the tests';

/** Node opens the debugger of a process when it gets this signal, always at the same port of this computer. */
const DEBUGGER = 'http://127.0.0.1:9229/json';

export async function throwIn(pid: number): Promise<void> {
  process.kill(pid, 'SIGUSR1');
  const address = await until('the debugger of the program', async () => {
    const list: unknown = await (await fetch(DEBUGGER)).json();
    const first: unknown = Array.isArray(list) ? list[0] : undefined;
    return typeof first === 'object' && first !== null && 'webSocketDebuggerUrl' in first
      ? String(first.webSocketDebuggerUrl)
      : undefined;
  });
  const socket = new WebSocket(address);
  const over = new Promise<void>((done, failed) => {
    socket.addEventListener('close', () => done());
    socket.addEventListener('error', () => failed(new Error('The debugger of the program did not answer.')));
  });
  // Closed again, or the next check could not have the port. Only from there: when both ends close at once, Node 26 itself
  // crashes in one of 30 cases.
  const expression = `setTimeout(() => {
    process.getBuiltinModule('node:inspector').close();
    throw Object.assign(new Error(${JSON.stringify(FAULT)}), { stack: ${JSON.stringify(FAULT)} });
  })`;
  socket.addEventListener('open', () =>
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression } })),
  );
  await over;
}
