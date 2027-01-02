// All that a page can do to the windows on a screen, and all that a script can do to a page, one after the other at random.
import { js } from '../support/checks.ts';

/**
 * What the web has for it. Some opens at once and some is refused, and that is for Chrome to say. Only a page that another
 * one opened closes itself: with a tab of the person's their window would go.
 */
const PAGE = `
const make = (kind, more = {}) => Object.assign(document.body.appendChild(document.createElement(kind)), more);
const bytes = () => crypto.getRandomValues(new Uint8Array(16));
const here = location.pathname + location.search;
let last;
const CAN = {
  alert: () => alert('x'), confirm: () => confirm('x'), prompt: () => prompt('x'), print: () => print(),
  tab: () => last = open(here), window: () => last = open(here, '', 'width=300,height=200'),
  placed: () => last = open(here, '', 'left=' + Math.floor(Math.random() * 1000) + ',top=600,width=350,height=250'),
  named: () => last = open(here, 'named', 'width=320,height=220'), blank: () => last = open('about:blank'),
  linked: () => make('a', { href: here, target: '_blank' }).click(),
  otherFocus: () => last?.focus(), otherBlur: () => last?.blur(), otherCloses: () => last?.close(),
  otherAsks: () => last?.alert('x'), otherPrints: () => last?.print(), otherLoads: () => last?.location.reload(),
  otherMoves: () => last?.moveTo(200, 200), otherGrows: () => last?.resizeTo(500, 400),
  focus: () => focus(), blur: () => blur(), closes: () => { if (opener) close(); }, stops: () => stop(),
  reload: () => location.reload(), goes: () => location.assign(here), replaces: () => location.replace(here),
  nowhere: () => location.assign('http://127.0.0.1:1/'), back: () => history.back(), forward: () => history.forward(),
  hash: () => { location.hash = Math.random(); }, pushes: () => history.pushState(null, '', here), title: () => { document.title += '.'; },
  leaves: () => { addEventListener('beforeunload', (e) => e.preventDefault(), { once: true }); location.reload(); },
  fullscreen: () => document.documentElement.requestFullscreen(), exits: () => document.exitFullscreen(),
  picture: () => documentPictureInPicture.requestWindow({ width: 200, height: 200 }), noPicture: () => documentPictureInPicture.window?.close(),
  pointer: () => document.body.requestPointerLock(), noPointer: () => document.exitPointerLock(),
  file: () => make('input', { type: 'file' }).click(), day: () => make('input', { type: 'date' }).showPicker(),
  color: () => make('input', { type: 'color' }).showPicker(), option: () => choice.showPicker(),
  openFile: () => showOpenFilePicker(), saveFile: () => showSaveFilePicker(), folder: () => showDirectoryPicker(),
  download: () => make('a', { href: URL.createObjectURL(new Blob(['x'])), download: 'x.txt' }).click(),
  mail: () => location.assign('mailto:x@example.com'), app: () => location.assign('tabctl-test:x'),
  handler: () => navigator.registerProtocolHandler('web+test', location.origin + '/works?u=%s'),
  passkey: () => navigator.credentials.get({ publicKey: { challenge: bytes() } }),
  newPasskey: () => navigator.credentials.create({ publicKey: { challenge: bytes(), rp: { name: 'x' }, user: { id: bytes(), name: 'x', displayName: 'x' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }] } }),
  password: () => navigator.credentials.get({ password: true, mediation: 'required' }),
  pay: () => new PaymentRequest([{ supportedMethods: 'https://google.com/pay' }], { total: { label: 'x', amount: { currency: 'EUR', value: '1' } } }).show(),
  place: () => navigator.geolocation.getCurrentPosition(() => {}), notifies: () => Notification.requestPermission(),
  camera: () => navigator.mediaDevices.getUserMedia({ video: true }), screen: () => navigator.mediaDevices.getDisplayMedia({ video: true }),
  reads: () => navigator.clipboard.readText(), writes: () => navigator.clipboard.writeText('x'), share: () => navigator.share({ title: 'x' }),
  midi: () => navigator.requestMIDIAccess({ sysex: true }), screens: () => getScreenDetails(), fonts: () => queryLocalFonts(),
  idle: () => IdleDetector.requestPermission(), stores: () => document.requestStorageAccess(), eye: () => new EyeDropper().open(),
  usb: () => navigator.usb.requestDevice({ filters: [] }), serial: () => navigator.serial.requestPort(),
  hid: () => navigator.hid.requestDevice({ filters: [] }), bluetooth: () => navigator.bluetooth.requestDevice({ acceptAllDevices: true }),
  wake: () => navigator.wakeLock.request('screen'), keys: () => navigator.keyboard.lock(),
};
go.onclick = () => {
  const { what, later } = go.dataset;
  const does = async () => CAN[what]();
  if (Number(later)) setTimeout(() => does().catch(() => {}), Number(later)); else does().catch(() => {});
};`;
export const WORKPLACE = `<button id="go">Go</button> <input id="field"> <input id="box" type="checkbox">
  <select id="choice"><option>a<option>b</select> <input id="file" type="file"> <a id="link" href="">Link</a>
  <script type="module">${PAGE} globalThis.CAN = CAN;</script>`;

/** What a script has for it. */
const SCRIPT = [
  ...['click', 'dblclick', 'hover', 'focus', 'tap'].map((name) => `page.${name}('#field')`),
  `page.click('#field', { button: 'right' })`,
  `page.click('#field', { button: 'middle' })`,
  `page.click('#field', { modifiers: ['Shift'] })`,
  `page.click('#link')`,
  `page.click('#link', { modifiers: ['Shift'] })`,
  `page.click('#link', { modifiers: ['ControlOrMeta'] })`,
  `page.click('#choice')`,
  `page.click('#file')`,
  `page.fill('#field', 'x')`,
  `page.type('#field', 'abc')`,
  `page.press('#field', 'Enter')`,
  `page.keyboard.press('Tab')`,
  `page.keyboard.press('Escape')`,
  `page.keyboard.press('F5')`,
  `page.keyboard.insertText('x')`,
  `page.mouse.wheel(0, 100)`,
  `page.mouse.move(40, 40)`,
  `page.dragAndDrop('#field', '#choice')`,
  `page.dispatchEvent('#box', 'click')`,
  `page.check('#box')`,
  `page.selectOption('#choice', 'b')`,
  `page.setInputFiles('#file', { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })`,
  `page.goto(HOME)`,
  `page.goto(HOME + '#x')`,
  `page.goto('about:blank')`,
  `page.goto('http://127.0.0.1:1/')`,
  `page.reload()`,
  `page.goBack()`,
  `page.goForward()`,
  `page.setContent('x')`,
  `page.screenshot()`,
  `page.pdf()`,
  `page.bringToFront()`,
  `page.setViewportSize({ width: 500, height: 400 })`,
  `page.emulateMedia({ colorScheme: 'dark' })`,
  `page.evaluate(() => document.title)`,
  `page.locator('body').ariaSnapshot()`,
  `look(page)`,
  `other()`,
];

/** For so long. A page that is gone or stuck is opened again. What a page asks after the end is for the person to answer. */
export const anything = (ms: number, home: string): string => `
  const [HOME, LATEST] = [${js(home)}, 3000];
  const one = (all) => all[Math.floor(Math.random() * all.length)];
  const other = async () => { const p = await context.newPage(); await p.goto(HOME); await sleep(Math.random() * 500); await p.bringToFront(); await p.close(); };
  const presses = async () => {
    const later = one([0, 0, 0, 50, 400, LATEST]);
    await page.evaluate((later) => { const all = Object.keys(CAN); go.dataset.what = all[Math.floor(Math.random() * all.length)]; go.dataset.later = later; }, later);
    await page.click('#go');
  };
  const answers = (p) => p.on('dialog', async (one) => { await sleep(Math.random() * 400); await (Math.random() < 0.5 ? one.accept() : one.dismiss()).catch(() => {}); });
  answers(page);
  page.on('popup', async (p) => { answers(p); await sleep(Math.random() * 3000); await p.close().catch(() => {}); });
  const does = [${SCRIPT.map((code) => `() => ${code}`).join(', ')}];
  for (const end = Date.now() + ${ms}; Date.now() < end;) {
    const act = Math.random() < 0.6 ? presses : one(does);
    await Promise.race([act(), sleep(2000)]).catch(() => {});
    await sleep(Math.random() * 300);
    if (!(await Promise.race([page.evaluate(() => 'CAN' in globalThis), sleep(1000)]).catch(() => false))) await Promise.race([page.goto(HOME), sleep(3000)]).catch(() => {});
  }
  await sleep(LATEST + 500);
  return 'done'`;
