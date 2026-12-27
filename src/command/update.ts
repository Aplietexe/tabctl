import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sendAll } from '../connector/files.ts';
import { linkTo } from '../connector/link.ts';
import { farMachine } from '../connector/machines.ts';
import { write } from '../shared/answer.ts';
import { readConfig } from '../shared/config.ts';
import { sayAll } from '../shared/facts.ts';
import { readText } from '../shared/home.ts';
import { checked } from '../shared/reach.ts';
import { list, object, text } from '../shared/wire-in.ts';
import { download, sha256 } from './download.ts';
import { rollOut } from './rollout.ts';
import type { Take } from './rollout.ts';

const REPOSITORY = 'aplietexe/tabctl';
const HERE = [process.execPath, path.join(import.meta.dirname, 'main.ts'), 'serve'];
const ARCHIVE = /^tabctl-(\d+\.\d+\.\d+[\w.-]*)\.tar\.gz$/;

export async function update(from: string | undefined): Promise<{ readonly text: string; readonly ok: boolean }> {
  const folder = await mkdtemp(path.join(tmpdir(), 'tabctl-update-'));
  try {
    const archive = from === undefined ? await newest(folder) : path.resolve(from);
    const version = ARCHIVE.exec(path.basename(archive))?.[1];
    if (!version) throw new Error(`${archive} is not named like tabctl-1.2.3.tar.gz`);
    const hash = sha256(await readFile(archive));
    const promised = (await readText(`${archive}.sha256`))?.split(/\s/)[0];
    if (promised !== undefined && promised !== hash) throw new Error(`${archive} is damaged`);

    const config = await readConfig();
    // Two updates at once can send the same file to the same machine.
    const upload = `update-${randomUUID()}`;
    const take: Take = async (name, step) => {
      const far = farMachine(config, name);
      const receive = step.do === 'receive';
      // Not in this process: when an agent's harness ends it, the scripts that wait here go on at once, as on the others.
      if (!far) return linkTo(config.name, HERE).step(receive ? { ...step, path: archive } : step);
      const [there = ''] = receive ? await sendAll(far.link, [archive], upload) : [];
      return far.link().step(receive ? { ...step, path: there } : step);
    };
    const facts = await rollOut([config.name, ...Object.keys(config.machines)], { version, sha256: hash }, take);
    const said = write(sayAll(facts), (words) => words).map((part) => ('line' in part ? part.line : part.text));
    return { text: said.join('\n'), ok: facts.every((fact) => fact.is === 'updated') };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function newest(folder: string): Promise<string> {
  const about = await download(`https://api.github.com/repos/${REPOSITORY}/releases/latest`);
  const assets = object({ assets: list(object({ name: text, browser_download_url: text })) });
  const release = checked(assets, JSON.parse(about.toString()));
  const archive = release?.assets.find(({ name }) => ARCHIVE.test(name));
  if (!archive) throw new Error(`the newest release of ${REPOSITORY} has no archive`);
  const file = path.join(folder, archive.name);
  await writeFile(file, await download(archive.browser_download_url));
  return file;
}
