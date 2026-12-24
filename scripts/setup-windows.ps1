<#
.SYNOPSIS
    Set up a vanilla Windows 10/11 PC to build and run Scratchpad (web and Tauri 2 desktop).

.DESCRIPTION
    Checks for and installs the prerequisites needed to develop and run Scratchpad locally:
      - Node.js (>= 22) and the pinned pnpm version from package.json
      - Visual Studio C++ Build Tools (MSVC, required by Rust / Tauri)
      - Rust (rustup + stable MSVC toolchain)
      - Microsoft Edge WebView2 Runtime
      - .NET 10 SDK (for the ScriptDom T-SQL and Azure SQL sidecar)
      - PowerShell 7 (pwsh) and the optional PSScriptAnalyzer module

    After installing prerequisites, refreshes PATH for the current session, runs
    'pnpm install' and 'pnpm build:sidecar', and checks whether Tauri's dev port (1420)
    is already in use.

    Safe to re-run: tools that are already installed are detected and skipped.

.PARAMETER WebOnly
    Install only Node.js, pnpm, and workspace JS dependencies (skip desktop/Tauri tools).

.PARAMETER SkipSidecar
    Skip installing the .NET 10 SDK and building the .NET sidecar.
    The desktop app will still run and fall back to browser-side linters.

.PARAMETER SkipPowerShellTools
    Skip installing PowerShell 7 (pwsh) and the PSScriptAnalyzer module.

.PARAMETER SkipInstallDeps
    Only install/check system prerequisites; do not run 'pnpm install' or 'pnpm build:sidecar'.

.PARAMETER Launch
    Start 'pnpm tauri dev' (or 'pnpm dev' when -WebOnly is set) once setup finishes.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1

.EXAMPLE
    .\scripts\setup-windows.ps1 -SkipSidecar -Launch

.EXAMPLE
    .\scripts\setup-windows.ps1 -WebOnly
#>
[CmdletBinding()]
param(
    [switch]$WebOnly,
    [switch]$SkipSidecar,
    [switch]$SkipPowerShellTools,
    [switch]$SkipInstallDeps,
    [switch]$Launch
)

$ErrorActionPreference = 'Stop'
$script:NeedsReboot = $false

function Write-Step {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Information -MessageData "`n==> $Message" -InformationAction Continue
}

function Write-Info {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Information -MessageData "    $Message" -InformationAction Continue
}

function Test-CommandExists {
    param([Parameter(Mandatory = $true)][string]$Name)
    return [bool](Get-Command -Name $Name -ErrorAction SilentlyContinue)
}

function Update-SessionPath {
    $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')

    $extraPaths = @(
        (Join-Path -Path $env:USERPROFILE -ChildPath '.cargo\bin'),
        (Join-Path -Path $env:APPDATA -ChildPath 'npm'),
        (Join-Path -Path $env:LOCALAPPDATA -ChildPath 'pnpm'),
        (Join-Path -Path $env:ProgramFiles -ChildPath 'nodejs'),
        (Join-Path -Path $env:ProgramFiles -ChildPath 'dotnet'),
        (Join-Path -Path $env:ProgramFiles -ChildPath 'PowerShell\7')
    )

    $combined = @()
    if ($machinePath) { $combined += $machinePath.Split(';') }
    if ($userPath) { $combined += $userPath.Split(';') }
    foreach ($candidate in $extraPaths) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) {
            $combined += $candidate
        }
    }

    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $clean = New-Object 'System.Collections.Generic.List[string]'
    foreach ($entry in $combined) {
        $trimmed = $entry.Trim()
        if ($trimmed -and $seen.Add($trimmed)) {
            $clean.Add($trimmed)
        }
    }

    $env:Path = $clean -join ';'
}

function Install-WingetPackage {
    param(
        [Parameter(Mandatory = $true)][string]$Id,
        [Parameter(Mandatory = $true)][string]$DisplayName,
        [string]$Override
    )

    Write-Info "Installing $DisplayName ($Id) via winget..."
    $wingetArgs = @(
        'install',
        '--exact',
        '--id', $Id,
        '--source', 'winget',
        '--accept-package-agreements',
        '--accept-source-agreements'
    )
    if ($Override) {
        $wingetArgs += @('--override', $Override)
    }

    & winget @wingetArgs
    $code = $LASTEXITCODE

    # 0 = installed, -1978335189 (0x8A15002B) = already installed / no applicable update, 3010 = reboot required
    if ($code -eq 3010) {
        $script:NeedsReboot = $true
        Write-Warning "$DisplayName installed, but Windows reported that a reboot is required (exit code 3010)."
    } elseif ($code -ne 0 -and $code -ne -1978335189) {
        throw "winget failed to install $DisplayName ($Id) with exit code $code."
    }

    Update-SessionPath
}

function Get-NodeMajorVersion {
    if (-not (Test-CommandExists -Name 'node')) { return $null }
    try {
        $raw = (& node -v 2>$null | Select-Object -First 1)
        if ($raw -match '^v?(\d+)\.') {
            return [int]$Matches[1]
        }
    } catch {
        return $null
    }
    return $null
}

function Get-PnpmMajorVersion {
    if (-not (Test-CommandExists -Name 'pnpm')) { return $null }
    try {
        $raw = (& pnpm -v 2>$null | Select-Object -First 1)
        if ($raw -match '^(\d+)\.') {
            return [int]$Matches[1]
        }
    } catch {
        return $null
    }
    return $null
}

function Get-PinnedPnpmVersion {
    param([Parameter(Mandatory = $true)][string]$RepoRoot)
    $pkgPath = Join-Path -Path $RepoRoot -ChildPath 'package.json'
    if (Test-Path -LiteralPath $pkgPath) {
        try {
            $pkg = Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json
            if ($pkg.packageManager -and ($pkg.packageManager -match '^pnpm@(.+)$')) {
                return $Matches[1]
            }
        } catch {
            Write-Warning "Could not parse packageManager from $pkgPath; defaulting to pnpm@10."
        }
    }
    return '10'
}

function Test-VcBuildToolsInstalled {
    if (Test-CommandExists -Name 'cl.exe') { return $true }

    $vswhereCandidates = @()
    if (${env:ProgramFiles(x86)}) {
        $vswhereCandidates += (Join-Path -Path ${env:ProgramFiles(x86)} -ChildPath 'Microsoft Visual Studio\Installer\vswhere.exe')
    }
    if ($env:ProgramFiles) {
        $vswhereCandidates += (Join-Path -Path $env:ProgramFiles -ChildPath 'Microsoft Visual Studio\Installer\vswhere.exe')
    }
    foreach ($vswhere in $vswhereCandidates) {
        if (Test-Path -LiteralPath $vswhere) {
            $found = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
            if ($found) { return $true }
        }
    }

    return $false
}

function Test-WebView2Installed {
    $regPaths = @(
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}',
        'HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    )
    foreach ($path in $regPaths) {
        if (Test-Path -LiteralPath $path) {
            $props = Get-ItemProperty -LiteralPath $path -ErrorAction SilentlyContinue
            if ($props -and $props.pv -and $props.pv -ne '0.0.0.0') {
                return $true
            }
        }
    }
    return $false
}

function Test-DotNet10SdkInstalled {
    if (-not (Test-CommandExists -Name 'dotnet')) { return $false }
    try {
        $sdks = & dotnet --list-sdks 2>$null
        foreach ($line in $sdks) {
            if ($line -match '^10\.') { return $true }
        }
    } catch {
        return $false
    }
    return $false
}

function Get-ListeningPortOwner {
    param([Parameter(Mandatory = $true)][int]$Port)
    try {
        $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($conn) {
            $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
            return [pscustomobject]@{
                Port        = $Port
                Pid         = $conn.OwningProcess
                ProcessName = if ($proc) { $proc.ProcessName } else { 'unknown' }
            }
        }
    } catch {
        return $null
    }
    return $null
}

# --- Pre-flight checks ---

if ($env:OS -ne 'Windows_NT') {
    throw 'This setup script is intended for Windows 10/11.'
}

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path -Path $repoRoot -ChildPath 'package.json'))) {
    throw "Could not locate package.json in expected repository root: $repoRoot"
}

if (-not (Test-CommandExists -Name 'winget')) {
    throw @"
winget (Windows Package Manager) was not found.
Install or update "App Installer" from the Microsoft Store, or run:
  Add-AppxPackage -RegisterByFamilyName -MainPackage Microsoft.DesktopAppInstaller_8wekyb3d8bbwe
Then reopen PowerShell and re-run this script.
"@
}

Update-SessionPath
$pinnedPnpm = Get-PinnedPnpmVersion -RepoRoot $repoRoot

# --- 1. Node.js (>= 22) ---

Write-Step 'Checking Node.js (>= 22)'
$nodeMajor = Get-NodeMajorVersion
if ($null -ne $nodeMajor -and $nodeMajor -ge 22) {
    Write-Info "Found Node.js $(& node -v)"
} else {
    if ($null -ne $nodeMajor) {
        Write-Warning "Found Node.js v$nodeMajor, but Scratchpad requires Node.js >= 22."
    }
    Install-WingetPackage -Id 'OpenJS.NodeJS.LTS' -DisplayName 'Node.js LTS'
    $nodeMajor = Get-NodeMajorVersion
    if ($null -eq $nodeMajor -or $nodeMajor -lt 22) {
        throw 'Node.js >= 22 is still not available on PATH. Close and reopen PowerShell, then re-run this script.'
    }
    Write-Info "Installed Node.js $(& node -v)"
}

# --- 2. pnpm (pinned version from package.json) ---

Write-Step "Checking pnpm (target: $pinnedPnpm)"
$pnpmMajor = Get-PnpmMajorVersion
if ($null -ne $pnpmMajor -and $pnpmMajor -ge 10) {
    Write-Info "Found pnpm $(& pnpm -v)"
} else {
    if (Test-CommandExists -Name 'npm') {
        Write-Info "Installing pnpm@$pinnedPnpm via npm..."
        & npm install --global "pnpm@$pinnedPnpm"
        Update-SessionPath
    }
    $pnpmMajor = Get-PnpmMajorVersion
    if ($null -eq $pnpmMajor -or $pnpmMajor -lt 10) {
        Install-WingetPackage -Id 'pnpm.pnpm' -DisplayName 'pnpm'
    }
    if (-not (Test-CommandExists -Name 'pnpm')) {
        throw 'pnpm is still not available on PATH. Close and reopen PowerShell, then re-run this script.'
    }
    Write-Info "Installed pnpm $(& pnpm -v)"
}

# --- Desktop prerequisites ---

if (-not $WebOnly) {
    # 3. Visual Studio C++ Build Tools (MSVC)
    Write-Step 'Checking Visual Studio C++ Build Tools (MSVC)'
    if (Test-VcBuildToolsInstalled) {
        Write-Info 'Found Visual Studio C++ Build Tools.'
    } else {
        Write-Info 'MSVC C++ Build Tools are required by Rust and Tauri. This step may prompt for elevation and take several minutes.'
        Install-WingetPackage `
            -Id 'Microsoft.VisualStudio.2022.BuildTools' `
            -DisplayName 'Visual Studio 2022 Build Tools (C++)' `
            -Override '--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended'
    }

    # 4. Rust (rustup + stable MSVC toolchain)
    Write-Step 'Checking Rust toolchain (rustup / cargo)'
    if (-not (Test-CommandExists -Name 'rustup')) {
        Install-WingetPackage -Id 'Rustlang.Rustup' -DisplayName 'Rustup'
    }
    if (-not (Test-CommandExists -Name 'rustup')) {
        throw 'rustup was installed but is not yet on PATH. Close and reopen PowerShell, then re-run this script.'
    }

    $activeToolchain = $null
    try {
        $activeToolchain = & rustup show active-toolchain 2>$null
    } catch {
        $activeToolchain = $null
    }
    if ($LASTEXITCODE -ne 0 -or -not $activeToolchain) {
        Write-Info 'Installing default stable Rust toolchain...'
        & rustup default stable
        if ($LASTEXITCODE -ne 0) {
            throw "rustup default stable failed with exit code $LASTEXITCODE."
        }
        Update-SessionPath
    }
    Write-Info "Found $(& rustc --version) / $(& cargo --version)"

    # 5. WebView2 Runtime
    Write-Step 'Checking Microsoft Edge WebView2 Runtime'
    if (Test-WebView2Installed) {
        Write-Info 'Found Microsoft Edge WebView2 Runtime.'
    } else {
        Install-WingetPackage -Id 'Microsoft.EdgeWebView2Runtime' -DisplayName 'Microsoft Edge WebView2 Runtime'
    }

    # 6. .NET 10 SDK (for ScriptDom T-SQL and Azure SQL sidecar)
    if (-not $SkipSidecar) {
        Write-Step 'Checking .NET 10 SDK (sidecar)'
        if (Test-DotNet10SdkInstalled) {
            Write-Info 'Found .NET 10 SDK.'
        } else {
            Install-WingetPackage -Id 'Microsoft.DotNet.SDK.10' -DisplayName '.NET 10 SDK'
            if (-not (Test-DotNet10SdkInstalled)) {
                throw '.NET 10 SDK is still not detected. Close and reopen PowerShell, then re-run this script.'
            }
        }
    } else {
        Write-Step 'Skipping .NET 10 SDK (-SkipSidecar)'
    }

    # 7. PowerShell 7 (pwsh) and PSScriptAnalyzer
    if (-not $SkipPowerShellTools) {
        Write-Step 'Checking PowerShell 7 (pwsh) and PSScriptAnalyzer'
        if (Test-CommandExists -Name 'pwsh') {
            Write-Info "Found PowerShell $(& pwsh -NoLogo -NoProfile -Command '$PSVersionTable.PSVersion.ToString()')"
        } else {
            Install-WingetPackage -Id 'Microsoft.PowerShell' -DisplayName 'PowerShell 7'
        }

        if (Test-CommandExists -Name 'pwsh') {
            $hasAnalyzer = (& pwsh -NoLogo -NoProfile -Command '[bool](Get-Module -ListAvailable -Name PSScriptAnalyzer)' | Select-Object -Last 1)
            if ($hasAnalyzer -eq 'True') {
                Write-Info 'Found PSScriptAnalyzer module in PowerShell 7.'
            } else {
                Write-Info 'Installing PSScriptAnalyzer module (CurrentUser) for PowerShell 7...'
                & pwsh -NoLogo -NoProfile -Command 'Install-Module -Name PSScriptAnalyzer -Scope CurrentUser -Force -AllowClobber'
                if ($LASTEXITCODE -ne 0) {
                    Write-Warning 'Could not install PSScriptAnalyzer automatically. You can install it later with: Install-Module PSScriptAnalyzer -Scope CurrentUser'
                }
            }
        } else {
            Write-Warning 'pwsh is not yet on PATH; reopen PowerShell and run: Install-Module PSScriptAnalyzer -Scope CurrentUser'
        }
    } else {
        Write-Step 'Skipping PowerShell 7 and PSScriptAnalyzer (-SkipPowerShellTools)'
    }
}

# --- Project dependencies and sidecar ---

if (-not $SkipInstallDeps) {
    Push-Location -LiteralPath $repoRoot
    try {
        Write-Step 'Installing workspace dependencies (pnpm install)'
        & pnpm install
        if ($LASTEXITCODE -ne 0) {
            throw "pnpm install failed with exit code $LASTEXITCODE."
        }

        if (-not $WebOnly -and -not $SkipSidecar) {
            Write-Step 'Building .NET sidecar (pnpm build:sidecar)'
            & pnpm build:sidecar
            if ($LASTEXITCODE -ne 0) {
                throw "pnpm build:sidecar failed with exit code $LASTEXITCODE."
            }
        }
    } finally {
        Pop-Location
    }
}

# --- Port 1420 check (Tauri dev server) ---

$port1420Owner = $null
if (-not $WebOnly) {
    $port1420Owner = Get-ListeningPortOwner -Port 1420
    if ($port1420Owner) {
        Write-Warning @"
Port 1420 (used by the Tauri Vite dev server) is already in use by '$($port1420Owner.ProcessName)' (PID $($port1420Owner.Pid)).
Before running 'pnpm tauri dev', either:
  1. Stop that process:  Stop-Process -Id $($port1420Owner.Pid)
  2. Or change port 1420 in apps/desktop/vite.config.ts and apps/desktop/src-tauri/tauri.conf.json.
"@
    }
}

# --- Summary ---

Write-Step 'Setup complete'
if ($script:NeedsReboot) {
    Write-Warning 'A Windows reboot was requested by one of the installers (typically Visual Studio Build Tools). Reboot before building the desktop app.'
}
Write-Info 'Open a new PowerShell window if any newly installed tool is not yet on PATH.'
if ($WebOnly) {
    Write-Info 'Run the web app:      pnpm dev          (http://localhost:5173)'
} else {
    Write-Info 'Run the desktop app:  pnpm tauri dev    (Vite on http://localhost:1420)'
    Write-Info 'Run the web app:      pnpm dev          (http://localhost:5173)'
    Write-Info 'Build installers:     pnpm --filter @scratchpad/desktop tauri:build'
}

if ($Launch) {
    Push-Location -LiteralPath $repoRoot
    try {
        if ($WebOnly) {
            Write-Step 'Launching web dev server (pnpm dev)'
            & pnpm dev
        } elseif ($port1420Owner) {
            Write-Warning 'Skipping -Launch because port 1420 is already in use.'
        } else {
            Write-Step 'Launching Tauri desktop app (pnpm tauri dev)'
            & pnpm tauri dev
        }
    } finally {
        Pop-Location
    }
}
