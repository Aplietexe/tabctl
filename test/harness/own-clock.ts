// From here on the clock and the timers are the test's. This has to be imported before all that looks at them.
import { mock } from 'node:test';

mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000_000_000 });
export const passes = (ms: number): void => mock.timers.tick(ms);
