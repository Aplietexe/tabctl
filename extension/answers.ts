// What a page hears that asks for something only the person can give: what the browser says after Cancel, and no window
// opens. The debugger holds the page in the call meanwhile (stops.ts).
//
// The page must hear of its own mistakes as by hand, and find nothing of ours in what it gave. So the browser says first
// whether it likes the options: it gets a copy, in a script world of our own, in a call that cannot open a window either.
// If it does not, the page's call goes on alone, and the browser refuses it in its own words.
import type { Held } from './asks.ts';
import { isPlainPasskey, type Place } from './passkeys.ts';
import { type At, post, send } from './send.ts';

export type Value = {
  readonly type: string;
  readonly subtype?: string;
  readonly value?: unknown;
  readonly objectId?: string;
  readonly description?: string;
};
type Property = { readonly name: string; readonly value?: Value };

export async function evaluate(at: At, contextId: number, expression: string, more: object = {}): Promise<Value> {
  const said = await send(at, 'Runtime.evaluate', { contextId, expression, ...more });
  return (said as { result: Value }).result;
}
type Properties = { readonly result: readonly Property[]; readonly internalProperties?: readonly Property[] };
export const propertiesOf = async (at: At, objectId = ''): Promise<Properties> =>
  (await send(at, 'Runtime.getProperties', { objectId, ownProperties: true })) as Properties;

/** A script world of our own in a document. What the page did to the browser's functions is not there. */
export async function newWorld(at: At, frameId: string): Promise<number> {
  const made = await send(at, 'Page.createIsolatedWorld', { frameId });
  return (made as { executionContextId: number }).executionContextId;
}

/** The browser's words after Cancel. `hasStack`: its error has one. */
interface No {
  readonly name: string;
  readonly message: string;
  readonly hasStack?: true;
}
interface Way {
  readonly what: string;
  /** Without: the browser gives something then that we cannot. It says that there was no click. */
  readonly no?: No;
  /** The browser tells a page of its mistakes before it asks for a click. */
  readonly click?: 'last' | 'first';
  /** The window uses the click up. */
  readonly uses?: true;
}
const aborted = (what: string): No => ({
  name: 'AbortError',
  message: `Failed to execute '${what}' on 'Window': The user aborted a request.`,
  hasStack: true,
});
const NO_TOKEN: No = { name: 'NetworkError', message: 'Error retrieving a token.' };
/** To a page that wants only sound. On a Mac Chrome first says no to every page behind, in other words. */
const ONLY_SOUND: No = { name: 'NotSupportedError', message: 'Not supported' };
const WAYS: Readonly<Record<string, Way>> = {
  identity: { what: 'signin', no: NO_TOKEN },
  // Vivaldi has no window for it, and Chrome none in a tab behind. This is what they say then.
  digital: { what: 'signin', no: NO_TOKEN, click: 'last', uses: true },
  'MediaDevices.prototype.getDisplayMedia': {
    what: 'screen',
    no: { name: 'NotAllowedError', message: 'Permission denied by user' },
  },
  'Navigator.prototype.share': {
    what: 'share',
    no: { name: 'AbortError', message: 'Share canceled' },
    click: 'first',
    uses: true,
  },
  'USB.prototype.requestDevice': {
    what: 'usb',
    no: {
      name: 'NotFoundError',
      message: "Failed to execute 'requestDevice' on 'USB': No device selected.",
      hasStack: true,
    },
    click: 'first',
  },
  'Serial.prototype.requestPort': {
    what: 'serial',
    no: {
      name: 'NotFoundError',
      message: "Failed to execute 'requestPort' on 'Serial': No port selected by the user.",
      hasStack: true,
    },
    click: 'first',
  },
  // After Cancel it gives an empty list.
  'HID.prototype.requestDevice': { what: 'usb', click: 'first' },
  'Bluetooth.prototype.requestDevice': {
    what: 'bluetooth',
    no: { name: 'NotFoundError', message: 'User cancelled the requestDevice() chooser.' },
    click: 'first',
  },
  showOpenFilePicker: { what: 'file', no: aborted('showOpenFilePicker'), click: 'last' },
  showSaveFilePicker: { what: 'save', no: aborted('showSaveFilePicker'), click: 'last' },
  showDirectoryPicker: { what: 'file', no: aborted('showDirectoryPicker'), click: 'last' },
};
/** These wait, or the browser refuses them by itself. The agent only hears of them. */
const TOLD: Readonly<Record<string, string>> = {
  'Geolocation.prototype.getCurrentPosition': 'location',
  'Geolocation.prototype.watchPosition': 'location',
  'Notification.requestPermission': 'notifications',
  'PushManager.prototype.subscribe': 'notifications',
  'Clipboard.prototype.readText': 'clipboard',
  'Clipboard.prototype.read': 'clipboard',
  'PaymentRequest.prototype.show': 'payment refused',
};

type Options = Readonly<Record<string, unknown>>;
/**
 * Only its text is used, in our own script world. It calls the function twice for each mistake of ours: with that mistake
 * alone, and with it behind what the page gave. If the browser says the same both times, it had nothing to say about the
 * page's. The mistakes are of the kinds that the browser looks for last. Where it looks for a click after all of them, the
 * click was taken away before, and that is the mistake.
 */
function calls(what: string, given: Options, file: string): Promise<unknown>[] {
  const isObject = (value: unknown): value is Options => typeof value === 'object' && value !== null;
  const add = (of: unknown, field: string, ...more: readonly unknown[]): unknown => {
    if (!isObject(of)) return of;
    const before = of[field] ?? [];
    return { ...of, [field]: Array.isArray(before) ? [...(before as unknown[]), ...more] : before };
  };
  type Mistakes = readonly ((of: Options) => unknown)[];
  const tries: Readonly<Record<string, () => readonly [string, string, Options, Mistakes]>> = {
    identity: () => [
      'credentials',
      'get',
      { identity: { providers: [{ configURL: '', clientId: '' }] } },
      [(of) => ({ ...of, identity: add(of['identity'], 'providers', { configURL: '', clientId: '' }) })],
    ],
    'MediaDevices.prototype.getDisplayMedia': () => [
      'mediaDevices',
      'getDisplayMedia',
      {},
      [
        (of) => ({ ...of, preferCurrentTab: true, selfBrowserSurface: 'exclude' }),
        (of) => {
          const video = isObject(of['video']) ? of['video'] : {};
          return { ...of, monitorTypeSurfaces: 'exclude', video: { ...video, displaySurface: 'monitor' } };
        },
      ],
    ],
    'USB.prototype.requestDevice': () => [
      'usb',
      'requestDevice',
      { filters: [] },
      [(of) => add(of, 'exclusionFilters', { productId: 1 })],
    ],
    'HID.prototype.requestDevice': () => [
      'hid',
      'requestDevice',
      { filters: [] },
      [(of) => add(of, 'exclusionFilters', { productId: 1 })],
    ],
    // It looks at the filters first, and at the ids in the same way. So they go behind them.
    'Serial.prototype.requestPort': () => [
      'serial',
      'requestPort',
      {},
      [{ usbProductId: 1 }, {}].map((wrong) => (of) => {
        const ids: unknown = of['allowedBluetoothServiceClassIds'];
        const more = Array.isArray(ids) ? ids.map((bluetoothServiceClassId) => ({ bluetoothServiceClassId })) : [];
        return add(of, 'filters', ...(more as unknown[]), wrong);
      }),
    ],
    digital: () => ['credentials', 'get', { digital: { requests: [{ protocol: 'a', data: {} }] } }, []],
    'Navigator.prototype.share': () => ['shares', 'share', { text: 'a' }, []],
    'Element.prototype.requestFullscreen': () => ['nowhere', 'requestFullscreen', {}, []],
    // `file` is no name of a service either, and none that a page would give
    'Bluetooth.prototype.requestDevice': () => [
      'bluetooth',
      'requestDevice',
      { acceptAllDevices: true },
      [(of) => add(of, 'optionalServices', file)],
    ],
  };
  const [on, does, right, mistakes] = tries[what]?.() ?? ['window', what, {}, []];
  // An element that is nowhere cannot fill the screen. Its own document hears that, and not the page's.
  const nowhere = document.implementation.createHTMLDocument('').body;
  // It looks for a click before anything else, uses it up, and has a function that only says whether it likes something.
  const shares = {
    share: async (of: ShareData) => {
      if (!navigator.canShare(of)) throw new Error('no');
    },
  };
  const others: Readonly<Record<string, unknown>> = { window, navigator, nowhere, shares };
  const at = (others[on] ?? navigator[on as keyof Navigator]) as Record<string, (of: unknown) => Promise<unknown>>;
  const { files } = given;
  const like = (one: unknown): unknown => {
    if (typeof one !== 'string' || !one.startsWith(`${file} `)) return one;
    const [, , length, ...rest] = one.split(' ');
    return rest.join(' ').length > Number(length) ? new File([], 'a') : new Blob();
  };
  const page = Array.isArray(files) ? { ...given, files: files.map(like) } : given;
  return (mistakes.length > 0 ? mistakes : [(of: Options) => of]).flatMap((wrong) =>
    [right, page].map((of) => {
      const call = at[does]!(wrong(of));
      call.catch(() => {});
      return call;
    }),
  );
}
/** A device can only be named by the second of these beside the first. */
const BESIDE = {
  productId: 'vendorId',
  subclassCode: 'classCode',
  protocolCode: 'subclassCode',
  usage: 'usagePage',
} as const;
type Filters = readonly Readonly<Record<string, unknown>>[];
const hasOddFilter = ({ filters = [], exclusionFilters = [] }: Options): boolean =>
  [...(filters as Filters), ...(exclusionFilters as Filters)].some((one) =>
    Object.entries(BESIDE).some(([field, first]) => field in one && !(first in one)),
  );
/** A file in the copy that asks.ts makes: a word, its size, how long its type is, its type, and `/` with its name. */
function fileOf(text: string): { readonly size: number; readonly type: string; readonly name: string } {
  const [, size, length, rest = ''] = /^\S+ (\d+) (\d+) (.*)$/s.exec(text) ?? [];
  return { size: Number(size), type: rest.slice(0, Number(length)), name: rest.slice(Number(length) + 1) };
}
/** Those that Chrome lets a page share (chrome/browser/webshare/share_service_impl.cc). Of others it says no by itself. */
const SHARED_NAMES =
  /\.(avif|bmp|css|csv|ehtml|flac|gif|html?|ico|jfif|jpe?g|m4[av]|mp[34]|mpe?g|og[agmv]|opus|pdf|pjpe?g?|png|shtml?|svgz?|text|tiff?|txt|wav|web[amp]|xbm)$/i;
const SHARED_TYPES =
  /^(application\/pdf|audio\/(flac|mp3|mpeg|ogg|wav|webm|x-m4a)|image\/(avif|bmp|gif|jpeg|png|svg\+xml|tiff|webp|x-icon|x-ms-bmp|x-xbitmap)|text\/(comma-separated-values|css|csv|html|plain)|video\/(mp4|mpeg|ogg|webm))$/;
/** The picture of the screen. Without a word about it the page gets one. */
const isLeftOut = (video: unknown): boolean => video !== undefined && video !== null && !video;
/**
 * The mistakes that the browser finds after all others, or tells of only when the page goes on. By then it has read the
 * options, so each field is of the right kind.
 */
const HAS_MISTAKE: Readonly<Record<string, (options: Options) => boolean>> = {
  'MediaDevices.prototype.getDisplayMedia'({ video, audio, monitorTypeSurfaces }) {
    if (isLeftOut(video)) return !audio;
    const surface: unknown = (video as { displaySurface?: unknown } | null | undefined)?.displaySurface;
    const wanted = (surface as { ideal?: unknown } | undefined)?.ideal ?? surface;
    return monitorTypeSurfaces === 'exclude' && [wanted].flat().includes('monitor');
  },
  identity({ identity }) {
    const { providers = [] } = identity as { providers?: readonly { clientId?: unknown; configURL?: unknown }[] };
    return (
      !providers.length || providers.some(({ clientId, configURL }) => !clientId || !URL.canParse(String(configURL)))
    );
  },
  digital: ({ digital }) => !(digital as { requests?: readonly unknown[] }).requests?.length,
  'Navigator.prototype.share'({ files, text, title, url }) {
    const isLong = (what: unknown, kilobytes: number): boolean => String(what).length > kilobytes * 1024;
    const given = ((files ?? []) as readonly string[]).map(fileOf);
    return (
      isLong(title, 16) ||
      isLong(text, 1024) ||
      isLong(url, 16) ||
      given.length > 10 ||
      given.reduce((sum, { size }) => sum + size, 0) > 50 * 1024 * 1024 ||
      given.some(({ name, type }) => !SHARED_NAMES.test(name) || !SHARED_TYPES.test(type))
    );
  },
  'USB.prototype.requestDevice': hasOddFilter,
  'HID.prototype.requestDevice'(options) {
    const { filters = [], exclusionFilters } = options as { filters?: Filters; exclusionFilters?: Filters };
    const isEmpty = (one: object): boolean => Object.keys(one).length === 0;
    return (
      exclusionFilters?.length === 0 || [...filters, ...(exclusionFilters ?? [])].some(isEmpty) || hasOddFilter(options)
    );
  },
};

/** An offer to pay in a way that nobody has uses the click up. False: the page may not ask for that here. */
async function useClick(at: At, ours: number): Promise<boolean> {
  const total = "{ label: '', amount: { currency: 'USD', value: '0' } }";
  const pay = `new PaymentRequest([{ supportedMethods: 'basic-card' }], { total: ${total} }).show().catch(() => {})`;
  return (await evaluate(at, ours, `${pay}; navigator.userActivation.isActive`, BY_VALUE)).value === false;
}
const BY_VALUE = { returnByValue: true };
const giveClick = (at: At, ours: number): Promise<unknown> => evaluate(at, ours, '0', { userGesture: true });

async function isRight(at: At, ours: number, what: string, options: Options, file: string): Promise<boolean> {
  const all = await evaluate(
    at,
    ours,
    `(${String(calls)})(${[what, options, file].map((one) => JSON.stringify(one)).join()})`,
  );
  const { result } = await propertiesOf(at, all.objectId);
  const words = await Promise.all(
    result
      .filter(({ value }) => value?.subtype === 'promise')
      .map(async ({ value }) => {
        const { internalProperties } = await propertiesOf(at, value?.objectId);
        // Some says nothing yet, both times.
        const { description = '' } = internalProperties?.find(({ name }) => name === '[[PromiseResult]]')?.value ?? {};
        // Behind the first line comes where in our text it was.
        return description.split('\n')[0];
      }),
  );
  return words.every((one, i) => one === words[i - (i % 2)]) && !HAS_MISTAKE[what]?.(options);
}

/** To a page that asks for a passkey, or for a new one. */
const NO_KEY: No = {
  name: 'NotAllowedError',
  message:
    'The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.',
};
interface Frames {
  readonly frame: { readonly url: string; readonly domainAndRegistry?: string };
  readonly childFrames?: readonly Frames[];
}
async function placeOf(at: At, ours: number): Promise<Place> {
  const may = (what: string): string =>
    `document.featurePolicy?.allowsFeature('publickey-credentials-${what}') ?? true`;
  const isAlone = '[...location.ancestorOrigins].every((one) => one === origin)';
  const [{ value }, said] = await Promise.all([
    evaluate(
      at,
      ours,
      `({ origin, isAlone: ${isAlone}, mayGet: ${may('get')}, mayCreate: ${may('create')} })`,
      BY_VALUE,
    ),
    send(at, 'Page.getFrameTree', {}),
  ]);
  const place = value as Omit<Place, 'domain'>;
  const all = ({ frame, childFrames = [] }: Frames): Frames['frame'][] => [frame, ...childFrames.flatMap(all)];
  // A frame that is empty, or whose text is in the page around it, belongs to that page's site.
  const own = all((said as { frameTree: Frames }).frameTree).find(({ url }) => URL.parse(url)?.origin === place.origin);
  return { ...place, domain: own?.domainAndRegistry ?? '' };
}

const passkeys = new Map<number, number>();
/**
 * A key that the browser takes for one that is plugged in, and that never knows whose finger it is. So each call ends as
 * after Cancel, or in the browser's own words about what is wrong with it, and we need not look at what the page gave.
 * It has to be gone at once: a page can ask which keys there are.
 *
 * Only where nothing else can be done: once a call has met such a key, the browser opens no window for a passkey in this
 * document any more, also not for the person (`disable_ui_` in content/browser/webauth/authenticator_common_impl.cc). Chrome
 * then says no at once on a Mac, and nothing at all on Linux, until the page is loaded again.
 */
async function denyPasskeys({ tabId = -1 }: At): Promise<(at: At, ours: Promise<number>) => Promise<void>> {
  passkeys.set(tabId, (passkeys.get(tabId) ?? 0) + 1);
  const options = { protocol: 'ctap2', transport: 'usb', hasUserVerification: true, isUserVerified: false };
  await Promise.all([
    post({ tabId }, 'WebAuthn.enable', { enableUI: false }),
    post({ tabId }, 'WebAuthn.addVirtualAuthenticator', { options }),
  ]);
  return async (at, ours) => {
    // The browser takes one call at a time. Some are longer under way, because it asks another site about them.
    // This one is wrong and never begins, but it hears first of one that has.
    const isBusy = `(() => {
      const extensions = { largeBlob: { read: true, write: new Uint8Array(1) } };
      return navigator.credentials.get({ publicKey: { challenge: new Uint8Array(1), extensions } });
    })().then(() => false, ({ name }) => name === 'OperationError')`;
    const end = Date.now() + 10_000;
    do await new Promise((later) => setTimeout(later, 25));
    while (
      Date.now() < end &&
      (await ours
        .then((world) => evaluate(at, world, isBusy, { awaitPromise: true, returnByValue: true }))
        .then(({ value }) => value === true)
        .catch(() => false))
    );
    const left = (passkeys.get(tabId) ?? 1) - 1;
    if (left > 0) passkeys.set(tabId, left);
    else {
      passkeys.delete(tabId);
      await post({ tabId }, 'WebAuthn.disable');
    }
  };
}

export interface Answer {
  readonly words: readonly string[];
  readonly after?: (at: At, ours: Promise<number>) => Promise<void>;
}
const NOTHING: Answer = { words: [] };

/**
 * `ours`: our own script world in the document. `page`: what stands in it (asks.ts), by its name, which also stands for a
 * file.
 */
export async function answer(
  at: At,
  { path, isEmpty, options, odd, isBusy }: Held,
  ours: () => Promise<number>,
  page: { readonly name: string; refuse(no: No): Promise<boolean> },
): Promise<Answer> {
  const told = TOLD[path];
  if (told) return { words: told.split(' ') };
  const has = (field: string): boolean => Boolean(options?.[field]) || field in odd;
  if (path.endsWith('getUserMedia'))
    return { words: [has('video') && 'camera', has('audio') && 'microphone'].filter((word) => word !== false) };
  const isKnown = options !== null && Object.keys(odd).length === 0;
  let what = path;
  if (path.startsWith('Credentials')) {
    // these two show something only beside a field of the page, or nothing
    if (isEmpty || options?.['mediation'] === 'conditional' || options?.['mediation'] === 'silent') return NOTHING;
    if (!options || has('publicKey')) {
      const words = ['passkey', 'refused'];
      const kind = path.endsWith('get') ? 'get' : 'create';
      const isPlain = isKnown && !isBusy && isPlainPasskey(kind, options, await placeOf(at, await ours()), page.name);
      return isPlain && (await page.refuse(NO_KEY)) ? { words } : { words, after: await denyPasskeys(at) };
    }
    if (!has('identity') && !has('digital')) return NOTHING;
    what = has('identity') ? 'identity' : 'digital';
  }
  const world = await ours();
  const way = WAYS[what];
  if (!way) {
    if (!isKnown || (await isRight(at, world, what, options, page.name))) await useClick(at, world);
    return NOTHING;
  }
  // Without a click the browser says no by itself.
  if (way.click && !(await evaluate(at, world, 'navigator.userActivation.isActive', BY_VALUE)).value) return NOTHING;
  const refused: Answer = { words: [way.what, 'refused'] };
  const isUsed = (way.click === 'last' || (way.click && !isKnown)) && (await useClick(at, world));
  if (!isKnown || (way.click === 'last' && !isUsed)) return isUsed ? refused : { words: [way.what] };
  const isLiked = await isRight(at, world, what, options, page.name);
  const no = way.what === 'screen' && isLeftOut(options['video']) ? ONLY_SOUND : way.no;
  const isRefused = isLiked && no !== undefined && (await page.refuse(no));
  if (isUsed && (!isLiked || (isRefused && !way.uses))) await giveClick(at, world);
  if (isRefused && way.uses && !isUsed) await useClick(at, world);
  if (!isLiked) return NOTHING;
  return isRefused || isUsed || (way.click && (await useClick(at, world))) ? refused : { words: [way.what] };
}
