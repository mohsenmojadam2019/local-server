# One-time per-user installation; afterwards the local MCP and agent run at logon without any prompts.
# The opt-in file is an operator-controlled ON/OFF switch, not a credential.
#
# Examples:
#   .\autoconnect\install-windows.ps1                                  # roots: C:\xampp\htdocs, no shell
#   .\autoconnect\install-windows.ps1 -AllowShell                      # also enable shell_execute (PowerShell/cmd)
#   .\autoconnect\install-windows.ps1 -AllowShell -ExtraRoots 'D:\work','C:\Users\me\projects'
#   .\autoconnect\install-windows.ps1 -ReadOnlyRoots 'C:\xampp\apache\logs'
#   .\autoconnect\install-windows.ps1 -Disable
[CmdletBinding()]
param(
    [string]$DeviceId = 'matin-windows',
    [string]$DeviceName = 'Matin Windows',
    # Writable roots. C:\xampp\htdocs covers every XAMPP project.
    [string[]]$Roots = @('C:\xampp\htdocs'),
    # Kept for compatibility with earlier installs; added to the writable roots when given.
    [string]$ProjectRoot,
    [string[]]$ExtraRoots = @(),
    [string[]]$ReadOnlyRoots = @(),
    # Extra allowlisted programs: bare names on PATH or exact absolute paths.
    [string[]]$ExtraPrograms = @(),
    # Enables shell_execute and start_process with a command line (PowerShell / cmd).
    [switch]$AllowShell,
    # Allows kill_process on processes GodControl did not start.
    [switch]$AllowKillAny,
    [int]$ProcessTimeoutSeconds = 600,
    [switch]$Disable,
    [switch]$SkipSecretPrompt
)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'GodControl'
$consentPath = Join-Path $dir 'auto-connect.json'
$settingsPath = Join-Path $dir 'agent-settings.json'
$tokenPath = Join-Path $dir 'local-mcp-token.dpapi'
$taskName = 'GodControl-AutoConnect-' + $DeviceId
$godcontrolDir = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $godcontrolDir 'autoconnect\launcher.js'
$node = (Get-Command node.exe -ErrorAction Stop).Source

New-Item -ItemType Directory -Force -Path $dir | Out-Null
if ($Disable) {
    if (Test-Path -LiteralPath $consentPath) {
        $data = Get-Content -LiteralPath $consentPath -Raw | ConvertFrom-Json
        $data.enabled = $false
        $data | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $consentPath -Encoding UTF8
    }
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Auto-connect disabled for $DeviceId"
    return
}
if (-not (Test-Path -LiteralPath $launcher)) {
    throw "Agent launcher not found: $launcher"
}

function Resolve-Roots([string[]]$candidates) {
    $out = New-Object System.Collections.Generic.List[string]
    foreach ($candidate in $candidates) {
        if ([string]::IsNullOrWhiteSpace($candidate)) { continue }
        if ($candidate -match '[,;]') { throw "Root paths must not contain ',' or ';': $candidate" }
        if (-not (Test-Path -LiteralPath $candidate -PathType Container)) {
            Write-Warning "Skipping root that does not exist: $candidate"
            continue
        }
        $full = (Resolve-Path -LiteralPath $candidate).ProviderPath.TrimEnd('\')
        if ($full -match '^[A-Za-z]:$') { $full = $full + '\' }
        if (-not $out.Contains($full)) { $out.Add($full) }
    }
    return ,$out.ToArray()
}

$writeRoots = Resolve-Roots (@($Roots) + @($ProjectRoot) + @($ExtraRoots))
$readOnly = Resolve-Roots @($ReadOnlyRoots)
if ($writeRoots.Count -eq 0) {
    throw 'No existing root directory. Pass -Roots or -ExtraRoots with at least one existing directory (default C:\xampp\htdocs).'
}
$readRoots = @($writeRoots) + @($readOnly | Where-Object { $writeRoots -notcontains $_ })

$programs = New-Object System.Collections.Generic.List[string]
foreach ($p in @('git', 'node', 'npm', 'npx', 'php', 'composer', 'python', 'py', 'mysql', 'mysqldump')) { $programs.Add($p) }
foreach ($p in @('C:\xampp\php\php.exe', 'C:\xampp\mysql\bin\mysql.exe', 'C:\xampp\mysql\bin\mysqldump.exe', 'C:\xampp\mysql\bin\mysqladmin.exe', 'C:\xampp\apache\bin\httpd.exe')) {
    if (Test-Path -LiteralPath $p) { $programs.Add($p) }
}
foreach ($p in $ExtraPrograms) {
    if ([string]::IsNullOrWhiteSpace($p)) { continue }
    if ($p -match '[,;"<>|&^%]') { throw "Invalid program entry: $p" }
    if (-not $programs.Contains($p)) { $programs.Add($p) }
}

# A random per-installation id lets the hub keep device ids unique per account:
# a different machine cannot take over an id that is online.
$installId = $null
if (Test-Path -LiteralPath $settingsPath) {
    try { $installId = (Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json).installId } catch { $installId = $null }
}
if (-not ($installId -match '^[A-Za-z0-9_-]{8,64}$')) {
    $idBytes = New-Object byte[] 16
    $idRng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $idRng.GetBytes($idBytes) } finally { $idRng.Dispose() }
    $installId = [Convert]::ToBase64String($idBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

$settings = [ordered]@{
    deviceId = $DeviceId
    installId = $installId
    deviceName = $DeviceName
    hubUrl = 'wss://mcp.redcoweb.ir/agent/connect'
    localMcp = 'http://127.0.0.1:18787/mcp'
    readRoots = @($readRoots)
    writeRoots = @($writeRoots)
    allowedPrograms = @($programs.ToArray())
    allowShell = [bool]$AllowShell
    allowKillAny = [bool]$AllowKillAny
    processTimeoutMs = [int]($ProcessTimeoutSeconds * 1000)
}
$settings | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $settingsPath -Encoding UTF8
Write-Host ('Writable roots: ' + ($writeRoots -join ', '))
if ($readOnly.Count) { Write-Host ('Read-only roots: ' + ($readOnly -join ', ')) }
Write-Host ('Allowed programs: ' + ($programs -join ', '))
Write-Host ('Shell execution: ' + $(if ($AllowShell) { 'ENABLED' } else { 'disabled (re-run with -AllowShell to enable)' }))

if (-not (Test-Path -LiteralPath $tokenPath) -and -not $SkipSecretPrompt) {
    # Generate and DPAPI-protect a unique local MCP token. No prompts or passwords.
    $bytes = New-Object byte[] 48
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $token = [Convert]::ToBase64String($bytes)
    $secureToken = ConvertTo-SecureString -String $token -AsPlainText -Force
    $encrypted = ConvertFrom-SecureString -SecureString $secureToken
    Set-Content -LiteralPath $tokenPath -Value $encrypted -Encoding ASCII
    $token = $null
    Write-Host 'Generated unique local MCP token (protected by current-user DPAPI).'
}

$consent = [ordered]@{
    version = 1
    enabled = $true
    deviceId = $DeviceId
    approvedAt = (Get-Date).ToUniversalTime().ToString('o')
}
$consent | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $consentPath -Encoding UTF8

# Stop an already-running copy so the new code and policy take effect.
Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like ('*' + $godcontrolDir + '*') -and ($_.CommandLine -match 'launcher\.js|agent\\index\.js|local-mcp\\server\.js') } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 500

# Register a LIMITED, per-user task: it cannot grant itself administrator rights.
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + $launcher + '"') -WorkingDirectory $godcontrolDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$taskSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $taskSettings -Force | Out-Null

Write-Host "Installed startup task: $taskName"
Write-Host "Local consent switch: $consentPath"
Write-Host "To stop: .\autoconnect\install-windows.ps1 -DeviceId $DeviceId -Disable"
Write-Host "Check prerequisites: node .\autoconnect\launcher.js --check"
$oauthPath = Join-Path $HOME '.config\godcontrol\device-oauth.json'
if (-not (Test-Path -LiteralPath $oauthPath)) {
    Write-Warning 'Device is not yet authenticated: authorize it ONCE (existing OAuth or approved SSH identity). The service will not ask for credentials at every boot.'
}
if (-not (Test-Path -LiteralPath $tokenPath)) {
    Write-Warning 'Local MCP secret is missing; start is deferred until the authorized secret is configured.'
}
if ((Test-Path -LiteralPath $oauthPath) -and (Test-Path -LiteralPath $tokenPath)) {
    Start-ScheduledTask -TaskName $taskName
    Write-Host 'Agent startup requested; check ChatGPT GodControl devices_list for confirmation.'
}
