// The functions of the browser with which a page asks the person for something, in a window that nobody would see. The
// debugger holds the page in such a call (stops.ts), and this says what the page gave it. What the page hears then is in
// answers.ts.

export interface Held {
  readonly path: string;
  /** Nothing or null. The browser does not look at it. */
  readonly isEmpty: boolean;
  /** A copy of the fields that the browser reads. Null: a Proxy is among them, and hears of every look. */
  readonly options: Readonly<Record<string, unknown>> | null;
  /** Fields that nobody can know unless code of the page runs, such as one with a getter. */
  readonly odd: Readonly<Record<string, true>>;
  /** A passkey that the page has asked for beside a field still waits. The browser takes one such call at a time. */
  readonly isBusy: boolean;
  /** Of `window.open`, when the page wants a tab that knows nothing of it. `rel`: as a link says that. */
  readonly opens: { readonly url: string; readonly rel: string } | null;
}

/** `fields`: what the browser reads of the options. `click`: without a click it says no by itself. */
interface Ask {
  readonly fields?: string;
  readonly click?: true;
  readonly early?: true;
}
const FILES = 'id startIn types excludeAcceptAllOption';
export const ASKS: Readonly<Record<string, Ask>> = {
  'CredentialsContainer.prototype.get': {
    fields: 'publicKey mediation signal identity digital federated otp password uiMode',
    early: true,
  },
  'MediaDevices.prototype.getUserMedia': { fields: 'video audio', early: true },
  'MediaDevices.prototype.getDisplayMedia': {
    fields:
      'video audio controller preferCurrentTab selfBrowserSurface surfaceSwitching systemAudio windowAudio monitorTypeSurfaces',
  },
  'CredentialsContainer.prototype.create': { fields: 'publicKey mediation signal digital federated password' },
  'Navigator.prototype.share': { fields: 'files text title url', click: true },
  'Geolocation.prototype.getCurrentPosition': { click: true },
  'Notification.requestPermission': { click: true },
  'Clipboard.prototype.readText': { early: true },
  'Clipboard.prototype.read': { early: true },
  'USB.prototype.requestDevice': { fields: 'filters exclusionFilters', click: true },
  'Serial.prototype.requestPort': { fields: 'filters allowedBluetoothServiceClassIds', click: true },
  'HID.prototype.requestDevice': { fields: 'filters exclusionFilters', click: true },
  'Bluetooth.prototype.requestDevice': {
    fields: 'filters exclusionFilters optionalServices optionalManufacturerData acceptAllDevices',
    click: true,
  },
  'Geolocation.prototype.watchPosition': { click: true },
  'PushManager.prototype.subscribe': {},
  showOpenFilePicker: { fields: `${FILES} multiple`, click: true },
  showSaveFilePicker: { fields: `${FILES} suggestedName`, click: true },
  showDirectoryPicker: { fields: 'id startIn mode', click: true },
  // the browser refuses it by itself in a tab behind
  'PaymentRequest.prototype.show': {},
  // Held only when the page can do without the new window: quiet.ts opens that behind.
  open: { click: true },
};

/** What stands in each document, under a name that no page knows. In the copy a file begins with that name. */
export const inEach = (name: string): string =>
  `const ${name} = (${String(inPage)})(${JSON.stringify(ASKS)}, '${name}')`;

/**
 * Only its text is used. It runs in each new document before the first script of the page.
 *
 * The page must not hear of it. So nothing of the page's is called, and once it runs, nothing that it may have put in the
 * place of the browser's own: no getter, no Proxy, no method of a list or a text. What cannot be known without that is not
 * known.
 */
export function inPage(asks: Readonly<Record<string, Ask>>, file: string) {
  /* oxlint-disable typescript/unbound-method -- those that need one get it from `apply` */
  const { defineProperty, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, isExtensible, prototype } = Object;
  const { apply, deleteProperty, ownKeys } = Reflect;
  const { exec } = RegExp.prototype;
  const { DOMException, Error } = globalThis;
  const { captureStackTrace } = Error as unknown as { captureStackTrace(of: object): void };
  const { isArray, prototype: list } = Array;
  const { iterator, toPrimitive, toStringTag } = Symbol;
  const { next: step } = getPrototypeOf(function* () {}.prototype) as Generator<object, boolean, boolean>;
  /** One of the browser's own getters fails for all that is not such an object. */
  const getter = (of: string, field: string): (() => unknown) | undefined => {
    const { prototype: at } = ((globalThis as Record<string, unknown>)[of] ?? {}) as { prototype?: object };
    return at && getOwnPropertyDescriptor(at, field)?.get;
  };
  const views = getPrototypeOf(Uint8Array.prototype) as object;
  const viewed = ['byteLength', 'buffer'].map((field) => getOwnPropertyDescriptor(views, field)!.get!);
  /* oxlint-enable typescript/unbound-method */
  const isActive = getter('UserActivation', 'isActive')!;
  const isAborted = getter('AbortSignal', 'aborted')!;
  const sizeOf = getter('Blob', 'size')!;
  const typeOf = getter('Blob', 'type')!;
  const nameOf = getter('File', 'name')!;
  const hrefOf = getter('URL', 'href')!;
  const kindOf = getter('FileSystemHandle', 'kind');
  const zoomOf = getter('CaptureController', 'zoomLevel');
  const lengthOf = getter('ArrayBuffer', 'byteLength')!;
  const isResizable = getter('ArrayBuffer', 'resizable');
  const [viewLengthOf, bufferOf] = viewed as [() => unknown, () => unknown];
  const { userActivation } = navigator;

  /** Without what the page has given to all objects: the browser would ask that too. */
  const own = <T extends object>(of: T): T => ({ __proto__: null, ...of });
  const isObject = (value: unknown): value is object =>
    (typeof value === 'object' && value !== null) || typeof value === 'function';
  const isOne = (get: (() => unknown) | undefined, of: unknown): boolean => {
    try {
      return get !== undefined && apply(get, of, []) !== file;
    } catch {
      return false;
    }
  };
  const find = (of: object, field: PropertyKey): PropertyDescriptor | undefined => {
    for (let at: object | null = of; at; at = getPrototypeOf(at) as object | null) {
      const found = getOwnPropertyDescriptor(at, field);
      if (found) return own(found);
    }
    return undefined;
  };

  // How the browser reads a list, and makes a text of an object. A page can change that for all of them.
  const steps = getPrototypeOf([][Symbol.iterator]()) as object;
  const ways = [
    ...['toString', 'valueOf', toPrimitive, toStringTag].map((key) => ({ at: prototype, key })),
    ...[iterator, 'toString', 'join'].map((key) => ({ at: list, key })),
    { at: steps, key: 'next' },
  ].map((way) => own({ ...way, before: find(way.at, way.key)?.value as unknown }));
  const areWaysTheBrowsers = (): boolean => {
    for (let i = 0; i < ways.length; i++) {
      const { at, key, before } = ways[i]!;
      if (find(at, key)?.value !== before) return false;
    }
    const keys = ownKeys(prototype);
    for (let i = 0; i < keys.length; i++)
      if (keys[i] !== '__proto__' && !hasOwn(getOwnPropertyDescriptor(prototype, keys[i]!)!, 'value')) return false;
    return true;
  };

  /** All objects that the browser would look at. Each step gives some of them, and hears whether a Proxy is among them. */
  function* objectsIn(of: object, fields: readonly string[]): Generator<object, void, boolean> {
    for (let at: object | null = of; at; at = getPrototypeOf(at) as object | null) yield own({ at });
    let now: Record<number, object> = own({});
    let count = 0;
    for (let i = 0; i < fields.length; i++) {
      const value: unknown = find(of, fields[i]!)?.value;
      if (isObject(value)) now[count++] = value;
    }
    for (let all = count; count > 0; all += count) {
      if (all > 10_000) return void (call!.hasProxy = true);
      yield now;
      const those = now;
      const end = count;
      now = own({});
      count = 0;
      for (let i = 0; i < end; i++) {
        const at = those[i]!;
        const up = getPrototypeOf(at) as object | null;
        // What is no list and no simple object is not looked into: see `copy`.
        if (!isArray(at) && up !== prototype && up !== null) continue;
        const keys = ownKeys(at);
        for (let k = 0; k < keys.length; k++) {
          const value: unknown = find(at, keys[k]!)?.value;
          if (isObject(value)) now[count++] = value;
        }
      }
    }
  }
  const ODD = own({});
  /**
   * Of texts, numbers, lists and simple objects, after nothing in it was a Proxy. Throws at anything else. A file and bytes
   * become a text: see `fileOf` in answers.ts, and passkeys.ts.
   */
  const copy = (value: unknown): unknown => {
    if (typeof value === 'symbol' || typeof value === 'bigint' || typeof value === 'function') throw ODD;
    if (!isObject(value)) return value;
    if (isOne(sizeOf, value)) {
      const type = apply(typeOf, value, []) as string;
      const name = isOne(nameOf, value) ? `/${apply(nameOf, value, []) as string}` : '';
      return `${file} ${apply(sizeOf, value, []) as number} ${type.length} ${type}${name}`;
    }
    const isView = isOne(viewLengthOf, value);
    const bytes = isView ? apply(bufferOf, value, []) : value;
    // The browser wants none that another thread can change, or that can grow.
    if (isOne(lengthOf, bytes) && !(isResizable && apply(isResizable, bytes, [])))
      return `${file} bytes ${apply(isView ? viewLengthOf : lengthOf, value, []) as number}`;
    const isList = isArray(value);
    const up = getPrototypeOf(value) as object | null;
    if (up !== null && up !== (isList ? list : prototype)) throw ODD;
    const copied = isList ? [] : own({});
    const keys = ownKeys(value);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const found = own(getOwnPropertyDescriptor(value, key)!);
      if (typeof key === 'symbol' || !hasOwn(found, 'value')) throw ODD;
      if (!isList || key !== 'length') defineProperty(copied, key, own({ value: copy(found.value), enumerable: true }));
    }
    return copied;
  };
  /** Objects of the browser's own. The page can have made them as it likes, and they are never wrong. */
  const isRight = (field: string, value: unknown): boolean =>
    field === 'signal'
      ? isOne(isAborted, value) && !apply(isAborted, value, [])
      : (field === 'startIn' && isOne(kindOf, value)) || (field === 'controller' && isOne(zoomOf, value));

  /** Without one of these from the page around it, a frame of another site can ask for nothing. */
  const FEATURES =
    `geolocation camera microphone display-capture clipboard-read usb hid serial bluetooth payment web-share
    publickey-credentials-get publickey-credentials-create identity-credentials-get`.split(/\s+/);

  const canAsk = (): boolean => {
    if (!isSecureContext) return false;
    // An empty document can leave its window, with all functions, to the first real one. This does not run there again.
    const next = window === top ? origin : ((frameElement as HTMLIFrameElement | null)?.src ?? '');
    // The text of some frames is in the page around them, and they belong to its site.
    const at = { 'about:blank': next, 'about:srcdoc': origin }[location.href] ?? location.href;
    if (!/^https?:/.test(at)) return false;
    // It says so on the console when it is asked for one that it does not know.
    const { featurePolicy } = document as { featurePolicy?: { allowedFeatures(): string[] } };
    const allowed = window === top ? null : featurePolicy?.allowedFeatures();
    return !allowed || FEATURES.some((name) => allowed.includes(name));
  };

  // All of it now: later the page could have changed what is used here.
  const found: Record<string, unknown> = own({});
  const prototypes: Record<string, unknown> = own({});
  const kinds: Record<string, { readonly fields: readonly string[] | null; readonly click: boolean }> = own({});
  const hasAny = canAsk();
  if (hasAny)
    for (const [path, { fields, click = false }] of Object.entries(asks)) {
      let at: unknown = globalThis;
      for (const step of path.split('.')) {
        if (step === 'readText' || step === 'getUserMedia') prototypes[step] = at;
        at = (at as Record<string, unknown> | undefined)?.[step];
      }
      if (typeof at === 'function') found[path] = at;
      kinds[path] = own({ fields: fields?.split(' ') ?? null, click });
    }
  const forObjects = [defineProperty, getOwnPropertyDescriptor, getPrototypeOf, hasOwn, isExtensible, isArray, step];
  const others = [apply, deleteProperty, ownKeys, DOMException, captureStackTrace, isActive, isAborted, exec, hrefOf];
  const forFiles = [sizeOf, typeOf, nameOf, kindOf, zoomOf, lengthOf, isResizable, viewLengthOf, bufferOf];
  for (const [i, tool] of [...forObjects, ...others, ...forFiles].entries()) if (tool) found[`tool ${i}`] = tool;

  type Call = {
    readonly path: string;
    readonly of: object | null;
    readonly fields: readonly string[];
    readonly objects: Generator<object, void, boolean> | null;
    readonly opens: Held['opens'];
    hasProxy: boolean;
  };
  let call: Call | null = null;
  const fits = (text: unknown, pattern: RegExp): boolean =>
    typeof text === 'string' && apply(exec, pattern, [text]) !== null;
  const ALONE = /^[\s,]*(?:(?:noopener|noreferrer)(?:\s*=\s*(?:yes|true|1))?(?:[\s,]+|$))+$/i;
  /** Chrome gives such a page null, whatever becomes of the tab. */
  const opensAlone = (all: ArrayLike<unknown>): Held['opens'] => {
    const given = (at: number): unknown => (hasOwn(all, at) ? all[at] : undefined);
    const url = given(0);
    const target = given(1);
    const address = isObject(url) && isOne(hrefOf, url) ? apply(hrefOf, url, []) : url;
    if (typeof address !== 'string' || !fits(given(2), ALONE)) return null;
    if (target !== undefined && !fits(target, /^(?:_blank)?$/i)) return null;
    return own({ url: address, rel: fits(given(2), /noreferrer/i) ? 'noreferrer' : 'noopener' });
  };
  /** Of each passkey asked for beside a field, with what the page can end it. Null: nothing. */
  const beside: Record<number, object | null> = own({});
  let count = 0;
  return {
    prototypes,
    /**
     * Those that are here, in the same order, and what is used here. Whether they are the browser's own can be seen from
     * outside. Null: none can be asked.
     */
    find: () => (hasAny ? found : null),
    /** With `false` the page is not held at all. One call can come here twice. */
    hear(path: string, of: unknown, all: ArrayLike<unknown>): boolean {
      const { fields, click } = kinds[path]!;
      if (click && !apply(isActive, userActivation, [])) return false;
      const opens = path === 'open' ? opensAlone(all) : null;
      if (path === 'open' && !opens) return false;
      const isEmpty = !fields || of === undefined || of === null;
      // the browser refuses numbers and texts
      if (!isEmpty && !isObject(of)) return false;
      call = own({
        path,
        of: isEmpty ? null : (of as object),
        fields: fields ?? own([]),
        objects: isEmpty ? null : objectsIn(of as object, fields),
        opens,
        hasProxy: false,
      });
      return true;
    },
    /** The next objects: whoever holds the page looks whether one is a Proxy, and says so. A page hears of every look at one. */
    next(hasProxy = false): object | null {
      if (!call?.objects) return null;
      call.hasProxy = hasProxy;
      const { value } = hasProxy ? {} : (apply(step, call.objects, [hasProxy]) as { value?: object | undefined });
      return value ?? null;
    },
    held(): Held | null {
      if (!call) return null;
      const { path, of, fields, hasProxy, opens } = call;
      const options: Record<string, unknown> = own({});
      const odd: Record<string, true> = own({});
      const isUnchanged = areWaysTheBrowsers();
      for (let i = 0; of && !hasProxy && i < fields.length; i++) {
        const field = fields[i]!;
        const has = find(of, field);
        if (!has || isRight(field, has.value)) continue;
        try {
          if (!hasOwn(has, 'value') || (isObject(has.value) && !isUnchanged)) throw ODD;
          options[field] = copy(has.value);
        } catch {
          odd[field] = true;
        }
      }
      let isBusy = false;
      for (let i = 0; i < count; i++) isBusy ||= !beside[i] || !apply(isAborted, beside[i], []);
      if (options['mediation'] === 'conditional' && path === 'CredentialsContainer.prototype.get') {
        const signal: unknown = of && find(of, 'signal')?.value;
        beside[count++] = isOne(isAborted, signal) ? (signal as object) : null;
      }
      return own({ path, isEmpty: !of, options: hasProxy ? null : options, odd, isBusy, opens });
    },
    /**
     * Makes the browser's own function end with this error. It reads each field once, and gets the error from one. That
     * field is as before from then on, and nothing of the page runs in between: the browser likes all the others.
     * An object that cannot be changed asks what it inherits from for a field that it does not have.
     */
    refuse(name: string, message: string, hasStack: boolean): boolean {
      if (!call?.of) return false;
      const { of, fields } = call;
      const error = new DOMException(message, name);
      // The browser gives some of its errors a stack, with no line in it.
      const limit = hasStack && getOwnPropertyDescriptor(Error, 'stackTraceLimit');
      if (limit && limit.configurable && hasOwn(limit, 'value')) {
        defineProperty(Error, 'stackTraceLimit', own({ ...limit, value: 0 }));
        apply(captureStackTrace, Error, [error]);
        defineProperty(Error, 'stackTraceLimit', own(limit));
      }
      let open: object | null = of;
      while (open && !isExtensible(open)) open = getPrototypeOf(open) as object | null;
      for (let i = 0; i < fields.length; i++) {
        const field = fields[i]!;
        const before = getOwnPropertyDescriptor(of, field);
        if (find(of, field) ? !before?.configurable : !open) continue;
        const at = before ? of : open!;
        const instead = own({
          configurable: true,
          get() {
            if (before) defineProperty(at, field, own(before));
            else deleteProperty(at, field);
            throw error;
          },
        });
        defineProperty(at, field, instead);
        return true;
      }
      return false;
    },
  };
}
