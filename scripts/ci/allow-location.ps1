# A Windows Server lets no program ask where it is.
$store = 'SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\location'
foreach ($key in "HKLM:\$store", "HKCU:\$store", "HKCU:\$store\NonPackaged") {
  New-Item -Force $key | Out-Null
  Set-ItemProperty $key Value Allow
}
# Nobody is there to answer when Windows asks for each program.
Set-ItemProperty "HKCU:\$store" ShowGlobalPrompts 0 -Type DWord
foreach ($program in "$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Vivaldi\Application\vivaldi.exe") {
  $key = "HKCU:\$store\NonPackaged\$($program.Replace('\', '#'))"
  New-Item -Force $key | Out-Null
  Set-ItemProperty $key Value Allow
}
Set-Service lfsvc -StartupType Manual
Restart-Service lfsvc -Force
