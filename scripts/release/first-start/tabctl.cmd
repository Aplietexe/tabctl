@echo off
rem The first start of tabctl on Windows: gets the Node it needs, unless it is there already, and passes on what it was
rem asked: .\tabctl setup
setlocal
if not defined TABCTL_HOME set "TABCTL_HOME=%USERPROFILE%\.tabctl"
rem PowerShell 7 leaves its modules here, and Windows PowerShell, which cannot use them, then lacks commands of its own.
set "PSModulePath="
rem The first version in the file is that of Node.
set "NODE="
for /f "usebackq tokens=1,2 delims=:', " %%A in ("%~dp0src\command\pins.ts") do if "%%A"=="version" if not defined NODE set "NODE=%TABCTL_HOME%\node\%%B\node.exe"
if not exist "%NODE%" "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0get-node.ps1"
if not exist "%NODE%" exit /b 1
"%NODE%" "%~dp0src\command\main.ts" %*
