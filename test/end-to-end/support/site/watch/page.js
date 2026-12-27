// Puts together what functions.js, traps.js and events.js see, and sends it to the page's own server when that asks for it.
(() => {
  const { events, changes, name, flush } = globalThis.watchEvents;
  const { bait, consoleTrap, worker, sprung } = globalThis.watchTraps;
  const functions = globalThis.watchFunctions;
  // This page's own things are not part of the browser.
  for (const mine of ['watchEvents', 'watchTraps', 'watchFunctions', 'NAMES']) delete globalThis[mine];
  const ask = `${location.search}&where=${window === top ? 'page' : 'frame'}`;
  fetch(`/watch/data${ask}`).catch(() => undefined);
  const older = new XMLHttpRequest();
  older.open('GET', `/watch/older${ask}`);
  older.send();
  const first = functions();
  bait();
  consoleTrap();
  const early = Promise.all(['page', 'shared'].map(worker));

  // Focus and visibility change with an event, and a page is only "used" after a real click or key.
  const now = () => ({
    visible: document.visibilityState,
    focused: document.hasFocus(),
    used: navigator.userActivation.hasBeenActive,
    size: `${innerWidth}x${innerHeight}`,
    scrolled: `${scrollX},${scrollY}`,
  });
  const jumps = [];
  let was = now();
  const cause = {
    visible: /visibilitychange/,
    focused: /^(focus|blur)$/,
    used: /down$|^touchend$/,
    size: /resize/,
    scrolled: /^scroll/,
  };
  let from = 0;
  setInterval(() => {
    const is = now();
    const since = events.slice(Math.max(0, from - 5)).map((e) => e.type);
    for (const key of Object.keys(is))
      if (is[key] !== was[key])
        jumps.push(`${key} ${since.some((t) => cause[key].test(t)) ? '' : 'without an event '}changed`);
    was = is;
    from = events.length;
  }, 50);

  const rate = (next, ms = 500) =>
    new Promise((done) => {
      let n = 0;
      const end = performance.now() + ms;
      const step = () => {
        n++;
        if (performance.now() < end) next(step);
        else done(n);
      };
      next(step);
      setTimeout(() => done(n), ms * 3);
    });
  /** The best of up to four times: while the computer has no time for a page in front, it looks like one behind. */
  const most = async (next) => {
    let n = 0;
    for (let i = 0; i < 4 && n <= 10; i++) n = Math.max(n, await rate(next));
    return n;
  };
  const bucket = (n) => (n > 10 ? 'as in a tab in front' : `only ${n} in half a second`);

  const MEDIA = [
    '(prefers-color-scheme: dark)',
    '(prefers-reduced-motion: reduce)',
    '(pointer: fine)',
    '(hover: hover)',
  ];
  MEDIA.push(
    'print',
    '(forced-colors: active)',
    '(any-pointer: coarse)',
    '(display-mode: browser)',
    '(color-gamut: p3)',
  );
  const PERMISSIONS = [
    'geolocation',
    'notifications',
    'camera',
    'microphone',
    'clipboard-read',
    'clipboard-write',
    'midi',
  ];

  const facts = async () => {
    const found = {};
    for (const key in Navigator.prototype) {
      const v = navigator[key];
      if (typeof v !== 'object' && typeof v !== 'function') found[`navigator.${key}`] = String(v);
    }
    found.languages = navigator.languages.join();
    found.plugins = [...navigator.plugins].map((p) => p.name).join();
    const wanted = ['architecture', 'bitness', 'fullVersionList', 'model', 'platformVersion', 'formFactors'];
    found.browser = JSON.stringify(await navigator.userAgentData?.getHighEntropyValues(wanted));
    for (const key of [
      'width',
      'height',
      'availWidth',
      'availHeight',
      'availLeft',
      'availTop',
      'colorDepth',
      'isExtended',
    ])
      found[`screen.${key}`] = String(screen[key]);
    for (const q of MEDIA) found[q] = String(matchMedia(q).matches);
    for (const p of PERMISSIONS)
      found[`permission ${p}`] = await navigator.permissions.query({ name: p }).then(
        (s) => s.state,
        (e) => e.name,
      );
    const zone = Intl.DateTimeFormat().resolvedOptions();
    Object.assign(found, { zone: zone.timeZone, locale: zone.locale, dpr: String(devicePixelRatio) });
    found['scroll bar'] = String(innerWidth - document.documentElement.clientWidth);
    Object.assign(found, { opener: String(opener), 'window.name': window.name, referrer: document.referrer });
    found.history = String(history.length);
    const [nav] = performance.getEntriesByType('navigation');
    found.navigation = `${nav?.type}, ${nav?.redirectCount} redirects, prerendered ${nav?.activationStart > 0}`;
    found.measures = performance
      .getEntries()
      .filter((e) => /^(mark|measure)$/.test(e.entryType))
      .map((e) => e.name)
      .join();
    found.controlled = String(!!navigator.serviceWorker?.controller);
    found.visible = document.visibilityState;
    found.focused = String(document.hasFocus());
    found.used = String(navigator.userActivation.hasBeenActive);
    const [drawing, timers, idle] = await Promise.all([
      most((next) => requestAnimationFrame(next)),
      most((next) => setTimeout(() => next(), 10)),
      rate((next) => requestIdleCallback(next)),
    ]);
    Object.assign(found, {
      drawing: bucket(drawing),
      timers: bucket(timers),
      idle: idle > 0 ? 'has time' : 'never has time',
    });
    const gl = document.createElement('canvas').getContext('webgl');
    const names = gl?.getExtension('WEBGL_debug_renderer_info');
    found.graphics = names ? String(gl.getParameter(names.UNMASKED_RENDERER_WEBGL)) : 'none';
    return found;
  };
  const boxes = () =>
    Object.fromEntries([...document.querySelectorAll('[id]')].map((e) => [e.id, e.getBoundingClientRect().toJSON()]));

  const record = async () => {
    const start = performance.now();
    consoleTrap();
    const workers = await Promise.all([early, worker('page')]).then((l) => l.flat(2));
    const seen = await facts();
    flush();
    const root = document.documentElement;
    const tree = `${root.outerHTML.length} letters, ${document.styleSheets.length} styles, ${document.adoptedStyleSheets.length} added by scripts`;
    return {
      first,
      functions: functions(),
      changes: changes.splice(0),
      events: events.splice(0),
      jumps: jumps.splice(0),
      sprung: [...sprung],
      workers,
      facts: seen,
      document: [tree, `active: ${name(document.activeElement)}`, `selected: ${String(getSelection())}`],
      boxes: boxes(),
      took: Math.round(performance.now() - start),
      place: [screenX, screenY, outerWidth, outerHeight, innerWidth, innerHeight],
    };
  };
  const send = (path, body) => fetch(`/watch/${path}${ask}`, { method: 'POST', body });
  const loop = async () => {
    const label = await send('next', '').then((r) => r.text());
    if (label) await send('record', JSON.stringify({ label, ...(await record()) }));
    setTimeout(() => void loop(), 250);
  };
  addEventListener('load', () => setTimeout(() => void loop(), 200));
})();
