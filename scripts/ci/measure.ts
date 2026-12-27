import { execFile } from 'node:child_process';
import path from 'node:path';
const at = path.join(process.env['SystemRoot'] ?? '', 'System32', 'WindowsPowerShell', 'v1.0');
const paths = { asNow: undefined, own: path.join(at, 'Modules'), kept: process.env['PSModulePath'] };
const asks = {
  nothing: '1',
  process: `(Get-Process -Id ${process.pid}).StartTime`,
  cim: `(Get-CimInstance Win32_Process -Filter "ProcessId=${process.pid}").CommandLine`,
  com: `$s = New-Object -ComObject Schedule.Service; $s.Connect(); $s.GetFolder('\\').Path; [Security.Principal.WindowsIdentity]::GetCurrent().Name; (Get-Process -Id $PID).SessionId; $env:PSModulePath`,
};
console.log(process.env['PSModulePath']);
for (const [name, PSModulePath] of Object.entries(paths))
  for (const [what, script] of Object.entries(asks)) {
    const start = Date.now();
    await new Promise<void>((done) => {
      const words = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
      execFile(path.join(at, 'powershell.exe'), words, { timeout: 90_000, windowsHide: true, env: { ...process.env, PSModulePath } }, (error, out, err) => {
        console.log(name, what, Date.now() - start, 'ms', error ? `ERROR ${error.message.slice(0, 80)} ${err.slice(0, 300)}` : JSON.stringify(out.trim()));
        done();
      });
    });
  }
