// Whose code runs. It travels with everything that a script starts: promises, timers, and what Playwright calls later.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Script } from './script.ts';

const running = new AsyncLocalStorage<Script>();

export const whose = (): Script | undefined => running.getStore();

export const asScript = <T>(script: Script, run: () => T): T => running.run(script, run);
