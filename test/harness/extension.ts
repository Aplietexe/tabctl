// Runs the extension in this process, all of it and as it is, in a browser that a test imitates. The clock and the timers have
// to be the test's before this is imported.
export { happens, runsIn } from './chrome-api.ts';

// By name: the compiler knows the browser's functions only in the extension.
await import(new URL('../../extension/worker.ts', import.meta.url).href);
