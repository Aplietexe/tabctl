// What only a person can do: share a screen, choose a USB device, use a passkey, pay, change the browser's settings.
// The page is told no, the agent why, and nothing waits.
import { check, js, set } from '../support/checks.ts';
import { PATIENCE_MS } from '../../harness/patience.ts';
import { FILLER, page } from '../support/site/kit.ts';

/** `gone`: this browser does not have it, as Bluetooth on Linux. Then there is nothing to tell. */
const no = (id: string, code: string) =>
  `<button id="${id}" onclick="(async () => { ${code} })().then(() => tell('end', 'done'), (e) => tell('end', e.name))">${id}</button>`;
const ONLY_A_PERSON = {
  screen: { code: 'await navigator.mediaDevices.getDisplayMedia({ video: true })', words: /screen/i },
  usb: { code: 'await navigator.usb.requestDevice({ filters: [] })', words: /usb|device/i },
  bluetooth: {
    code: "if (!navigator.bluetooth) return tell('gone'); await navigator.bluetooth.requestDevice({ acceptAllDevices: true })",
    words: /bluetooth|device/i,
  },
  passkey: {
    code: "await navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16), rpId: 'localhost' } })",
    words: /passkey/i,
  },
  'new-passkey': {
    code: "await navigator.credentials.create({ publicKey: { challenge: new Uint8Array(16), rp: { name: 'x', id: 'localhost' }, user: { id: new Uint8Array(8), name: 'a', displayName: 'a' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }] } })",
    words: /passkey/i,
  },
  'sign-in': {
    code: "await navigator.credentials.get({ identity: { providers: [{ configURL: location.origin + '/fedcm.json', clientId: 'x' }] }, mediation: 'required' })",
    words: /sign/i,
  },
  payment: {
    code: "await new PaymentRequest([{ supportedMethods: 'https://google.com/pay', data: {} }], { total: { label: 'x', amount: { currency: 'EUR', value: '1' } } }).show()",
    words: /pay/i,
  },
};

export const onlyAPerson = set('only-a-person', {
  options: { atOnce: 4 },
  pages: {
    '/only': page(
      'Only',
      `${FILLER}${Object.entries(ONLY_A_PERSON)
        .map(([id, x]) => no(id, x.code.replaceAll('"', '&quot;')))
        .join('')}<button id="after" onclick="tell('after')">After</button>`,
    ),
  },
  checks: [
    ...Object.entries(ONLY_A_PERSON).map(([id, { words }]) =>
      check(`${id}: the page is told no at once, the agent why, and the tab goes on`, async (t) => {
        // These need a secure place; localhost counts as one.
        const r = await t.run(
          `await page.goto(${js(t.otherSite('/only'))}); await page.click('#${id}'); await sleep(1500); await page.click('#after', { timeout: ${PATIENCE_MS} }); return 'went on'`,
        );
        t.has(r.rest, /went on/, 'the script goes on');
        t.is(await t.heard('after'), 'the tab works', r.text);
        if (t.told('gone').length) return t.is(process.platform === 'linux', 'only Linux lacks it', r.text);
        const [end] = t.told('end').map((x) => String(x.data));
        t.is(end !== undefined && end !== 'done', 'the page was told no', { end, text: r.text });
        t.has(r.told, words, 'the agent is told about it');
      }),
    ),
    ...['settings', 'extensions', 'version'].map((name) =>
      check(`the browser's own page "${name}": refused with a reason, without waiting`, async (t) => {
        const r = await t.run(`await page.goto('chrome://${name}/'); return look(page)`);
        t.is(!r.ok && r.ms < 20_000, 'an error', { ms: r.ms, text: r.text });
        t.has(r.text, /chrome:|browser's own|own pages/i, 'which says why');
        const made = await t.run(
          `const x = await chrome('tabs.create', { url: 'chrome://${name}/', active: false }); try { return await look(await tab(x.id)) } finally { await chrome('tabs.remove', x.id) }`,
        );
        t.is(!made.ok && made.ms < 20_000, 'also when the tab is there already', { ms: made.ms, text: made.text });
      }),
    ),
    check('private windows, until the person allows them: said, not silent', async (t) => {
      const r = await t.run(
        `const w = await chrome('windows.create', { incognito: true, url: ${js(t.page('/plain'))}, focused: false }); return 'window ' + (w?.id ?? 'none')`,
      );
      const seen = (await t.witness.tabs()).some((x) => x.url.includes(t.k));
      t.is(!r.ok || /none/.test(r.rest) || seen, 'no claim of a window that agents cannot use', { text: r.text, seen });
    }),
  ],
});
