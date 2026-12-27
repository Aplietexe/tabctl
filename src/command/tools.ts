// Private copies of Node and of 1Password's command-line tool. Each version has its folder, and the one in use is also at
// a path that never changes, because the harnesses and the browsers were told that one.
import {
  access,
  chmod,
  constants,
  copyFile,
  link,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { NODE, OP } from './pins.ts';
import { isThere } from '../os/host-file.ts';
import { output } from '../os/run.ts';
import { inHome, privateFolder, renameOver, syncFile, syncFolder, toolFile } from '../shared/home.ts';
import { downloadPinned, fromZip, unpack } from './download.ts';

interface Tool {
  readonly name: 'node' | 'op';
  readonly version: string;
  get(file: string): Promise<void>;
}

const exe = process.platform === 'win32' ? '.exe' : '';
const versionOf = ({ name, version }: Tool): string => inHome(name, version, name + exe);

function pinned<K extends string>(hashes: Readonly<Record<K, string>>, wanted: string): string {
  const found = Object.entries<string>(hashes).find(([system]) => system === wanted);
  if (!found) throw new Error(`tabctl does not work on ${process.platform} with ${process.arch}`);
  return found[1];
}

const node: Tool = {
  name: 'node',
  version: NODE.version,
  async get(file) {
    const system = process.platform === 'win32' ? 'win' : process.platform;
    const kind = system === 'win' ? 'zip' : 'tar.xz';
    const name = `node-v${NODE.version}-${system}-${process.arch}`;
    const hash = pinned(NODE.sha256, `${system}-${process.arch}.${kind}`);
    const data = await downloadPinned(`https://nodejs.org/dist/v${NODE.version}/${name}.${kind}`, hash);
    if (kind === 'zip') return writeFile(file, fromZip(data, `${name}/node.exe`));
    const folder = path.dirname(file);
    await writeFile(path.join(folder, 'archive'), data);
    await unpack(path.join(folder, 'archive'), folder, [`${name}/bin/node`]);
    await rename(path.join(folder, name, 'bin', 'node'), file);
  },
};

const op: Tool = {
  name: 'op',
  version: OP.version,
  async get(file) {
    const system = process.platform === 'win32' ? 'windows' : process.platform;
    // There is none for Windows on ARM, which runs the other one.
    const cpu = process.arch === 'arm64' && system !== 'windows' ? 'arm64' : 'amd64';
    const hash = pinned(OP.sha256, `${system}_${cpu}`);
    const url = `https://cache.agilebits.com/dist/1P/op2/pkg/v${OP.version}/op_${system}_${cpu}_v${OP.version}.zip`;
    await writeFile(file, fromZip(await downloadPinned(url, hash), `op${exe}`));
  },
};

/** What nobody may run is repaired. Node is tried: without it nothing starts. The other one says itself when it cannot. */
async function isWhole(tool: Tool): Promise<boolean> {
  const file = versionOf(tool);
  if (!(await isThere(file))) return false;
  await access(file, constants.X_OK).catch(() => chmod(file, 0o755));
  return tool.name === 'op' || /^v\d/.test((await output(file, ['--version'])) ?? '');
}

export async function prepareTools(): Promise<void> {
  await Promise.all(
    [node, op].map(async (tool) => {
      if (await isWhole(tool)) return;
      await privateFolder(inHome(tool.name));
      const folder = await mkdtemp(inHome(tool.name, 'new-'));
      try {
        const file = path.join(folder, tool.name + exe);
        await tool.get(file);
        await chmod(file, 0o755);
        // Once it has its name, nobody looks again whether it is whole.
        await syncFile(file);
        await mkdir(path.dirname(versionOf(tool)), { recursive: true });
        await renameOver(file, versionOf(tool));
        await syncFolder(path.dirname(versionOf(tool)));
        await syncFolder(inHome(tool.name));
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    }),
  );
}

export async function placeTools(): Promise<void> {
  await Promise.all([node, op].map((tool) => place(versionOf(tool), toolFile(tool.name))));
}

async function place(from: string, to: string): Promise<void> {
  // Windows numbers files beyond what a plain number holds, and two could look the same.
  const [now, next] = await Promise.all([to, from].map((file) => stat(file, { bigint: true }).catch(() => undefined)));
  if (now && now.ino === next?.ino && now.dev === next.dev) return;
  const beside = `${to}.${process.pid}.new`;
  await rm(beside, { force: true });
  // The same file under two names. A disk that cannot do that gets a copy.
  await link(from, beside).catch(async () => {
    await copyFile(from, beside);
    await syncFile(beside);
  });
  // Windows does not replace a program that runs, but lets it be moved away.
  if (now && process.platform === 'win32') await rename(to, `${to}.${Date.now()}.old`);
  await renameOver(beside, to);
  await syncFolder(path.dirname(to));
}

/** What no version uses any more. What still runs on Windows cannot go yet, and goes the next time. */
export async function forgetTools(): Promise<void> {
  await Promise.all(
    [node, op].map(async ({ name, version }) => {
      const keep = [version, name + exe];
      const others = (await readdir(inHome(name)).catch(() => [])).filter((one) => !keep.includes(one));
      await Promise.all(others.map((one) => rm(inHome(name, one), { recursive: true, force: true }).catch(() => {})));
    }),
  );
}
