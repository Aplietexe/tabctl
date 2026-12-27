import { execFile, spawnSync } from 'node:child_process';
import path from 'node:path';
import { powershell, windows } from '../../src/os/windows.ts';
const at = path.join(process.env['SystemRoot'] ?? '', 'System32', 'WindowsPowerShell', 'v1.0');
const ask = (name: string, script: string) => {
  const start = Date.now();
  return new Promise<void>((done) => {
    const words = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(`$ProgressPreference = 'SilentlyContinue'; ${script}`, 'utf16le').toString('base64')];
    execFile(path.join(at, 'powershell.exe'), words, { timeout: 90_000, windowsHide: true, env: { ...process.env, PSModulePath: undefined } }, (error, out, err) => {
      console.log(name, Date.now() - start, 'ms', error ? `ERROR ${error.message.slice(0, 80)} ${err.slice(0, 900)}` : '', `\n${out.trim()}`);
      done();
    });
  });
};
const program = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const task = (file: string) => `
    $watch = [Diagnostics.Stopwatch]::StartNew(); function say($what) { "$($watch.ElapsedMilliseconds) $what" }
    $ErrorActionPreference = 'Stop'
    $service = New-Object -ComObject Schedule.Service
    $service.Connect(); say 'connected'
    $task = $service.NewTask(0)
    $task.Settings.DisallowStartIfOnBatteries = $false
    $task.Settings.StopIfGoingOnBatteries = $false
    $task.Settings.ExecutionTimeLimit = 'PT0S'
    $task.Settings.Priority = 4
    $action = $task.Actions.Create(0)
    $action.Path = '${file}'
    $action.Arguments = ''
    $task.Principal.UserId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $task.Principal.LogonType = 3
    $folder = $service.GetFolder('\\'); say 'folder'
    $made = $folder.RegisterTaskDefinition('tabctl-try', $task, 6, $null, $null, 3); say 'made'
    try {
      [void]$made.Run($null); say 'run'
      for ($i = 0; $i -lt 300 -and $made.LastTaskResult -eq 267011; $i++) { if ($i % 20 -eq 0) { say "$($made.LastTaskResult) state $($made.State)" }; Start-Sleep -Milliseconds 100 }
      say "end $($made.LastTaskResult) state $($made.State)"
    } finally { $folder.DeleteTask('tabctl-try', 0); say 'deleted' }`;
await ask('sessions', 'query user; Get-Process explorer,chrome -ErrorAction SilentlyContinue | % { "$($_.Name) $($_.SessionId)" }; Get-Service Schedule | % Status');
await ask('task notepad', task('C:\\Windows\\System32\\notepad.exe'));
await ask('task chrome', task(program));
await ask('task chrome again', task(program));
await ask('what runs', 'Get-Process notepad,chrome -ErrorAction SilentlyContinue | % { "$($_.Name) $($_.SessionId) $($_.PriorityClass)" }');
for (const n of [1, 2]) {
  const start = Date.now();
  await windows.open('chrome').then(() => console.log('open', n, Date.now() - start), (e: unknown) => console.log('open', n, Date.now() - start, String(e)));
}
console.log('began', await windows.began(process.pid), Math.round(performance.timeOrigin), await powershell('1'));
for (const n of [1, 2]) {
  const start = Date.now();
  const { stdout } = spawnSync(process.execPath, ['--test', '--test-reporter=spec', 'test/unit/machines/again.test.ts'], { encoding: 'utf8' });
  console.log('again', n, Date.now() - start, '\n', stdout.split('\n').filter((l) => /✔|✖/.test(l)).join('\n'));
}
process.exit(0);
