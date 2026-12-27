# Installs the current Chrome, also over an older one.
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$file = Join-Path ([IO.Path]::GetTempPath()) 'chrome.msi'
curl.exe -fsSL -o $file https://dl.google.com/chrome/install/googlechromestandaloneenterprise64.msi
Start-Process msiexec "/i `"$file`" /qn /norestart" -Wait
(Get-Item "$env:ProgramFiles\Google\Chrome\Application\chrome.exe").VersionInfo.ProductVersion
