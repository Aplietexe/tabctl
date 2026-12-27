param([string]$To)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [Windows.Forms.SystemInformation]::VirtualScreen
$p = New-Object Drawing.Bitmap $b.Width, $b.Height
[Drawing.Graphics]::FromImage($p).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size)
$p.Save($To, [Drawing.Imaging.ImageFormat]::Jpeg)
