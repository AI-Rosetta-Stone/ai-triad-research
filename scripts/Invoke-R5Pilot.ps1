<#
.SYNOPSIS
    r5 pilot runner (t/1298, TL spec; the pilot is t/1269). Runs the four arms (baseline, A small 1,500, B small 4,000, C strong 1,500) over the
    12 frozen documents (analyses/r5-pilot/sample.json) and writes the t/1289 report contract under -OutDir.
.DESCRIPTION
    DRY RUN by default: prints per-arm windows, calls, tokens and USD from the registry prices (ai-models.json pricing), makes no network call and
    writes nothing. A live run needs -ConfirmSpend, -MaxCalls and -MaxUsd, the strong model (-StrongModel, fixed in the go request), and the TL's go
    on t/1269. The cap, the call limit and the soft stop (default 3.90 USD, amendment A4) are checked BEFORE every call; a model with no registry
    price is refused. The sample.json hash must equal the frozen value. The small-tier model defaults to the registry default for gemini.
    Judging is a separate step (-Judge): claimJudgeCli with its own cap (-JudgeMaxUsd, passed as --max-usd); it also needs -ConfirmSpend.
.EXAMPLE
    pwsh -NoProfile -File scripts/Invoke-R5Pilot.ps1 -StrongModel gemini-3.1-pro-preview
    pwsh -NoProfile -File scripts/Invoke-R5Pilot.ps1 -StrongModel <id> -OutDir C:/tmp/r5-pilot -MaxCalls 900 -MaxUsd 3.9 -ConfirmSpend
#>
[CmdletBinding()]
param(
    [string]$StrongModel,
    [string]$SmallModel,
    [string]$SamplePath,
    [string]$SourcesDir,
    [string]$SummariesDir,
    [string]$OutDir,
    [int]$MaxCalls,
    [double]$MaxUsd,
    [double]$SoftStopUsd = 3.90,
    [switch]$ContinueAfterSoftStop,
    [string[]]$Arms = @('baseline', 'A', 'B', 'C'),
    [switch]$Judge,
    [double]$JudgeMaxUsd,
    [string]$JudgeModel,
    # Spends real money: without it this is a DRY RUN.
    [switch]$ConfirmSpend
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $root 'scripts/AITriad/AITriad.psm1') -Force -WarningAction SilentlyContinue
if (-not $SamplePath) { $SamplePath = Join-Path $root 'research/comp-linguist/analyses/r5-pilot/sample.json' }
$result = & (Get-Module AITriad) {
    param($p)
    $sample = Test-R5PilotSample -Path $p.SamplePath
    $small = if ($p.SmallModel) { $p.SmallModel } else { ((Get-Content -Raw -LiteralPath (Join-Path $p.Root 'ai-models.json') | ConvertFrom-Json).defaults.gemini) }
    if (-not $p.SourcesDir) { $p.SourcesDir = Get-SourcesDir }
    if (-not $p.SummariesDir) { $p.SummariesDir = Get-SummariesDir }
    $docs = @($sample.sample)
    $plan = Get-R5PilotPlan -Documents $docs -SourcesDir $p.SourcesDir -SmallModel $small -StrongModel $p.StrongModel
    [pscustomobject]@{ Docs = $docs; Small = $small; Plan = $plan; SourcesDir = $p.SourcesDir; SummariesDir = $p.SummariesDir }
} @{ SamplePath = $SamplePath; SmallModel = $SmallModel; StrongModel = $StrongModel; SourcesDir = $SourcesDir; SummariesDir = $SummariesDir; Root = $root }

Write-Host "r5 pilot: $(@($result.Docs).Count) documents (sample hash verified), small model $($result.Small), strong model $(if ($StrongModel) { $StrongModel } else { '(not given)' })"
$result.Plan.Arms | Format-Table Arm, Model, Window, Windows, Calls, InputTokens, OutputTokens, Usd -AutoSize | Out-String | Write-Host
Write-Host "Plan total (extraction only): $($result.Plan.TotalCalls) calls, $($result.Plan.TotalUsd) USD at registry prices. Basis: $($result.Plan.Basis)"
if (-not $ConfirmSpend) {
    Write-Host 'DRY RUN: no model call is made and nothing is written. A live run needs -ConfirmSpend -MaxCalls -MaxUsd -StrongModel -OutDir and the TL''s go on t/1269.'
    return
}
foreach ($need in 'StrongModel', 'OutDir') { if (-not (Get-Variable $need -ValueOnly)) { throw "A live run needs -$need." } }
if (-not $MaxCalls -or $MaxCalls -lt 1) { throw 'A live run needs -MaxCalls (a positive call limit).' }
if (-not $MaxUsd -or $MaxUsd -le 0) { throw 'A live run needs -MaxUsd (a positive cap in USD).' }
$run = & (Get-Module AITriad) {
    param($r, $p)
    Invoke-R5PilotRun -Documents $r.Docs -OutDir $p.OutDir -SourcesDir $r.SourcesDir -SummariesDir $r.SummariesDir -SmallModel $r.Small -StrongModel $p.StrongModel -Arms $p.Arms `
        -MaxCalls $p.MaxCalls -MaxUsd $p.MaxUsd -SoftStopUsd $p.SoftStopUsd -ContinueAfterSoftStop:$p.ContinueAfterSoftStop
} $result @{ OutDir = $OutDir; StrongModel = $StrongModel; Arms = $Arms; MaxCalls = $MaxCalls; MaxUsd = $MaxUsd; SoftStopUsd = $SoftStopUsd; ContinueAfterSoftStop = $ContinueAfterSoftStop }
Write-Host "Done: $($run.Calls) calls, $($run.Usd) USD (registry prices). Files: $OutDir$(if ($run.StoppedBecause) { ". STOPPED: $($run.StoppedBecause)" })"
if ($Judge) {
    if (-not $JudgeMaxUsd -or $JudgeMaxUsd -le 0) { throw 'The judge step needs -JudgeMaxUsd (its own cap, passed to claimJudgeCli as --max-usd).' }
    $j = & (Get-Module AITriad) {
        param($r, $p)
        Invoke-R5PilotJudge -PilotDir $p.OutDir -Documents $r.Docs -SourcesDir $r.SourcesDir -MaxUsd $p.JudgeMaxUsd -Arms $p.Arms -Model $p.JudgeModel -ConfirmSpend -Verbose
    } $result @{ OutDir = $OutDir; JudgeMaxUsd = $JudgeMaxUsd; Arms = $Arms; JudgeModel = $JudgeModel }
    Write-Host "Judge: $($j.JudgeUsd) USD$(if ($j.StoppedBecause) { ". STOPPED: $($j.StoppedBecause)" })"
}
