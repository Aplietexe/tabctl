import { homedir } from 'node:os';
import path from 'node:path';
import { inHome } from '../shared/home.ts';
import type { BrowserKind } from '../shared/names.ts';
import { firstOf } from './host-file.ts';
import { helper, output, profileFlags, watcher } from './run.ts';
import type { System } from './system.ts';

const variable = (name: string, otherwise: string): string => process.env[name] || otherwise;
const local = () => variable('LOCALAPPDATA', path.join(homedir(), 'AppData', 'Local'));
const system32 = (...parts: readonly string[]) =>
  path.join(variable('SystemRoot', 'C:\\Windows'), 'System32', ...parts);

const POWERSHELL = () => system32('WindowsPowerShell', 'v1.0', 'powershell.exe');
const REG = () => system32('reg.exe');
const HOSTS: Readonly<Record<BrowserKind, string>> = {
  chrome: 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts',
  vivaldi: 'HKCU\\Software\\Vivaldi\\NativeMessagingHosts',
};
const PROGRAMS: Readonly<Record<BrowserKind, string>> = {
  chrome: 'Google\\Chrome\\Application\\chrome.exe',
  vivaldi: 'Vivaldi\\Application\\vivaldi.exe',
};

/**
 * PowerShell looks through all modules there are for the one that has a command. With many of them that takes 15 seconds,
 * each time, unless the environment says where its list of them is, and harnesses do not pass that on.
 */
const load = (...modules: readonly string[]): string =>
  `Import-Module ${modules.map((name) => `"$PSHOME\\Modules\\${name}"`).join()}`;
const USUAL = load('Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility');

/**
 * Encoded, because three programs in between would each take quotes in their own way. What it prints is UTF-8: by itself it
 * uses the letters of the console, and has none for many names.
 */
export const powershell = (script: string): Promise<string | undefined> =>
  output(
    POWERSHELL(),
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      Buffer.from(
        `$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ${USUAL}; ${script}`,
        'utf16le',
      ).toString('base64'),
    ],
    // PowerShell 7 leaves its own modules in there, and this older one cannot use them.
    { PSModulePath: undefined },
  );

const inQuotes = (text: string): string => `'${text.replaceAll("'", "''")}'`;

async function find(browser: BrowserKind): Promise<string | undefined> {
  const folders = [
    local(),
    variable('ProgramFiles', 'C:\\Program Files'),
    variable('ProgramFiles(x86)', 'C:\\Program Files (x86)'),
  ];
  return firstOf(folders.map((folder) => path.join(folder, PROGRAMS[browser])));
}

/** The task has not run yet: nobody is signed in where it could. */
const NOT_YET = 267011;

/**
 * A task that runs once starts the browser on the person's desktop, with the rights and the speed of what they start
 * themselves. What we start would have ours: over SSH that is no desktop and an administrator's rights, and some harnesses
 * and SSH end all that was started under them when they end.
 */
const openByTask = (program: string, flags: string) => {
  const name = inQuotes(`tabctl-open-${process.pid}`);
  return powershell(`
    $ErrorActionPreference = 'Stop'
    trap { $_.Exception.Message; exit }
    $service = New-Object -ComObject Schedule.Service
    $service.Connect()
    $task = $service.NewTask(0)
    # Without these, nothing starts on battery, the browser is ended after three days, and it is slower than other programs.
    $task.Settings.DisallowStartIfOnBatteries = $false
    $task.Settings.StopIfGoingOnBatteries = $false
    $task.Settings.ExecutionTimeLimit = 'PT0S'
    $task.Settings.Priority = 4
    $action = $task.Actions.Create(0)
    $action.Path = ${inQuotes(program)}
    $action.Arguments = ${inQuotes(flags)}
    $task.Principal.UserId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $task.Principal.LogonType = 3
    $folder = $service.GetFolder('\\')
    $made = $folder.RegisterTaskDefinition(${name}, $task, 6, $null, $null, 3)
    try {
      [void]$made.Run($null)
      for ($i = 0; $i -lt 50 -and $made.LastTaskResult -eq ${NOT_YET}; $i++) { Start-Sleep -Milliseconds 100 }
      if ($made.LastTaskResult -eq ${NOT_YET}) { 'nobody' } else { 'opened' }
    } finally { $folder.DeleteTask(${name}, 0) }`);
};

/**
 * While a program is away, every script that waits for it asks for the same browser. With forty of them, each with a
 * PowerShell of its own, Windows took 50 seconds to start the next program.
 */
const justAsked = new Map<number, Promise<number | undefined>>();
const HOLDS_MS = 5_000;

async function askBegan(pid: number): Promise<number | undefined> {
  const time = await powershell(
    `[DateTimeOffset]::new((Get-Process -Id ${pid} -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds()`,
  );
  return time && /^\d+$/.test(time) ? Number(time) : undefined;
}

export const windows: System = {
  kind: 'windows',
  dataFolder: (browser) => path.join(local(), { chrome: 'Google\\Chrome', vivaldi: 'Vivaldi' }[browser], 'User Data'),
  find,
  hostFile: (_, name) => inHome('bin', `${name}.json`),
  registry: {
    async add(browser, name) {
      const file = windows.hostFile(browser, name);
      const key = `${HOSTS[browser]}\\${name}`;
      const done = await output(REG(), ['add', key, '/ve', '/t', 'REG_SZ', '/d', file, '/f']);
      if (done === undefined) throw new Error(`Windows did not register the program for ${browser}`);
    },
    async remove(browser, name) {
      await output(REG(), ['delete', `${HOSTS[browser]}\\${name}`, '/f']);
      // The key above it can be ours too. It is deleted with all that is in it, so only when that is nothing.
      if ((await output(REG(), ['query', HOSTS[browser], '/s'])) === '')
        await output(REG(), ['delete', HOSTS[browser], '/f']);
    },
  },
  async defaultBrowser() {
    const choices = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https';
    // The first is where newer versions of Windows 11 keep it.
    for (const key of ['UserChoiceLatest\\ProgId', 'UserChoice']) {
      const found = await output(REG(), ['query', `${choices}\\${key}`, '/v', 'ProgId']);
      if (/chrome/i.test(found ?? '')) return 'chrome';
      if (/vivaldi/i.test(found ?? '')) return 'vivaldi';
      if (found !== undefined) return undefined;
    }
    return undefined;
  },
  async open(browser, at) {
    const program = await find(browser);
    if (!program) throw new Error(`${browser} is not installed`);
    const usual = at?.data?.toLowerCase() === windows.dataFolder(browser).toLowerCase();
    const flags = profileFlags(usual ? { ...(at?.folder && { folder: at.folder }) } : at);
    const line = flags.map((flag) => flag.replace(/=(.*)$/s, '="$1"')).join(' ');
    const done = await openByTask(program, line);
    if (done === 'nobody') throw new Error('nobody is signed in at the desktop of this Windows');
    if (done !== 'opened') throw new Error(`Windows did not open ${browser}: ${done || 'it did not answer'}`);
  },
  began(pid) {
    const before = justAsked.get(pid);
    if (before) return before;
    const asked = askBegan(pid);
    justAsked.set(pid, asked);
    void asked.then(() => setTimeout(() => justAsked.delete(pid), HOLDS_MS).unref());
    return asked;
  },
  async lineage(first) {
    const text = await powershell(`
      ${load('CimCmdlets')}
      for ($i = ${first}; $i -and $n -lt 3; $n++) {
        $p = Get-CimInstance Win32_Process -Filter "ProcessId=$i"
        if (-not $p) { break }
        "$i $([DateTimeOffset]::new($p.CreationDate).ToUnixTimeMilliseconds()) $($p.CommandLine)"
        $i = $p.ParentProcessId
      }`);
    return (text ?? '').split('\r\n').flatMap((line) => {
      const [, pid, began, words = ''] = /^(\d+) (\d+) (.*)$/.exec(line) ?? [];
      return pid ? [{ pid: Number(pid), began: Number(began), text: words }] : [];
    });
  },
  watchFront: (browser) =>
    watcher(POWERSHELL(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper('front.windows.ps1'), browser]),
};
