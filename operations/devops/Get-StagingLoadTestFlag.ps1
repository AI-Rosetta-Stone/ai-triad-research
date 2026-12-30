<#
.SYNOPSIS
    t/3717: reads from the live staging app whether it is load-test sized.

.DESCRIPTION
    main.bicep gives staging maxReplicas 3 with stagingLoadTestSize on and 1 with it off. The env
    sync and the check after a deploy need the same answer, so that MAX_REPLICAS matches the copies
    that can run. Any other maxReplicas fails: a guess would split the usage limits wrongly.

.OUTPUTS
    [bool] $true for load-test size (3), $false for ordinary size (1).
#>
[CmdletBinding()]
param(
    [string]$AppName       = 'taxonomy-editor-staging',
    [string]$ResourceGroup = 'ai-triad'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$max = az containerapp show --name $AppName -g $ResourceGroup --query 'properties.template.scale.maxReplicas' -o tsv
$exit = $LASTEXITCODE
$value = "$max".Trim()
if ($exit -eq 0 -and $value -eq '3') { return $true }
if ($exit -eq 0 -and $value -eq '1') { return $false }

throw "Goal: tell whether staging is load-test sized (t/3717)`nProblem: $AppName maxReplicas read as '$value' (az exit $exit); expected 3 (load test) or 1 (ordinary)`nLocation: operations/devops/Get-StagingLoadTestFlag.ps1`nResolve: set the app's maxReplicas to 1, or to 3 for a load test, then re-run."
