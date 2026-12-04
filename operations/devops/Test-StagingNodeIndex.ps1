#Requires -Version 7.0
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Staging-only deploy check (t/1073, t/1072 step 2): a staging /health whose nodeSourceIndexEntryCount is 0 or missing means the
    staging data is empty, and the deploy must say so instead of promoting it silently.
.DESCRIPTION
    Reads {BaseUrl}/health from the 0%-traffic staging revision and judges nodeSourceIndexEntryCount (taxonomy-editor/src/server/routes/meta.ts):
      ok      -> a number greater than 0 (read from /health, never a hard-coded count)
      not ok  -> 0, null (no index built yet), missing, not a number, or /health unreadable (fail closed)

    -Mode picks what "not ok" does:
      warn (default) -> a ::warning:: line that says it is warn-only and why, exit 0. The default until the staging seed (t/1072 step 1)
                        is in, because the assertion would otherwise fail every staging deploy.
      fail           -> an ::error:: line and exit 1 (the staging workflow's failure() rollback runs).
    The deploy-staging.yml step reads the mode from the repository variable STAGING_NODE_INDEX_MODE (unset = warn): flip it to `fail`
    once the seed has landed. No code change is needed.

    Staging only: this script is called from deploy-staging.yml and nowhere else, so prod is not affected.
.PARAMETER BaseUrl
    The staging revision's base URL.
.PARAMETER Mode
    warn (default) or fail.
.PARAMETER HealthJson
    A /health body to judge instead of fetching one (tests).
.PARAMETER TimeoutSec
    The /health request timeout. Default 30.
#>
[CmdletBinding()]
param(
    [string] $BaseUrl = '',
    [ValidateSet('warn', 'fail')] [string] $Mode = 'warn',
    [string] $HealthJson = '',
    [int] $TimeoutSec = 30
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot '..' '..' 'scripts' 'AITriad' 'Private' 'New-ActionableError.ps1')

function Get-StagingNodeIndexVerdict {
    # PURE. { Ok; Reason } for a parsed /health body (or $null when /health could not be read).
    param($Health)
    if ($null -eq $Health) { return [pscustomobject]@{ Ok = $false; Reason = '/health could not be read' } }
    $prop = $Health.PSObject.Properties['nodeSourceIndexEntryCount']
    if (-not $prop) { return [pscustomobject]@{ Ok = $false; Reason = 'nodeSourceIndexEntryCount is missing from /health' } }
    $v = $prop.Value
    if ($null -eq $v) { return [pscustomobject]@{ Ok = $false; Reason = 'nodeSourceIndexEntryCount is null (the node source index has not been built)' } }
    $n = 0
    if (-not ($v -is [int] -or $v -is [long] -or $v -is [double]) -or -not [double]::TryParse([string]$v, [ref]$n)) {
        return [pscustomobject]@{ Ok = $false; Reason = "nodeSourceIndexEntryCount is not a number ($v)" }
    }
    if ($n -le 0) { return [pscustomobject]@{ Ok = $false; Reason = "nodeSourceIndexEntryCount is $n (staging data is empty)" } }
    [pscustomobject]@{ Ok = $true; Reason = "nodeSourceIndexEntryCount is $n" }
}

# Dot-sourced by tests: define the function only.
if ($MyInvocation.InvocationName -eq '.') { return }

$health = $null
if ($HealthJson) {
    try { $health = $HealthJson | ConvertFrom-Json } catch { Write-Warning "Test-StagingNodeIndex: the supplied health JSON did not parse: $($_.Exception.Message)" }
}
elseif ($BaseUrl) {
    try { $health = Invoke-RestMethod -Uri "$($BaseUrl.TrimEnd('/'))/health" -TimeoutSec $TimeoutSec -ErrorAction Stop }
    catch { Write-Warning "Test-StagingNodeIndex: GET /health failed: $($_.Exception.Message)" }
}
else {
    New-ActionableError -Goal 'Check the staging node source index' -Problem 'neither -BaseUrl nor -HealthJson was given' -Location 'Test-StagingNodeIndex.ps1' -NextSteps @('Pass -BaseUrl <staging revision URL>') -Throw
}

$verdict = Get-StagingNodeIndexVerdict -Health $health
if ($verdict.Ok) {
    Write-Host "Staging node source index: $($verdict.Reason) (ok)"
    exit 0
}
if ($Mode -eq 'fail') {
    Write-Host "::error::Staging node source index check failed: $($verdict.Reason). NOT promoting. (t/1073; mode=fail)"
    exit 1
}
Write-Host "::warning::Staging node source index check (WARN ONLY, mode=warn until the staging seed lands, t/1072): $($verdict.Reason). Set the repository variable STAGING_NODE_INDEX_MODE=fail to make this block the deploy."
exit 0
