// The extension's key and the ID browsers derive from it. The build puts the key into the manifest; whoever tells a browser
// which extension may start the program asks here.
import { createHash } from 'node:crypto';

/** Public. The private half was thrown away: only a store or a packed file would need it. */
export const EXTENSION_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuD+PtTSiiXr0sXbZVv0pUJr3uOC5+X+daj/5cfM5bji4l1CY1t1tIwTpAa7h0UBoH7TDWH+5gCQ1X1mpfgJfVmfBSo7z13rkAbHC4ARh9/7xrMpMl1p7etgPNQYnGs8xiz23/gItywF+EtAIHRPUsgP+HDmz2/NmJu6k5tgOeioj1iH9cnexzthnSGt3RQcdf1oF5eA5zvBNeJw/3HkYLNhg4dHdZ16MNPnhNDY7OKZ/c7M7zGX4OIQ6GEueKliWd8qDoTl03fVy3G9ChaqyLOlqss6y1KpV0x/Dsl6CGmDukYtWwuiMbAqJikt/u5d2EeElNQbzYTaW1ZnOkMd+UwIDAQAB';

/** What browsers do: the first 16 bytes of the key's SHA-256, written with a–p instead of 0–f. */
export const extensionId = (key: string): string =>
  createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/./g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));

export const EXTENSION_ID = extensionId(EXTENSION_KEY);

export const NATIVE_HOST = 'dev.tabctl.program';
