[CmdletBinding()]
param([switch]$CheckOnly, [switch]$SkipInstall)

. (Join-Path $PSScriptRoot 'windows.ps1')
$root = Split-Path -Parent $PSScriptRoot
$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$pnpmVersion = $package.packageManager -replace '^pnpm@', ''
$nodeVersion = [regex]::Match($package.engines.node, '\d+\.\d+\.\d+').Value
$minimum = [version]$nodeVersion
$tools = Join-Path (Get-Cloud115Data) 'Tools'
Set-Cloud115PnpmDirs

function Install-Cloud115Archive {
    param([string]$Url, [string]$ExpectedHash, [string]$Destination, [string]$Executable)
    $staging = Join-Path ([IO.Path]::GetTempPath()) ('Cloud115-' + [guid]::NewGuid())
    $zip = Join-Path $staging 'download.zip'
    New-Item -ItemType Directory -Path $staging -ErrorAction Stop | Out-Null
    try {
        Invoke-WebRequest -Uri $Url -OutFile $zip -UseBasicParsing
        if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $ExpectedHash) {
            throw "SHA256 verification failed for $Url"
        }
        $expanded = Join-Path $staging 'contents'
        Expand-Archive -LiteralPath $zip -DestinationPath $expanded
        $binary = Get-ChildItem -LiteralPath $expanded -Filter $Executable -File -Recurse | Select-Object -First 1
        if (-not $binary) { throw "$Executable is absent from the official archive." }
        New-Item -ItemType Directory -Force -Path $Destination | Out-Null
        Get-ChildItem -LiteralPath $binary.DirectoryName -Force | Copy-Item -Destination $Destination -Recurse -Force
    } finally {
        $resolved = (Resolve-Path -LiteralPath $staging).Path
        if ($resolved -eq [IO.Path]::GetFullPath($staging)) { Remove-Item -LiteralPath $resolved -Recurse -Force }
    }
}

$machine = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
if ($machine -notin @('x64', 'arm64')) { throw "Unsupported Windows architecture: $machine" }
$nodeDir = Join-Path $tools "node-v$nodeVersion-$machine"
$pnpmDir = Join-Path $tools "pnpm-v$pnpmVersion-$machine"
$pnpmFallback = Join-Path $pnpmDir 'pnpm.exe'
$nodeFallback = Join-Path $nodeDir 'node.exe'
$nodeCommands = @(Get-Command node.exe -CommandType Application -All -ErrorAction SilentlyContinue |
    Sort-Object { $_.Source -notmatch 'OpenAI\.Codex' } | Select-Object -ExpandProperty Source)
$node = $null
foreach ($path in (@($env:CLOUD115_NODE_EXE) + $nodeCommands + @($env:CODEX_MCP_NODE_PATH, $nodeFallback))) {
    if (-not $path -or -not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
    $reported = & $path --version
    if ($LASTEXITCODE -ne 0 -or ($reported -notmatch '^v24\.\d+\.\d+$')) { continue }
    if ([version]$reported.Substring(1) -ge $minimum) {
        $node = $path
        break
    }
}

# Prefer the bundled Node and pnpm. Standalone pnpm and portable Node are per-user fallbacks.
if (-not $node -and -not $CheckOnly) {
    $base = "https://nodejs.org/dist/v$nodeVersion"
    $file = "node-v$nodeVersion-win-$machine.zip"
    $sumFile = Invoke-WebRequest -Uri "$base/SHASUMS256.txt" -UseBasicParsing
    $sumText = if ($sumFile.Content -is [byte[]]) { [Text.Encoding]::ASCII.GetString($sumFile.Content) } else { $sumFile.Content }
    $hash = (($sumText -split "\r?\n") | Where-Object { $_ -match ('^[\da-f]{64}\s+\*?' + [regex]::Escape($file) + '$') } |
        Select-Object -First 1) -split '\s+'
    if (-not $hash[0]) { throw 'Official Node.js checksum is unavailable.' }
    Install-Cloud115Archive "$base/$file" $hash[0] $nodeDir 'node.exe'
    $node = $nodeFallback
}
if (-not $node) { throw "Node.js $($package.engines.node) is unavailable. Run Setup.ps1 to initialize it." }
$env:PATH = (Split-Path -Parent $node) + ';' + $env:PATH
& $node -e "require('node:child_process').execFileSync(process.execPath, ['--version'], {stdio:'inherit'})"
if ($LASTEXITCODE -ne 0) { throw 'Node.js cannot start a child process.' }

$pnpm = $null
$pnpmCommands = @(Get-Command pnpm -CommandType Application -All -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source)
foreach ($path in ($pnpmCommands + @($pnpmFallback))) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
    $reported = & $path --version
    if ($LASTEXITCODE -eq 0 -and $reported -eq $pnpmVersion) { $pnpm = $path; break }
}
if (-not $pnpm -and -not $CheckOnly) {
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/pnpm/pnpm/releases/tags/v$pnpmVersion"
    $archive = $release.assets | Where-Object name -eq "pnpm-win32-$machine.zip" | Select-Object -First 1
    if (-not $archive -or $archive.digest -notmatch '^sha256:([a-f0-9]{64})$') {
        throw 'Official pnpm archive or checksum is unavailable.'
    }
    Install-Cloud115Archive $archive.browser_download_url $Matches[1] $pnpmDir 'pnpm.exe'
    $pnpm = $pnpmFallback
}
if (-not $pnpm) { throw "pnpm $pnpmVersion is unavailable. Run Setup.ps1 to initialize it." }
$env:PATH = (Split-Path -Parent $pnpm) + ';' + $env:PATH
$resolvedVersion = & $pnpm --version
if ($LASTEXITCODE -ne 0 -or $resolvedVersion -ne $pnpmVersion) { throw "Expected pnpm $pnpmVersion." }
Write-Host "Node: $node"
Write-Host "pnpm $pnpmVersion : $pnpm"
foreach ($utility in @('npm', 'npx', 'corepack')) {
    $command = Get-Command $utility -CommandType Application -ErrorAction SilentlyContinue
    if ($command) { Write-Host "$utility : $($command.Source)" } else { Write-Host "$utility : unavailable" }
}

if (-not $CheckOnly -and -not $SkipInstall) {
    Push-Location $root
    try {
        & $pnpm install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
        foreach ($tool in @('vite', 'wxt', 'tsc')) {
            & $pnpm exec $tool --version
            if ($LASTEXITCODE -ne 0) { throw "$tool failed to start." }
        }
    } finally { Pop-Location }
}
