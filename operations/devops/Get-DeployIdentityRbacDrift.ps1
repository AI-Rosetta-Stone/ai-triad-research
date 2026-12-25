# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Impure bridge for the t/4397 deploy-identity RBAC drift check.
.DESCRIPTION
    Queries the live `az role assignment list` for github-ai-triad-deploy and evaluates drift via
    the pure Get-DeployIdentityRbacDriftVerdict predicate against the checked-in manifest
    (deploy-identity-rbac-manifest.json). Detection only -- never grants, revokes, or otherwise
    mutates any role assignment.
.PARAMETER RgScope
    The resource group's full ARM scope, e.g.
    /subscriptions/<sub>/resourceGroups/ai-triad. No default -- a stale default would silently
    compare against the wrong subscription/RG if either ever changes.
#>

[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $RgScope,

    # The az to call; a test passes a stand-in.
    [string] $Az = 'az'
)

Set-StrictMode -Version Latest

. (Join-Path $PSScriptRoot 'DeployIdentityRbacDriftVerdict.ps1')

$manifestPath = Join-Path $PSScriptRoot 'deploy-identity-rbac-manifest.json'
$manifest = Get-Content $manifestPath -Raw | ConvertFrom-Json

# The subscription comes from the scope, so another `az account set` on this machine can't make every grant read as missing (t/3312).
$subscription = if ($RgScope -match '^/subscriptions/([^/]+)/') { $Matches[1] } else { throw "Get-DeployIdentityRbacDrift: Goal: compare role assignments. Problem: -RgScope '$RgScope' names no subscription. Location: Get-DeployIdentityRbacDrift.ps1. Next Steps: pass /subscriptions/<id>/resourceGroups/<name>." }
$liveJson = $null
$problem = ''
try {
    $out = @(& $Az role assignment list --assignee $manifest.principalAppId --subscription $subscription --all -o json 2>&1)
    $problem = (@($out | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] }) -join ' ').Trim()
    if ($LASTEXITCODE -eq 0) { $liveJson = (@($out | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }) -join "`n").Trim() }
    elseif (-not $problem) { $problem = "exit $LASTEXITCODE" }
} catch { $problem = $_.Exception.Message }

if (-not $liveJson -or -not $liveJson.StartsWith('[')) {
    Write-Warning "WARN: deploy identity role assignments could not be read: $problem"
    return [pscustomobject]@{
        Violations = @()
        ShouldAct  = $false
        QueryError = "az role assignment list gave no list for '$($manifest.principalAppId)': $problem -- refusing to report a clean zero. Location: Get-DeployIdentityRbacDrift.ps1. Next Steps: check ``az account show`` for this user, then run it again."
    }
}

$liveParsed = $liveJson | ConvertFrom-Json
$live = @($liveParsed | ForEach-Object { [pscustomobject]@{ roleDefinitionName = $_.roleDefinitionName; scope = $_.scope } })

$verdict = Get-DeployIdentityRbacDriftVerdict -Expected $manifest.expectedAssignments -Live $live -RgScope $RgScope
[pscustomobject]@{
    Violations = $verdict.Violations
    ShouldAct  = $verdict.ShouldAct
    QueryError = $null
}
