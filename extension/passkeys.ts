// Whether a page asks for a passkey in a way that the browser surely likes. Then its window would open, and what the page
// hears after Cancel is known. Of all else the browser has to say itself what is wrong with it: see answers.ts.
type Fields = Readonly<Record<string, unknown>>;
type Is = (value: unknown) => boolean;

/** Where the page is. */
export interface Place {
  readonly origin: string;
  /** What is before the public ending, with it, such as `shop.co.uk`. Empty: there is none. */
  readonly domain: string;
  /** No page of another site is around it. */
  readonly isAlone: boolean;
  /** The pages around it, and its server, let it ask for a passkey, and for a new one. */
  readonly mayGet: boolean;
  readonly mayCreate: boolean;
}

const isText: Is = (value) => typeof value === 'string';
const isFlag: Is = (value) => typeof value === 'boolean';
const isTime: Is = (value) => typeof value === 'number' && value >= 0 && value < 2 ** 32;
const isAbsent: Is = () => false;
const oneOf =
  (...words: readonly string[]): Is =>
  (value) =>
    isText(value) && words.includes(value as string);
const listOf =
  (is: Is, most = Infinity): Is =>
  (value) =>
    Array.isArray(value) && value.length <= most && value.every(is);
/** Those of `needed` have to be there. The browser does not look at a field that it does not know. */
const objectOf =
  (fields: Readonly<Record<string, Is>>, needed: readonly string[], isOtherFine = true): Is =>
  (value) => {
    if (typeof value !== 'object' || value === null) return false;
    const there = Object.entries(value).filter(([, one]) => one !== undefined);
    return (
      there.every(([name, one]) => (Object.hasOwn(fields, name) ? fields[name]!(one) : isOtherFine)) &&
      needed.every((name) => there.some(([one]) => one === name))
    );
  };

/** `file`: with this word the copy of a file, or of bytes, begins (asks.ts). */
export function isPlainPasskey(kind: 'get' | 'create', options: Fields, place: Place, file: string): boolean {
  if (!(kind === 'get' ? place.mayGet : place.mayCreate && place.isAlone)) return false;
  if (!URL.canParse(place.origin)) return false;
  const { hostname, origin } = new URL(place.origin);
  if (/^[\d.]+$|^\[/.test(hostname)) return false;

  const isBytes =
    (most = Infinity): Is =>
    (value) => {
      const [word, what, length] = isText(value) ? (value as string).split(' ') : [];
      return word === file && what === 'bytes' && Number(length) <= most;
    };
  const isOwnSite: Is = (value) => {
    if (value === hostname) return true;
    const site = `.${String(value)}`;
    return isText(value) && place.domain !== '' && hostname.endsWith(site) && site.endsWith(`.${place.domain}`);
  };
  const isOwnAddress: Is = (value) => isText(value) && URL.parse(value as string)?.origin === origin;
  const keys = listOf(
    objectOf({ type: oneOf('public-key'), id: isBytes(), transports: listOf(isText) }, ['type', 'id']),
    64,
  );
  const verification = oneOf('required', 'preferred', 'discouraged');
  const secret = objectOf(
    { eval: objectOf({ first: isBytes(256), second: isBytes(256) }, ['first'], false) },
    [],
    false,
  );
  const both = { challenge: isBytes(), timeout: isTime, hints: listOf(isText) };

  const get = objectOf(
    {
      ...both,
      rpId: isOwnSite,
      allowCredentials: keys,
      userVerification: verification,
      extensions: objectOf({ appid: isOwnAddress, uvm: isFlag, prf: secret }, [], false),
    },
    ['challenge'],
  );
  const create = objectOf(
    {
      ...both,
      rp: objectOf({ name: isText, id: isOwnSite }, ['name']),
      user: objectOf({ id: isBytes(64), name: isText, displayName: isText }, ['id', 'name', 'displayName']),
      pubKeyCredParams: listOf(
        objectOf({ type: oneOf('public-key'), alg: (value) => Number.isInteger(value) }, ['type', 'alg']),
      ),
      excludeCredentials: keys,
      authenticatorSelection: objectOf(
        {
          authenticatorAttachment: oneOf('platform', 'cross-platform'),
          residentKey: verification,
          requireResidentKey: isFlag,
          userVerification: verification,
        },
        [],
      ),
      attestation: oneOf('none', 'indirect', 'direct', 'enterprise'),
      attestationFormats: listOf(isText),
      extensions: objectOf({ credProps: isFlag, uvm: isFlag, minPinLength: isFlag, prf: secret }, [], false),
    },
    ['challenge', 'rp', 'user', 'pubKeyCredParams'],
  );
  return objectOf(
    {
      publicKey: kind === 'get' ? get : create,
      mediation: oneOf('optional', 'required'),
      password: kind === 'get' ? isFlag : isAbsent,
      // A signal that can be one is not in the copy.
      ...Object.fromEntries(
        ['identity', 'digital', 'federated', 'otp', 'uiMode', 'signal'].map((name) => [name, isAbsent]),
      ),
    },
    ['publicKey'],
  )(options);
}
