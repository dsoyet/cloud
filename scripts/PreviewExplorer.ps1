$ErrorActionPreference = 'Stop'
$browser = Join-Path $env:LOCALAPPDATA '115Chrome\Application\115Chrome.exe'
$extension = (Resolve-Path (Join-Path $PSScriptRoot '..\.output\Cloud115-Unified-preview')).Path
$profile = Join-Path $env:LOCALAPPDATA 'Cloud115\Profiles\UnifiedExplorerPreview'
if (!(Test-Path -LiteralPath (Join-Path $extension 'manifest.json'))) { throw 'Missing preview build.' }
if (!(Test-Path -LiteralPath $browser)) { throw '115Chrome not found.' }
& $browser "--user-data-dir=$profile" "--load-extension=$extension" --no-first-run --no-default-browser-check "--app=https://115.com/storage/allfiles"
