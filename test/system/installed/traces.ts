// What the person had before tabctl came, and what of tabctl is on their computer now, outside of its own folder.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { NATIVE_HOST } from '../../../src/shared/extension-id.ts';
import { run } from '../person.ts';

const isWindows = process.platform === 'win32';
/** Notepad ends lines like this, and Windows PowerShell puts this mark in front. */
const byHand = (text: string): string => (isWindows ? `\uFEFF${text.replaceAll('\n', '\r\n')}` : text);

/** What each harness has before, in the way each writes it or the person changed it. */
const FILES: Readonly<Record<string, string>> = {
  '.claude.json': '{\n  "numStartups": 12,\n  "hasCompletedOnboarding": true,\n  "projects": {}\n}',
  '.claude/settings.json': byHand('{\n  "permissions": {\n    "allow": ["Bash(ls:*)"]\n  },\n  "note": "é 漢"\n}\n'),
  '.codex/config.toml': byHand('# mine, é\nmodel = "gpt"\n\n[mcp_servers.mine]\ncommand = "none"\nenabled = false\n'),
  '.gemini/antigravity-cli/settings.json': '{"theme":"dark"}',
};
const FOLDERS = ['.claude', '.codex', '.gemini'];

export function writeHarnessFiles(): void {
  for (const folder of [...FOLDERS, '.claude.json'])
    rmSync(path.join(homedir(), folder), { recursive: true, force: true });
  for (const [file, text] of Object.entries(FILES)) {
    const place = path.join(homedir(), file);
    mkdirSync(path.dirname(place), { recursive: true });
    writeFileSync(place, text);
  }
}

/** Every file of the harnesses with what is in it. */
export function harnessFiles(): Readonly<Record<string, string>> {
  const inFolders = FOLDERS.flatMap((folder) => {
    const at = path.join(homedir(), folder);
    if (!existsSync(at)) return [];
    return readdirSync(at, { recursive: true, encoding: 'utf8' }).map((file) => path.join(folder, file));
  });
  const files = ['.claude.json', ...inFolders].filter((file) => statSync(path.join(homedir(), file)).isFile());
  return Object.fromEntries(files.toSorted().map((file) => [file, readFileSync(path.join(homedir(), file), 'utf8')]));
}

/** As they were, after a harness has written into them. */
export function putBack(files: Readonly<Record<string, string>>): void {
  for (const file of Object.keys(harnessFiles())) if (!(file in files)) rmSync(path.join(homedir(), file));
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(homedir(), file), text);
}

/** The keys in which Windows keeps who may be started by which browser. Elsewhere it is a file in the browser's folder. */
const KEYS = ['Google\\Chrome', 'Vivaldi'].map((name) => `HKCU\\Software\\${name}\\NativeMessagingHosts`);

/** What a check that was stopped has left. */
export async function clean(): Promise<void> {
  rmSync(path.join(homedir(), '.tabctl'), { recursive: true, force: true, maxRetries: 10 });
  if (!isWindows) return;
  for (const key of KEYS) {
    await run('reg.exe', ['delete', `${key}\\${NATIVE_HOST}`, '/f']);
    if ((await run('reg.exe', ['query', key, '/s'])).text.trim() === '') await run('reg.exe', ['delete', key, '/f']);
  }
}

export async function registered(): Promise<string> {
  if (!isWindows) return '';
  const all = await Promise.all(KEYS.map((key) => run('reg.exe', ['query', key, '/s'])));
  return all.map(({ text, code }) => (code ? 'no such key' : text.trim())).join('\n');
}

export interface Process {
  readonly pid: number;
  readonly text: string;
}
export async function processes(): Promise<readonly Process[]> {
  const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
    Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`;
  const { text } = isWindows
    ? await run('powershell.exe', ['-NoProfile', '-Command', script])
    : await run('ps', ['-axww', '-o', 'pid=,args=']);
  return text.split(/\r?\n/).flatMap((line) => {
    const found = /^\s*(\d+) (.*)$/.exec(line);
    return found ? [{ pid: Number(found[1]), text: found[2] ?? '' }] : [];
  });
}

/** Of tabctl, whatever it is: a process, a task, a file in the folder for passing things. Empty when nothing is. */
export async function traces(): Promise<readonly string[]> {
  const ours = path.join(homedir(), '.tabctl');
  const all = await processes();
  const tasks = isWindows ? (await run('schtasks.exe', ['/query', '/fo', 'csv', '/nh'])).text.split(/\r?\n/) : [];
  return [
    ...all
      .filter(({ text }) => /[\\/]\.tabctl[\\/]|tabctl-removed/.test(text))
      .map(({ pid, text }) => `process ${pid}: ${text}`),
    ...tasks.filter((line) => line.includes('tabctl')).map((line) => `task ${line}`),
    // What scripts downloaded stays: it is the person's.
    ...(existsSync(ours) ? readdirSync(ours).filter((name) => name !== 'files') : []),
  ];
}
