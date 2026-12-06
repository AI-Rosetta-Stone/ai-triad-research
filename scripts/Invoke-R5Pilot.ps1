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
    # Spec step 4: retry a claim with unresolved expressions once, with wider context (t/1329). Off by default so arms already run without it stay comparable.
    [switch]$RetryUnresolved,
    # An experiment variant of the extraction prompt (a .prompt file anywhere; t/1270). Its sha256 is recorded in run.json and the config hash. The repair prompt stays claim-repair-r5. Default: the production claim-extract-r5.
    [string]$PromptFile,
    [string[]]$Arms = @('baseline', 'A', 'B', 'C'),
    # A subset of the frozen 12 (document ids); the sample hash is still checked on the whole file.
    [string[]]$Docs,
    # Add the documents to an arm that already has output (existing documents are kept untouched); a document already there is refused unless named in -Replace.
    [switch]$Merge,
    [string[]]$Replace = @(),
    # Calibrate the dry run (and the plan printed before a live run) on a finished arm's measured tokens: a pilot directory holding arms/A/run.json.
    [string]$CalibrateFrom,
    # Documents of that arm to leave out of the calibration (for example a partial document that will be re-run).
    [string[]]$CalibrateExclude = @(),
    [switch]$Judge,
    [double]$JudgeMaxUsd,
    [string]$JudgeModel,
    # Spends real money: without it this is a DRY RUN.
    [switch]$ConfirmSpend
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# `pwsh -File` passes 'A,C' as ONE string: split comma lists so -Arms A,C and -Docs id1,id2 work in both invocation styles
$Arms = @($Arms | ForEach-Object { $_ -split ',' } | Where-Object { $_ }); $Docs = @($Docs | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$Replace = @($Replace | ForEach-Object { $_ -split ',' } | Where-Object { $_ }); $CalibrateExclude = @($CalibrateExclude | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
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
    if ($p.Docs) {
        $unknown = @($p.Docs | Where-Object { $_ -notin @($docs | ForEach-Object { $_.doc }) })
        if ($unknown.Count -gt 0) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the r5 pilot' -Problem "-Docs names document(s) not in the frozen sample: $($unknown -join ', ')." -Location 'Invoke-R5Pilot.ps1' -NextSteps @('Use ids from analyses/r5-pilot/sample.json')) }
        $docs = @($docs | Where-Object { $_.doc -in $p.Docs })
    }
    $cache = @{}
    $ratios = if ($p.CalibrateFrom) { Get-R5MeasuredRatios -PilotDir $p.CalibrateFrom -Arm 'A' -Exclude $p.CalibrateExclude -SourcesDir $p.SourcesDir -StoreCache $cache -PromptFile $p.PromptFile } else { $null }
    if ($p.CalibrateFrom -and -not $ratios) { Write-Warning "No finished arm A found under $($p.CalibrateFrom) to calibrate on; the plan uses the stipulated ratios." }
    $plan = Get-R5PilotPlan -Documents $docs -SourcesDir $p.SourcesDir -SmallModel $small -StrongModel $p.StrongModel -ArmNames $p.Arms -Ratios $ratios -StoreCache $cache -PromptFile $p.PromptFile
    [pscustomobject]@{ Docs = $docs; Small = $small; Plan = $plan; Ratios = $ratios; SourcesDir = $p.SourcesDir; SummariesDir = $p.SummariesDir }
} @{ SamplePath = $SamplePath; SmallModel = $SmallModel; StrongModel = $StrongModel; SourcesDir = $SourcesDir; SummariesDir = $SummariesDir; Root = $root; Docs = $Docs; Arms = $Arms; CalibrateFrom = $CalibrateFrom; CalibrateExclude = $CalibrateExclude; PromptFile = $PromptFile }

Write-Host "r5 pilot: $(@($result.Docs).Count) document(s) of the frozen 12 (sample hash verified), small model $($result.Small), strong model $(if ($StrongModel) { $StrongModel } else { '(not given)' })"
if ($result.Ratios) { Write-Host "Calibration (arm A, $(@($result.Ratios.Docs).Count) completed documents): output $($result.Ratios.OutputPerOwnedToken) tokens per owned token (stipulated 0.15), input $($result.Ratios.InputRatio)x planned. Applied to every arm below (window size differences are not modelled)." }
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
        -MaxCalls $p.MaxCalls -MaxUsd $p.MaxUsd -SoftStopUsd $p.SoftStopUsd -ContinueAfterSoftStop:$p.ContinueAfterSoftStop -Merge:$p.Merge -Replace $p.Replace -RetryUnresolved:$p.RetryUnresolved -PromptFile $p.PromptFile
} $result @{ OutDir = $OutDir; StrongModel = $StrongModel; Arms = $Arms; MaxCalls = $MaxCalls; MaxUsd = $MaxUsd; SoftStopUsd = $SoftStopUsd; ContinueAfterSoftStop = $ContinueAfterSoftStop; Merge = $Merge; Replace = $Replace; RetryUnresolved = $RetryUnresolved; PromptFile = $PromptFile }
Write-Host "Done: $($run.Calls) calls, $($run.Usd) USD (registry prices). Files: $OutDir$(if ($run.StoppedBecause) { ". STOPPED: $($run.StoppedBecause)" })"
if ($Judge) {
    if (-not $JudgeMaxUsd -or $JudgeMaxUsd -le 0) { throw 'The judge step needs -JudgeMaxUsd (its own cap, passed to claimJudgeCli as --max-usd).' }
    $j = & (Get-Module AITriad) {
        param($r, $p)
        Invoke-R5PilotJudge -PilotDir $p.OutDir -Documents $r.Docs -SourcesDir $r.SourcesDir -MaxUsd $p.JudgeMaxUsd -Arms $p.Arms -Model $p.JudgeModel -ConfirmSpend -Verbose
    } $result @{ OutDir = $OutDir; JudgeMaxUsd = $JudgeMaxUsd; Arms = $Arms; JudgeModel = $JudgeModel }
    Write-Host "Judge: $($j.JudgeUsd) USD$(if ($j.StoppedBecause) { ". STOPPED: $($j.StoppedBecause)" })"
}
