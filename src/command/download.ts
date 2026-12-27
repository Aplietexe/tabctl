// Files from the internet count only with the hash that was written down for them.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';

const LONGEST = 10 * 60_000;

export async function download(url: string, headers: Readonly<Record<string, string>> = {}): Promise<Buffer> {
  for (let tries = 1; ; tries += 1) {
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(LONGEST) });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (tries >= 3) throw new Error(`${url} could not be downloaded: ${reason(error)}`, { cause: error });
    }
  }
}

/** fetch() only says "fetch failed", and hides why. */
const reason = (error: unknown): string => {
  if (!(error instanceof Error)) return 'unknown';
  return error.cause instanceof Error ? error.cause.message : error.message;
};

export const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

export async function downloadPinned(url: string, hash: string): Promise<Buffer> {
  const data = await download(url);
  if (sha256(data) !== hash) throw new Error(`${url} is not the file it should be`);
  return data;
}

/** Linux has no program for zips that is always there. */
export function fromZip(zip: Buffer, name: string): Buffer {
  const missing = new Error(`there is no ${name} in the archive`);
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw missing;
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left -= 1) {
    const [names, extra, comment] = [28, 30, 32].map((offset) => zip.readUInt16LE(at + offset));
    if (zip.toString('utf8', at + 46, at + 46 + (names ?? 0)) !== name) {
      at += 46 + (names ?? 0) + (extra ?? 0) + (comment ?? 0);
      continue;
    }
    const start = zip.readUInt32LE(at + 42);
    const data = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
    const packed = zip.subarray(data, data + zip.readUInt32LE(at + 20));
    return zip.readUInt16LE(at + 10) === 0 ? packed : inflateRawSync(packed);
  }
  throw missing;
}

const TAR = path.join(process.env['SystemRoot'] || 'C:\\Windows', 'System32', 'tar.exe');

export async function unpack(archive: string, folder: string, only: readonly string[] = []): Promise<void> {
  if (process.platform !== 'win32') {
    await promisify(execFile)('tar', ['-xf', archive, '-C', folder, ...only]);
    return;
  }
  // There it understands no path with letters that the language of the system does not have. So it is given none.
  const data = await open(archive);
  try {
    const tar = spawn(TAR, ['-xf', '-', ...only], {
      cwd: folder,
      stdio: [data.fd, 'ignore', 'pipe'],
      windowsHide: true,
    });
    const [said, code] = await Promise.all([
      tar.stderr ? text(tar.stderr) : '',
      new Promise((done, failed) => void tar.once('error', failed).once('close', done)),
    ]);
    if (code !== 0) throw new Error(`${path.basename(archive)} could not be unpacked: ${said.trim()}`);
  } finally {
    await data.close();
  }
}
