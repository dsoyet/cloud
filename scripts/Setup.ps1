[CmdletBinding()]
param([switch]$CheckOnly, [switch]$SkipInstall)

. (Join-Path $PSScriptRoot 'windows.ps1')
$root = Split-Path -Parent $PSScriptRoot
$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$pnpmVersion = $package.packageManager -replace '^pnpm@', ''
$nodeVersion = [regex]::Match($package.engines.node, '\d+\.\d+\.\d+').Value
$minimum = [version]$nodeVersion
$tools = Join-Path (Get-Cloud115Data) 'Tools'
Set-Cloud115PnpmDirs

function Get-Cloud115ToolVersion {
    param([string]$Executable)
    if (-not $Executable -or -not (Test-Path -LiteralPath $Executable -PathType Leaf)) { return }
    try {
        $output = & $Executable --version 2>$null
        if ($LASTEXITCODE -eq 0 -and $output -is [string]) { return $output.Trim() }
    } catch {
        Write-Verbose "Cannot query version for $Executable"
    }
}

function Install-Cloud115Archive {
    param([string]$Url, [string]$ExpectedHash, [string]$Destination, [string]$Executable)
    $staging = Join-Path ([IO.Path]::GetTempPath()) ('Cloud115-' + [guid]::NewGuid())
    $zip = Join-Path $staging 'download.zip'
    $ProgressPreference = 'SilentlyContinue'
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

$architecture = $env:PROCESSOR_ARCHITEW6432
if (-not $architecture) { $architecture = $env:PROCESSOR_ARCHITECTURE }
$machine = switch ($architecture) {
    'AMD64' { 'x64' }
    'ARM64' { 'arm64' }
    default { throw "Unsupported Windows architecture: $architecture" }
}
$nodeDir = Join-Path $tools "node-v$nodeVersion-$machine"
$pnpmDir = Join-Path $tools "pnpm-v$pnpmVersion-$machine"
$pnpmFallback = Join-Path $pnpmDir 'pnpm.exe'
$nodeFallback = Join-Path $nodeDir 'node.exe'
$nodeCommands = @(Get-Command node.exe -CommandType Application -All -ErrorAction SilentlyContinue |
    Sort-Object { $_.Source -notmatch 'OpenAI\.Codex' } | Select-Object -ExpandProperty Source)
$runtimePackages = @()
try {
    $runtimePackages = @(Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' -ErrorAction Stop |
        Sort-Object Version -Descending | Where-Object InstallLocation)
} catch {
    Write-Verbose 'Codex runtime package lookup is unavailable in this shell.'
}
$bundledNode = @($runtimePackages | ForEach-Object { Join-Path $_.InstallLocation 'dependencies\node\bin\node.exe' })
$bundledPnpm = @($runtimePackages | ForEach-Object { Join-Path $_.InstallLocation 'dependencies\bin\fallback\pnpm.cmd' })
$node = $null
foreach ($path in (@($env:CLOUD115_NODE_EXE) + $bundledNode + $nodeCommands + @($env:CODEX_MCP_NODE_PATH, $nodeFallback))) {
    $reported = Get-Cloud115ToolVersion $path
    if ($reported -and $reported -match '^v(24\.\d+\.\d+)$' -and [version]$Matches[1] -ge $minimum) {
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
    $sum = [regex]::Match($sumText, '(?im)^([\da-f]{64})[ \t]+\*?' + [regex]::Escape($file) + '\r?$')
    if (-not $sum.Success) { throw 'Official Node.js checksum is unavailable.' }
    Install-Cloud115Archive "$base/$file" $sum.Groups[1].Value $nodeDir 'node.exe'
    $node = $nodeFallback
}
if (-not $node) { throw "Node.js $($package.engines.node) is unavailable. Run Setup.ps1 to initialize it." }
$env:PATH = (Split-Path -Parent $node) + ';' + $env:PATH
& $node -e "require('node:child_process').execFileSync(process.execPath, ['--version'], {stdio:'inherit'})"
if ($LASTEXITCODE -ne 0) { throw 'Node.js cannot start a child process.' }

$pnpm = $null
$pnpmCommands = @(Get-Command pnpm -CommandType Application -All -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source)
foreach ($path in ($bundledPnpm + $pnpmCommands + @($pnpmFallback))) {
    if ((Get-Cloud115ToolVersion $path) -eq $pnpmVersion) { $pnpm = $path; break }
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
if ((Get-Cloud115ToolVersion $pnpm) -ne $pnpmVersion) { throw "Expected pnpm $pnpmVersion." }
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
