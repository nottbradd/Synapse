# Prepare the disposable hosted runner and verify the UI driver against the previous public release.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Run this setup on a GitHub-hosted Windows runner.'
}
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
