# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1453 E5 (vocabulary), PowerShell side. Shared Lib's lib/translation/cli.ts does the $0 stages: `locate` finds the dictionary terms in the document's
# canonical.txt (UTF-16 offsets), `resolve` runs phrase containment and then the embedding ensemble per occurrence. An occurrence the stages leave
# unresolved (stage 'leftover') goes to the MODEL stage here, through the spend ledger, with the prompt the bridge renders from its own file
# (lib/translation/fallbackPrompt.md; never copied; prompt_sha256 recorded). A model answer that is not one of the offered senses is rejected, and the
# fallback is the camp default, logged. Rows: { claim_id, term, sense, method: phrase|embedding|model|camp_default|unresolved (no stage and no camp default: sense null), confidence, start, end,
# dictionary_version, resolver_version, prompt_sha256, call_id }.

function Invoke-ClaimVocabularyPass {
    <#
    .SYNOPSIS
        E5 over one run. -Session is Start-ClaimNodeCli on lib/translation/cli.ts --dictionary <dir>. The model stage uses -Caller under -Ledger like the other passes.
    .PARAMETER Camp
        The document's camp name as the dictionary knows it (for example 'safetyist'), passed to resolve for the camp default; empty = none.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Run, [Parameter(Mandatory)]$Session, [Parameter(Mandatory)]$Ledger, [Parameter(Mandatory)][scriptblock]$Caller, [Parameter(Mandatory)][string]$Model,
        [string]$Camp, [hashtable]$PriceTable, [int]$MaxOutputTokensPerCall = 0
    )
    Set-StrictMode -Version Latest
    Assert-ClaimModelPinned -Model $Model
    $canon = [System.IO.File]::ReadAllText((Join-Path $Run.RunDir 'canonical.txt'))
    $docId = [string]$Run.DocId
    if (-not $canon.IsNormalized([System.Text.NormalizationForm]::FormC)) {
        Write-Warning "Invoke-ClaimVocabularyPass: canonical.txt of $docId is not NFC; the vocabulary pass is SKIPPED for it (no vocabulary file)."
        return [pscustomobject]@{ File = $null; Rows = @(); Halted = ''; Warnings = @{ skipped = 'canonical_not_nfc' }; Occurrences = 0; Leftovers = 0; CampDefaults = 0; ConfigSha256 = '' }
    }
    $bad = { param($r, $what) if ($r.PSObject.Properties['error']) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the vocabulary pass (E5)' -Problem "The translation bridge refused $what`: $($r.error.code): $($r.error.message)" -Location 'ClaimVocabularyPass.ps1' -NextSteps @('Fix the request or the dictionary and rerun')) } }
    $info = @(Invoke-ClaimNodeCli -Session $Session -Requests @(@{ id = "$docId|info"; op = 'info' }))[0]; & $bad $info 'info'
    foreach ($f in 'resolver_version', 'config_hash', 'prompt_sha256') { if (-not $info.PSObject.Properties[$f]) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the vocabulary pass (E5)' -Problem "The bridge's info reply has no $f; it is not lib/translation/cli.ts." -Location 'ClaimVocabularyPass.ps1' -NextSteps @('Start the session with: npx tsx <abs lib/translation/cli.ts> --dictionary <dir>')) } }
    $loc = @(Invoke-ClaimNodeCli -Session $Session -Requests @(@{ id = "$docId|locate"; op = 'locate'; text = $canon }))[0]; & $bad $loc 'locate'
    if (-not $loc.PSObject.Properties['occurrences']) { throw (New-ActionableError -AsErrorRecord -Goal 'Run the vocabulary pass (E5)' -Problem 'The locate reply has no occurrences array.' -Location 'ClaimVocabularyPass.ps1' -NextSteps @('Shared Lib: op locate (t/1468)')) }
    if ($loc.PSObject.Properties['lowercase_length_changed'] -and $loc.lowercase_length_changed) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Run the vocabulary pass (E5)' -Problem "The locator lowercased $docId to a different length: its offsets after the first such character can be wrong." -Location 'ClaimVocabularyPass.ps1' -NextSteps @('Report to Shared Lib with the document id; do not store shifted offsets'))
    }
    $occ = @($loc.occurrences)
    foreach ($o in $occ) {
        if ([int]$o.start -lt 0 -or [int]$o.end -gt $canon.Length -or [int]$o.end -lt [int]$o.start -or $canon.Substring([int]$o.start, [int]$o.end - [int]$o.start) -cne [string]$o.quote) {
            throw (New-ActionableError -AsErrorRecord -Goal 'Run the vocabulary pass (E5)' -Problem "Occurrence '$($o.quote)' [$($o.start), $($o.end)) is not canonical.txt at those offsets." -Location 'ClaimVocabularyPass.ps1' -NextSteps @('Tell Shared Lib: lib/translation/cli.ts offsets differ from .NET string indices'))
        }
    }
    # Only occurrences inside a claim's evidence span matter; resolve each once.
    $claimsOf = @{}
    foreach ($c in @($Run.Claims)) {
        $spans = @($c.evidence | Where-Object { $null -ne $_.start -and $null -ne $_.end })
        foreach ($o in $occ) { if (@($spans | Where-Object { [long]$_.start -le [int]$o.start -and [int]$o.end -le [long]$_.end }).Count -gt 0) { $k = "$($o.start)-$($o.end)"; if (-not $claimsOf.ContainsKey($k)) { $claimsOf[$k] = [System.Collections.Generic.List[string]]::new() }; $claimsOf[$k].Add([string]$c.claim_id) } }
    }
    $used = @($occ | Where-Object { $claimsOf.ContainsKey("$($_.start)-$($_.end)") })
    $reqs = @($used | ForEach-Object { $r = @{ id = "$docId|r|$($_.start)-$($_.end)"; term = [string]$_.term; context_before = [string]$_.context_before; context_after = [string]$_.context_after }; if ($Camp) { $r['camp'] = $Camp }; $r })
    $replies = @(if ($reqs.Count) { Invoke-ClaimNodeCli -Session $Session -Requests $reqs })
    $res = @{}; for ($i = 0; $i -lt $used.Count; $i++) { & $bad $replies[$i] "resolve $($used[$i].term)"; $res["$($used[$i].start)-$($used[$i].end)"] = $replies[$i] }
    $left = @($used | Where-Object { $null -eq $res["$($_.start)-$($_.end)"].sense_id })

    # Model stage for the leftovers: the bridge renders the prompt from its own file (prompt_sha256 recorded); a unit per occurrence.
    $units = @(); $senses = @{}
    if ($left.Count -gt 0) {
        $preqs = @($left | ForEach-Object { @{ id = "$docId|p|$($_.start)-$($_.end)"; op = 'prompt'; term = [string]$_.term; context_before = [string]$_.context_before; context_after = [string]$_.context_after } })
        $prs = @(Invoke-ClaimNodeCli -Session $Session -Requests $preqs)
        for ($i = 0; $i -lt $left.Count; $i++) {
            & $bad $prs[$i] "prompt $($left[$i].term)"
            $key = "$($left[$i].start)-$($left[$i].end)"
            $senses[$key] = if ($prs[$i].PSObject.Properties['senses']) { @($prs[$i].senses) } else { $null }
            $units += [pscustomobject]@{ Key = $key; User = [string]$prs[$i].prompt; SkipWarn = 'no_prompt'; Meta = @{ key = $key; senses = $senses[$key]; term = [string]$left[$i].term } }
        }
    }
    $schema = @{ type = 'object'; properties = @{ resolved_to = @{ type = @('string', 'null') }; confidence = @{ type = 'string' }; rationale = @{ type = 'string' } }; required = @('resolved_to', 'confidence', 'rationale') }
    $cfg = Get-ClaimSha256Hex -Text (@('vocabulary', [string]$info.resolver_version, [string]$info.config_hash, [string]$info.prompt_sha256, $Model, [string]$Camp) -join '|')
    $parse = {
        param($Unit, $Text, $CallId)
        $o = $null; try { $o = $Text | ConvertFrom-Json -ErrorAction Stop } catch { return $null }
        if ($null -eq $o -or -not $o.PSObject.Properties['resolved_to']) { return $null }
        $pick = if ($null -eq $o.resolved_to -or [string]$o.resolved_to -eq '') { $null } else { [string]$o.resolved_to }
        $warn = @()
        if ($null -ne $pick -and $null -ne $Unit.Meta.senses -and @($Unit.Meta.senses) -cnotcontains $pick) { $warn += 'sense_not_offered'; $pick = $null }
        @{ Rows = @([ordered]@{ key = $Unit.Meta.key; sense = $pick; confidence = $(if ($o.PSObject.Properties['confidence']) { [string]$o.confidence } else { '' }); call_id = $CallId }); Dropped = @(); Warn = $warn }
    }
    $mres = Invoke-ClaimEnrichUnits -Run $Run -Pass 'vocabulary_model' -Prefix 'e5' -ConfigSha256 $cfg -Units $units -System 'Answer with the JSON the prompt asks for.' -Schema $schema -PromptSha256 ([string]$info.prompt_sha256) -Parse $parse -Ledger $Ledger -Caller $Caller -Model $Model -PriceTable $PriceTable -MaxOutputTokensPerCall $MaxOutputTokensPerCall
    if ($mres.Halted) { return [pscustomobject]@{ File = $null; Rows = @(); Halted = $mres.Halted; Warnings = $mres.Warnings; ConfigSha256 = $cfg } }
    $byKey = @{}; foreach ($r in @($mres.Rows)) { $byKey[[string]$r.key] = $r }

    $rows = [System.Collections.Generic.List[object]]::new(); $fallbacks = 0
    foreach ($o in $used) {
        $k = "$($o.start)-$($o.end)"; $rr = $res[$k]
        if ($null -ne $rr.sense_id) { $sense = [string]$rr.sense_id; $method = if ([string]$rr.stage -eq 'phrase') { 'phrase' } else { 'embedding' }; $conf = [double]$rr.score; $callId = $null }
        elseif ($byKey.ContainsKey($k) -and $null -ne $byKey[$k].sense) { $sense = [string]$byKey[$k].sense; $method = 'model'; $conf = $byKey[$k].confidence; $callId = $byKey[$k].call_id }
        else {
            $fallbacks++; $sense = if ($rr.PSObject.Properties['camp_default_sense'] -and $rr.camp_default_sense) { [string]$rr.camp_default_sense } else { $null }
            $method = if ($sense) { 'camp_default' } else { 'unresolved' }; $conf = $null; $callId = $null
            Write-Warning "Invoke-ClaimVocabularyPass: '$($o.term)' at $k in $docId resolved by no stage; camp_default ($(if ($sense) { $sense } else { 'none available' }))."
        }
        foreach ($cid in $claimsOf[$k]) {
            $rows.Add([ordered]@{ claim_id = $cid; term = [string]$o.term; sense = $sense; method = $method; confidence = $conf; start = [int]$o.start; end = [int]$o.end
                dictionary_version = [string]$info.config_hash; resolver_version = [string]$info.resolver_version; prompt_sha256 = $(if ($method -eq 'model') { [string]$info.prompt_sha256 } else { $null }); call_id = $callId })
        }
    }
    $f = Write-ClaimEnrichFile -Run $Run -Pass 'vocabulary' -ConfigSha256 $cfg -Ext 'jsonl' -Text (ConvertTo-ClaimJsonl @($rows)) -Key 'vocabulary'
    [pscustomobject]@{ File = $f.File; Rows = @($rows); Halted = ''; Warnings = $mres.Warnings; Occurrences = $used.Count; Leftovers = $left.Count; CampDefaults = $fallbacks; ConfigSha256 = $cfg }
}
