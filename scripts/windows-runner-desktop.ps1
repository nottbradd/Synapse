# Prepare the ephemeral Windows desktop before testing installed app windows.
param([int]$ObserveProcess)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This setup is for a disposable Actions runner.' }

if ($ObserveProcess) {
    $process = Get-Process -Id $ObserveProcess
    Write-Output "Packaged process is running. Window='$($process.MainWindowTitle)', responding=$($process.Responding)"
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$ObserveProcess")
    foreach ($child in $children) {
        $debugArgs = [regex]::Matches($child.CommandLine, '--remote-debugging-[a-z-]+=[a-zA-Z0-9.:]+').Value
        Write-Output "Child $($child.Name) $($child.ProcessId) $debugArgs"
    }
    $ids = @($ObserveProcess) + @($children.ProcessId)
    Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.OwningProcess -in $ids } |
        Select-Object LocalAddress, LocalPort, OwningProcess | Out-String | Write-Output
    Add-Type -AssemblyName UIAutomationClient
    foreach ($window in [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
        [System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
        if ($window.Current.ProcessId -in $ids) {
            $labels = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,
                (New-Object System.Windows.Automation.PropertyCondition(
                    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
                    [System.Windows.Automation.ControlType]::Text)))
            Write-Output ("Window: " + $window.Current.Name + " " + (($labels | ForEach-Object { $_.Current.Name } | Select-Object -First 8) -join ' '))
        }
    }
    return
}

Add-Type -Namespace SynapseTests -Name Shell -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
public static extern System.IntPtr FindWindow(string className, string windowName);
'@
$session = (Get-Process -Id $PID).SessionId
Write-Output "Test process session $session, interactive=$([Environment]::UserInteractive)"
if ([SynapseTests.Shell]::FindWindow('Shell_TrayWnd', $null) -eq [IntPtr]::Zero) {
    Start-Process -FilePath (Join-Path $env:WINDIR 'explorer.exe') -WindowStyle Hidden
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while ([SynapseTests.Shell]::FindWindow('Shell_TrayWnd', $null) -eq [IntPtr]::Zero -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 250
    }
}
Write-Output "Explorer taskbar present=$([SynapseTests.Shell]::FindWindow('Shell_TrayWnd', $null) -ne [IntPtr]::Zero)"

function Find-WebViewRuntime {
    $roots = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)
    foreach ($root in $roots) {
        $apps = Join-Path $root 'Microsoft/EdgeWebView/Application'
        $build = Get-ChildItem -LiteralPath $apps -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' -and (Test-Path (Join-Path $_.FullName 'msedgewebview2.exe')) } |
            Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
        if ($build) { return $build }
    }
}

$runtime = Find-WebViewRuntime
if (!$runtime) {
    $bootstrap = Join-Path $env:RUNNER_TEMP 'MicrosoftEdgeWebview2Setup.exe'
    Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrap
    $signature = Get-AuthenticodeSignature -LiteralPath $bootstrap
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
        throw 'WebView2 bootstrapper signature is invalid.'
    }
    $install = Start-Process -FilePath $bootstrap -ArgumentList '/silent /install' -PassThru -Wait -WindowStyle Hidden
    $runtime = Find-WebViewRuntime
    if (!$runtime) { throw "WebView2 runtime unavailable after bootstrapper exit $($install.ExitCode)." }
}
# Isolated profiles redirect LOCALAPPDATA. Resolve the runner's actual installed runtime first.
$env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER = $runtime.FullName
"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=$($runtime.FullName)" | Add-Content -LiteralPath $env:GITHUB_ENV
Write-Output "WebView2 runtime $($runtime.Name)"

$previous = Join-Path $env:RUNNER_TEMP 'Synapse_1.0.0_x64-setup.exe'
Invoke-WebRequest 'https://github.com/nottbradd/Synapse/releases/download/v1.0.0/Synapse_1.0.0_x64-setup.exe' -OutFile $previous
if ((Get-FileHash $previous).Hash -ne '5574a2c36ad8cae7f704d05a9ab64eb9a81f0a1119e15a23529abec9d3c79a0c') {
    throw 'Previous installer checksum failed.'
}
$baseline = Join-Path $env:RUNNER_TEMP 'synapse-baseline'
& 7z x $previous ("-o" + $baseline) -y synapse.exe | Out-Null
if ($LASTEXITCODE) { throw 'Could not extract the baseline executable.' }
& node (Join-Path $PSScriptRoot 'windows-release-smoke.mjs') (Join-Path $baseline 'synapse.exe') (Join-Path $baseline 'fixture') seed '1.0.0'
if ($LASTEXITCODE) { throw 'The runner could not launch the previous public version.' }
