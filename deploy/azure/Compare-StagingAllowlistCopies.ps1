# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Hash-compare the two copies of STAGING's admin allowlist (file share and blob), under a named grant it removes itself (t/2429).
.DESCRIPTION
    Rule 2 of runbooks/state-store-phase-flip.md. Staging only; every name below is fixed, there is nothing to point elsewhere.

    It grants the signed-in user a read role on ONE blob container (staging-user-content) and ONE file share (taxonomy-data-staging),
    reads the two copies in memory with REST GETs, prints for each only: present/absent, SHA-256, last-modified, then
    `identical: yes|no`, and removes both grants in a `finally`. It never prints or writes content, and never writes to storage.

    Before running: post the grant on t/2429 (role, principal, both scopes, expiry). After: post the output and the role read-back.
    It refuses to start when the signed-in user already holds a role at either scope, so it can only remove what it made.
.EXAMPLE
    ./deploy/azure/Compare-StagingAllowlistCopies.ps1
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..' '..' 'scripts' 'AITriad' 'Private' 'New-ActionableError.ps1')

$ResourceGroup = 'ai-triad'
$Account = 'staitriadkvwl3nywge4iw'
$Container = 'staging-user-content'
$Share = 'taxonomy-data-staging'
$BlobUri = "https://$Account.blob.core.windows.net/$Container/site-state/admin-allowlist/current.json"
$FileUri = "https://$Account.file.core.windows.net/$Share/admin/admin-allowlist.json"

function Stop-Compare {
    param([string]$Problem, [string[]]$NextSteps)
    New-ActionableError -Goal 'Compare the two copies of the staging admin allowlist' -Problem $Problem `
        -Location 'deploy/azure/Compare-StagingAllowlistCopies.ps1' -NextSteps $NextSteps -Throw
}

function Invoke-Az {
    $out = & az @args 2>$null
    if ($LASTEXITCODE -ne 0) {
        Stop-Compare -Problem "az $($args[0..2] -join ' ') exited $LASTEXITCODE" -NextSteps 'Run `az login` and check the subscription', 'Run the command by hand to see its message'
    }
    $out
}

function Get-Grant {
    param([string]$Scope)
    # Names listed and counted here, not with a JMESPath length(): az.cmd mangles the parentheses.
    $json = Invoke-Az role assignment list --assignee $script:PrincipalId --scope $Scope -o json
    @(($json | Out-String | ConvertFrom-Json) | Where-Object { $_.scope -eq $Scope })
}

function Remove-Grant {
    param([string]$Scope, [string]$Role)
    for ($i = 1; $i -le 10; $i++) {
        try {
            if (@(Get-Grant $Scope).Count -eq 0 -and $i -gt 1) { return $true }
            Invoke-Az role assignment delete --assignee $script:PrincipalId --role $Role --scope $Scope | Out-Null
            if (@(Get-Grant $Scope).Count -eq 0) { return $true }
        } catch {
            Write-Warning "Removing '$Role' failed (try $i of 10): $($_.Exception.Message)"
        }
        Start-Sleep -Seconds 6
    }
    $false
}

# Bytes in memory only. A new grant takes up to a few minutes to apply, so 403 is retried.
function Read-Copy {
    param([string]$Label, [string]$Uri, [hashtable]$ExtraHeaders)
    $headers = @{ Authorization = "Bearer $script:Token"; 'x-ms-version' = '2022-11-02' } + $ExtraHeaders
    for ($i = 1; $i -le 30; $i++) {
        $r = Invoke-WebRequest -Uri $Uri -Headers $headers -SkipHttpErrorCheck
        if ($r.StatusCode -eq 200) {
            $sha = [System.Security.Cryptography.SHA256]::HashData($r.RawContentStream.ToArray())
            return [pscustomobject]@{ Label = $Label; Hash = [Convert]::ToHexString($sha).ToLowerInvariant(); Modified = "$($r.Headers['Last-Modified'])" }
        }
        if ($r.StatusCode -eq 404) { return [pscustomobject]@{ Label = $Label; Hash = 'absent'; Modified = '-' } }
        if ($r.StatusCode -ne 403) { Stop-Compare -Problem "Reading the $Label copy returned HTTP $($r.StatusCode)" -NextSteps 'Check the path and the account firewall', 'Ask ServerStorage whether the path changed' }
        Start-Sleep -Seconds 10
    }
    Stop-Compare -Problem "Reading the $Label copy still returned 403 after 5 minutes" -NextSteps 'Check the role list at the scope', 'Run again'
}

$sub = Invoke-Az account show --query id -o tsv
$script:PrincipalId = Invoke-Az ad signed-in-user show --query id -o tsv
$accountId = "/subscriptions/$sub/resourceGroups/$ResourceGroup/providers/Microsoft.Storage/storageAccounts/$Account"
$grants = @(
    @{ Scope = "$accountId/blobServices/default/containers/$Container"; Role = 'Storage Blob Data Reader' }
    @{ Scope = "$accountId/fileServices/default/fileshares/$Share"; Role = 'Storage File Data Privileged Reader' }
)
foreach ($g in $grants) {
    if (@(Get-Grant $g.Scope).Count -ne 0) {
        Stop-Compare -Problem "The signed-in user already holds a role at $($g.Scope)" -NextSteps 'Find the ticket that made it and remove it there first', 'This script only removes what it made'
    }
}

$made = [System.Collections.Generic.List[hashtable]]::new()
try {
    foreach ($g in $grants) {
        $made.Add($g) # before the create: a create that failed half way is removed too
        Invoke-Az role assignment create --assignee-object-id $script:PrincipalId --assignee-principal-type User --role $g.Role --scope $g.Scope -o none
    }
    $script:Token = Invoke-Az account get-access-token --resource https://storage.azure.com/ --query accessToken -o tsv
    $file = Read-Copy -Label 'file' -Uri $FileUri -ExtraHeaders @{ 'x-ms-file-request-intent' = 'backup' }
    $blob = Read-Copy -Label 'blob' -Uri $BlobUri -ExtraHeaders @{}
    foreach ($c in $file, $blob) { Write-Output "$($c.Label): sha256=$($c.Hash) last-modified=$($c.Modified)" }
    Write-Output "identical: $(if ($file.Hash -eq $blob.Hash) { 'yes' } else { 'no' })"
} finally {
    $script:Token = $null
    $left = @($made | Where-Object { -not (Remove-Grant -Scope $_.Scope -Role $_.Role) })
    foreach ($g in $grants) { Write-Output "roles left at $($g.Scope -replace '.*/default/', ''): $(@(Get-Grant $g.Scope).Count)" }
    if ($left.Count -ne 0) {
        Stop-Compare -Problem "A grant could not be removed: $(($left | ForEach-Object Scope) -join ', ')" -NextSteps 'Remove it by hand with az role assignment delete NOW', 'Post the role list on t/2429'
    }
}
