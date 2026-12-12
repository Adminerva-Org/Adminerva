param(
    [string]$Origin,
    [switch]$Uninstall,
    [switch]$Windowed,
    [switch]$NoStartup
)
$ErrorActionPreference = 'Stop'
$startup = [Environment]::GetFolderPath('Startup')
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$startupLink = Join-Path $startup 'Adminerva TV.lnk'
$desktopLink = Join-Path $desktop 'Adminerva TV.lnk'
$profile = Join-Path $env:LOCALAPPDATA 'AdminervaTV\DisplayProfile'
if ($Uninstall) {
    foreach ($link in @($startupLink, $desktopLink)) {
        if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link -Force }
    }
    Write-Host 'Adminerva TV shortcuts removed. Disconnect or ask the adviser to revoke the device.'
    Write-Host "The dedicated display profile is retained at $profile."
    return
}
Write-Host 'Adminerva TV - classroom startup setup'
Write-Host 'Use only the dedicated HTTPS origin supplied by the school operator.'
if (-not $Origin) { $Origin = Read-Host 'Enter the approved HTTPS TV origin' }
$uri = $null
if (-not [Uri]::TryCreate($Origin.Trim(), [UriKind]::Absolute, [ref]$uri) -or
    $uri.Scheme -ne 'https' -or $uri.HostNameType -ne [UriHostNameType]::Dns -or
    $uri.IsLoopback -or $uri.AbsolutePath -ne '/' -or $uri.Query -or $uri.Fragment -or $uri.UserInfo) {
    throw 'Enter a dedicated HTTPS origin only (no account, path, query or fragment).'
}
$origin = $uri.GetLeftPart([UriPartial]::Authority)
$response = Invoke-WebRequest -Uri ($origin + '/') -Method Head -MaximumRedirection 0 -TimeoutSec 15 -UseBasicParsing
if ($response.StatusCode -ne 200 -or [string]$response.Headers['X-Adminerva-TV-Origin'] -cne $origin -or
    [string]$response.Headers['X-Adminerva-TV-Release'] -cnotmatch '^[a-f0-9]{64}$') {
    throw 'The address is not a verified versioned TV gateway. No shortcuts were created.'
}
$roots = @([Environment]::GetFolderPath('ProgramFilesX86'), [Environment]::GetFolderPath('ProgramFiles'), $env:LOCALAPPDATA)
$edge = $roots | Where-Object { $_ } | ForEach-Object {
    Join-Path $_ 'Microsoft\Edge\Application\msedge.exe'
} | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (-not $edge) { throw 'Microsoft Edge not found. Contact school IT.' }
Write-Host "Verified TV origin: $origin"
Write-Host 'This adds a desktop shortcut.'
if (-not $NoStartup) { Write-Host 'TV will also open automatically at Windows sign-in.' }
if (-not $Windowed) { Write-Host 'Fullscreen startup will be requested; use F11 or the TV Full screen button if needed.' }
if ((Read-Host 'Type YES to apply these installation preferences') -cne 'YES') { return }
New-Item -ItemType Directory -Path $profile -Force | Out-Null
$shell = New-Object -ComObject WScript.Shell
  $links = @($desktopLink)
if (-not $NoStartup) { $links += $startupLink }
elseif (Test-Path -LiteralPath $startupLink) { Remove-Item -LiteralPath $startupLink -Force }
foreach ($link in $links) {
    $shortcut = $shell.CreateShortcut($link)
    $shortcut.TargetPath = $edge
    $shortcut.Arguments = '--user-data-dir="' + $profile + '" --app="' + $origin + '/" --start-maximized --no-first-run'
    # Keep a persistent profile; Edge kiosk/InPrivate would discard pairing.
    if (-not $Windowed) { $shortcut.Arguments += ' --start-fullscreen' }
    $shortcut.WorkingDirectory = Split-Path -Parent $edge
    $shortcut.Description = 'Adminerva TV - dedicated classroom display'
    $shortcut.Save()
}
Write-Host 'Installed. Desktop shortcut is ready.'
if (-not $NoStartup) { Write-Host 'TV opens at sign-in to this Windows account.' }
Write-Host 'Pair using the current adviser-provided locator and PIN.'
Start-Process -FilePath $desktopLink
