$store = 'SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\location'
function Keys {
  foreach ($root in 'HKLM:', 'HKCU:') { Get-ChildItem -Recurse "$root\$store" -ErrorAction SilentlyContinue | ForEach-Object { $k = $_; "KEY $root $($k.Name.Substring($k.Name.IndexOf('location'))) $($k.Property | ForEach-Object { "$_=" + $k.GetValue($_) })" } }
}
$env:TABCTL_TEST_BROWSER = 'chrome'
node --test --test-force-exit --test-reporter=spec test/system/windows/yy.test.ts 2>&1 | Select-String 'SAYS|place|ocation|rror'
Keys
"APPX"; Get-AppxPackage | Where-Object { $_.Name -match 'chrome|google' } | Format-List Name, PackageFamilyName, SignatureKind | Out-String
Get-ChildItem "$env:ProgramFiles\Google\Chrome\Application" -Recurse -Depth 1 | Select-Object -ExpandProperty Name
