# A Windows Server lets no program ask where it is.
$store = 'SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\location'
foreach ($key in "HKLM:\$store", "HKCU:\$store", "HKCU:\$store\NonPackaged") {
  New-Item -Force $key | Out-Null
  Set-ItemProperty $key Value Allow
}
Set-Service lfsvc -StartupType Manual
Restart-Service lfsvc -Force
