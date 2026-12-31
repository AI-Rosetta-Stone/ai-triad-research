# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Resolve a built commit's per-SHA image tag to its immutable @sha256:<digest> ref (t/3679).
.DESCRIPTION
    The deploy-by-digest handoff (t/3679 deploy-by-digest, conditions 2 + 4 + 7): container.yml
    pushes a PERMANENT `sha-<commit>` tag for every built image (condition 1). This script resolves
    that tag -> the immutable digest, so the ACA revision is pinned to content-addressed bytes and a
    pod recycle re-pulls IDENTICAL bytes — never a mutated :latest (the t/3679 recycle-swap hazard).

    FAIL-CLOSED (condition 4): an empty/invalid Sha, no image tagged `sha-<Sha>`, or an ambiguous
    match (>1 distinct digest for a short-SHA prefix) is a TERMINATING actionable error — the deploy
    ABORTS rather than falling back to :latest or an empty ref. Resolution is from the per-SHA tag
    (the TESTED artifact), NEVER from :latest (condition 2).

    STRUCTURE: the pure matcher `Resolve-ImageDigestFromImages` does the logic on an in-memory image
    list (no I/O) and is Pester-tested both-arms (tests/ResolveImageDigest.Tests.ps1) — the co-located
    single source its test and this script share (t/3010 pattern). The guarded impure entrypoint below
    performs the GHCR query (Get-TaxEditorImage) only when the file is INVOKED, not when dot-sourced,
    so a test can dot-source it and exercise the pure function directly.
.PARAMETER Sha
    The commit SHA to deploy — the SAME value passed to the build (Invoke-ContainerBuild.ps1 -Sha).
    Full SHA recommended; a >=7-char prefix is tolerated but must be unambiguous.
.PARAMETER Package
    GHCR package in owner/name form. Default: ai-rosetta-stone/taxonomy-editor.
.PARAMETER Registry
    Container registry host. Default: ghcr.io.
.PARAMETER Last
    Number of GHCR versions to scan. Default: 100.
.PARAMETER GitHubOutput
    When set (invoked path only), append `image_ref=` and `digest=` to $env:GITHUB_OUTPUT.
.EXAMPLE
    ./Resolve-ImageDigest.ps1 -Sha 30281107abc... -GitHubOutput
#>
[CmdletBinding()]
param(
    [Parameter()][string]$Sha,
    [string]$Package  = 'ai-rosetta-stone/taxonomy-editor',
    [string]$Registry = 'ghcr.io',
    [ValidateRange(1, 100)][int]$Last = 100,
    [switch]$GitHubOutput
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Canonical actionable-error helper (Private to the module; dot-sourced so it is available in this
# script's scope AND when a test dot-sources this file). Never a bare `throw` (root AGENTS.md).
. (Join-Path $PSScriptRoot '..' '..' 'scripts' 'AITriad' 'Private' 'New-ActionableError.ps1')

function Resolve-ImageDigestFromImages {
    <#
    .SYNOPSIS
        PURE: match a commit SHA against a list of GHCR images and return its immutable @sha256 ref.
    .DESCRIPTION
        No I/O. Given candidate images (each with a .Tags string[] and a .Digest 'sha256:...' — the
        GhcrImage shape from Get-TaxEditorImage), find the one tagged `sha-<Sha>` (exact, or a
        `sha-<Sha>...` prefix for short-SHA tolerance) and return its digest ref. Fail-closed on
        empty/invalid/not-found/ambiguous — the failing arms condition 4 requires.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][AllowEmptyString()][string]$Sha,
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Images,
        [string]$Package  = 'ai-rosetta-stone/taxonomy-editor',
        [string]$Registry = 'ghcr.io'
    )
    $ImageName = "$Registry/$Package"

    # ── Arm 1: empty SHA — refuse to default to :latest (condition 2) ──
    if ([string]::IsNullOrWhiteSpace($Sha)) {
        New-ActionableError -Goal 'Resolve the deploy image to an immutable digest (t/3679)' `
            -Problem 'No commit SHA was provided — refusing to default to :latest (condition 2: the deploy never resolves from the mutable tag).' `
            -Location 'operations/devops/Resolve-ImageDigest.ps1' `
            -NextSteps @(
                'Pass -Sha <commit> — the SAME sha passed to the build (Invoke-ContainerBuild.ps1 -Sha <commit>).',
                'deploy-azure.yml: set the workflow `sha` input. deploy-staging.yml: derives it from the triggering run.'
            ) -ErrorType 'EmptyShaInput' -Throw
    }

    # Hardening: a SHA is hex only. Reject anything else so a `sha-$Sha*` wildcard match can't be
    # abused and a typo fails loud rather than matching unintended tags.
    if ($Sha -notmatch '^[0-9a-fA-F]{7,40}$') {
        New-ActionableError -Goal "Resolve image for commit '$Sha' to an immutable digest (t/3679)" `
            -Problem "The SHA '$Sha' is not a valid hex commit SHA (7-40 hex chars)." `
            -Location 'operations/devops/Resolve-ImageDigest.ps1' `
            -NextSteps @('Pass a valid git commit SHA (the full 40-char SHA is safest).') `
            -ErrorType 'InvalidShaInput' -Throw
    }

    $Tag = "sha-$Sha"
    # Candidates: only `sha-` tags — NEVER :latest (condition 2). Prefix match tolerates a short SHA.
    $Matches = @($Images | Where-Object {
        $Tags = @($_.Tags)
        @($Tags | Where-Object { $_ -like "sha-$Sha*" }).Count -gt 0
    })
    $Digests = @($Matches | ForEach-Object { $_.Digest } | Sort-Object -Unique)

    # ── Arm 2: not found — the commit was never built (or its per-SHA tag was pruned) ──
    if ($Digests.Count -eq 0) {
        New-ActionableError -Goal "Resolve image for commit $Sha to an immutable digest (t/3679)" `
            -Problem "No GHCR image is tagged '$Tag'. The commit was never built, or its per-SHA tag does not exist." `
            -Location 'operations/devops/Resolve-ImageDigest.ps1' `
            -NextSteps @(
                "Build it first: Invoke-ContainerBuild.ps1 -Sha $Sha",
                "Verify the tag exists: Get-TaxEditorImage -Last 100 | Where-Object { `$_.Tags -contains '$Tag' }"
            ) -ErrorType 'ImageTagNotFound' -Throw
    }

    # ── Arm 3: ambiguous — a short-SHA prefix matched >1 distinct build ──
    if ($Digests.Count -gt 1) {
        New-ActionableError -Goal "Resolve image for commit $Sha to an immutable digest (t/3679)" `
            -Problem "Ambiguous: '$Sha' matches $($Digests.Count) distinct digests ($($Digests -join ', ')) — a short-SHA prefix hit multiple builds." `
            -Location 'operations/devops/Resolve-ImageDigest.ps1' `
            -NextSteps @('Pass the FULL 40-char commit SHA to disambiguate.') `
            -ErrorType 'AmbiguousShaMatch' -Throw
    }

    # ── Success: exactly one digest — return the immutable, content-addressed ref ──
    $Digest = $Digests[0]
    if ([string]::IsNullOrWhiteSpace($Digest) -or $Digest -notmatch '^sha256:[0-9a-f]{64}$') {
        New-ActionableError -Goal "Resolve image for commit $Sha to an immutable digest (t/3679)" `
            -Problem "The matched image's digest is missing or malformed ('$Digest') — cannot pin an unverifiable ref." `
            -Location 'operations/devops/Resolve-ImageDigest.ps1' `
            -NextSteps @('Re-query GHCR; if the version has no digest, rebuild the image.') `
            -ErrorType 'MalformedDigest' -Throw
    }
    [pscustomobject]@{
        Sha      = $Sha
        Tag      = $Tag
        Digest   = $Digest
        ImageRef = "$ImageName@$Digest"
    }
}

function Assert-ImageProvenance {
    <#
    .SYNOPSIS
        Require the resolved image's build attestation from container.yml on main (t/3890).
    .DESCRIPTION
        Runs `gh attestation verify` on the digest before it is pinned. Fail-closed: a failed check
        and a check that cannot run both refuse. Needs GH_TOKEN with attestations: read in a workflow.
    .PARAMETER Verify
        Test seam: takes the image ref, returns @{ ExitCode; Output }. Default runs gh.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ImageRef,
        [string]$Repository = 'AI-Rosetta-Stone/ai-triad-research',
        [string]$SourceRef  = 'refs/heads/main',
        [scriptblock]$Verify
    )
    if (-not $Verify) {
        $Verify = {
            param($Ref)
            $Out = & gh attestation verify "oci://$Ref" --repo $Repository `
                --signer-workflow "$Repository/.github/workflows/container.yml" --source-ref $SourceRef 2>&1
            @{ ExitCode = $LASTEXITCODE; Output = ($Out | Out-String) }
        }
    }
    $Failure = $null
    try {
        $Check = & $Verify $ImageRef
        if ($null -eq $Check -or $null -eq $Check.ExitCode) { $Failure = 'the check returned no result' }
        elseif ($Check.ExitCode -ne 0) { $Failure = "gh exited $($Check.ExitCode): $("$($Check.Output)".Trim())" }
    }
    catch { $Failure = "the check could not run: $($_.Exception.Message)" }

    if ($Failure) {
        New-ActionableError -Goal "Confirm $ImageRef was built by container.yml from $SourceRef (t/3890)" `
            -Problem "Refusing to deploy an image whose origin is not confirmed: $Failure" `
            -Location 'operations/devops/Resolve-ImageDigest.ps1' `
            -NextSteps @(
                'Rebuild the commit with Invoke-ContainerBuild.ps1 (it runs container.yml from main), then deploy again.',
                'If gh could not reach GitHub or the registry, retry; do not bypass the check.'
            ) -ErrorType 'ImageProvenanceUnverified' -Throw
    }
    Write-Host "Attestation verified: built by container.yml from $SourceRef."
}

function Get-ImageRevisionLabel {
    <#
    .SYNOPSIS
        Read org.opencontainers.image.revision from the image at this digest (t/3931).
    .DESCRIPTION
        Anonymous registry read (the package is public): index -> linux/amd64 manifest -> config blob.
        Everything below the digest is content-addressed. Throws on any failed read.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ImageRef)

    $Registry, $Rest = $ImageRef -split '/', 2
    $Repo, $Digest   = $Rest -split '@', 2
    $Accept = 'application/vnd.oci.image.index.v1+json,application/vnd.oci.image.manifest.v1+json,' +
              'application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.docker.distribution.manifest.v2+json'
    $Read = {
        param($Uri, $Headers)
        $Content = (Invoke-WebRequest -Uri $Uri -Headers $Headers -TimeoutSec 60).Content
        if ($Content -is [byte[]]) { $Content = [System.Text.Encoding]::UTF8.GetString($Content) }
        $Content | ConvertFrom-Json -AsHashtable
    }
    $Token   = (& $Read "https://$Registry/token?scope=repository:$($Repo):pull" @{})['token']
    $Headers = @{ Authorization = "Bearer $Token"; Accept = $Accept }
    $Base    = "https://$Registry/v2/$Repo"

    $Manifest = & $Read "$Base/manifests/$Digest" $Headers
    if ($Manifest.ContainsKey('manifests')) {
        $Child = @($Manifest['manifests'] | Where-Object { $_['platform']['os'] -eq 'linux' -and $_['platform']['architecture'] -eq 'amd64' })
        if ($Child.Count -ne 1) { throw "expected one linux/amd64 manifest, found $($Child.Count)" }
        $Manifest = & $Read "$Base/manifests/$($Child[0]['digest'])" $Headers
    }
    $Config = & $Read "$Base/blobs/$($Manifest['config']['digest'])" $Headers
    $Config['config']['Labels']['org.opencontainers.image.revision']
}

function Assert-ImageRevision {
    <#
    .SYNOPSIS
        Require the image to have been built from the commit being deployed (t/3931).
    .DESCRIPTION
        The attestation says which workflow built the image, not which commit. The revision label does, so it
        must be a full SHA that matches -Sha. Fail-closed: a missing label or a failed read refuses.
    .PARAMETER ReadRevision
        Test seam: takes the image ref, returns the label.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ImageRef,
        [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{7,40}$')][string]$Sha,
        [scriptblock]$ReadRevision = { param($Ref) Get-ImageRevisionLabel -ImageRef $Ref }
    )
    $Failure = $null
    try {
        $Revision = "$(& $ReadRevision $ImageRef)"
        if ($Revision -notmatch '^[0-9a-f]{40}$') { $Failure = "its revision label is not a full commit SHA ('$Revision')" }
        elseif (-not $Revision.StartsWith($Sha, [System.StringComparison]::OrdinalIgnoreCase)) { $Failure = "it was built from $Revision" }
    }
    catch { $Failure = "its revision label could not be read: $($_.Exception.Message)" }

    if ($Failure) {
        New-ActionableError -Goal "Confirm $ImageRef was built from commit $Sha (t/3931)" `
            -Problem "Refusing to deploy an image that does not match the commit: $Failure" `
            -Location 'operations/devops/Resolve-ImageDigest.ps1' `
            -NextSteps @(
                "Rebuild the commit with Invoke-ContainerBuild.ps1 -Sha $Sha, then deploy again.",
                'If the registry could not be read, retry; do not bypass the check.'
            ) -ErrorType 'ImageRevisionMismatch' -Throw
    }
    Write-Host "Revision label verified: built from $Revision."
}

# ── Impure entrypoint — runs ONLY when the file is invoked, not when dot-sourced (tests dot-source) ──
if ($MyInvocation.InvocationName -ne '.') {
    Import-Module (Join-Path $PSScriptRoot '..' '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force
    $Images = @(Get-TaxEditorImage -Last $Last -Package $Package)
    $Result = Resolve-ImageDigestFromImages -Sha $Sha -Images $Images -Package $Package -Registry $Registry
    Assert-ImageProvenance -ImageRef $Result.ImageRef
    Assert-ImageRevision -ImageRef $Result.ImageRef -Sha $Sha
    if ($GitHubOutput -and $env:GITHUB_OUTPUT) {
        Add-Content -Path $env:GITHUB_OUTPUT -Value "image_ref=$($Result.ImageRef)"
        Add-Content -Path $env:GITHUB_OUTPUT -Value "digest=$($Result.Digest)"
    }
    Write-Host "Resolved commit $($Result.Sha) -> $($Result.ImageRef)"
    $Result
}
