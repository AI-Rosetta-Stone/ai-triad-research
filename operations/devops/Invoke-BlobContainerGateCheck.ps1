#Requires -Version 7.0
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Post-deploy gate: verify all 12 blob containers exist (10 on the data plane, the 2 published ones on the management plane).
.DESCRIPTION
    Called by deploy-azure.yml after the Bicep deploy, before traffic switch,
    and by the test-powershell live-Azure probe. Discriminates a definitive
    RBAC denial (403 AuthorizationPermissionMismatch) from an ambiguous
    ContainerNotFound so on-call gets an actionable error. Every unresolved
    non-zero az exit blocks — retry changes WHEN we conclude failure, never
    WHETHER. (t/2718)

    Flakiness hardening (t/3461): `az storage container show --auth-mode login`
    MASKS a transient 403/throttle/token-propagation blip as ContainerNotFound,
    so a blip flips all containers to "not exist" at once and reds a blocking
    suite (2026-09-13 P1; p/331). Ambiguous/transient-class errors are now
    RETRIED with linear backoff; only a definitive RBAC denial fails fast (it
    won't self-heal, and fast failure is what on-call wants). A genuinely-missing
    container simply stays missing across all attempts and still blocks.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $StorageAccount,
    # SYNC WITH main.bicep: analyticsContainer, stagingAnalyticsContainer,
    # userContentContainer, stagingUserContentContainer, communityContainer,
    # stagingCommunityContainer, briefExportsContainer, stagingBriefExportsContainer,
    # topicsContainer, stagingTopicsContainer (t/2178): these TEN are checked on the DATA plane.
    # topicsPublishedContainer and stagingTopicsPublishedContainer are checked on the MANAGEMENT
    # plane (-PublishedContainers): the deploy identity holds no data role on a published
    # container (Security ruling, p/249#320), so it cannot data-read them.
    # Update both if a container is added or removed.
    [string[]] $Containers = @(
        'analytics', 'staging-analytics',
        'user-content', 'staging-user-content',
        'community', 'staging-community',
        'brief-exports', 'staging-brief-exports',
        'topics', 'staging-topics'
    ),
    # Existence-only (management plane: `az storage container-rm show`, covered by the deploy
    # identity's resource-group Contributor). A missing one still fails the gate.
    [string[]] $PublishedContainers = @('topics-published', 'staging-topics-published'),
    # Resource group of the storage account for the management-plane check. Empty = resolved from
    # the account (fail-closed: if it cannot be resolved, the gate throws).
    [string] $ResourceGroup = '',
    # Bounded retry for transient-class errors (masked 403 / throttle / auth blip).
    # A real missing container or real RBAC loss does not self-heal across attempts.
    [int] $MaxAttempts = 3,
    # Linear backoff base (delay = base * attempt). Injectable → 0 in tests.
    [int] $RetryDelaySeconds = 3
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Classify an az stderr string.
#   rbac-denied : definitive 403 (missing role) — DO NOT retry, fail fast.
#   notfound    : ContainerNotFound — AMBIGUOUS (real-missing OR masked transient
#                 403/throttle under --auth-mode login) — retry, then block if it persists.
#   transient   : AuthenticationFailed / throttle / server-busy / timeout — retry.
#   unknown     : unrecognized — retry (conservative) then block.
function Get-AzContainerErrorClass ([string] $AzStderr) {
    if ($AzStderr -match 'AuthorizationPermissionMismatch|AuthorizationFailed|does not have .+permission') {
        return 'rbac-denied'
    }
    if ($AzStderr -match 'ContainerNotFound|ResourceNotFound|The specified container does not exist') {
        return 'notfound'
    }
    if ($AzStderr -match 'AuthenticationFailed|TooManyRequests|429|ServerBusy|503|Service Unavailable|timed out|timeout|temporarily') {
        return 'transient'
    }
    return 'unknown'
}

# Best-effort: is the CURRENT identity holding a Storage Blob Data role on the SA?
# Returns 'present' | 'absent' | 'unknown (<reason>)'. NEVER throws — this is
# diagnostic enrichment for the error line (t/3462), not control flow: it tells
# on-call whether a persistent ContainerNotFound is a MASKED 403 (role present →
# transient/throttle) or a real RBAC regression (role absent). A failure of the
# lookup itself degrades to 'unknown (...)' and is logged; it never blocks or
# unblocks the gate.
function Get-SpBlobRoleState ([string] $StorageAccount) {
    try {
        # Storage Blob Data {Owner, Contributor, Reader} — any grants read.
        $blobRoleDefs = @(
            'b7e6dc6d-f1e8-4753-8033-0f276bb0955b',  # Storage Blob Data Owner
            'ba92f5b4-2d11-453d-a403-e96b0029c9fe',  # Storage Blob Data Contributor
            '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1'   # Storage Blob Data Reader
        )
        # Current identity: an SP login exposes its appId in user.name; a user login the UPN.
        $acct = (az account show --query user.name --output tsv 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or -not $acct) { return 'unknown (identity lookup failed)' }

        # Resolve to a principal objectId — try SP first (CI), then signed-in user.
        $principalId = (az ad sp show --id $acct --query id --output tsv 2>$null | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or -not $principalId) {
            $principalId = (az ad signed-in-user show --query id --output tsv 2>$null | Out-String).Trim()
        }
        if (-not $principalId) { return 'unknown (principal resolve failed)' }

        # SA resource id (name-only resolve works on modern az).
        $saId = (az storage account show --name $StorageAccount --query id --output tsv 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or -not $saId) { return 'unknown (storage-account resolve failed)' }

        # roleAssignments for THIS principal at the SA scope. Use `az rest` — the
        # `az role assignment list --scope <resource-id>` path fails with a spurious
        # MissingSubscription at sub-resource scope (Sage pattern #212).
        $url = "https://management.azure.com$saId/providers/Microsoft.Authorization/roleAssignments?api-version=2022-04-01&`$filter=atScope()"
        $roleDefs = (az rest --method get --url $url --query "value[?properties.principalId=='$principalId'].properties.roleDefinitionId" --output tsv 2>&1 | Out-String).Trim()
        if ($LASTEXITCODE -ne 0) { return 'unknown (roleAssignments query failed)' }

        foreach ($def in $blobRoleDefs) {
            if ($roleDefs -match $def) { return 'present' }
        }
        return 'absent'
    } catch {
        return "unknown (lookup error: $($_.Exception.Message))"
    }
}

if ($Containers.Count -ne 10) {
    throw "Container list sync error: expected 10 data-plane containers, got $($Containers.Count). Update deploy-azure.yml and main.bicep together."
}
if ($PublishedContainers.Count -ne 2) {
    throw "Container list sync error: expected 2 management-plane (published) containers, got $($PublishedContainers.Count). Update deploy-azure.yml and main.bicep together."
}

# Management-plane group needs the account's resource group. Fail closed: no group, no pass.
if (-not $ResourceGroup) {
    $ResourceGroup = (az storage account show --name $StorageAccount --query resourceGroup --output tsv 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $ResourceGroup) {
        throw "Post-deploy blob container check FAILED: could not resolve the resource group of storage account '$StorageAccount' for the management-plane check of the published containers ($($PublishedContainers -join ', ')). Pass -ResourceGroup or check the identity's read access."
    }
}

$RetryableClasses = @('notfound', 'transient', 'unknown')

# Every probe: data plane for $Containers, management plane for $PublishedContainers.
$Probes = @(
    $Containers          | ForEach-Object { [pscustomobject]@{ Name = $_; Plane = 'data' } }
    $PublishedContainers | ForEach-Object { [pscustomobject]@{ Name = $_; Plane = 'management' } }
)

$Failed = @()
foreach ($probe in $Probes) {
    $c = $probe.Name
    $isMgmt = ($probe.Plane -eq 'management')
    $ok = $false
    $lastClass = 'unknown'
    $lastStderr = ''
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        if ($isMgmt) {
            $azOutput = az storage container-rm show --storage-account $StorageAccount -g $ResourceGroup -n $c --output none 2>&1
        } else {
            $azOutput = az storage container show --account-name $StorageAccount --name $c --auth-mode login --output none 2>&1
        }
        if ($LASTEXITCODE -eq 0) {
            $ok = $true
            break
        }
        $lastStderr = ($azOutput | Out-String).Trim()
        $lastClass = Get-AzContainerErrorClass $lastStderr

        if ($lastClass -eq 'rbac-denied') {
            # Definitive 403 — a missing Storage Blob Data role. Won't self-heal;
            # fail fast so on-call fixes RBAC instead of waiting out retries.
            Write-Host "::error::RBAC DENIED on blob container '$c' — SP lacks a Storage Blob Data role on $StorageAccount (definitive 403 AuthorizationPermissionMismatch; NOT retried). Diagnose: az rest --method get --url https://management.azure.com/<sa-resource-id>/providers/Microsoft.Authorization/roleAssignments?api-version=2022-04-01&`$filter=atScope()"
            break
        }

        if (($attempt -lt $MaxAttempts) -and ($RetryableClasses -contains $lastClass)) {
            $delay = $RetryDelaySeconds * $attempt
            Write-Host "  [retry $attempt/$MaxAttempts] '$c' transient-class error ($lastClass) — retrying in ${delay}s. (ContainerNotFound under --auth-mode login can be a MASKED 403/throttle, not deletion.)"
            if ($delay -gt 0) { Start-Sleep -Seconds $delay }
            continue
        }
        break  # non-retryable, or attempts exhausted
    }

    if (-not $ok) {
        # Emit the final actionable error (retries exhausted or non-retryable).
        switch ($lastClass) {
            'rbac-denied' { }  # already emitted above (fail-fast branch)
            'notfound' {
              if ($isMgmt) {
                # Management plane is not subject to the masked-403 ambiguity of --auth-mode login:
                # NotFound here means the container resource is not in the account. Separate message.
                Write-Host "::error::Published blob container '$c' NOT FOUND on the management plane after $MaxAttempts attempt(s) (storageAccount=$StorageAccount, resourceGroup=$ResourceGroup; az storage container-rm show). The template did not create it, or it was deleted: $lastStderr"
              } else {
                # Best-effort role-state read so the log line alone distinguishes a
                # masked 403 (role present) from a real RBAC regression (role absent).
                $roleState = Get-SpBlobRoleState -StorageAccount $StorageAccount
                $hint = switch -Regex ($roleState) {
                    '^present' { 'role PRESENT --> likely a transient MASKED 403/throttle that did not self-heal (or a genuinely missing container); investigate throttle/propagation + container existence, NOT RBAC.' }
                    '^absent'  { 'role ABSENT --> likely an RBAC regression MASKED as ContainerNotFound; grant the SP a Storage Blob Data role on the SA.' }
                    default    { 'role state UNKNOWN (best-effort lookup unavailable); check BOTH container existence AND SP RBAC.' }
                }
                Write-Host "::error::Blob container '$c' unreadable after $MaxAttempts attempt(s) (storageAccount=$StorageAccount). az returned ContainerNotFound — under --auth-mode login this may be a MASKED 403/throttle, NOT necessarily deletion. SP Blob-Data role on ${StorageAccount}: $roleState — $hint"
              }
            }
            'transient' {
                Write-Host "::error::Blob container '$c' unreadable after $MaxAttempts attempt(s) — transient-class az error that did not clear (storageAccount=$StorageAccount): $lastStderr"
            }
            default {
                Write-Host "::error::Blob container '$c' check failed after $MaxAttempts attempt(s) — unexpected az error (storageAccount=$StorageAccount): $lastStderr"
            }
        }
        $Failed += $c  # Every unresolved container blocks (t/2718 must-hold)
    } else {
        Write-Host "  [OK] $c"
    }
}

if ($Failed.Count -gt 0) {
    throw "Post-deploy blob container check FAILED: $($Failed.Count) container(s) missing or inaccessible after retries — $($Failed -join ', ')"
}
Write-Host "All $($Probes.Count) blob containers verified ($($Containers.Count) data-plane, $($PublishedContainers.Count) management-plane)."
