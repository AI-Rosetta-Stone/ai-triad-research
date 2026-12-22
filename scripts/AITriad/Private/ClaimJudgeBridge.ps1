# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1460 (t/1412 step F): the bridge to the claim judge. PowerShell never calls a judge model: the judge is Shared Lib's lib/extraction/claimJudgeCli.ts
# (pinned model, prompt = r5 spec Appendix A, cache, per-batch cap). This file holds the two thin steps around it:
#   Export-ClaimJudgeItems     (Public) the judge sample (D-40, B8) of each document -> one items file for the CLI
#   Import-ClaimJudgeVerdicts  (Public) verdicts.json + verdicts-detail.json -> claim.judge (B4), status, manifest.audit, the CLI's cost on the ledger
# These two are the ONLY writers of an existing claims.jsonl (the judge field and status are part of the claim record, B4); enrichment passes never are.

function Get-ClaimWilsonLower {
    # Lower bound of the Wilson score interval for k successes in n trials (z = 1.96, 95%). 0 when n is 0.
    [CmdletBinding()]
    [OutputType([double])]
    param([Parameter(Mandatory)][int]$Accepted, [Parameter(Mandatory)][int]$N, [double]$Z = 1.96)
    if ($N -le 0) { return 0.0 }
    $p = $Accepted / $N; $z2 = $Z * $Z
    $centre = $p + $z2 / (2 * $N)
    $margin = $Z * [Math]::Sqrt(($p * (1 - $p) + $z2 / (4 * $N)) / $N)
    [Math]::Round(($centre - $margin) / (1 + $z2 / $N), 6)
}

function Get-ClaimJudgeRunSample {
    <#
    .SYNOPSIS
        The set of claim ids the run's seeded draw judges, recomputed from the claims, the manifest's run id and the document type
        (the draw is deterministic). Refuses when the recomputed count differs from manifest.judge_plan.sampled: the sample must be the one the run recorded.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Run, [string]$SourcesDir)
    Set-StrictMode -Version Latest
    $genre = 'unknown'
    try { $d = (Get-ClaimSegmentStoreForDoc -DocId $Run.DocId -SourcesDir $SourcesDir 3>$null).document; if ($d.PSObject.Properties['type'] -and $d.type) { $genre = [string]$d.type } } catch { Write-Warning "Get-ClaimJudgeRunSample: document type of $($Run.DocId) unreadable ($($_.Exception.Message)); genre 'unknown' as the run would have used if the store was unreadable." }
    $plan = Get-ClaimJudgeSample -Records @($Run.Claims) -RunId ([string]$Run.Manifest.run_id) -JudgeRate ([double]$Run.Manifest.judge_rate) -Genre $genre
    $recorded = if ($Run.Manifest.PSObject.Properties['judge_plan'] -and $Run.Manifest.judge_plan) { [int]$Run.Manifest.judge_plan.sampled } else { -1 }
    if ($recorded -ge 0 -and @($plan.Sampled).Count -ne $recorded) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Rebuild the judge sample' -Problem "$($Run.DocId): the draw gives $(@($plan.Sampled).Count) claims, the manifest recorded $recorded (genre '$genre')." -Location 'ClaimJudgeBridge.ps1: Get-ClaimJudgeRunSample' -NextSteps @('Pass the same -SourcesDir the run used', 'Do not judge a different sample than the one the run recorded'))
    }
    $set = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal); foreach ($id in @($plan.Sampled)) { [void]$set.Add([string]$id) }
    , $set
}

function Save-ClaimJudgedRun {
    # Rewrites claims.jsonl and manifest.json of one run (the judge import's only writes).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Run, [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Claims, [AllowNull()]$Audit)
    Set-StrictMode -Version Latest
    # t/2718 (D-228 b): the second writer of claims.jsonl applies the same per-document coverage cap as Write-ClaimRun. The judge verdicts just
    # set (status 'rejected') make rejected claims the first to go. Without the run's canonical text the cap cannot be checked, so this REFUSES
    # (Read-ClaimCanonicalText throws an ActionableError; an empty text is refused by Invoke-ClaimCoverageTrim) BEFORE anything is written:
    # claims.jsonl and manifest.json stay as they were (TL review of #8193; after D-223 a machine with no sources checkout must not write uncapped).
    $trimmed = $false
    $canon = Read-ClaimCanonicalText -Run $Run
    $t = Invoke-ClaimCoverageTrim -DocumentText $canon -Claims @($Claims) -DocId ([string]$Run.DocId)
    if (@($t.Dropped).Count -gt 0) { $Claims = @($t.Kept); $trimmed = $true }
    Write-Utf8NoBom -Path (Join-Path $Run.RunDir 'claims.jsonl') -Value (ConvertTo-ClaimJsonl $Claims) -NoNewline
    $mfPath = Join-Path $Run.RunDir 'manifest.json'
    $m = [System.IO.File]::ReadAllText($mfPath) | ConvertFrom-Json -AsHashtable
    if ($trimmed) { $m['claims'] = @($Claims).Count }
    $m['audit'] = $Audit
    Write-Utf8NoBom -Path $mfPath -Value ($m | ConvertTo-Json -Depth 12)
}
