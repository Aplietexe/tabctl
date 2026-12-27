import { execFile } from 'node:child_process';
import path from 'node:path';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
const at = path.join(process.env['SystemRoot'] ?? '', 'System32', 'WindowsPowerShell', 'v1.0');
const script = `$w = [Diagnostics.Stopwatch]::StartNew(); $a = (Get-Process -Id ${process.pid} -ErrorAction Stop).StartTime; "$($w.ElapsedMilliseconds) process"; $s = New-Object -ComObject Schedule.Service; $s.Connect(); "$($w.ElapsedMilliseconds) com"; $env:PSModulePath`;
const words = [
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy',
  'Bypass',
  '-EncodedCommand',
  Buffer.from(script, 'utf16le').toString('base64'),
];
const ask = (name: string, env: NodeJS.ProcessEnv) => {
  const start = Date.now();
  return new Promise<number>((done) => {
    execFile(path.join(at, 'powershell.exe'), words, { timeout: 60_000, windowsHide: true, env }, (error, out, err) => {
      const took = Date.now() - start;
      console.log(
        took,
        'ms',
        name,
        error ? `ERROR ${error.message.slice(0, 60)} ${err.slice(0, 300)}` : '',
        out.trim().replaceAll('\r\n', ' | '),
      );
      done(took);
    });
  });
};
const few = getDefaultEnvironment();
console.log(Object.keys(few).join(), '\n', Object.keys(process.env).join());
await ask('all', process.env);
await ask('few', few);
await ask('few again', few);
await ask('few with own modules', { ...few, PSModulePath: path.join(at, 'Modules') });
for (const key of Object.keys(process.env).filter(
  (k) =>
    !(k in few) &&
    /^(ALL|Common|ComSpec|DriverData|OS$|PATHEXT|Program|PUBLIC|windir|TMP|USERDOMAIN|NUMBER|PSMod|LOGON|COMPUTERNAME|PROCESSOR)/i.test(
      k,
    ),
))
  await ask(`few and ${key}`, { ...few, [key]: process.env[key] });
process.exit(0);
