$ErrorActionPreference = 'Stop'

function Get-Cloud115Data {
    if (-not $env:LOCALAPPDATA) { throw 'Windows LocalAppData is unavailable.' }
    Join-Path $env:LOCALAPPDATA 'Cloud115'
}

function Find-Cloud115Browser {
    param([string]$BrowserPath)
    if ($BrowserPath) {
        $explicit = Get-Item -LiteralPath $BrowserPath
        if ($explicit.PSIsContainer -or $explicit.Extension -ne '.exe') { throw 'Specify the 115 browser executable.' }
        return $explicit.FullName
    }

    $names = @('115chrome.exe', '115Browser.exe', '115.exe')
    $candidates = @()
    foreach ($name in $names) {
        $candidates += (Get-Command -Name $name -CommandType Application -ErrorAction SilentlyContinue).Source
        foreach ($hive in @('HKCU:', 'HKLM:')) {
            $appKey = Join-Path $hive "Software\Microsoft\Windows\CurrentVersion\App Paths\$name"
            $key = Get-Item -LiteralPath $appKey -ErrorAction SilentlyContinue
            if ($key) { $candidates += $key.GetValue('') }
        }
    }
    $uninstallKeys = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    )
    foreach ($keyPath in $uninstallKeys) {
        $apps = Get-ChildItem -LiteralPath $keyPath -ErrorAction SilentlyContinue | Get-ItemProperty |
            Where-Object { $_.DisplayName -match '^115.*(Chrome|Browser|浏览器)' }
        foreach ($app in $apps) {
            if ($app.DisplayIcon -match '^"?([^"]+?\.exe)"?(?:,\d+)?$') { $candidates += $Matches[1] }
            if ($app.InstallLocation) {
                foreach ($name in $names) {
                    $candidates += Join-Path $app.InstallLocation $name
                    $candidates += Join-Path $app.InstallLocation "Application\$name"
                }
            }
        }
    }
    foreach ($base in @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if (-not $base) { continue }
        foreach ($directory in @('115Chrome', '115Browser')) {
            foreach ($name in $names) {
                $candidates += Join-Path $base "$directory\Application\$name"
                $candidates += Join-Path $base "$directory\$name"
            }
        }
    }
    foreach ($candidate in $candidates) {
        if (-not $candidate) { continue }
        $resolved = [Environment]::ExpandEnvironmentVariables($candidate.Trim('"'))
        if (Test-Path -LiteralPath $resolved -PathType Leaf) {
            $file = Get-Item -LiteralPath $resolved
            if ($file.Name -in $names -or $file.VersionInfo.ProductName -match '115') { return $file.FullName }
        }
    }
    throw '115 browser was not found. Use -BrowserPath with its executable.'
}

function Set-Cloud115PnpmDirs {
    $data = Get-Cloud115Data
    $env:PNPM_HOME = Join-Path $data 'Tools\pnpm'
    $env:pnpm_config_store_dir = Join-Path $data 'Cache\pnpm-store'
    $env:pnpm_config_cache_dir = Join-Path $data 'Cache\pnpm'
    $env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $data 'Cache\Playwright'
}
