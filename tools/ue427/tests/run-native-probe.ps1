<#
.SYNOPSIS
Run UE427EditorBridge automation from a fresh project and a supplied BuildPlugin package.
.DESCRIPTION
EngineRoot is the UE4.27 installation root containing Engine. PackageRoot contains
UE427EditorBridge.uplugin and its built binaries. RunRoot stores unique probe runs.
This script does not build, deploy an engine plugin, or change an engine BuildId.
.EXAMPLE
pwsh -File tools/ue427/tests/run-native-probe.ps1 -EngineRoot D:/UE_4.27 -PackageRoot D:/Build/package -RunRoot D:/ProbeRuns
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$EngineRoot,
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$PackageRoot,
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$RunRoot
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# Nonzero native exit codes are recorded and checked explicitly below.
$PSNativeCommandUseErrorActionPreference = $false

$EngineRoot = (Resolve-Path -LiteralPath $EngineRoot).ProviderPath
$PackageRoot = (Resolve-Path -LiteralPath $PackageRoot).ProviderPath
$RunRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($RunRoot)
foreach ($sourceRoot in @($EngineRoot, $PackageRoot)) {
    $prefix = $sourceRoot.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if ($RunRoot.Equals($sourceRoot, [StringComparison]::OrdinalIgnoreCase) -or
        $RunRoot.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'RunRoot must be outside EngineRoot and PackageRoot.'
    }
}

$editor = Join-Path $EngineRoot 'Engine/Binaries/Win64/UE4Editor-Cmd.exe'
$requiredPackageFiles = @(
    'UE427EditorBridge.uplugin',
    'Binaries/Win64/UE4Editor-UE427EditorBridge.dll',
    'Binaries/Win64/UE4Editor.modules'
)
foreach ($file in @($editor) + @($requiredPackageFiles | ForEach-Object { Join-Path $PackageRoot $_ })) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
        throw "Required input file not found: $file"
    }
}

$runDirectory = Join-Path $RunRoot ('native-probe-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $RunRoot -Force | Out-Null
# No -Force: an existing project must never be reused.
New-Item -ItemType Directory -Path $runDirectory | Out-Null
$project = Join-Path $runDirectory 'BridgeProbe.uproject'
$plugin = Join-Path $runDirectory 'Plugins/UE427EditorBridge'
$reportDirectory = Join-Path $runDirectory 'AutomationReport'
$reportPath = Join-Path $reportDirectory 'index.json'
$logPath = Join-Path $runDirectory 'Automation.log'
$stdoutPath = Join-Path $runDirectory 'stdout.log'
$resultPath = Join-Path $runDirectory 'result.json'
$result = [ordered]@{
    passed = $false
    engineRoot = $EngineRoot
    packageRoot = $PackageRoot
    runDirectory = $runDirectory
    project = $project
    reportPath = $reportPath
    logPath = $logPath
    stdoutPath = $stdoutPath
    editorExitCode = $null
    testCount = 0
    packageDllSha256 = $null
    error = $null
}

try {
    New-Item -ItemType Directory -Path $plugin | Out-Null
    Get-ChildItem -LiteralPath $PackageRoot -Force | Copy-Item -Destination $plugin -Recurse -Force
    foreach ($relativePath in $requiredPackageFiles) {
        $sourceHash = (Get-FileHash -LiteralPath (Join-Path $PackageRoot $relativePath) -Algorithm SHA256).Hash
        $copiedHash = (Get-FileHash -LiteralPath (Join-Path $plugin $relativePath) -Algorithm SHA256).Hash
        if ($sourceHash -cne $copiedHash) { throw "Package copy mismatch: $relativePath" }
        if ($relativePath.EndsWith('.dll')) { $result.packageDllSha256 = $copiedHash }
    }
    @{
        FileVersion = 3
        EngineAssociation = ''
        DisableEnginePluginsByDefault = $true
        Plugins = @(
            @{ Name = 'UE427EditorBridge'; Enabled = $true },
            @{ Name = 'Niagara'; Enabled = $true }
        )
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $project -Encoding UTF8

    $editorArguments = @(
        $project, '-unattended', '-nop4', '-nosplash', '-nosound', '-NullRHI',
        '-ExecCmds=Automation RunTests UE427EditorBridge.;Quit',
        "-ReportExportPath=$reportDirectory", "-abslog=$logPath",
        '-stdout', '-FullStdOutLogOutput'
    )
    & $editor @editorArguments > $stdoutPath 2>&1
    $result.editorExitCode = $LASTEXITCODE
    $result.editorExitCode | Set-Content -LiteralPath (Join-Path $runDirectory 'exit-code.txt') -Encoding UTF8
    if ($result.editorExitCode -ne 0) { throw "UE4Editor-Cmd exited with code $($result.editorExitCode)." }
    if (-not (Test-Path -LiteralPath $reportPath -PathType Leaf)) { throw "Automation report missing: $reportPath" }

    $report = Get-Content -LiteralPath $reportPath -Raw | ConvertFrom-Json
    foreach ($counter in @('failed', 'notRun', 'inProcess')) {
        $value = $report.$counter
        if (($value -isnot [int] -and $value -isnot [long]) -or $value -ne 0) {
            throw "Automation report requires integer $counter=0; got '$value'."
        }
    }
    if ($report.tests -isnot [array] -or $report.tests.Count -eq 0) {
        throw 'Automation report must contain a nonempty tests array.'
    }
    $result.testCount = $report.tests.Count
    foreach ($test in $report.tests) {
        if ($test.state -cne 'Success') {
            throw "Automation test did not succeed: $($test.fullTestPath) [$($test.state)]"
        }
        if (-not $test.fullTestPath.StartsWith('UE427EditorBridge.', [StringComparison]::Ordinal)) {
            throw "Unexpected test outside UE427EditorBridge: $($test.fullTestPath)"
        }
    }
    $result.passed = $true
}
catch {
    $result.error = $_.Exception.Message
}
finally {
    $result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $resultPath -Encoding UTF8
    Write-Output "Run directory: $runDirectory"
    Write-Output "Result: $resultPath"
    Write-Output "Automation report: $reportPath"
    Write-Output "Editor log: $logPath"
    Write-Output "Standard output: $stdoutPath"
}

if (-not $result.passed) {
    Write-Error $result.error -ErrorAction Continue
    exit 1
}
Write-Output "PASS: $($result.testCount) tests; editor exit code $($result.editorExitCode)."
exit 0
