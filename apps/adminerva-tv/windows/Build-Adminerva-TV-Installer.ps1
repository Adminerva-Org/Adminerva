param(
    [Parameter(Mandatory=$true)][string]$Origin,
    [Parameter(Mandatory=$true)][string]$Version,
    [switch]$Fixture
)
$ErrorActionPreference = 'Stop'
if ($Origin -cnotmatch '^https://[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$' -or $Origin -like '*.run.app') {
    throw 'Supply the approved dedicated HTTPS hostname, without path, credentials or port.'
}
$uri = [Uri]$Origin
if ($uri.GetLeftPart([UriPartial]::Authority) -cne $Origin -or $uri.IsLoopback) { throw 'Invalid canonical origin.' }
if ($Version -cnotmatch '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$') { throw 'Supply a numeric three-part version.' }
if ($Fixture) {
    if ($Origin -cne 'https://display.example.invalid') { throw 'Fixture must use reserved invalid domain.' }
} else {
    if ($Origin -like '*.invalid' -or $Origin -like '*.example' -or $Origin -like '*.test') { throw 'Not a production hostname.' }
    $response = Invoke-WebRequest -Uri ($Origin + '/') -Method Head -MaximumRedirection 0 -TimeoutSec 15 -UseBasicParsing
    if ($response.StatusCode -ne 200 -or [string]$response.Headers['X-Adminerva-TV-Origin'] -cne $Origin -or
        [string]$response.Headers['X-Adminerva-TV-Release'] -cnotmatch '^[a-f0-9]{64}$' -or
        [string]$response.Headers['Cache-Control'] -notmatch 'no-store') { throw 'Live TV gateway identity check failed.' }
}
$nsis = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'NSIS\makensis.exe'
if (-not (Test-Path -LiteralPath $nsis)) { throw 'Pinned NSIS toolchain is not installed.' }
Add-Type -AssemblyName System.Drawing
$source = [System.Drawing.Image]::FromFile((Join-Path $PSScriptRoot '..\tv-icon-192.png'))
$bitmap = New-Object System.Drawing.Bitmap($source,48,48)
$handle = $bitmap.GetHicon()
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class TvIconNative { [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr h); }'
$icon = [System.Drawing.Icon]::FromHandle($handle)
$stream = [System.IO.File]::Create((Join-Path $PSScriptRoot 'tv.ico'))
try { $icon.Save($stream) } finally {
    $stream.Dispose(); $icon.Dispose(); [void][TvIconNative]::DestroyIcon($handle)
    $bitmap.Dispose(); $source.Dispose()
}
Push-Location $PSScriptRoot
try {
    & $nsis '/V3' "/DTV_ORIGIN=$Origin" "/DTV_VERSION=$Version" 'installer.nsi'
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath 'Adminerva-TV-Setup.exe')) {
        throw 'Installer compilation failed.'
    }
    Get-FileHash -Algorithm SHA256 'Adminerva-TV-Setup.exe' | Format-List
} finally { Pop-Location }
Write-Host 'Unsigned installer compiled. Do not distribute until code signing and live classroom acceptance are complete.'
