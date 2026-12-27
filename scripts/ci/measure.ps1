$store = 'SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\location'
function Access {
  [void][Windows.Security.Authorization.AppCapabilityAccess.AppCapability, Windows.Security, ContentType = WindowsRuntime]
  try { [Windows.Security.Authorization.AppCapabilityAccess.AppCapability]::Create('location').CheckAccess() } catch { "error $_" }
}
function Keys {
  foreach ($root in 'HKLM:', 'HKCU:') {
    Get-Item "$root\$store" -ErrorAction SilentlyContinue | ForEach-Object { "  $root $($_.Property | ForEach-Object { "$_=" + (Get-ItemProperty "$root\$store").$_ })" }
    Get-ChildItem -Recurse "$root\$store" -ErrorAction SilentlyContinue | ForEach-Object { $k = $_; "  $($k.Name.Substring($k.Name.IndexOf('location'))) $($k.Property | ForEach-Object { "$_=" + $k.GetValue($_) })" }
  }
}
function Try-It($name) {
  "=== $name"
  "powershell: $(powershell.exe -NoProfile -Command "[void][Windows.Security.Authorization.AppCapabilityAccess.AppCapability, Windows.Security, ContentType = WindowsRuntime]; [Windows.Security.Authorization.AppCapabilityAccess.AppCapability]::Create('location').CheckAccess()")"
  Keys
  foreach ($kind in 'chrome', 'vivaldi') {
    $env:TABCTL_TEST_BROWSER = $kind
    node --test --test-force-exit --test-reporter=spec --test-name-pattern='permission: location' test/system/windows/asks.test.ts 2>&1 | Select-String 'permission: location|Not within' | Select-Object -First 2 | ForEach-Object { "$kind $_" }
  }
  Keys
}
"service $((Get-Service lfsvc).Status) $((Get-Service lfsvc).StartType)"
Try-It 'as it comes'
foreach ($key in "HKLM:\$store", "HKCU:\$store", "HKCU:\$store\NonPackaged") { New-Item -Force $key | Out-Null; Set-ItemProperty $key Value Allow }
Set-Service lfsvc -StartupType Manual; Restart-Service lfsvc -Force
Try-It 'as on main'
Set-ItemProperty "HKCU:\$store" ShowGlobalPrompts 1 -Type DWord
Try-It 'prompts on'
Set-ItemProperty "HKCU:\$store" ShowGlobalPrompts 0 -Type DWord
Try-It 'prompts off'
Remove-ItemProperty "HKCU:\$store" ShowGlobalPrompts
foreach ($program in "$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Vivaldi\Application\vivaldi.exe") {
  $key = "HKCU:\$store\NonPackaged\$($program.Replace('\', '#'))"
  New-Item -Force $key | Out-Null; Set-ItemProperty $key Value Allow
}
Try-It 'each program'
