/**
 * Resolves when time passes in the page: not while it is busy, asks something or stands in the browser's print window. By
 * a message and not by a timer: in a frame that its page lets run no scripts, timers never run.
 */
export function timePasses(): Promise<void> {
  return new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => done();
    port2.postMessage(0);
  });
}
