// The functions and events that a browser offers an extension, for a browser that a test imitates. There is one for all tests
// of a process, as there is one for all of a browser's life.

type Listener = (...given: readonly unknown[]) => void;
/** What the browser does when the extension calls a function of it. Nothing: it has that function, and no more. */
export type Functions = (name: string, given: readonly unknown[]) => unknown;

const listeners = new Map<string, Listener[]>();
/** Until there is another one it is a browser without any window. */
let functions: Functions = (name) => (/\.(query|getAll)$/.test(name) ? Promise.resolve([]) : undefined);
export const runsIn = (browser: Functions): void => void (functions = browser);
/** The browser tells the extension. */
export function happens(name: string, ...what: readonly unknown[]): void {
  for (const listener of listeners.get(name) ?? []) listener(...what);
}

const CONSTANTS: { readonly [name: string]: unknown } = {
  'runtime.id': 'tabctl',
  'runtime.lastError': undefined,
  'tabs.TAB_ID_NONE': -1,
  'windows.WINDOW_ID_NONE': -1,
};
function part(name: string): unknown {
  const its = (): Listener[] => listeners.get(name) ?? [];
  return new Proxy(() => {}, {
    get(_, key) {
      const inside = name ? `${name}.${String(key)}` : String(key);
      if (inside in CONSTANTS) return CONSTANTS[inside];
      if (key === 'addListener') return (one: Listener) => void listeners.set(name, [...its(), one]);
      if (key === 'removeListener')
        return (one: Listener) =>
          void listeners.set(
            name,
            its().filter((other) => other !== one),
          );
      return part(inside);
    },
    apply(_, __, given: unknown[]) {
      if (name === 'runtime.getURL') return `chrome-extension://tabctl/${String(given[0])}`;
      if (name === 'runtime.getManifest') return { version: '1' };
      if (name === 'runtime.connectNative') {
        // A new one each time. Nobody hears of the old one any more.
        for (const old of listeners.keys()) if (old.startsWith('port.')) listeners.delete(old);
        return part('port');
      }
      return functions(name, given) ?? Promise.resolve(undefined);
    },
  });
}
Object.assign(globalThis, { chrome: part('') });
