# Used by tabctl.cmd: puts the Node that tabctl needs where that looks for it.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$pins = Get-Content -Raw (Join-Path $PSScriptRoot 'src\command\pins.ts')
$arch = if ($env:PROCESSOR_ARCHITEW6432, $env:PROCESSOR_ARCHITECTURE -contains 'ARM64') { 'arm64' } else { 'x64' }
# The first version in the file is that of Node.
$version = [regex]::Match($pins, "version: '([0-9.]+)'").Groups[1].Value
$wanted = [regex]::Match($pins, "'win-$arch\.zip': '([0-9a-f]+)'").Groups[1].Value
$name = "node-v$version-win-$arch"
$url = "https://nodejs.org/dist/v$version/$name.zip"
$new = Join-Path $env:TABCTL_HOME "node\new-$PID"
New-Item -ItemType Directory -Force $new | Out-Null
try {
  [Net.ServicePointManager]::SecurityProtocol = 'Tls12'
  Invoke-WebRequest -UseBasicParsing $url -OutFile "$new\archive.zip"
  if ((Get-FileHash "$new\archive.zip" -Algorithm SHA256).Hash -ne $wanted) { throw "$url is not the file it should be" }
  # From inside: tar takes no path with letters that the language of this Windows does not have.
  Push-Location $new
  try { & "$env:SystemRoot\System32\tar.exe" -xf archive.zip "$name/node.exe" } finally { Pop-Location }
  $folder = New-Item -ItemType Directory -Force (Join-Path $env:TABCTL_HOME "node\$version")
  # Otherwise a power cut can leave an empty file under this name, and it would be taken for Node.
  $file = [IO.File]::Open("$new\$name\node.exe", 'Open', 'ReadWrite')
  try { $file.Flush($true) } finally { $file.Close() }
  Move-Item -Force "$new\$name\node.exe" (Join-Path $folder 'node.exe')
} finally { Remove-Item -Recurse -Force $new }
