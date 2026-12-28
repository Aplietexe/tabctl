// The connector as a harness has it: installed in a folder of its own, spoken to with the official client.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export const repository = path.resolve(import.meta.dirname, '../../..');

const folders: string[] = [];
process.on('exit', () => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** Gone when the tests of this file are over. */
export function newFolder(name: string): string {
  // on macOS this is behind a link, and programs name it either way
  const folder = mkdtempSync(path.join(realpathSync(tmpdir()), `tabctl-${name}-`));
  folders.push(folder);
  return folder;
}

export interface Machine {
  readonly home: string;
}

/** What `tabctl setup` leaves behind, as far as the connector needs it. */
export function newMachine(name: string, machines: Record<string, readonly string[]> = {}): Machine {
  const home = newFolder(name);
  for (const folder of ['connector', 'versions', 'run', 'profiles']) mkdirSync(path.join(home, folder));
  cpSync(path.join(repository, 'src/connector/mcp.ts'), path.join(home, 'connector/mcp.ts'));
  symlinkSync(repository, path.join(home, 'versions/0.0.0'));
  writeFileSync(path.join(home, 'current'), '0.0.0\n');
  writeFileSync(path.join(home, 'config.json'), JSON.stringify({ name, machines }));
  return { home };
}

/** The way to it, in one process and the same on every system. */
export const serveCommand = (machine: Machine): readonly string[] => [
  process.execPath,
  '--import',
  `data:text/javascript,process.env.TABCTL_HOME=${encodeURIComponent(JSON.stringify(machine.home))}`,
  path.join(repository, 'src/command/main.ts'),
  'serve',
];

/** A way that leads nowhere. */
export const noWay = (words: string): readonly string[] => [
  process.execPath,
  '-e',
  `console.error(${JSON.stringify(words)}); process.exit(255)`,
];

/** Windows has nothing like it. There, a folder in the person's own one is closed to others. */
export function assertMode(file: string, mode: number): void {
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, mode, file);
}

export interface Said {
  readonly text: string;
  readonly isError: boolean;
  readonly images: number;
}

export interface Harness {
  readonly client: Client;
  call(input: Record<string, unknown>, signal?: AbortSignal): Promise<Said>;
  close(): Promise<void>;
}

/** Every answer starts with a mark. When tabctl has nothing else to say, a line of its own shows it. */
export function afterMark(text: string): string {
  assert.match(text, /^\[tabctl \w+\] /);
  return text.replace(/^\[tabctl \w+\] From your script:\n/, '');
}

export async function startHarness(machine: Machine, env: Record<string, string> = {}): Promise<Harness> {
  const client = new Client({ name: 'test', version: '1' });
  const args = [path.join(machine.home, 'connector/mcp.ts')];
  await client.connect(new StdioClientTransport({ command: process.execPath, args, env, stderr: 'inherit' }));
  return {
    client,
    async call(input, signal) {
      const result = await client.callTool({ name: 'browser', arguments: input }, undefined, {
        timeout: 70_000,
        ...(signal && { signal }),
      });
      const content = result.content as { type: string; text?: string }[];
      return {
        text: afterMark(content.map((one) => one.text ?? '').join('\n')),
        isError: result.isError === true,
        images: content.filter((one) => one.type === 'image').length,
      };
    },
    close: () => client.close(),
  };
}
