# Installs the newest Vivaldi for this user, as its own page does.
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
if (Test-Path "$env:LOCALAPPDATA\Vivaldi\Application\vivaldi.exe") { exit }
$feed = [xml](curl.exe -fsSL https://update.vivaldi.com/update/1.0/public/appcast.x64.xml | Out-String)
$url = @($feed.SelectNodes('//enclosure/@url').Value -match '\.exe$')[0]
$file = Join-Path ([IO.Path]::GetTempPath()) 'vivaldi-setup.exe'
curl.exe -fsSL -o $file $url
Start-Process $file '--vivaldi-silent --do-not-launch-chrome' -Wait
if (-not (Test-Path "$env:LOCALAPPDATA\Vivaldi\Application\vivaldi.exe")) { throw 'Vivaldi was not installed' }
