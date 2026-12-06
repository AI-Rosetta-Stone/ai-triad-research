<#
.SYNOPSIS
    Claim extraction r5 W2b fixture smoke (t/1268): runs CL's step-4 fixtures (A9) through Invoke-ClaimWindowExtraction on a real model,
    under a hard budget. Plumbing check only (prompt, schema, parse, checks): no judge, no arms, no pilot measures.
.DESCRIPTION
    Approved by the TL on t/1268 (p/37#674, ledger t/1050#62): at most 75 calls, gemini-3.5-flash-lite, temperature 0, hard cap 0.10 USD,
    abort on tallied usage. Anything beyond this needs a new go. Run from main after W2b merged. Never prints a key.
    The USD tally prices every call from ai-models.json 'pricing' (the registry), and the run REFUSES a model with no price there (same rule as claimJudgeCli).
.PARAMETER Model
    Explicit registry id (resolved through ai-models.json).
.EXAMPLE
    pwsh -NoProfile -File scripts/Invoke-ClaimFixtureSmoke.ps1 -OutFile C:/tmp/t1268/smoke-report.json -ConfirmSpend
#>
[CmdletBinding()]
param(
    [string]$Model = 'gemini-3.5-flash-lite',
    [int]$MaxCalls = 75,
    [double]$CapUsd = 0.10,
    [string]$FixtureDir,
    [Parameter(Mandatory)][string]$OutFile,
    # Spends real money: without -ConfirmSpend this is a DRY RUN (lists the fixtures and the budget, makes no call).
    # An experiment variant of the extraction prompt (a .prompt file anywhere; t/1270). Default: the production claim-extract-r5.
    [string]$PromptFile,
    [switch]$ConfirmSpend
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $FixtureDir) { $FixtureDir = Join-Path $root 'research/comp-linguist/analyses/r5-fixtures' }
Import-Module (Join-Path $root 'scripts/AITriad/AITriad.psm1') -Force -WarningAction SilentlyContinue
$fixtures = @(Get-ChildItem -LiteralPath $FixtureDir -Filter *.json | ForEach-Object { Get-Content -Raw -LiteralPath $_.FullName | ConvertFrom-Json } | Where-Object { $_.step -eq 4 } | Sort-Object id)
$promptInfo = & (Get-Module AITriad) { param($f) Resolve-ClaimExtractPrompt -PromptFile $f } $PromptFile   # a missing -PromptFile is refused before anything is listed or spent
$priceRow = & (Get-Module AITriad) { param($m) Get-ClaimModelPrice -Model $m } $Model   # fails closed on an unpriced model, before anything is listed or spent
Write-Host "Smoke: $($fixtures.Count) step-4 fixtures, model $Model, prompt $(if ($promptInfo.File) { $promptInfo.File } else { $promptInfo.Name }) (sha256 $($promptInfo.Sha256)), MaxCalls $MaxCalls, cap $CapUsd USD (registry price $($priceRow.InputPer1M) in / $($priceRow.OutputPer1M) out USD per million tokens)"
if (-not $ConfirmSpend) {
    Write-Host 'DRY RUN: no model call is made. Pass -ConfirmSpend to spend (needs a TL go with N, model, estimate and cap).'
    $fixtures | ForEach-Object { Write-Host "  $($_.id)" }
    return
}

$out = & (Get-Module AITriad) {
    param($fixtures, $Model, $MaxCalls, $CapUsd, $PromptFile)
    # $callerCore is module-bound (a closure alone would lose the module's commands); the closure only forwards to it.
    $callerCore = { param($m, $p, $s, $sc) Invoke-ClaimModelCall -Prompt $p -System $s -Model $m -Schema $sc }
    $caller = { param($p, $s, $sc) & $callerCore $Model $p $s $sc }.GetNewClosure()
    $b = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls $MaxCalls -CapUsd $CapUsd -Model $Model
    $rows = [System.Collections.Generic.List[object]]::new()
    $aborted = ''
    foreach ($fx in $fixtures) {
        $row = [ordered]@{ id = $fx.id; requires_layout_converter = [bool]$fx.requires_layout_converter; claims = @(); log = @(); needs_halving = $false; expected = @(); matched = 0; error = '' }
        try {
            # production segments carry their heading path; fixtures hold it once at fixture level, so copy it onto each segment
            foreach ($sg in $fx.segments) { if (-not $sg.PSObject.Properties['heading_path']) { $sg | Add-Member -NotePropertyName heading_path -NotePropertyValue ([string]$fx.heading_path) } }
            $win = (New-ClaimWindows -Segments $fx.segments)[0]
            $wider = { param($c) 'Heading path: ' + $fx.heading_path + "`n" + (($fx.segments | ForEach-Object { "[$($_.id)] $($_.text)" }) -join "`n") }.GetNewClosure()
            $res = Invoke-ClaimWindowExtraction -Window $win -Segments $fx.segments -Metadata $fx.metadata -Invoke $b.Invoke -WiderContext $wider -PromptFile $PromptFile
            $row.claims = @($res.Claims | ForEach-Object { [ordered]@{ proposition = $_.proposition; evidence = @($_.evidence); type = $_.type; speech_act = $_.speech_act; attribution = $_.attribution; unresolved = @($_.unresolved); flags = @($_.flags); status = $_.status; repaired = $_.repaired } })
            $row.log = @($res.Log); $row.needs_halving = [bool]$res.NeedsHalving
            $exp = @($fx.expect.claims)
            $row.expected = $exp.Count
            foreach ($e in $exp) {
                $hit = $row.claims | Where-Object {
                    $c = $_; $ok = $true
                    foreach ($sub in @($e.p_contains)) { if ($c.proposition.IndexOf([string]$sub, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) { $ok = $false } }
                    if ($e.PSObject.Properties['t'] -and $c.type -ne @{ emp = 'empirical'; norm = 'normative'; strat = 'strategic' }[[string]$e.t]) { $ok = $false }
                    if ($e.PSObject.Properties['e'] -and @($e.e | Where-Object { $_ -notin $c.evidence }).Count -gt 0) { $ok = $false }
                    $ok
                }
                if ($hit) { $row.matched++ }
            }
        }
        catch { $row.error = ($_.Exception.Message -replace '\s+', ' '); if ($b.Tally.Aborted) { $aborted = $b.Tally.Aborted; $rows.Add([pscustomobject]$row); break } }
        $rows.Add([pscustomobject]$row)
    }
    [pscustomobject]@{ Rows = @($rows); Tally = $b.Tally; Aborted = $aborted }
} $fixtures $Model $MaxCalls $CapUsd $PromptFile

$report = [ordered]@{
    model = $Model; max_calls = $MaxCalls; cap_usd = $CapUsd; price_source = 'ai-models.json pricing'; usd_per_million = @{ input = $priceRow.InputPer1M; output = $priceRow.OutputPer1M; cached_input = $priceRow.CachedInputPer1M }
    calls = $out.Tally.Calls; input_tokens = $out.Tally.InputTokens; output_tokens = $out.Tally.OutputTokens; cached_tokens = $out.Tally.CachedTokens; thoughts_tokens = $out.Tally.ThoughtsTokens; visible_output_tokens = $out.Tally.VisibleOutputTokens; prompt_name = $promptInfo.Name; prompt_sha256 = $promptInfo.Sha256; prompt_file = $promptInfo.File; usd = [math]::Round($out.Tally.Usd, 6)
    scope = 'first window of each fixture only'; aborted = $out.Aborted; fixtures = $out.Rows
}
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutFile) | Out-Null
[System.IO.File]::WriteAllText($OutFile, (($report | ConvertTo-Json -Depth 12) -replace "`r`n", "`n") + "`n", [System.Text.UTF8Encoding]::new($false))   # sink-guard-allow: report under C:/tmp, not a data path
$matched = ($out.Rows | Measure-Object -Property matched -Sum).Sum; $expected = ($out.Rows | Measure-Object -Property expected -Sum).Sum
Write-Host ("Done: {0} calls, {1} input / {2} output tokens, {3} USD at the registry price{4}. Expected claims matched {5}/{6}. Report: {7}" -f $out.Tally.Calls, $out.Tally.InputTokens, $out.Tally.OutputTokens, [math]::Round($out.Tally.Usd, 5), $(if ($out.Aborted) { " ABORTED ($($out.Aborted))" } else { '' }), $matched, $expected, $OutFile)
