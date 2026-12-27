// What a worker sees, and whether anyone looks into its console.
const answer = async (port) => {
  const touched = [];
  const keys = new Proxy({}, { ownKeys: () => (touched.push('someone reads its console'), []) });
  console.debug(keys, Object.create(keys));
  await new Promise((ok) => setTimeout(ok, 100));
  const facts = ['webdriver', 'userAgent', 'language', 'languages', 'platform', 'hardwareConcurrency', 'onLine'];
  port.postMessage([...facts.map((f) => `${f} ${String(navigator[f])}`), ...new Set(touched)]);
};
globalThis.onmessage = () => answer(globalThis);
globalThis.onconnect = (e) => (e.ports[0].onmessage = () => answer(e.ports[0]));
