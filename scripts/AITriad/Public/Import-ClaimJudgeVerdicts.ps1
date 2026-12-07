# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Import-ClaimJudgeVerdicts {
    <#
    .SYNOPSIS
        Applies the judge CLI's output to the runs: claim.judge (B4: verdict, reason_code, judge_config_sha256, call_id, sampled), claim.status
        (accept -> accepted, fail -> rejected), manifest.audit { n, accepted, wilson_lower, passed } (B8.4), and the CLI's reported cost on the run ledger.
        Makes no model call.
    .DESCRIPTION
        verdicts.json maps item id (the claim id) to accept or fail; an item the judge errored on is absent and stays unjudged. verdicts-detail.json
        gives the fail label (stored as reason_code) and reason. judge_rate 1.0: audit stays null. judge_rate 0.10: audit counts the judged claims of the
        document; passed = wilson_lower >= 0.80. A document whose audit did not pass and still has unjudged claims is reported in NeedsFullJudge: export it
        again with -Remaining, run the CLI, and import again; the audit is recomputed over every judged claim.
        The cost is recorded once per verdicts file (the call id is its content hash), so importing the same files twice does not charge twice. A cost
        that takes the ledger past its cap is recorded anyway (the money is spent) and reported in CapExceeded.
    .PARAMETER JudgeModel
        The pinned model the CLI ran (it defaults to gemini-3.1-pro-preview). JudgePromptSha256: the hash of the judge prompt it used; both go into judge_config_sha256.
    .PARAMETER CostFile
        The CLI's cost.json from its --out-dir ({ usd, unpriced_calls, ... }); preferred. A file with unpriced_calls above 0 is refused: its usd understates the spend.
    .PARAMETER CostUsd
        The cost by hand ("cost $x" on the CLI's stdout) when there is no cost.json. Exactly one of -CostFile and -CostUsd is required.
    .OUTPUTS
        { Documents (doc_id, judged, accepted, rejected, audit); NeedsFullJudge (doc ids); SpendUsd; CapExceeded }
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][object[]]$Documents,
        [Parameter(Mandatory)][string]$StoreRoot,
        [Parameter(Mandatory)][string]$VerdictsFile,
        [Parameter(Mandatory)][string]$DetailFile,
        [Parameter(Mandatory)][string]$JudgeModel,
        [Parameter(Mandatory)][string]$JudgePromptSha256,
        [double]$CostUsd = -1,
        [string]$CostFile,
        [Parameter(Mandatory)][string]$LedgerPath,
        [Parameter(Mandatory)][string]$RunId,
        [Parameter(Mandatory)][double]$CapUsd,
        [Parameter(Mandatory)][int]$CapCalls,
        [string]$SourcesDir
    )
    Set-StrictMode -Version Latest
    if ([bool]$CostFile -eq ($CostUsd -ge 0)) { throw (New-ActionableError -AsErrorRecord -Goal 'Import judge verdicts' -Problem 'Give exactly one of -CostFile (the CLI cost.json) and -CostUsd (a non-negative number).' -Location 'Import-ClaimJudgeVerdicts.ps1' -NextSteps @('Pass -CostFile <out-dir>/cost.json')) }
    if ($CostFile) {
        $cj = [System.IO.File]::ReadAllText($CostFile) | ConvertFrom-Json
        if (-not $cj.PSObject.Properties['usd'] -or [double]$cj.usd -lt 0) { throw (New-ActionableError -AsErrorRecord -Goal 'Import judge verdicts' -Problem "$CostFile has no usable usd." -Location 'Import-ClaimJudgeVerdicts.ps1' -NextSteps @('Use the cost.json the CLI wrote')) }
        if ($cj.PSObject.Properties['unpriced_calls'] -and [int]$cj.unpriced_calls -gt 0) { throw (New-ActionableError -AsErrorRecord -Goal 'Import judge verdicts' -Problem "$CostFile reports $($cj.unpriced_calls) unpriced call(s): its usd understates the spend." -Location 'Import-ClaimJudgeVerdicts.ps1' -NextSteps @('Price the model in ai-models.json and rerun, or pass -CostUsd with the true figure')) }
        $CostUsd = [double]$cj.usd
    }
    $verdicts = [System.IO.File]::ReadAllText($VerdictsFile) | ConvertFrom-Json -AsHashtable
    $detail = [System.IO.File]::ReadAllText($DetailFile) | ConvertFrom-Json -AsHashtable
    $mod = $ExecutionContext.SessionState.Module
    $bytes = [System.IO.File]::ReadAllBytes($VerdictsFile)
    $fileHash = [System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData($bytes)).Replace('-', '').ToLowerInvariant()
    $cfg = & $mod { param($m, $p) Get-ClaimSha256Hex -Text "judge|$m|$p" } $JudgeModel $JudgePromptSha256
    $callId = "$RunId`:judge:$($fileHash.Substring(0, 12))"
    $docsOut = [System.Collections.Generic.List[object]]::new(); $need = [System.Collections.Generic.List[string]]::new()

    foreach ($d in $Documents) {
        $o = & $mod {
            param($Store, $Doc, $Run, $Src, $Verdicts, $Detail, $Cfg, $CallId)
            $run = Get-ClaimEnrichRun -StoreRoot $Store -DocId $Doc -RunId $Run
            $rate = [double]$run.Manifest.judge_rate
            $pick = Get-ClaimJudgeRunSample -Run $run -SourcesDir $Src
            $claims = @($run.Claims)
            foreach ($c in $claims) {
                $id = [string]$c.claim_id
                if (-not $Verdicts.ContainsKey($id)) { continue }
                $v = [string]$Verdicts[$id]
                if (@('accept', 'fail') -cnotcontains $v) { Write-Warning "Import-ClaimJudgeVerdicts: $id has verdict '$v'; left unjudged."; continue }
                $dt = if ($Detail.ContainsKey($id)) { $Detail[$id] } else { @{} }
                $code = if ($v -ceq 'fail' -and $dt.ContainsKey('label')) { [string]$dt['label'] } else { $null }
                $judge = [ordered]@{ verdict = $v; reason_code = $code; judge_config_sha256 = $Cfg; call_id = $CallId; sampled = $pick.Contains($id) }
                $c | Add-Member -NotePropertyName judge -NotePropertyValue ([pscustomobject]$judge) -Force
                $c | Add-Member -NotePropertyName status -NotePropertyValue $(if ($v -ceq 'accept') { 'accepted' } else { 'rejected' }) -Force
            }
            $judged = @($claims | Where-Object { $null -ne $_.judge -and @('accept', 'fail') -ccontains [string]$_.judge.verdict })
            $acc = @($judged | Where-Object { [string]$_.judge.verdict -ceq 'accept' }).Count
            $audit = $null; $needFull = $false
            if ($rate -ne 1.0) {
                $wl = Get-ClaimWilsonLower -Accepted $acc -N $judged.Count
                $audit = [ordered]@{ n = $judged.Count; accepted = $acc; wilson_lower = $wl; passed = ($wl -ge 0.80) }
                $needFull = (-not $audit.passed) -and ($judged.Count -lt $claims.Count)
            }
            Save-ClaimJudgedRun -Run $run -Claims $claims -Audit $audit
            [pscustomobject]@{ doc_id = $Doc; judged = $judged.Count; accepted = $acc; rejected = ($judged.Count - $acc); audit = $audit; needs_full = $needFull }
        } $StoreRoot ([string]$d.doc_id) ([string]$d.run_id) $SourcesDir $verdicts $detail $cfg $callId
        $docsOut.Add($o); if ($o.needs_full) { $need.Add($o.doc_id) }
    }

    $ledger = New-ClaimLedger -Path $LedgerPath -RunId $RunId -CapUsd $CapUsd -CapCalls $CapCalls
    $added = & $mod { param($l, $id, $usd) Add-ClaimLedgerCall -Ledger $l -CallId $id -Usd $usd -DocId '' -WindowId '' -Purpose 'judge' } $ledger $callId $CostUsd
    if (-not $added) { Write-Warning "Import-ClaimJudgeVerdicts: these verdicts ($callId) were already recorded on the ledger; cost not charged again." }
    $exceeded = ($ledger.Spent -gt $ledger.CapUsd)
    if ($exceeded) { Write-Warning "Import-ClaimJudgeVerdicts: the ledger spend $([Math]::Round($ledger.Spent, 4)) USD is over its cap $($ledger.CapUsd) USD after the judge cost." }
    [pscustomobject]@{ Documents = @($docsOut); NeedsFullJudge = @($need); SpendUsd = [Math]::Round([double]$ledger.Spent, 6); CapExceeded = $exceeded }
}
