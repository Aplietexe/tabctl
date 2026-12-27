# Installs the programs that say what is in a PDF: pdftotext and pdfimages, https://github.com/oschwartz10612/poppler-windows
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
if (Test-Path C:\poppler\bin\pdftotext.exe) { exit }
$version = '26.09.0'
$file = Join-Path ([IO.Path]::GetTempPath()) 'poppler.zip'
curl.exe -fsSL -o $file "https://github.com/oschwartz10612/poppler-windows/releases/download/v$version-0/Release-$version-0.zip"
if ((Get-FileHash $file).Hash -ne '7a6f256a0ddf7536182246a5733331bf4677cbcc34f4663774947ad34556c8d0') { throw 'It is another poppler' }
$to = New-Item -ItemType Directory -Force "$file.d"
tar.exe -xf $file -C $to
New-Item -ItemType Directory -Force C:\poppler | Out-Null
Move-Item "$to\poppler-$version\Library\*" C:\poppler
# for the steps that follow on GitHub
if ($env:GITHUB_PATH) { Add-Content $env:GITHUB_PATH C:\poppler\bin }
