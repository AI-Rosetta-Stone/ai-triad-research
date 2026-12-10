# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1434 (t/1412 step C): the spend ledger, hard cap and resume of the reprocessing runner; model pins; the judge sample (amendment 2 B8).
# No model call here: the runner passes its caller in. The ledger is an append-only JSONL file written after EVERY call, so a crash
# loses nothing that was charged. A rerun with the same ledger path resumes: it restores the spend, skips the windows already done
# (their results come from a checkpoint file) and enforces the cap on the REMAINING budget, so a call is never charged twice.
#
#   New-ClaimLedger            open or create a ledger; restores spend, calls, done windows and charged call ids
#   New-ClaimLedgerInvoke      wraps New-ClaimBudgetedInvoke with the ledger's remaining budget and persists every charge
#   Save-ClaimWindowCheckpoint / Get-ClaimWindowCheckpoint   a finished window's result, keyed by window id
#   Assert-ClaimModelPinned    refuses an alias or an unregistered model id
#   Get-ClaimJudgeSample       the seeded, stratified judge draw (B8)

function New-ClaimLedger {
    <#
    .SYNOPSIS
        Opens (resuming) or creates the ledger of one run. Lines: { kind: 'call', call_id, doc_id, window_id, purpose, usd, ts } and
        { kind: 'done', doc_id, window_id, ts }. A line that does not parse is an error, not skipped: a damaged ledger must not
        understate the spend.
    .OUTPUTS
        { Path; RunId; CapUsd; CapCalls; Spent; Calls; Done (set of 'doc|window'); CallIds (set); Halted }
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$RunId, [Parameter(Mandatory)][double]$CapUsd, [Parameter(Mandatory)][int]$CapCalls)
    Set-StrictMode -Version Latest
    if ($CapUsd -le 0 -or $CapCalls -le 0) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Open a claim run ledger' -Problem "A run needs a positive cap (CapUsd $CapUsd, CapCalls $CapCalls)." -Location 'ClaimRunLedger.ps1: New-ClaimLedger' -NextSteps @('Pass the cap the TL approved'))
    }
    $led = [pscustomobject]@{ Path = $Path; RunId = $RunId; CapUsd = $CapUsd; CapCalls = $CapCalls; Spent = 0.0; Calls = 0
        Done = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal); CallIds = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal); Halted = ''; Resumed = $false }
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        $n = 0
        foreach ($line in [System.IO.File]::ReadAllLines($Path)) {
            $n++
            if ([string]::IsNullOrWhiteSpace($line)) { continue }
            try { $o = $line | ConvertFrom-Json } catch {
                throw (New-ActionableError -AsErrorRecord -Goal 'Resume a claim run' -Problem "Ledger line $n of $Path does not parse; the spend cannot be trusted." -Location 'ClaimRunLedger.ps1: New-ClaimLedger' -NextSteps @('Repair the line by hand from the provider usage, or start a new run id'))
            }
            if ($o.kind -eq 'call') { if ($led.CallIds.Add([string]$o.call_id)) { $led.Spent += [double]$o.usd; $led.Calls++ } }
            elseif ($o.kind -eq 'done') { [void]$led.Done.Add("$($o.doc_id)|$($o.window_id)") }
            $led.Resumed = $true
        }
    }
    $led
}

function Add-ClaimLedgerLine {
    # Appends one JSON line (LF) to the ledger file. Append, never rewrite.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)]$Line)
    $dir = Split-Path $Ledger.Path -Parent
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    [System.IO.File]::AppendAllText($Ledger.Path, (($Line | ConvertTo-Json -Compress -Depth 6) + "`n"), [System.Text.UTF8Encoding]::new($false))
}

function Add-ClaimLedgerCall {
    <#
    .SYNOPSIS
        Records one charged call. Idempotent by call_id: a second record of the same id adds nothing and returns $false.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)][string]$CallId, [Parameter(Mandatory)][double]$Usd, [string]$DocId = '', [string]$WindowId = '', [string]$Purpose = '')
    if (-not $Ledger.CallIds.Add($CallId)) { return $false }
    Add-ClaimLedgerLine -Ledger $Ledger -Line ([ordered]@{ kind = 'call'; call_id = $CallId; doc_id = $DocId; window_id = $WindowId; purpose = $Purpose; usd = $Usd; ts = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ') })
    $Ledger.Spent += $Usd; $Ledger.Calls++
    $true
}

function New-ClaimLedgerInvoke {
    <#
    .SYNOPSIS
        A model caller under the ledger's REMAINING budget (cap minus the persisted spend), through New-ClaimBudgetedInvoke, that appends
        each call's cost to the ledger as soon as the call returns. The hard stop therefore holds across a crash and a resume.
    .PARAMETER Context
        Hashtable { doc_id; window_id; purpose } stamped on the ledger lines; callers update it between windows through the returned object.
    .OUTPUTS
        { Invoke; Tally; Context }
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)][scriptblock]$Caller, [Parameter(Mandatory)][string]$Model, [hashtable]$PriceTable, [int]$MaxOutputTokensPerCall = 0)
    Set-StrictMode -Version Latest
    Assert-ClaimModelPinned -Model $Model
    $remainUsd = [Math]::Max($Ledger.CapUsd - $Ledger.Spent, 0.0)
    $remainCalls = [Math]::Max($Ledger.CapCalls - $Ledger.Calls, 0)
    $ctx = @{ doc_id = ''; window_id = ''; purpose = 'extract' }
    $state = [pscustomobject]@{ Last = 0.0; Seq = 0 }
    # Per-call cost is measured as the change in the wrapper's tally, so it is exact for success, failure and no-usage alike.
    $wrapped = New-ClaimBudgetedInvoke -Caller $Caller -MaxCalls $remainCalls -CapUsd $remainUsd -Model $Model -PriceTable $PriceTable -MaxOutputTokensPerCall $MaxOutputTokensPerCall
    $tally = $wrapped.Tally
    $addCall = ${function:Add-ClaimLedgerCall}   # a closure loses the module's private commands; hold the function itself
    $inv = {
        param($Prompt, $System, $Schema)
        $before = $tally.Usd; $callsBefore = $tally.Calls
        try { return (& $wrapped.Invoke $Prompt $System $Schema) }
        finally {
            $delta = $tally.Usd - $before
            if ($tally.Calls -gt $callsBefore) {   # a call that the cap refused before sending is not charged and not recorded
                $state.Seq++
                [void](& $addCall -Ledger $Ledger -CallId ("$($Ledger.RunId):$($ctx.doc_id):$($ctx.window_id):$($ctx.purpose):$($Ledger.Calls + 1):$($state.Seq)") -Usd $delta -DocId $ctx.doc_id -WindowId $ctx.window_id -Purpose $ctx.purpose)
            }
            if ($tally.Aborted) { $Ledger.Halted = [string]$tally.Aborted }
        }
    }.GetNewClosure()
    [pscustomobject]@{ Invoke = $inv; Tally = $tally; Context = $ctx }
}

function Save-ClaimWindowCheckpoint {
    <#
    .SYNOPSIS
        Stores a finished window's result next to the ledger and marks the window done. Result is written before the done line, so a
        done window always has its result.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)][string]$DocId, [Parameter(Mandatory)][string]$WindowId, [Parameter(Mandatory)]$Result)
    Set-StrictMode -Version Latest
    $dir = Join-Path (Split-Path $Ledger.Path -Parent) 'windows'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $file = Join-Path $dir ("{0}__{1}.json" -f $DocId, $WindowId)
    [System.IO.File]::WriteAllText($file, ($Result | ConvertTo-Json -Depth 12), [System.Text.UTF8Encoding]::new($false))
    if ($Ledger.Done.Add("$DocId|$WindowId")) { Add-ClaimLedgerLine -Ledger $Ledger -Line ([ordered]@{ kind = 'done'; doc_id = $DocId; window_id = $WindowId; ts = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ') }) }
}

function Get-ClaimWindowCheckpoint {
    # The stored result of a done window, or $null when the window is not done. A done window with no result file is an error.
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)][string]$DocId, [Parameter(Mandatory)][string]$WindowId)
    Set-StrictMode -Version Latest
    if (-not $Ledger.Done.Contains("$DocId|$WindowId")) { return $null }
    $file = Join-Path (Join-Path (Split-Path $Ledger.Path -Parent) 'windows') ("{0}__{1}.json" -f $DocId, $WindowId)
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Resume a claim run' -Problem "Window $DocId/$WindowId is marked done but $file is missing." -Location 'ClaimRunLedger.ps1: Get-ClaimWindowCheckpoint' -NextSteps @('Do not re-run it blind (that would charge it twice); restore the file or start a new run id'))
    }
    [System.IO.File]::ReadAllText($file) | ConvertFrom-Json
}

function Get-ClaimCallModel {
    <#
    .SYNOPSIS
        Which model answered a captured call (t/1787): the caller's ServedModel (and the API-reported name, ReportedModel), else the requested
        model for a caller that reports nothing. -Assert throws an ActionableError when the result names another model, so a unit served by a
        different model than the one pinned fails instead of being recorded as the pinned model's answer.
    .OUTPUTS
        { Served; Reported; Match }
    #>
    [CmdletBinding()]
    param($Result, [Parameter(Mandatory)][string]$Requested, [switch]$Assert)
    $get = {
        param($o, $n)
        if ($null -eq $o) { return $null }
        if ($o -is [System.Collections.IDictionary]) { if ($o.Contains($n)) { return $o[$n] } else { return $null } }
        if ($o.PSObject.Properties[$n]) { return $o.PSObject.Properties[$n].Value }
        return $null
    }
    $served = [string](& $get $Result 'ServedModel'); $reported = [string](& $get $Result 'ReportedModel')
    if ([string]::IsNullOrWhiteSpace($served)) { $served = $Requested }
    $m = [pscustomobject]@{ Served = $served; Reported = $reported; Match = ($served -ceq $Requested) }
    if ($Assert -and -not $m.Match) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Record a claim-pipeline model call' -Problem "The call pinned '$Requested' but '$served' answered; it is not recorded as '$Requested' output." -Location 'ClaimRunLedger.ps1: Get-ClaimCallModel' `
            -NextSteps @('Do not allow a model fallback for a research call (Invoke-AIApi without -AllowModelFallback)', 'Discard this unit and run it again on the pinned model'))
    }
    $m
}

function Assert-ClaimModelPinned {
    <#
    .SYNOPSIS
        A reprocessing run pins exact model ids (design 9.2): refuses an alias ('latest' in the id) and an id the registry does not know.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Model)
    if ([string]::IsNullOrWhiteSpace($Model) -or $Model -match '(?i)latest') {
        throw (New-ActionableError -AsErrorRecord -Goal 'Pin a model for a claim run' -Problem "Model id '$Model' is empty or an alias; a run records the exact model that produced each claim." -Location 'ClaimRunLedger.ps1: Assert-ClaimModelPinned' -NextSteps @('Pass the concrete model id from ai-models.json'))
    }
    [void](Test-AIModelId $Model)
}

function Get-ClaimJudgeSample {
    <#
    .SYNOPSIS
        B8: which claims the judge sees. JudgeRate 1.0 judges every claim. 0.10: strata are genre x type x attribution; a stratum under 10
        claims is judged in full; otherwise ceil(0.10 n) claims are drawn with a generator seeded by sha256(run_id) (first 8 bytes as a
        64-bit integer, returned as Seed). The draw orders a stratum's claims by sha256(seed + claim_id) and takes the first k, which is
        a reproducible simple random sample.
    .OUTPUTS
        { Seed; JudgeRate; Sampled (claim_ids); Strata (key -> n, k) }
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Records, [Parameter(Mandatory)][string]$RunId, [Parameter(Mandatory)][double]$JudgeRate, [string]$Genre = 'unknown')
    Set-StrictMode -Version Latest
    if ($JudgeRate -ne 1.0 -and $JudgeRate -ne 0.10) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Draw the judge sample' -Problem "judge_rate $JudgeRate is not 0.10 or 1.0 (D-40)." -Location 'ClaimRunLedger.ps1: Get-ClaimJudgeSample' -NextSteps @('Use 0.10 or 1.0'))
    }
    $seedHex = (Get-ClaimSha256Hex -Text $RunId).Substring(0, 16)
    $seed = [System.Numerics.BigInteger]::Parse('0' + $seedHex, [System.Globalization.NumberStyles]::HexNumber)
    $sampled = [System.Collections.Generic.List[string]]::new(); $strata = [ordered]@{}
    $groups = @($Records | Group-Object { "$Genre|$($_.type)|$($_.attribution)" })
    foreach ($g in ($groups | Sort-Object Name)) {
        $n = $g.Count
        $k = if ($JudgeRate -eq 1.0 -or $n -lt 10) { $n } else { [int][Math]::Ceiling(0.10 * $n) }
        $pick = @($g.Group | Sort-Object { Get-ClaimSha256Hex -Text ("$seedHex|" + $_.claim_id) } | Select-Object -First $k)
        foreach ($p in $pick) { $sampled.Add([string]$p.claim_id) }
        $strata[$g.Name] = [pscustomobject]@{ n = $n; k = $k }
    }
    [pscustomobject]@{ Seed = $seed.ToString(); JudgeRate = $JudgeRate; Sampled = @($sampled); Strata = $strata }
}
