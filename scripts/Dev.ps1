[CmdletBinding()]
param(
    [string]$BrowserPath = $env:CLOUD115_BROWSER,
    [ValidateRange(1024, 65535)][int]$Port = 9335
)

. (Join-Path $PSScriptRoot 'windows.ps1')
. (Join-Path $PSScriptRoot 'Setup.ps1') -SkipInstall
$env:CLOUD115_BROWSER = Find-Cloud115Browser $BrowserPath
$env:CLOUD115_DEV_PROFILE = Join-Path (Get-Cloud115Data) 'Profiles\Development'
$env:CLOUD115_CDP_PORT = "$Port"
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    & $pnpm dev
    if ($LASTEXITCODE -ne 0) { throw 'WXT dev stopped with an error.' }
} finally { Pop-Location }
