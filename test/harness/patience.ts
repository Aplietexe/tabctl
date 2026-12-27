// How long tests wait. A limit only ends what is hopeless: whoever wants to know whether something is fast enough says so
// with SOON_MS. Otherwise a busy computer decides whether a test passes, and what it says is about the computer.

const { TABCTL_TEST_SLOW } = process.env;
/** Set when all is slow on purpose. The number decides in which way (slow.ts). */
export const SLOW = TABCTL_TEST_SLOW ? Number(TABCTL_TEST_SLOW) : undefined;
export const IS_SLOW = SLOW !== undefined;
export const SLOWER = IS_SLOW ? 3 : 1;
/** For one thing to happen. */
export const PATIENCE_MS = 30_000 * SLOWER;
/** For a whole test. Longer than for one thing in it, so that the test says which. */
export const LIMIT = { timeout: 4 * PATIENCE_MS };
/** What a person takes for at once. The Windows and the macOS for tests are several times slower than Linux. */
export const SOON_MS = IS_SLOW ? PATIENCE_MS : process.platform === 'linux' ? 4_000 : 12_000;
