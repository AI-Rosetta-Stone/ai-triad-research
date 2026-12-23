# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Alert when the committed source_evidence_index.json differs from a rebuild of it (t/3003).
.DESCRIPTION
    Nothing else notices when this derived index is out of date (it was stale after data#205, and before that for months, t/1083).
    Rebuilds it with scripts/build-evidence-index.py from the COMMITTED trees at HEAD of the data and sources repos, and compares SHA-256.
    Alert-only: it writes nothing to the corpus and blocks no PR.

    Verdicts (operations/devops/GateVerdict.ps1):
      PASS             the committed file equals the rebuild; or it differs, but for no longer than -GraceHours (the gap between a
                       summary change and its rebuild PR).
      FAIL             it has differed for longer than that: one `data-compliance` issue in the data repo is opened, or updated.
      GATE-UNREADABLE  an input could not be read, or the build failed. No verdict: the index is NOT reported as current.

    "Stale since" is the earliest commit, after the index's own last commit, that changed something the builder reads (data summaries,
    sources metadata.json, the builder or the legacy-chunk manifest). With no such commit (the index was rebuilt from older inputs), it is
    the index's own commit.

    Exit 0 on PASS and FAIL (the issue carries the alert). Exit 1 on GATE-UNREADABLE, or when the issue could not be written.
.EXAMPLE
    ./operations/devops/Test-EvidenceIndexFreshness.ps1 -DataRepo ../ai-triad-data -SourcesRepo ../ai-triad-sources
.EXAMPLE
    ./operations/devops/Test-EvidenceIndexFreshness.ps1 -DataRepo ../ai-triad-data -SourcesRepo ../ai-triad-sources -NoIssue
#>
[CmdletBinding()]
param(
    [string]$DataRepo,
    [string]$SourcesRepo,
    [string]$CodeRoot = (Join-Path $PSScriptRoot '..' '..'),
    [double]$GraceHours = 24,
    [string]$IssueRepo = 'AI-Rosetta-Stone/ai-triad-data',
    [switch]$NoIssue
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'GateVerdict.ps1')

$script:IndexPath = 'taxonomy/Origin/source_evidence_index.json'
$script:IssueTitle = 'Data boundary: source_evidence_index.json is stale'
$script:IssueLabel = 'data-compliance'
$script:BuilderPaths = 'scripts/build-evidence-index.py', 'docs/specs/source-identity-legacy-chunks.json'

function Get-EvidenceIndexVerdict {
    <#
    .SYNOPSIS
        PURE. The verdict and what to do about the alarm issue: @{ Verdict; Action = 'open'|'close'|'none'; Reason }.
    #>
    [CmdletBinding()]
    param(
        [AllowNull()][AllowEmptyString()][string]$CommittedSha,
        [AllowNull()][AllowEmptyString()][string]$BuiltSha,
        [Nullable[datetimeoffset]]$StaleSince,
        [Parameter(Mandatory)][datetimeoffset]$Now,
        [double]$GraceHours = 24,
        [AllowNull()][AllowEmptyString()][string]$ReadError
    )
    if ($ReadError -or -not $CommittedSha -or -not $BuiltSha) {
        $why = if ($ReadError) { $ReadError } else { 'no SHA-256 for the committed or the rebuilt index' }
        return [pscustomobject]@{ Verdict = 'GATE-UNREADABLE'; Action = 'none'; Reason = "could not check: $why" }
    }
    if ($CommittedSha -eq $BuiltSha) {
        return [pscustomobject]@{ Verdict = 'PASS'; Action = 'close'; Reason = "the committed index equals a rebuild (sha256 $BuiltSha)" }
    }
    if ($null -eq $StaleSince) {
        return [pscustomobject]@{ Verdict = 'GATE-UNREADABLE'; Action = 'none'; Reason = 'could not check: the index differs from a rebuild and no commit time says since when' }
    }
    $hours = [math]::Round(($Now - $StaleSince).TotalHours, 1)
    $shas = "committed sha256 $CommittedSha, rebuilt sha256 $BuiltSha"
    if (($Now - $StaleSince).TotalHours -le $GraceHours) {   # the unrounded age: 24 h 1 min is over
        return [pscustomobject]@{ Verdict = 'PASS'; Action = 'none'; Reason = "differs for $hours h, within the $GraceHours h allowed for the rebuild PR; $shas" }
    }
    [pscustomobject]@{ Verdict = 'FAIL'; Action = 'open'; Reason = "stale for $hours h; $shas" }
}

function Invoke-EvidenceGit {
    # git, or an error that says which call failed: a failed read must never look like an empty answer.
    param([string]$Repo, [string[]]$Arguments)
    $out = @(& git -C $Repo @Arguments 2>&1)
    if ($LASTEXITCODE -ne 0) {
        New-ActionableError -Goal 'Read the committed inputs of the evidence index' -Problem "git $($Arguments -join ' ') failed in $Repo`: $($out -join ' ')" `
            -Location 'Test-EvidenceIndexFreshness.ps1' -NextSteps @('Check the checkout exists and has full history (fetch-depth: 0)') -Throw
    }
    $out | ForEach-Object { "$_" }
}

function Expand-EvidenceInput {
    # The named paths of HEAD, extracted to a new folder. Only committed bytes are read, never a working tree.
    param([string]$Repo, [string[]]$Paths, [string]$Destination)
    [void][System.IO.Directory]::CreateDirectory($Destination)
    $tar = "$Destination.tar"
    $null = Invoke-EvidenceGit $Repo (@('archive', '--format=tar', '-o', $tar, 'HEAD', '--') + $Paths)
    [System.Formats.Tar.TarFile]::ExtractToDirectory($tar, $Destination, $true)
    Remove-Item -LiteralPath $tar -Force
}

function Get-EvidenceFolderChange {
    # The times of the sources commits after -Since that add or remove a top-level folder: a folder is an id to the builder, with or without metadata.json.
    param([string]$SourcesRepo, [string]$Since)
    foreach ($line in @(Invoke-EvidenceGit $SourcesRepo @('log', "--since=$Since", '--format=%H %cI', 'HEAD'))) {
        if (-not $line) { continue }
        $commit, $at = $line -split ' ', 2
        $names = @(Invoke-EvidenceGit $SourcesRepo @('-c', 'core.quotePath=false', 'ls-tree', '-d', '--name-only', $commit))
        $before = @(Invoke-EvidenceGit $SourcesRepo @('-c', 'core.quotePath=false', 'ls-tree', '-d', '--name-only', "$commit^"))
        if (($names -join "`n") -cne ($before -join "`n")) { $at }
    }
}

function Get-EvidenceStaleSince {
    param([string]$DataRepo, [string]$SourcesRepo, [string]$CodeRoot)
    $indexAt = [string](Invoke-EvidenceGit $DataRepo @('log', '-1', '--format=%cI', 'HEAD', '--', $script:IndexPath))
    if (-not $indexAt) { return $null }
    $indexTime = [datetimeoffset]::Parse($indexAt, [cultureinfo]::InvariantCulture)
    $after = @(
        Get-EvidenceFolderChange $SourcesRepo $indexAt
        Invoke-EvidenceGit $DataRepo @('log', "--since=$indexAt", '--format=%cI', 'HEAD', '--', 'summaries')
        Invoke-EvidenceGit $SourcesRepo @('log', "--since=$indexAt", '--format=%cI', 'HEAD', '--', ':(glob)*/metadata.json')
        Invoke-EvidenceGit $CodeRoot (@('log', "--since=$indexAt", '--format=%cI', 'HEAD', '--') + $script:BuilderPaths)
    ) | Where-Object { $_ } | ForEach-Object { [datetimeoffset]::Parse($_, [cultureinfo]::InvariantCulture) } | Where-Object { $_ -gt $indexTime } | Sort-Object
    if (@($after).Count) { return @($after)[0] }
    $indexTime
}

function Get-EvidenceIndexState {
    # Everything the verdict needs, or a ReadError. Builds under a temporary folder that is removed afterwards.
    param([string]$DataRepo, [string]$SourcesRepo, [string]$CodeRoot)
    $work = Join-Path ([System.IO.Path]::GetTempPath()) "sei-check-$([guid]::NewGuid().ToString('N'))"
    $state = @{ CommittedSha = ''; BuiltSha = ''; StaleSince = $null; ReadError = ''; Commits = '' }
    try {
        foreach ($r in $DataRepo, $SourcesRepo, $CodeRoot) {
            if (-not $r -or -not (Test-Path -LiteralPath $r -PathType Container)) { $state.ReadError = "repository folder not found: '$r'"; return $state }
        }
        $state.Commits = "data $(Invoke-EvidenceGit $DataRepo @('rev-parse', 'HEAD')), sources $(Invoke-EvidenceGit $SourcesRepo @('rev-parse', 'HEAD')), research $(Invoke-EvidenceGit $CodeRoot @('rev-parse', 'HEAD'))"
        $data = Join-Path $work 'data'; $src = Join-Path $work 'sources'
        Expand-EvidenceInput $DataRepo @('summaries', 'taxonomy') $data
        Expand-EvidenceInput $SourcesRepo @(':(glob)*/metadata.json') $src
        # A source folder without metadata.json still counts as an id, so every top-level folder is made.
        foreach ($d in @(Invoke-EvidenceGit $SourcesRepo @('-c', 'core.quotePath=false', 'ls-tree', '-d', '--name-only', 'HEAD'))) { if ($d) { [void][System.IO.Directory]::CreateDirectory((Join-Path $src $d)) } }
        $built = Join-Path $work 'built.json'
        $python = if (Get-Command python -ErrorAction SilentlyContinue) { 'python' } else { 'python3' }
        $said = @(& $python -I (Join-Path $CodeRoot 'scripts' 'build-evidence-index.py') --out $built --data-root $data --sources-root $src --legacy-chunks (Join-Path $CodeRoot 'docs' 'specs' 'source-identity-legacy-chunks.json') 2>&1)
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $built)) { $state.ReadError = "the build failed (exit $LASTEXITCODE): $(($said | Select-Object -Last 3) -join ' ')"; return $state }
        $committed = Join-Path $data $script:IndexPath
        if (-not (Test-Path -LiteralPath $committed)) { $state.ReadError = "$($script:IndexPath) is not in the data repo's HEAD"; return $state }
        $state.CommittedSha = (Get-FileHash -LiteralPath $committed -Algorithm SHA256).Hash.ToLowerInvariant()
        $state.BuiltSha = (Get-FileHash -LiteralPath $built -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($state.CommittedSha -ne $state.BuiltSha) { $state.StaleSince = Get-EvidenceStaleSince $DataRepo $SourcesRepo $CodeRoot }
    }
    catch { $state.ReadError = $_.Exception.Message }
    finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
    $state
}

function Invoke-EvidenceGh {
    param([string[]]$Arguments)
    $out = @(& gh @Arguments 2>&1)
    if ($LASTEXITCODE -ne 0) {
        New-ActionableError -Goal 'Keep the stale-index alarm issue up to date' -Problem "gh $($Arguments[0..1] -join ' ') failed: $($out -join ' ')" `
            -Location 'Test-EvidenceIndexFreshness.ps1' -NextSteps @('Check GH_TOKEN has issues:write on the data repo') -Throw
    }
    ($out | ForEach-Object { "$_" }) -join "`n"
}

function Set-EvidenceIndexAlarm {
    # One issue: opened or reopened while stale, closed once the index matches again. Reads the state back, so a silent no-op is an error.
    param([ValidateSet('open', 'close')][string]$Action, [string]$Repo, [string]$Body)
    # Every page of the labelled issues: a capped list would open a second issue once the alarm falls off it.
    $listed = Invoke-EvidenceGh @('api', '--paginate', "repos/$Repo/issues?labels=$($script:IssueLabel)&state=all&per_page=100",
        '--jq', '.[] | select(has("pull_request") | not) | {number, title, state: (.state | ascii_upcase)} | tojson')
    $found = @($listed -split "`n" | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object title -CEQ $script:IssueTitle)
    $issue = $found | Select-Object -First 1
    if ($Action -eq 'close') {
        if (-not $issue -or $issue.state -ne 'OPEN') { return }
        $null = Invoke-EvidenceGh @('issue', 'close', "$($issue.number)", '--repo', $Repo, '--comment', "All clear: $Body")
        $number = $issue.number; $want = 'CLOSED'
    }
    elseif ($issue) {
        if ($issue.state -ne 'OPEN') { $null = Invoke-EvidenceGh @('issue', 'reopen', "$($issue.number)", '--repo', $Repo) }
        $null = Invoke-EvidenceGh @('issue', 'comment', "$($issue.number)", '--repo', $Repo, '--body', $Body)
        $number = $issue.number; $want = 'OPEN'
    }
    else {
        $url = Invoke-EvidenceGh @('issue', 'create', '--repo', $Repo, '--title', $script:IssueTitle, '--label', $script:IssueLabel, '--body', $Body)
        $number = ($url -split '/')[-1].Trim(); $want = 'OPEN'
    }
    $now = (Invoke-EvidenceGh @('issue', 'view', "$number", '--repo', $Repo, '--json', 'state') | ConvertFrom-Json).state
    if ($now -ne $want) {
        New-ActionableError -Goal 'Keep the stale-index alarm issue up to date' -Problem "issue #$number is $now, expected $want" -Location 'Set-EvidenceIndexAlarm' -NextSteps @('Set the issue by hand and check the token') -Throw
    }
}

if ($MyInvocation.InvocationName -eq '.') { return }   # dot-sourced by the tests

$state = Get-EvidenceIndexState -DataRepo $DataRepo -SourcesRepo $SourcesRepo -CodeRoot $CodeRoot
$result = Get-EvidenceIndexVerdict -CommittedSha $state.CommittedSha -BuiltSha $state.BuiltSha -StaleSince $state.StaleSince `
    -Now ([datetimeoffset]::UtcNow) -GraceHours $GraceHours -ReadError $state.ReadError
$reason = if ($state.Commits) { "$($result.Reason); inputs: $($state.Commits)" } else { $result.Reason }
Write-GateVerdict -Verdict (New-GateVerdict -Gate 'evidence-index-freshness' -Verdict $result.Verdict -Reason $reason)

if ($result.Action -ne 'none' -and -not $NoIssue) {
    $body = "$reason`n`nThe index is derived from the summaries and source metadata; rebuild it as its own data PR (``/data-mutation``, element 8a; owner PowerShell)."
    Set-EvidenceIndexAlarm -Action $result.Action -Repo $IssueRepo -Body $body
}
if ($result.Verdict -eq 'GATE-UNREADABLE') { exit 1 }
