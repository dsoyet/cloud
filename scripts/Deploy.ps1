[CmdletBinding()]
param(
    [ValidateSet('Install', 'Update', 'Uninstall')][string]$Action = 'Install',
    [string]$BrowserPath = $env:CLOUD115_BROWSER,
    [switch]$DefaultProfile,
    [string]$ShortcutDirectory = [Environment]::GetFolderPath('Programs'),
    [switch]$NoLaunch
)

. (Join-Path $PSScriptRoot 'windows.ps1')
$root = Split-Path -Parent $PSScriptRoot
$build = Join-Path $root '.output\chrome-mv3'
$data = Get-Cloud115Data
$target = Join-Path $data 'Extension'
$profile = Join-Path $data 'Profiles\Client'
$shortcutPath = Join-Path $ShortcutDirectory 'Cloud115.lnk'
$profileArgs = if ($DefaultProfile) { @() } else { @("--user-data-dir=`"$profile`"") }

if ($Action -eq 'Uninstall') {
    if (Test-Path -LiteralPath $shortcutPath) { Remove-Item -LiteralPath $shortcutPath }
    if (Test-Path -LiteralPath $target) {
        $resolved = Get-Item -LiteralPath $target
        if ($resolved.FullName -ne [IO.Path]::GetFullPath($target) -or
            ($resolved.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'The extension directory is unexpected. Remove it manually after checking the path.'
        }
        Remove-Item -LiteralPath $resolved.FullName -Recurse -Force
    }
    Write-Host 'Remove Cloud115 in chrome://extensions/ for the profile where it was installed.'
    if (-not $NoLaunch) {
        Start-Process -FilePath (Find-Cloud115Browser $BrowserPath) -ArgumentList ($profileArgs + 'chrome://extensions/')
    }
    return
}

$browserExe = Find-Cloud115Browser $BrowserPath
$sourceManifest = Join-Path $build 'manifest.json'
if (-not (Test-Path -LiteralPath $sourceManifest -PathType Leaf)) { throw 'Run pnpm build first.' }
$manifest = Get-Content -LiteralPath $sourceManifest -Raw | ConvertFrom-Json
if ($manifest.name -ne 'Cloud115' -or $manifest.manifest_version -ne 3) { throw 'A production MV3 build is required.' }
$token = [guid]::NewGuid().ToString('N')
$stage = Join-Path $data "Extension-stage-$token"
$backup = Join-Path $data "Extension-backup-$token"
New-Item -Path $data -ItemType Directory -Force | Out-Null
try {
    Copy-Item -LiteralPath $build -Destination $stage -Recurse
    if (Test-Path -LiteralPath $target) {
        $current = Get-Item -LiteralPath $target
        if ($current.FullName -ne [IO.Path]::GetFullPath($target) -or
            ($current.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected installed extension directory.' }
        Move-Item -LiteralPath $current.FullName -Destination $backup
    }
    try { Move-Item -LiteralPath $stage -Destination $target }
    catch {
        if ((Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $target)) {
            Move-Item -LiteralPath $backup -Destination $target
        }
        throw
    }
} finally {
    foreach ($temporary in @($stage, $(if (Test-Path -LiteralPath (Join-Path $target 'manifest.json')) { $backup }))) {
        if (-not $temporary -or -not (Test-Path -LiteralPath $temporary)) { continue }
        $resolved = Get-Item -LiteralPath $temporary
        if ($resolved.FullName -eq [IO.Path]::GetFullPath($temporary) -and
            -not ($resolved.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            Remove-Item -LiteralPath $resolved.FullName -Recurse -Force
        }
    }
}

$shell = New-Object -ComObject WScript.Shell
New-Item -Path $ShortcutDirectory -ItemType Directory -Force | Out-Null
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $browserExe
$shortcut.Arguments = ($profileArgs + '--app=https://115.com/storage/allfiles') -join ' '
$shortcut.WorkingDirectory = Split-Path -Parent $browserExe
$shortcut.Description = 'Cloud115'
$shortcut.Save()

Write-Host "Version $($manifest.version) staged at $target"
Write-Host "Start menu shortcut: $shortcutPath"
if ($Action -eq 'Install') { Write-Host 'In chrome://extensions/, enable Developer mode and select Load unpacked for that directory.' }
else { Write-Host 'In chrome://extensions/, reload Cloud115, then reload the 115 storage page.' }
if (-not $NoLaunch) { Start-Process -FilePath $browserExe -ArgumentList ($profileArgs + 'chrome://extensions/') }
