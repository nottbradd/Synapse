param(
    [Parameter(Mandatory)][string]$Installer,
    [string]$PreviousInstaller
)

$ErrorActionPreference = 'Stop'
$setup = (Get-Item -LiteralPath $Installer).FullName
$programs = [Environment]::GetFolderPath('Programs')
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$menuLink = Join-Path $programs 'Synapse.lnk'
$desktopLink = Join-Path $desktop 'Synapse.lnk'
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Synapse'
foreach ($existing in @($registration, $menuLink, $desktopLink, (Join-Path $env:APPDATA 'com.synapse.study'))) {
    if (Test-Path -LiteralPath $existing) {
        throw 'Run this installer test in a clean Windows user profile.'
    }
}

$folder = Join-Path ([IO.Path]::GetTempPath()) ('synapse-shortcut-' + [guid]::NewGuid())
$exe = Join-Path $folder 'synapse.exe'
$icon = Join-Path $folder 'synapse-switchback.ico'
$ws = New-Object -ComObject WScript.Shell
$shell = New-Object -ComObject Shell.Application
$version = (Get-Content -Raw (Join-Path $PSScriptRoot '../package.json') | ConvertFrom-Json).version
$runtimeCheck = Join-Path $PSScriptRoot 'windows-release-smoke.mjs'

function Install-Synapse([string[]]$Options, [string]$Package = $setup) {
    # NSIS requires /D to be the last argument and permits spaces in its unquoted value.
    $run = Start-Process -FilePath $Package -ArgumentList (@('/S') + $Options + ('/D=' + $folder)) -Wait -PassThru -WindowStyle Hidden
    if ($run.ExitCode -ne 0) { throw "Installer exited with $($run.ExitCode)" }
}

function Uninstall-Synapse {
    $uninstaller = Join-Path $folder 'uninstall.exe'
    if (Test-Path -LiteralPath $uninstaller) {
        $run = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden
        if ($run.ExitCode -ne 0) { throw "Uninstaller exited with $($run.ExitCode)" }
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        while ((Test-Path -LiteralPath $registration) -or (Test-Path -LiteralPath $exe)) {
            if ([DateTime]::UtcNow -gt $deadline) { throw 'Windows still reports the test installation after uninstall.' }
            Start-Sleep -Milliseconds 200
        }
    }
}

function Assert-InstalledVersion([string]$Expected) {
    $actual = (Get-Item -LiteralPath $exe).VersionInfo
    $entry = Get-ItemProperty -LiteralPath $registration
    if ($actual.ProductVersion -ne $Expected -or $actual.FileVersion -ne $Expected -or $entry.DisplayVersion -ne $Expected) {
        throw "Installed executable or Windows registration did not report $Expected."
    }
}

function Assert-MenuIcon {
    $link = $ws.CreateShortcut($menuLink)
    if ($link.TargetPath -ne $exe -or $link.IconLocation -ne "$icon,0") {
        throw 'The Start menu shortcut does not point to the installed executable and its dedicated icon.'
    }
    $item = $shell.Namespace($programs).ParseName('Synapse.lnk')
    if ($item.ExtendedProperty('System.AppUserModel.ID') -ne 'com.synapse.study') {
        throw 'The taskbar grouping ID changed.'
    }
}

try {
    Write-Output ("Testing installer SHA-256 " + (Get-FileHash -LiteralPath $setup).Hash.ToLowerInvariant())
    Install-Synapse @()
    Assert-InstalledVersion $version
    Assert-MenuIcon
    & node $runtimeCheck $exe ($folder + '-welcome') welcome $version
    if ($LASTEXITCODE -ne 0) { throw 'Installed version or welcome artwork check failed.' }
    $source = Join-Path $PSScriptRoot '../src-tauri/icons/icon.ico'
    if ((Get-FileHash -LiteralPath $icon).Hash -ne (Get-FileHash -LiteralPath $source).Hash) {
        throw 'The installed shell icon differs from the application artwork.'
    }

    $legacyIcon = Join-Path $folder 'synapse-frost.ico'
    if ((Get-FileHash -LiteralPath $legacyIcon).Hash -ne (Get-FileHash -LiteralPath $icon).Hash) {
        throw 'Existing pinned shortcuts would resolve to different artwork.'
    }

    # Exercise the earlier icon path while preserving launch arguments across repair.
    $legacy = $ws.CreateShortcut($menuLink)
    $legacy.IconLocation = "$legacyIcon,0"
    $legacy.Arguments = '--background'
    $legacy.Save()
    if (Test-Path -LiteralPath $desktopLink) { Remove-Item -LiteralPath $desktopLink }

    Install-Synapse @('/UPDATE')
    Assert-MenuIcon
    if ($ws.CreateShortcut($menuLink).Arguments -ne '--background' -or (Test-Path -LiteralPath $desktopLink)) {
        throw 'Updating the shell icon changed the launch arguments or recreated a removed shortcut.'
    }
    & node (Join-Path $PSScriptRoot 'network-rename-desktop.mjs') $exe
    if ($LASTEXITCODE -ne 0) { throw 'Installed sidebar rename regression failed.' }
    $evidence = $folder + '-workspace-qa'
    & node (Join-Path $PSScriptRoot 'windows-qa-regression.mjs') $exe $evidence
    if ($LASTEXITCODE -ne 0) { throw 'Installed editor, vault switching, or Review keyboard regression failed.' }
    if ($PreviousInstaller) {
        Uninstall-Synapse
        Install-Synapse @() $PreviousInstaller
        Assert-InstalledVersion '1.0.0'
        $upgradeProfile = $folder + '-upgrade'
        & node $runtimeCheck $exe $upgradeProfile seed '1.0.0'
        if ($LASTEXITCODE -ne 0) { throw 'Could not seed the previous public release.' }
        Install-Synapse @('/UPDATE')
        Assert-InstalledVersion $version
        Assert-MenuIcon
        & node $runtimeCheck $exe $upgradeProfile restored $version
        if ($LASTEXITCODE -ne 0) { throw 'Upgraded workspace, sidebar artwork or preferences check failed.' }
        Write-Output "Public 1.0.0 to $version in-place upgrade passed."
    }
} finally {
    Uninstall-Synapse
}
