# Claim extraction r5, W2b (t/1268): spec step 4 (the extractor call for one window) and the repair loop of step 5.
# The model call is injected (-Invoke), so tests run with a mock and nothing here spends money by itself. The default
# caller (Invoke-ClaimModelCall) uses Invoke-AIApi with the explicit -Model the caller passes; no model is chosen here.
# Prompts: Prompts/claim-extract-r5.prompt (spec Appendix A, system) and claim-repair-r5.prompt.

$script:ClaimExtractionSchema = @{
    type = 'object'
    properties = @{
        claims = @{
            type = 'array'
            items = @{
                type = 'object'
                properties = @{
                    p = @{ type = 'string' }
                    e = @{ type = 'array'; items = @{ type = 'string' } }
                    t = @{ type = 'string'; enum = @('emp', 'norm', 'strat') }
                    s = @{ type = 'string'; enum = @('hyp', 'def', 'assume') }
                    a = @{ type = 'string'; enum = @('rep_endorsed', 'rep_disputed', 'rep_neutral') }
                    u = @{ type = 'array'; items = @{ type = 'string' } }
                }
                required = @('p', 'e', 't')
            }
        }
    }
    required = @('claims')
}

# The repair call has its own schema (CL review t/1268, #5989): {action: fix|drop, ...fields}. A fix returns the fields that change
# (p, e, t, s, a, u); anything omitted keeps the original claim's value. 'drop' says the document does not make the claim.
$script:ClaimRepairSchema = @{
    type = 'object'
    properties = @{
        action = @{ type = 'string'; enum = @('fix', 'drop') }
        p = @{ type = 'string' }
        e = @{ type = 'array'; items = @{ type = 'string' } }
        t = @{ type = 'string'; enum = @('emp', 'norm', 'strat') }
        s = @{ type = 'string'; enum = @('hyp', 'def', 'assume') }
        a = @{ type = 'string'; enum = @('rep_endorsed', 'rep_disputed', 'rep_neutral') }
        u = @{ type = 'array'; items = @{ type = 'string' } }
    }
    required = @('action')
}

function Get-ClaimExtraEvidence {
    # Structural evidence attached by code for the claim's CURRENT evidence ids: table caption, header and list lead-in.
    param($Claim, [hashtable]$SegmentsById)
    @(foreach ($id in @($Claim.evidence)) { if ($SegmentsById.ContainsKey([string]$id)) { foreach ($f in 'table_caption', 'table_header', 'lead_in') { $v = Get-CwField $SegmentsById[[string]$id] $f; if ($v) { [string]$v } } } })
}

# the billing provider text is shown once per process (Invoke-ClaimModelCall); strict mode needs the state to exist before the first read
$script:ClaimBillingShown = $false

function Test-ClaimBillingText {
    # True for a provider error text that says the account's credits or billing are the problem (Gemini: 402 'prepayment credits are depleted').
    param([string]$Text)
    $Text -match '(?i)prepayment credits|credits? (are |is )?(depleted|exhausted)|insufficient (funds|credits?)|payment required|\bbilling\b.{0,40}(account|project)|"code":\s*402\b'
}

function Get-ClaimOutputTokenLimit {
    # t/1797: the output-token limit of a call when the caller names none. A reply that lists or labels what the prompt carries grows with the prompt (the doc_analysis
    # reply of a 777-claim document is far longer than 4,096 tokens), so the limit is half the estimated input tokens, never under the floor, never over the ceiling.
    [CmdletBinding()]
    [OutputType([int])]
    param([Parameter(Mandatory)][ValidateRange(0, 100000000)][long]$InputChars, [int]$Floor = 4096, [int]$Ceiling = 32768)
    Set-StrictMode -Version Latest
    $est = [long][Math]::Ceiling($InputChars / 4.0)
    [int][Math]::Min($Ceiling, [Math]::Max($Floor, [Math]::Ceiling($est * 0.5)))
}

function Invoke-ClaimModelCall {
    # Default model caller. Returns { Text; FinishedByLength }. $Model must be an explicit registry id (pilot arms pin one).
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Prompt, [string]$System = '', [Parameter(Mandatory)][string]$Model, [hashtable]$Schema, [int]$MaxTokens = 0)
    if ($MaxTokens -le 0) { $MaxTokens = Get-ClaimOutputTokenLimit -InputChars (([string]$Prompt).Length + ([string]$System).Length) }   # t/1797: 0 = scale with the prompt (4,096 to 32,768)
    # Invoke-AIApi writes the provider's own error text to the host/warning streams and returns $null. Take those streams along with the result,
    # so a billing failure can be named as billing (t/1555: a depleted-credits halt said "check the model id"); everything is re-emitted unchanged,
    # except that the same billing text is shown once per process, not once per call.
    $out = @(Invoke-AIApi -Prompt $Prompt -SystemInstruction $System -Model $Model -Temperature 0 -MaxTokens $MaxTokens -JsonMode -ResponseSchema $Schema -FallbackModels @() 6>&1 3>&1)
    $diag = [System.Collections.Generic.List[string]]::new()
    $r = $null
    foreach ($o in $out) {
        if ($o -is [System.Management.Automation.InformationRecord]) { $t = [string]$o.MessageData; $diag.Add($t); if (-not (Test-ClaimBillingText $t) -or -not $script:ClaimBillingShown) { Write-Host $t } }
        elseif ($o -is [System.Management.Automation.WarningRecord]) { $diag.Add([string]$o.Message); Write-Warning $o.Message }
        else { $r = $o }
    }
    if ($null -eq $r) {
        $apiErr = (@($diag | Where-Object { $_ -match 'API call failed|HTTP \d{3}|invalid_request' } | Select-Object -First 1) -join '') -replace '\s+', ' '; if ($apiErr.Length -gt 300) { $apiErr = $apiErr.Substring(0, 300) + '...' }
        $bill = @($diag | Where-Object { Test-ClaimBillingText $_ })
        if ($bill.Count -gt 0) {
            $script:ClaimBillingShown = $true
            $msg = ($bill[0] -replace '\s+', ' ').Trim(); if ($msg.Length -gt 220) { $msg = $msg.Substring(0, 220) + '...' }
            throw (New-ActionableError -AsErrorRecord -Goal 'Extract claims from a window' -Problem "Billing: the provider refused the call for '$Model' because the account's credits are depleted or payment is required ($msg)." -Location 'ClaimExtraction.ps1 Invoke-ClaimModelCall' `
                -NextSteps @('Top up the provider account (billing), then rerun the same command with the same -LedgerPath and -RunId: finished work is not charged again'))
        }
        throw (New-ActionableError -AsErrorRecord -Goal 'Extract claims from a window' -Problem "The model call for '$Model' returned nothing (no other model was tried: a research call never falls back).$(if ($apiErr) { ' API error: ' + $apiErr })" -Location 'ClaimExtraction.ps1 Invoke-ClaimModelCall' `
            -NextSteps @('Check the model id against ai-models.json', 'Check the API key and quota'))
    }
    # t/1771#7 (the t/1769 hazard class): a labelling call that names a model is answered by that model or not at all. Invoke-AIApi is given no fallback, and a result that says another model served it is refused.
    $served = if ($r -is [System.Collections.IDictionary]) { $r['ServedModel'] } elseif ($r.PSObject.Properties['ServedModel']) { $r.PSObject.Properties['ServedModel'].Value } else { $null }
    $expected = Resolve-AIModelId -Model $Model   # t/3872: a retired id is answered by its replacement, and recorded as it
    if ($served -and [string]$served -cne $expected) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Extract claims from a window' -Problem "The call named '$Model' but '$served' answered; a research call is never served by another model." -Location 'ClaimExtraction.ps1 Invoke-ClaimModelCall' `
            -NextSteps @('Call Invoke-AIApi without -AllowModelFallback', 'Discard this answer'))
    }
    $usage = if ($r -is [System.Collections.IDictionary]) { $r['Usage'] } else { $r.PSObject.Properties['Usage'].Value }
    $trunc = if ($r -is [System.Collections.IDictionary]) { [bool]$r['Truncated'] } else { [bool]$r.PSObject.Properties['Truncated'].Value }
    $text = if ($r -is [System.Collections.IDictionary]) { [string]$r['Text'] } else { [string]$r.Text }
    $reported = if ($r -is [System.Collections.IDictionary]) { if ($r.Contains('ReportedModel')) { [string]$r['ReportedModel'] } else { '' } } elseif ($r.PSObject.Properties['ReportedModel']) { [string]$r.PSObject.Properties['ReportedModel'].Value } else { '' }
    [pscustomobject]@{ Text = $text; FinishedByLength = $trunc; Usage = $usage; ServedModel = $expected; ReportedModel = $reported }   # the guard above throws unless the answering model is the named one (or the result names none), so this is always $expected
}

function ConvertFrom-ClaimModelJson {
    # Parses the model's JSON; returns $null (not an exception) when it is not valid JSON, so the caller can halve and retry.
    param([string]$Text)
    try { $Text | ConvertFrom-Json -ErrorAction Stop } catch { $null }
}

function Get-ClaimEvidenceText {
    # The cited segments' text plus the structural evidence attached by code: a cited table row gets its header and caption.
    param($Claim, [hashtable]$SegmentsById)
    $parts = [System.Collections.Generic.List[string]]::new()
    foreach ($id in @($Claim.evidence)) {
        if (-not $SegmentsById.ContainsKey([string]$id)) { continue }
        $s = $SegmentsById[[string]$id]
        foreach ($f in 'table_caption', 'table_header', 'lead_in') { $v = Get-CwField $s $f; if ($v) { $parts.Add([string]$v) } }
        $parts.Add([string](Get-CwField $s 'text'))
    }
    $parts -join ' '
}

function Resolve-ClaimExtractPrompt {
    <#
    .SYNOPSIS
        The extractor's system prompt: the production claim-extract-r5 by default, or -PromptFile, a .prompt file loaded exactly the way Get-Prompt
        loads one (an experiment variant that lives outside scripts/AITriad/Prompts; t/1270). Returns { Text; File; Name; Sha256 } where Sha256 is the
        file's bytes. A missing file or a name that is not *.prompt is refused. The repair prompt is never replaced.
    #>
    [CmdletBinding()]
    param([string]$PromptFile)
    if (-not $PromptFile) {
        $def = Join-Path (Join-Path $script:ModuleRoot 'Prompts') 'claim-extract-r5.prompt'
        $sha = if (Test-Path -LiteralPath $def -PathType Leaf) { (Get-FileHash -LiteralPath $def -Algorithm SHA256).Hash.ToLowerInvariant() } else { $null }
        return [pscustomobject]@{ Text = (Get-Prompt -Name 'claim-extract-r5'); File = $null; Name = 'claim-extract-r5'; Sha256 = $sha }
    }
    $full = [System.IO.Path]::GetFullPath($PromptFile)
    if (-not (Test-Path -LiteralPath $full -PathType Leaf) -or [System.IO.Path]::GetExtension($full) -ne '.prompt') {
        throw (New-ActionableError -AsErrorRecord -Goal 'Load the extraction prompt variant' -Problem "-PromptFile '$PromptFile' is not an existing *.prompt file." -Location 'ClaimExtraction.ps1 Resolve-ClaimExtractPrompt' `
            -NextSteps @('Pass the path of a .prompt file (for example research/comp-linguist/analyses/r5-pilot/variants/v1-owned-only.prompt)', 'Or leave -PromptFile out to use the production claim-extract-r5'))
    }
    $dir = Split-Path -Parent $full; $name = [System.IO.Path]::GetFileNameWithoutExtension($full)
    [pscustomobject]@{ Text = (Get-Prompt -Name $name -PromptsDir $dir); File = $full; Name = $name; Sha256 = (Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash.ToLowerInvariant() }
}

function Get-ClaimWireRawEvidence {
    # The evidence ids of a wire claim EXACTLY as the model wrote them (a copy, taken before any normalization). Plain assignments: no one-item unrolling.
    [CmdletBinding()]
    param($Wire)
    $raw = $null
    if ($Wire -is [System.Collections.IDictionary]) { if ($Wire.Contains('e')) { $raw = $Wire['e'] } }
    elseif ($null -ne $Wire -and $Wire.PSObject.Properties['e']) { $raw = $Wire.PSObject.Properties['e'].Value }
    if ($null -eq $raw) { return , @() }
    return , @(@($raw) | ForEach-Object { $_ })
}

function ConvertTo-ClaimWindowEvidenceIds {
    <#
    .SYNOPSIS
        Normalizes the evidence ids ('e') of one wire claim against the ids of the window (t/1358, TL t/1359#7): a local model writes '[s1]' for 's1' (it echoes
        the bracket of the prompt's '[s1] text' lines). One pair of surrounding square brackets and the whitespace around it are stripped, and the result is
        accepted ONLY when it exactly equals an id of the window; anything else (nested or partial brackets, an unknown id, an id that is already exact) is left
        unchanged, so it is dropped later exactly as before. Mutates the claim's 'e' in place. Returns how many ids were rewritten. Pure: no model call.
    #>
    [CmdletBinding()]
    [OutputType([int])]
    param($Wire, [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$WindowIds)
    $ids = [System.Collections.Generic.HashSet[string]]::new([string[]]$WindowIds, [System.StringComparer]::Ordinal)
    # plain assignments: an if-expression would unroll a one-item list into a string (the same trap Expand-ClaimWire notes for 'u')
    $raw = $null
    if ($Wire -is [System.Collections.IDictionary]) { if ($Wire.Contains('e')) { $raw = $Wire['e'] } }
    elseif ($Wire.PSObject.Properties['e']) { $raw = $Wire.PSObject.Properties['e'].Value }
    if ($null -eq $raw -or $raw -is [string]) { return 0 }   # not a list of ids: Expand-ClaimWire refuses or handles it as before
    $n = 0; $out = [System.Collections.Generic.List[object]]::new()
    foreach ($id in @($raw)) {
        if ($id -isnot [string] -or $ids.Contains($id)) { $out.Add($id); continue }
        $t = $id.Trim()
        if ($t.Length -ge 2 -and $t.StartsWith('[') -and $t.EndsWith(']')) {
            $inner = $t.Substring(1, $t.Length - 2).Trim()
            if ($ids.Contains($inner)) { $out.Add($inner); $n++; continue }
        }
        $out.Add($id)
    }
    if ($n -gt 0) { if ($Wire -is [System.Collections.IDictionary]) { $Wire['e'] = @($out) } else { $Wire.e = @($out) } }
    $n
}

function Invoke-ClaimWindowExtraction {
    <#
    .SYNOPSIS
        Spec step 4 for one window: build the prompt, call the extractor, expand and filter the claims, run the hard checks
        with one repair call and one re-check, set flags, and give a claim with unresolved expressions one retry.
    .PARAMETER Invoke
        Scriptblock ($Prompt, $System, $Schema) returning { Text; FinishedByLength }. Required: this function chooses no model.
    .PARAMETER WiderContext
        Scriptblock ($Claim) returning the extra context text for the unresolved retry (spec step 4: the preceding window,
        the section's opening paragraph and the full definitions list). Optional; without it the retry is skipped and logged.
    .OUTPUTS
        { Claims; Log; NeedsHalving } Each claim: proposition, evidence, type, speech_act, attribution, unresolved, flags, status
        (unjudged | rejected | unresolved), window_index, repaired (bool).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Window,
        [Parameter(Mandatory)][object[]]$Segments,
        $Metadata,
        [object[]]$Definitions = @(),
        [Parameter(Mandatory)][scriptblock]$Invoke,
        [scriptblock]$WiderContext,
        # an experiment variant of the extraction prompt (t/1270); the default is the production claim-extract-r5
        [string]$PromptFile,
        # t/1245 experiments, both off by default (the prompt is then byte-identical to r5): a document outline after the section line, and read-only earlier text before the segment lines
        [string]$Outline = '',
        [string]$Overlap = ''
    )
    $log = [System.Collections.Generic.List[string]]::new()
    $byId = @{}; foreach ($s in $Segments) { $byId[[string](Get-CwField $s 'id')] = $s }
    $windowIds = @(@($Window.owned) + @($Window.context_before) + @($Window.context_after) | Where-Object { $_ } | ForEach-Object { [string]$_ })
    $warnNormalized = { param($n, $call) if ($n -gt 0) { $log.Add("evidence_ids_normalized: $n in the $call (window $($Window.index))"); Write-Warning "Invoke-ClaimWindowExtraction: normalized $n bracketed evidence id(s) in the model's $call (window $($Window.index)); '[s1]' was read as 's1'." } }
    $windowText = (@($Window.owned) | ForEach-Object { [string](Get-CwField $byId[$_] 'text') }) -join ' '
    $defSel = Select-ClaimDefinitions -Definitions $Definitions -WindowText $windowText
    foreach ($t in @($defSel.Truncated)) { $log.Add("definition_truncated: '$t' did not fit the 300-token cap in window $($Window.index)") }
    $head = [System.Collections.Generic.List[string]]::new()
    $ml = Get-ClaimMetadataLine $Metadata; if ($ml) { $head.Add("Document: $ml") }
    if ($Window.heading_path) { $head.Add("Section: $($Window.heading_path)") }
    foreach ($d in @($defSel.Definitions)) { $head.Add("Definition [$($d.segment)]: $($d.text)") }
    if ($Outline) { $head.Add($Outline) }
    if ($Overlap) { $head.Add($Overlap) }
    $prompt = ($head -join "`n") + "`n`n" + (Format-ClaimWindowSegments -Window $Window -Segments $Segments)
    $system = (Resolve-ClaimExtractPrompt -PromptFile $PromptFile).Text

    $resp = & $Invoke $prompt $system $script:ClaimExtractionSchema
    $parsed = if ($resp.FinishedByLength) { $null } else { ConvertFrom-ClaimModelJson $resp.Text }
    if ($null -eq $parsed -or -not $parsed.PSObject.Properties['claims']) {
        $log.Add("window_failed: output was truncated or not valid claims JSON (window $($Window.index)); the window should be halved and re-run")
        return [pscustomobject]@{ Claims = @(); Log = @($log); NeedsHalving = $true; Dropped = @() }
    }
    $claims = [System.Collections.Generic.List[object]]::new()
    # t/1358: every dropped claim is recorded with its evidence ids exactly as the model wrote them (before normalization) and the reason (the run's dropped.jsonl)
    $dropped = [System.Collections.Generic.List[object]]::new()
    $wires = @($parsed.claims)
    $rawIds = @(foreach ($wire in $wires) { , (Get-ClaimWireRawEvidence $wire) })
    $nNorm = 0; foreach ($wire in $wires) { $nNorm += ConvertTo-ClaimWindowEvidenceIds -Wire $wire -WindowIds $windowIds }
    & $warnNormalized $nNorm 'extraction reply'
    for ($wi = 0; $wi -lt $wires.Count; $wi++) {
        $wire = $wires[$wi]
        try { $c = Expand-ClaimWire $wire } catch {
            $msg = $_.Exception.Message -replace '\s+', ' '
            $c0e = Get-ClaimWireRawEvidence $wire   # the ids after the bracket normalisation (t/1412 B5 normalised_evidence)
            $log.Add("claim_invalid: $msg")
            $pw = if ($wire -is [System.Collections.IDictionary]) { if ($wire.Contains('p')) { [string]$wire['p'] } else { '' } } elseif ($wire.PSObject.Properties['p']) { [string]$wire.p } else { '' }
            $dropped.Add([pscustomobject]@{ reason = 'claim_invalid'; proposition = $pw; evidence_raw = $rawIds[$wi]; evidence_normalised = @($c0e); window_index = $Window.index; detail = $msg })
            continue
        }
        $own = Select-ClaimOwnedEvidence -Claims @($c) -OwnedIds @($Window.owned)
        if (@($own.Kept).Count -eq 0) {
            $log.Add("claim_dropped_no_owned_evidence: '$($c.proposition)'")
            $dropped.Add([pscustomobject]@{ reason = 'no_owned_evidence'; proposition = [string]$c.proposition; evidence_raw = $rawIds[$wi]; evidence_normalised = @($c.evidence); window_index = $Window.index; detail = '' })
            continue
        }
        $c | Add-Member -NotePropertyName window_index -NotePropertyValue $Window.index -Force
        $c | Add-Member -NotePropertyName repaired -NotePropertyValue $false -Force
        $c | Add-Member -NotePropertyName status -NotePropertyValue 'unjudged' -Force
        $c | Add-Member -NotePropertyName flags -NotePropertyValue @() -Force
        $c | Add-Member -NotePropertyName hard_check_failures -NotePropertyValue @() -Force   # names from the FIRST check, before any repair (pilot report contract, t/1289)

        # hard checks: one repair call and one re-check, then rejected
        $extra = Get-ClaimExtraEvidence -Claim $c -SegmentsById $byId
        $chk = Test-ClaimHardChecks -Claim $c -SegmentsById $byId -OwnedIds @($Window.owned) -ExtraEvidenceText $extra
        $c.hard_check_failures = @($chk.Failures | ForEach-Object { $_.Check })
        if (-not $chk.Passed) {
            $f0 = $chk.Failures[0]
            $rp = Get-Prompt -Name 'claim-repair-r5' -Replacements @{
                claim = ($c.proposition -replace '\$', '$$$$'); ids = (($c.evidence) -join ', '); label = $f0.Check; reason = ($f0.Reason -replace '\$', '$$$$')
                evidence_text = ((Get-ClaimEvidenceText -Claim $c -SegmentsById $byId) -replace '\$', '$$$$') }
            $rr = & $Invoke $rp '' $script:ClaimRepairSchema
            $fixed = $null
            $rj = if ($rr -and -not $rr.FinishedByLength) { ConvertFrom-ClaimModelJson $rr.Text } else { $null }
            if ($rj) { & $warnNormalized (ConvertTo-ClaimWindowEvidenceIds -Wire $rj -WindowIds $windowIds) 'repair reply' }
            if ($rj -and $rj.PSObject.Properties['action'] -and [string]$rj.action -eq 'fix') {
                $merged = [ordered]@{ p = $c.proposition; e = @($c.evidence); t = (@{ empirical = 'emp'; normative = 'norm'; strategic = 'strat' }[$c.type]) }
                # carry the original's s, a and u too (wire form): otherwise Expand-ClaimWire defaults them, turning a reported claim into the document's own
                foreach ($pair in @(@('s', 'speech_act', $script:ClaimWireActs), @('a', 'attribution', $script:ClaimWireAttr))) {
                    $wk = @($pair[2].Keys | Where-Object { $pair[2][$_] -eq $c.($pair[1]) })
                    if ($wk.Count -eq 1) { $merged[$pair[0]] = $wk[0] }
                }
                if (@($c.unresolved).Count -gt 0) { $merged['u'] = @($c.unresolved) }
                foreach ($k in 'p', 'e', 't', 's', 'a', 'u') { if ($rj.PSObject.Properties[$k] -and $null -ne $rj.$k -and -not ($rj.$k -is [string] -and $rj.$k -eq '')) { $merged[$k] = $rj.$k } }
                try { $fixed = Expand-ClaimWire ([pscustomobject]$merged) } catch { $log.Add("repair_invalid: $($_.Exception.Message -replace '\s+', ' ')") }
            }
            elseif ($rj -and $rj.PSObject.Properties['action'] -and [string]$rj.action -eq 'drop') { $log.Add("repair_said_drop: '$($c.proposition)'") }
            else { $log.Add("repair_unparsable: '$($c.proposition)'") }
            $c.repaired = $true
            if ($fixed -and @((Select-ClaimOwnedEvidence -Claims @($fixed) -OwnedIds @($Window.owned)).Kept).Count -gt 0) {
                $chk2 = Test-ClaimHardChecks -Claim $fixed -SegmentsById $byId -OwnedIds @($Window.owned) -ExtraEvidenceText (Get-ClaimExtraEvidence -Claim $fixed -SegmentsById $byId)
                if ($chk2.Passed) { foreach ($n in 'proposition', 'evidence', 'type', 'speech_act', 'attribution', 'unresolved') { $c.$n = $fixed.$n } }
                else { $c.status = 'rejected'; $log.Add("rejected_after_repair: '$($c.proposition)' ($($chk2.Failures[0].Check))") }
            }
            else { $c.status = 'rejected'; $log.Add("rejected_repair_dropped_or_invalid: '$($c.proposition)' ($($f0.Check))") }
        }
        if ($c.status -ne 'rejected') {
            $c.flags = @(Get-ClaimFlags -Claim $c -EvidenceText (Get-ClaimEvidenceText -Claim $c -SegmentsById $byId))
            if (@($c.unresolved).Count -gt 0) {
                if ($WiderContext) {
                    $ctx = & $WiderContext $c
                    $subWin = [pscustomobject]@{ index = $Window.index; heading_path = $Window.heading_path; owned = @($c.evidence | Where-Object { $byId.ContainsKey([string]$_) }); context_before = @(); context_after = @(); table_header = $null; table_caption = $null }
                    # spec step 4: the retry carries the FULL definitions list (not only the window-selected ones), plus the wider context
                    $rhead = @($head | Where-Object { $_ -notmatch '^Definition \[' }) + @($Definitions | ForEach-Object { "Definition [$($_.segment)]: $($_.text)" })
                    $rprompt = ($rhead -join "`n") + "`n" + [string]$ctx + "`n`n" + (Format-ClaimWindowSegments -Window $subWin -Segments $Segments)
                    $r2 = & $Invoke $rprompt $system $script:ClaimExtractionSchema
                    $p2 = if ($r2 -and -not $r2.FinishedByLength) { ConvertFrom-ClaimModelJson $r2.Text } else { $null }
                    $again = $null
                    if ($p2 -and $p2.PSObject.Properties['claims']) {
                        $cands = @($p2.claims)
                        $nRetry = 0; foreach ($cw in $cands) { $nRetry += ConvertTo-ClaimWindowEvidenceIds -Wire $cw -WindowIds $windowIds }
                        & $warnNormalized $nRetry 'retry reply'
                        if ($cands.Count -gt 1) { $log.Add("retry_returned_$($cands.Count)_claims: picking the one whose evidence overlaps the original's") }
                        $pick = $cands | Where-Object { @(@($_.e) | Where-Object { $_ -in @($c.evidence) }).Count -gt 0 } | Select-Object -First 1
                        if ($pick) { try { $again = Expand-ClaimWire $pick } catch { $log.Add("retry_invalid: $($_.Exception.Message -replace '\s+', ' ')") } }
                        elseif ($cands.Count -gt 0) { $log.Add("retry_no_claim_overlaps_original_evidence: '$($c.proposition)'") }
                    }
                    if ($again -and @($again.unresolved).Count -eq 0 -and @((Select-ClaimOwnedEvidence -Claims @($again) -OwnedIds @($Window.owned)).Kept).Count -gt 0) {
                        $c2chk = Test-ClaimHardChecks -Claim $again -SegmentsById $byId -OwnedIds @($Window.owned) -ExtraEvidenceText (Get-ClaimExtraEvidence -Claim $again -SegmentsById $byId)
                        if ($c2chk.Passed) { foreach ($n in 'proposition', 'evidence', 'type', 'speech_act', 'attribution', 'unresolved') { $c.$n = $again.$n }; $c.flags = @(Get-ClaimFlags -Claim $c -EvidenceText (Get-ClaimEvidenceText -Claim $c -SegmentsById $byId)) }
                        else { $c.status = 'unresolved' }
                    }
                    else { $c.status = 'unresolved' }
                }
                else { $c.status = 'unresolved'; $log.Add("unresolved_no_wider_context: '$($c.proposition)' (no retry context supplied)") }
            }
        }
        $claims.Add($c)
    }
    [pscustomobject]@{ Claims = @($claims); Log = @($log); NeedsHalving = $false; Dropped = @($dropped) }
}

function Get-ClaimModelPrice {
    <#
    .SYNOPSIS
        The registry price of a model (USD per million tokens) from ai-models.json 'pricing', through the same loader as Get-AICostReport.
        Fails closed: a model with no price, or a row without inputPer1M and outputPer1M, throws, because an unpriced call cannot be capped
        (the same rule as claimJudgeCli). A missing cachedInputPer1M falls back to the full input rate.
        InputPer1M includes today's extra charge for a stored prompt (t/3922, Get-AIInputPriceFactor).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Model, [hashtable]$PriceTable)
    if (-not $PriceTable) { $PriceTable = (Get-AICostPricing).Pricing }
    $row = if ($PriceTable.ContainsKey($Model) -and -not $Model.StartsWith('_')) { $PriceTable[$Model] } else { $null }
    $in = if ($row) { Get-CwField $row 'inputPer1M' } else { $null }
    $out = if ($row) { Get-CwField $row 'outputPer1M' } else { $null }
    if ($null -eq $in -or $null -eq $out) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Price a model for a spend cap' -Problem "Model '$Model' has no inputPer1M/outputPer1M price in ai-models.json, so a USD cap cannot be enforced." `
            -Location 'ClaimExtraction.ps1 Get-ClaimModelPrice' -NextSteps @('Add the model''s pricing to ai-models.json (pricing.<model id>)', 'Use a priced model'))
    }
    $cached = Get-CwField $row 'cachedInputPer1M'
    [pscustomobject]@{ Model = $Model; InputPer1M = [double]$in * (Get-AIInputPriceFactor -Row $row); OutputPer1M = [double]$out; CachedInputPer1M = $(if ($null -ne $cached) { [double]$cached } else { [double]$in }) }
}

function New-ClaimBudgetedInvoke {
    <#
    .SYNOPSIS
        Wraps a model caller with a hard budget: before each call it aborts (throws) when MaxCalls is reached or the tallied
        cost has reached CapUsd; after each call it adds the reported tokens at the model's price from ai-models.json (Get-ClaimModelPrice,
        fail closed on an unpriced model). Cached input tokens are billed at the cached rate; thinking tokens at the output rate.
    .OUTPUTS
        { Invoke; Tally } where Tally is a live object { Calls; InputTokens; OutputTokens; Usd; Aborted }.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][scriptblock]$Caller,
        [Parameter(Mandatory)][int]$MaxCalls,
        [Parameter(Mandatory)][double]$CapUsd,
        [Parameter(Mandatory)][string]$Model,
        # test seam only: a price table shaped like ai-models.json 'pricing'. The default is the real registry.
        [hashtable]$PriceTable,
        # Soft stop (spec A4): when the tally reaches it the run stops with a clear message unless -ContinueAfterSoftStop. 0 = none.
        [double]$SoftStopUsd = 0,
        [switch]$ContinueAfterSoftStop,
        # Projected check before every call: abort when tally + (prompt tokens x input rate + this many output tokens x output rate) would cross CapUsd. 0 = off.
        [int]$MaxOutputTokensPerCall = 0
    )
    $price = Get-ClaimModelPrice -Model $Model -PriceTable $PriceTable
    $tally = [pscustomobject]@{ Calls = 0; InputTokens = 0L; OutputTokens = 0L; CachedTokens = 0L; ThoughtsTokens = 0L; VisibleOutputTokens = 0L; Usd = 0.0; Aborted = ''; Model = $Model; InputPer1M = $price.InputPer1M; OutputPer1M = $price.OutputPer1M; CachedInputPer1M = $price.CachedInputPer1M }
    # $core is a module-bound scriptblock (keeps module command resolution); the closure below only forwards to it.
    $core = {
        param($tally, $Caller, $MaxCalls, $CapUsd, $price, $Soft, $Continue, $MaxOut, $Prompt, $System, $Schema)
        if ($tally.Calls -ge $MaxCalls) { $tally.Aborted = "MaxCalls $MaxCalls reached"; throw (New-ActionableError -AsErrorRecord -Goal 'Run the claim extraction smoke within its budget' -Problem "The call limit of $MaxCalls is reached ($($tally.Calls) calls, $([math]::Round($tally.Usd, 5)) USD)." -Location 'ClaimExtraction.ps1 New-ClaimBudgetedInvoke' -NextSteps @('Stop; anything beyond the approved run needs a new TL go')) }
        if ($tally.Usd -ge $CapUsd) { $tally.Aborted = "cap $CapUsd USD reached"; throw (New-ActionableError -AsErrorRecord -Goal 'Run the claim extraction smoke within its budget' -Problem "The spend cap of $CapUsd USD is reached ($([math]::Round($tally.Usd, 5)) USD after $($tally.Calls) calls)." -Location 'ClaimExtraction.ps1 New-ClaimBudgetedInvoke' -NextSteps @('Stop; anything beyond the approved run needs a new TL go')) }
        if ($Soft -gt 0 -and -not $Continue -and $tally.Usd -ge $Soft) { $tally.Aborted = "soft stop $Soft USD reached"; throw (New-ActionableError -AsErrorRecord -Goal 'Run the claim extraction within its budget' -Problem "The soft stop of $Soft USD is reached ($([math]::Round($tally.Usd, 5)) USD after $($tally.Calls) calls). The run stops here so the spend can be reviewed." -Location 'ClaimExtraction.ps1 New-ClaimBudgetedInvoke' -NextSteps @('Review the spend and report; continue only with -ContinueAfterSoftStop and the TL''s agreement')) }
        if ($MaxOut -gt 0) {
            $projected = ((([string]$Prompt).Length + ([string]$System).Length) / 4.0 * $price.InputPer1M + $MaxOut * $price.OutputPer1M) / 1e6
            if (($tally.Usd + $projected) -gt $CapUsd) { $tally.Aborted = "next call would cross the cap $CapUsd USD"; throw (New-ActionableError -AsErrorRecord -Goal 'Run the claim extraction within its budget' -Problem "The next call is projected at $([math]::Round($projected, 5)) USD on top of $([math]::Round($tally.Usd, 5)) USD, which would cross the cap of $CapUsd USD." -Location 'ClaimExtraction.ps1 New-ClaimBudgetedInvoke' -NextSteps @('Stop; anything beyond the approved cap needs a new TL go')) }
        }
        $tally.Calls++
        try { $r = & $Caller $Prompt $System $Schema }
        catch { $tally.Usd += 0.001; throw }   # a provider may charge before it fails: count a flat 0.001 USD for the failed call
        $u = if ($r -and $r.PSObject.Properties['Usage']) { $r.Usage } else { $null }
        if ($u) {
            $th = if ($u.PSObject.Properties['ThoughtsTokens']) { [long]$u.ThoughtsTokens } else { 0L }
            $in = [long]$u.InputTokens; $out = [long]$u.OutputTokens + $th   # OutputTokens (billed) = visible + thinking; the two are also tallied apart (t/1270)
            $cached = if ($u.PSObject.Properties['CachedTokens']) { [math]::Min([long]$u.CachedTokens, $in) } else { 0L }
            $tally.InputTokens += $in; $tally.OutputTokens += $out; $tally.CachedTokens += $cached; $tally.ThoughtsTokens += $th; $tally.VisibleOutputTokens += [long]$u.OutputTokens
            # t/3916: an Azure reply is priced by the model that answered.
            $p = $price
            if ($r.PSObject.Properties['ReportedModel']) { $o = Get-AIServedPriceOverride -Model $tally.Model -Served ([string]$r.ReportedModel); if ($o) { $p = $o } }
            $tally.Usd += (($in - $cached) * $p.InputPer1M + $cached * $p.CachedInputPer1M + $out * $p.OutputPer1M) / 1e6
        }
        else { $tally.Usd += 0.001   # no usage reported: count a flat 0.001 USD so a silent provider cannot dodge the cap
        }
        $r
    }
    $inv = { param($Prompt, $System, $Schema) & $core $tally $Caller $MaxCalls $CapUsd $price $SoftStopUsd $ContinueAfterSoftStop $MaxOutputTokensPerCall $Prompt $System $Schema }.GetNewClosure()
    [pscustomobject]@{ Invoke = $inv; Tally = $tally }
}
