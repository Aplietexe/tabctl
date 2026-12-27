// Names for files. A server or a page chose them, so they can be anything, also a path out of the folder.
import { link } from 'node:fs/promises';
import path from 'node:path';
import { codeOf } from '../../shared/home.ts';
import { copyWhole } from './copy.ts';

/** Names of Windows for its devices, also with an ending. The file may go on to a computer that has them. */
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³])(\.|$)/i;
/** Bytes. Systems allow 255, Windows 260 for the whole path, and a number and an ending may still come after it. */
const LONGEST = 150;
const LONGEST_ENDING = 20;

/** A name that every system takes, and that leads nowhere else. */
export function safeName(name: string): string {
  const plain = (name.toWellFormed().split(/[\\/]/).at(-1) ?? '')
    // the second kind turns the letters after it around, so that "gpj.exe" reads "exe.jpg"
    .replace(/[<>:"|?*\p{Cc}\p{Zl}\p{Zp}]/gu, '_')
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[. ]+$/, '')
    .trimStart();
  const named = plain === '' ? 'file' : DEVICE.test(plain) ? `_${plain}` : plain;
  const { name: stem, ext } = path.parse(named);
  const ending = Buffer.byteLength(ext) > LONGEST_ENDING ? '' : ext;
  return cut(ending ? stem : named, LONGEST - Buffer.byteLength(ending)) + ending;
}

function cut(text: string, bytes: number): string {
  if (Buffer.byteLength(text) <= bytes) return text;
  let short = '';
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (Buffer.byteLength(short + segment) > bytes) break;
    short += segment;
  }
  return short.trimEnd() || 'file';
}

/**
 * Puts a finished file into a folder under a free name. It is there whole from the first moment, and two that come
 * together never get the same name.
 */
export async function place(from: string, folder: string, name: string, signal: AbortSignal): Promise<string> {
  const safe = safeName(name);
  const { name: stem, ext } = path.parse(safe);
  for (let i = 1; ; i += 1) {
    const to = path.join(folder, i === 1 ? safe : `${stem} (${i})${ext}`);
    try {
      await link(from, to);
      return to;
    } catch (error) {
      // Some disks know only one name for each file. If it is something else, the copy fails too and says so.
      if (codeOf(error) === 'EEXIST') continue;
    }
    try {
      await copyWhole(from, to, signal);
      return to;
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error;
    }
  }
}
