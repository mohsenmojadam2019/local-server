# GodControl - connect this Windows machine as a device, in one command (PowerShell):
#
#   irm https://mcp.redcoweb.ir/connect.ps1 | iex
#   & ([scriptblock]::Create((irm https://mcp.redcoweb.ir/connect.ps1))) -DeviceId office-pc -AllowShell
#   ($env:GODCONTROL_DEVICE_ID = 'office-pc'); irm https://mcp.redcoweb.ir/connect.ps1 | iex
#
# Parameters: -DeviceId (unique on your account; default: computer name), -DeviceName,
#   -Roots (writable; default C:\xampp\htdocs + %USERPROFILE%\projects, else %USERPROFILE%),
#   -ReadOnlyRoots, -AllowShell, -NoBrowser, -Reenroll, -Branch (default main),
#   -InstallDir (default %LOCALAPPDATA%\GodControl\local-server), -Uninstall
# The script contains no secrets. You sign in on auth.redcoweb.ir with your username
# and password; a code is printed so it also works without a local browser.
param(
    [string]$DeviceId = $env:GODCONTROL_DEVICE_ID,
    [string]$DeviceName,
    [string[]]$Roots,
    [string[]]$ReadOnlyRoots = @(),
    [switch]$AllowShell,
    [switch]$NoBrowser,
    [switch]$Reenroll,
    [string]$Branch = $(if ($env:GODCONTROL_BRANCH) { $env:GODCONTROL_BRANCH } else { 'main' }),
    [string]$InstallDir = $(if ($env:GODCONTROL_HOME) { Join-Path $env:GODCONTROL_HOME 'local-server' } else { Join-Path $env:LOCALAPPDATA 'GodControl\local-server' }),
    [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$Repo = if ($env:GODCONTROL_REPO) { $env:GODCONTROL_REPO } else { 'https://github.com/mohsenmojadam2019/local-server.git' }
function Say([string]$m) { Write-Host "==> $m" -ForegroundColor Cyan }
function Fail([string]$m) { Write-Host "Error: $m" -ForegroundColor Red; throw $m }
function Run([string]$exe, [string[]]$argList) {
    & $exe @argList
    if ($LASTEXITCODE -ne 0) { Fail "$exe $($argList -join ' ') failed (exit $LASTEXITCODE)" }
}

try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction Stop } catch { Write-Warning 'Could not relax the process execution policy; continuing.' }
$app = Join-Path $InstallDir 'godcontrol'
$installer = Join-Path $app 'autoconnect\install-windows.ps1'
$settingsPath = Join-Path $env:LOCALAPPDATA 'GodControl\agent-settings.json'

if (-not $DeviceId -and (Test-Path -LiteralPath $settingsPath)) {
    try { $DeviceId = (Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json).deviceId } catch { }
}
if (-not $DeviceId) { $DeviceId = ($env:COMPUTERNAME.ToLower() -replace '[^a-z0-9._-]', '-').Trim('-') }
if ($DeviceId -notmatch '^[A-Za-z0-9._-]{1,128}$') { Fail "Invalid device id '$DeviceId' (letters, digits, . _ -)" }
if (-not $DeviceName) { $DeviceName = $env:COMPUTERNAME }

if ($Uninstall) {
    if (-not (Test-Path -LiteralPath $installer)) { Fail "GodControl is not installed in $InstallDir" }
    & $installer -DeviceId $DeviceId -Disable
    Say "Device disabled. To remove all files delete $InstallDir and $env:LOCALAPPDATA\GodControl"
    return
}

# --- prerequisites ---
$hint = 'winget install -e --id OpenJS.NodeJS.LTS ; winget install -e --id Git.Git   (then open a new PowerShell)'
if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) { Fail "git is required. Install it: $hint" }
if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { Fail "Node.js 22+ is required. Install it: $hint" }
$nodeMajor = [int]((& node.exe -p "process.versions.node.split('.')[0]").Trim())
if ($nodeMajor -lt 22) { Fail "Node.js $(& node.exe -v) found; 22+ required. Upgrade: $hint" }
$npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue).Source
if (-not $npm) { Fail "npm is required. Install it: $hint" }

# --- code ---
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $InstallDir) | Out-Null
if (Test-Path -LiteralPath (Join-Path $InstallDir '.git')) {
    Say "Updating $InstallDir ($Branch)"
    $dirty = & git.exe -C $InstallDir status --porcelain --untracked-files=no
    if ($dirty) { Say 'Local changes found; keeping the current checkout.' }
    else {
        Run git.exe @('-C', $InstallDir, 'fetch', '--quiet', '--depth', '1', 'origin', $Branch)
        Run git.exe @('-C', $InstallDir, 'checkout', '--quiet', '-B', $Branch, 'FETCH_HEAD')
    }
} else {
    Say "Downloading GodControl ($Branch) to $InstallDir"
    Run git.exe @('clone', '--quiet', '--depth', '1', '--branch', $Branch, $Repo, $InstallDir)
}
Push-Location $app
try {
    Say 'Installing dependencies'
    Run $npm @('ci', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error')

    Say "Device id: $DeviceId"
    Say 'Signing in to GodControl'
    $enrollArgs = @('agent\enroll.js')
    if ($Reenroll) { $enrollArgs += '--force' }
    if ($NoBrowser) { $enrollArgs += '--no-browser' }
    Run node.exe $enrollArgs

    $installId = $null
    if (Test-Path -LiteralPath $settingsPath) { try { $installId = (Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json).installId } catch { } }
    $checkArgs = @('agent\device-status.js', '--device-id', $DeviceId, '--check-available')
    if ($installId) { $checkArgs += @('--install-id', $installId) }
    & node.exe @checkArgs
    if ($LASTEXITCODE -ne 0) { Fail 'Pick another -DeviceId (it must be unique on your account).' }

    if (-not $Roots -or $Roots.Count -eq 0) {
        $Roots = @('C:\xampp\htdocs', (Join-Path $env:USERPROFILE 'projects'), (Join-Path $env:USERPROFILE 'source\repos')) |
            Where-Object { Test-Path -LiteralPath $_ -PathType Container }
        if (-not $Roots) { $Roots = @($env:USERPROFILE) }
    }
    Say 'Configuring device and autostart (scheduled task at logon)'
    $installArgs = @{ DeviceId = $DeviceId; DeviceName = $DeviceName; Roots = @($Roots); ReadOnlyRoots = @($ReadOnlyRoots) }
    if ($AllowShell) { $installArgs.AllowShell = $true }
    & $installer @installArgs

    $installId = (Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json).installId
    Say 'Waiting for the device to come online'
    & node.exe agent\device-status.js --device-id $DeviceId --install-id $installId --wait 90
    if ($LASTEXITCODE -ne 0) { Fail "The agent did not come online. Check: node `"$app\autoconnect\launcher.js`" --check" }
    Say "Done. In ChatGPT ask GodControl to run devices_list - '$DeviceId' is listed online."
} finally {
    Pop-Location
}
