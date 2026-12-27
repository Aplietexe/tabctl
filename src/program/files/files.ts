import type { Download as Held } from 'playwright-core';
import { readdir, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { inHome, privateFolder } from '../../shared/home.ts';
import type { Around, Files, Script } from '../seams.ts';
import { copyWhole, whyNot } from './copy.ts';
import { type Download, Downloads, type Own } from './downloads.ts';
import { PATIENCE } from './item.ts';
import { place } from './names.ts';

const A_DAY = 24 * 3600_000;
const AN_HOUR = 3600_000;

/**
 * Copies of what pages download, one folder for all programs. For `openBrowser`: Playwright looks for them there. What a
 * script gets of its own through `give` is in `files/<job>`.
 */
export const comingFolder = (): string => inHome('coming');

export function makeFiles(around: Around, patience = PATIENCE): Files {
  const { browser } = around;
  const downloads = new Downloads(around, patience);
  void forgetOld(browser.downloads);
  setInterval(() => void forgetOld(browser.downloads), AN_HOUR).unref();

  const folder = async (script: Script): Promise<string> => {
    const to = inHome('files', script.job);
    await privateFolder(to);
    return to;
  };

  const ending = (script: Script, own: Own): AbortSignal => AbortSignal.any([script.stopped, own.over.signal]);

  const giveDownload = async (script: Script, own: Own, download: Download): Promise<string> => {
    const fate = await unless(script.stopped, download.fate);
    if (fate.is !== 'complete') throw Error(`${quoted(download.name)} did not arrive whole.`);
    try {
      return await place(fate.path, await folder(script), download.name || path.basename(fate.saved), own.over.signal);
    } catch (error) {
      throw notGiven(download.name, error);
    }
  };

  /** The browser puts an empty file where the whole one will be, so an unfinished one looks like any other. */
  const finished = async (file: string, signal: AbortSignal): Promise<void> => {
    for (;;) {
      const item = await unless(signal, downloads.at(file));
      if (!item || item.state === 'complete') return;
      if (item.state === 'interrupted') throw Error(`${quoted(file)} did not arrive whole: ${item.error}`);
      await sleep(500, undefined, { signal });
    }
  };

  const givePath = async (script: Script, own: Own, file: string): Promise<string> => {
    const to = await folder(script);
    if (path.dirname(file) === to) return file;
    const signal = ending(script, own);
    await finished(file, signal);
    const part = path.join(browser.downloads, `${randomUUID()}.part`);
    try {
      if ((await stat(file)).isDirectory()) throw Error('it is a folder, and give() takes one file');
      await privateFolder(browser.downloads);
      await copyWhole(file, part, signal);
      return await place(part, to, path.basename(file), signal);
    } catch (error) {
      throw notGiven(file, error);
    } finally {
      await rm(part, { force: true });
    }
  };

  return {
    give(script, file) {
      const own = downloads.of(script);
      if (!own) return Promise.reject(Error('The script is over.'));
      if (typeof file === 'string' && file !== '') {
        const whole = path.resolve(file);
        const ours = path.dirname(whole) === browser.downloads && own.downloads.get(path.basename(whole));
        return ours ? give(script, own, ours) : downloads.during(own, givePath(script, own, whole));
      }
      const download = own.downloads.get(browser.guidOf(file as Held) ?? '');
      if (!download) return Promise.reject(Error('give() takes a download of this script, or the path of a file.'));
      return give(script, own, download);
    },
    saved: (tab, file, write) => downloads.saved(tab, file, write),
    over: (script) => downloads.over(script),
  };

  function give(script: Script, own: Own, download: Download): Promise<string> {
    return (download.given ??= downloads.during(own, giveDownload(script, own, download)));
  }
}

const quoted = (name: string): string => JSON.stringify(name);
const notGiven = (name: string, error: unknown): Error =>
  Error(`${quoted(name)} could not be given to you: ${whyNot(error)}.`);

function unless<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((done, fail) => {
    const stop = (): void => fail(signal.reason as Error);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    void work.then(done, fail).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Copies for scripts that are over, and halves of a program that was killed. An answer may still name one for a day. */
async function forgetOld(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    const file = path.join(folder, name);
    const old = await stat(file).then(
      ({ mtimeMs }) => Date.now() - mtimeMs > A_DAY,
      () => false,
    );
    if (old) await rm(file, { force: true }).catch(() => {});
  }
}
