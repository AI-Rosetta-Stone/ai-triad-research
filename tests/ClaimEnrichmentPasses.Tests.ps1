# Tag: ingestion (t/1453)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    E3 evidence profile, E2 relations and E8 key-point view over a stored claim run (t/1453). Mock caller, $0. Pins the code checks: a number,
    source or date the model returns that is not in the evidence text is dropped and logged; a pair number the model invents or skips writes no row;
    the model never sees a claim id; E8 makes no model call.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    # t/1787: pins that a call record takes the answering model from Get-ClaimCallModel, not from the request: swap the helper in the module scope for one that
    # answers 'sentinel-served', run the body, put the real helper back. (A Pester mock does not reach the function reference the capture sites take.)
    function script:WithSentinelModel([scriptblock]$Body) {
        $mod = Get-Module AITriad
        $orig = & $mod { ${function:Get-ClaimCallModel} }
        & $mod { Set-Item function:Get-ClaimCallModel -Value { param($Result, $Requested, [switch]$Assert) [pscustomobject]@{ Served = 'sentinel-served'; Reported = 'sentinel-reported'; Match = $true } } }
        try { & $Body } finally { & $mod { param($sb) Set-Item function:Get-ClaimCallModel -Value $sb } $orig }
    }    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    $script:Price = @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1.0; outputPer1M = 1.0 } }
    $script:Model = 'gemini-3.5-flash-lite'
    $script:Canon = 'In a trial of 212 clinics, reminders cut missed visits by 31%, said the Clinic Access Group in 2024. We recommend funding. Critics say it fails.'
    function script:Vec([hashtable]$W) { $v = [double[]]::new(384); foreach ($k in $W.Keys) { $v[[int]$k] = [double]$W[$k] }; , $v }
    $script:Vectors = @{ 'The trial cut missed visits.' = (script:Vec @{ 0 = 1; 1 = 0.2 }); 'Reminders work.' = (script:Vec @{ 0 = 0.9; 1 = 0.3 }); 'Fund it.' = (script:Vec @{ 5 = 1 }) }
    $script:Embedder = { param($t, $i) $h = @{}; for ($k = 0; $k -lt $t.Count; $k++) { $h[$i[$k]] = $script:Vectors[$t[$k]] }; $h }
    function script:Span([int]$S, [int]$E) { @{ segment_id = "s$S"; start = $S; end = $E; text_sha256 = 'x' } }
    # Three claims: c1 cites the trial sentence, c2 cites the same, c3 has an unplaced span (no offsets).
    function script:NewRun([string]$Root) {
        $d = Join-Path $Root 'doc-a'; $r = Join-Path $d 'runs/run-1'; New-Item -ItemType Directory -Force -Path $r | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $d 'current.json'), '{"run_id":"run-1"}')
        [System.IO.File]::WriteAllText((Join-Path $r 'manifest.json'), '{"run_id":"run-1","doc_id":"doc-a","enrich_current":{}}')
        [System.IO.File]::WriteAllText((Join-Path $r 'canonical.txt'), $script:Canon)
        $trialEnd = $script:Canon.IndexOf('2024.') + 5
        $cl = @(
            @{ claim_id = 'doc-a@a#0'; proposition = 'The trial cut missed visits.'; proposition_sha256 = ('{0:x64}' -f 1); evidence = @(script:Span 0 $trialEnd); status = 'accepted'; speech_act = 'assertion'; attribution = 'document' }
            @{ claim_id = 'doc-a@b#0'; proposition = 'Reminders work.'; proposition_sha256 = ('{0:x64}' -f 2); evidence = @(script:Span 0 $trialEnd); status = 'unjudged'; speech_act = 'assertion'; attribution = 'reported_endorsed' }
            @{ claim_id = 'doc-a@c#0'; proposition = 'Fund it.'; proposition_sha256 = ('{0:x64}' -f 3); evidence = @(@{ segment_id = 's9'; start = $null; end = $null; text_sha256 = $null }); status = 'accepted'; speech_act = 'assertion'; attribution = 'document' })
        [System.IO.File]::WriteAllText((Join-Path $r 'claims.jsonl'), ((($cl | ForEach-Object { $_ | ConvertTo-Json -Compress -Depth 6 }) -join "`n") + "`n"))
        $r
    }
    $script:Called = [System.Collections.Generic.List[string]]::new(); $script:Reply = '{}'
    $script:Caller = { param($Prompt, $System, $Schema) $script:Called.Add($Prompt); [pscustomobject]@{ Text = $script:Reply; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 10 } } }
    function script:Pass([string]$Cmd, [double]$CapUsd = 100, [int]$CapCalls = 100) {
        script:M {
            param($Root, $Cmd, $Caller, $Model, $Price, $LedgerPath, $CapUsd, $CapCalls)
            $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'
            $led = New-ClaimLedger -Path $LedgerPath -RunId 'run-1' -CapUsd $CapUsd -CapCalls $CapCalls
            & $Cmd -Run $run -Ledger $led -Caller $Caller -Model $Model -PriceTable $Price
        } @($script:Root, $Cmd, $script:Caller, $script:Model, $script:Price, $script:LedgerPath, $CapUsd, $CapCalls)
    }
    function script:Embed { script:M { param($Root, $E) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; [void](Invoke-ClaimEmbeddingPass -Run $run -Embedder $E) } @($script:Root, $script:Embedder) }
    function script:EditClaims([scriptblock]$Edit) {
        $f = Join-Path $script:RunDir 'claims.jsonl'
        $c = @([System.IO.File]::ReadAllLines($f) | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json -AsHashtable })
        foreach ($x in $c) { & $Edit $x }
        [System.IO.File]::WriteAllText($f, ((($c | ForEach-Object { $_ | ConvertTo-Json -Compress -Depth 8 }) -join "`n") + "`n"))
    }

    function script:Analyse { script:M { param($Root, $Caller, $Model, $Price, $LedgerPath, $Meta) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'
            $led = New-ClaimLedger -Path $LedgerPath -RunId 'run-1' -CapUsd 100 -CapCalls 100
            Invoke-ClaimDocAnalysisPass -Run $run -Ledger $led -Caller $Caller -Model $Model -PriceTable $Price -Metadata $Meta } @($script:Root, $script:Caller, $script:Model, $script:Price, $script:LedgerPath, $script:Meta) }
}

Describe 'Enrichment passes over a stored run' {
BeforeEach {
    $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) ("enp-" + [guid]::NewGuid().ToString('N')); $script:RunDir = script:NewRun $script:Root
    script:M { param($Root, $E) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; [void](Invoke-ClaimEmbeddingPass -Run $run -Embedder $E) } @($script:Root, $script:Embedder)
    $script:Called.Clear(); $script:LedgerPath = Join-Path $script:Root 'ledger/ledger.jsonl'
}
AfterEach { Remove-Item -Recurse -Force $script:Root -ErrorAction SilentlyContinue }

Describe 'E3 evidence profile' {
    It 'keeps values found in the evidence text, drops and logs the rest, and skips a claim with no offsets without a call' {
        $script:Reply = '{"evidence_type":"survey","numbers":["212","31%","99"],"refers_to_date":"2023","named_sources":["Clinic Access Group","WHO","Clinic Access Group"]}'
        $res = script:Pass 'Invoke-ClaimEvidenceProfilePass' 3>$null
        $script:Called.Count | Should -Be 2
        $script:Called[0] | Should -BeLike "Claim: The trial cut missed visits.`nEvidence: In a trial of 212 clinics*2024."
        $res.Warnings.no_evidence_text | Should -Be 1
        @($res.Rows).Count | Should -Be 2
        $r = $res.Rows[0]
        $r.evidence_type | Should -Be 'survey'
        @($r.numbers) | Should -Be @('212', '31%')
        @($r.named_sources) | Should -Be @('Clinic Access Group')
        $r.refers_to_date | Should -BeNullOrEmpty
        @($res.Dropped | Where-Object claim_id -eq 'doc-a@a#0' | ForEach-Object value) | Should -Be @('99', 'WHO', '2023')
        $res.Warnings.dropped_values | Should -Be 6
        (Get-Content -Raw (Join-Path $script:RunDir 'manifest.json') | ConvertFrom-Json).enrich_current.evidence_profile | Should -Match '^enrich/evidence_profile\.[0-9a-f]{12}\.jsonl$'
    }
    It 'records the model that answered, and the model the API reported, in each call record (t/1787), not a copy of the request' {
        $script:Reply = '{"evidence_type":"survey","numbers":["212"],"refers_to_date":null,"named_sources":[]}'
        $keep = $script:Caller
        $script:Caller = { param($Prompt, $System, $Schema) $script:Called.Add($Prompt); [pscustomobject]@{ Text = $script:Reply; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 10; OutputTokens = 5 }; ServedModel = 'gemini-3.5-flash-lite'; ReportedModel = 'gemini-3.5-flash-lite-001' } }
        try { $null = script:Pass 'Invoke-ClaimEvidenceProfilePass' 3>$null } finally { $script:Caller = $keep }
        $f = @(Get-ChildItem (Join-Path $script:RunDir 'enrich') -Filter 'evidence_profile.calls.*.jsonl')[0]
        $recs = @([System.IO.File]::ReadAllLines($f.FullName) | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
        $recs.Count | Should -BeGreaterThan 0
        foreach ($r in $recs) { $r.model_requested | Should -Be 'gemini-3.5-flash-lite'; $r.model_resolved | Should -Be 'gemini-3.5-flash-lite'; $r.model_reported | Should -Be 'gemini-3.5-flash-lite-001' }
    }
    It 'the call record takes model_resolved and model_reported from the call, not from the request (the helper is the source)' {
        $script:Reply = '{"evidence_type":"survey","numbers":["212"],"refers_to_date":null,"named_sources":[]}'
        script:WithSentinelModel {
        $null = script:Pass 'Invoke-ClaimEvidenceProfilePass' 3>$null
        $f = @(Get-ChildItem (Join-Path $script:RunDir 'enrich') -Filter 'evidence_profile.calls.*.jsonl')[0]
        $recs = @([System.IO.File]::ReadAllLines($f.FullName) | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
        $recs.Count | Should -BeGreaterThan 0
        foreach ($r in $recs) { $r.model_resolved | Should -Be 'sentinel-served'; $r.model_reported | Should -Be 'sentinel-reported' }
        }
    }
    It 'a call answered by ANOTHER model than the pinned one fails the pass and writes nothing: it is never recorded as the pinned model''s answer' {
        $script:Reply = '{"evidence_type":"survey","numbers":["212"],"refers_to_date":null,"named_sources":[]}'
        $keep = $script:Caller
        $script:Caller = { param($Prompt, $System, $Schema) [pscustomobject]@{ Text = $script:Reply; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 10; OutputTokens = 5 }; ServedModel = 'gemini-3.1-flash-lite'; ReportedModel = 'gemini-3.1-flash-lite' } }
        try { $res = script:Pass 'Invoke-ClaimEvidenceProfilePass' 3>$null } finally { $script:Caller = $keep }
        $res.Halted | Should -BeLike "*'gemini-3.1-flash-lite' answered*"
        $res.Halted | Should -BeLike "*pinned 'gemini-3.5-flash-lite'*"
        $res.File | Should -BeNullOrEmpty
        @($res.Rows).Count | Should -Be 0
        Get-ChildItem (Join-Path $script:RunDir 'enrich') -Filter 'evidence_profile*' -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
    }
    It 't/1797: a reply cut by the output limit (FinishedByLength) fails the unit: no rows, nothing written, a halt that names the unit and the fix, and it is not checkpointed (a rerun redoes it)' {
        $keep = $script:Caller
        $script:Caller = { param($Prompt, $System, $Schema) [pscustomobject]@{ Text = '{"evidence_type":"survey","numbers":["212"],"refers_to_date":null,"named_sources":[]}'; FinishedByLength = $true; Usage = [pscustomobject]@{ InputTokens = 10; OutputTokens = 4096 } } }
        try { $res = script:Pass 'Invoke-ClaimEvidenceProfilePass' 3>$null } finally { $script:Caller = $keep }
        $res.Halted | Should -BeLike '*cut by the output limit*'
        $res.File | Should -BeNullOrEmpty
        @($res.Rows).Count | Should -Be 0
        Get-ChildItem (Join-Path $script:RunDir 'enrich') -Filter 'evidence_profile*' -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
        $ok = script:Pass 'Invoke-ClaimEvidenceProfilePass' 3>$null    # the same ledger, an honest reply: the cut unit is redone, nothing was skipped
        $ok.Halted | Should -BeNullOrEmpty
        $ok.Resumed | Should -Be 0
    }
    It 'the shared engine: a cap halt stops at the halting unit and writes nothing; a resume with the same ledger re-sends no finished unit' {
        $script:Reply = '{"evidence_type":"survey","numbers":["212"],"refers_to_date":null,"named_sources":[]}'
        $a = script:Pass 'Invoke-ClaimEvidenceProfilePass' 100 1 3>$null
        $a.Halted | Should -Not -BeNullOrEmpty
        $a.File | Should -BeNullOrEmpty
        $script:Called.Count | Should -Be 1
        Get-ChildItem (Join-Path $script:RunDir 'enrich') -Filter 'evidence_profile*' -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
        (Get-Content -Raw (Join-Path $script:RunDir 'manifest.json') | ConvertFrom-Json).enrich_current.PSObject.Properties['evidence_profile'] | Should -BeNullOrEmpty
        $first = $script:Called[0]
        $b = script:Pass 'Invoke-ClaimEvidenceProfilePass' 100 100 3>$null
        $b.Halted | Should -BeNullOrEmpty
        $b.Resumed | Should -Be 1
        $script:Called.Count | Should -Be 2
        @($script:Called | Where-Object { $_ -eq $first }).Count | Should -Be 1
        @($b.Rows).Count | Should -Be 2
    }
    It 'keeps a date that is in the text and writes no row for an evidence_type outside the five' {
        $script:Reply = '{"evidence_type":"survey","numbers":[],"refers_to_date":"2024","named_sources":[]}'
        (script:Pass 'Invoke-ClaimEvidenceProfilePass' 3>$null).Rows[0].refers_to_date | Should -Be '2024'
        Remove-Item -Recurse -Force (Join-Path $script:RunDir 'enrich/evidence_profile*'); Remove-Item -Recurse -Force (Join-Path $script:Root 'ledger')
        $script:Reply = '{"evidence_type":"rumour","numbers":[],"refers_to_date":null,"named_sources":[]}'
        $res = script:Pass 'Invoke-ClaimEvidenceProfilePass' 3>$null
        @($res.Rows).Count | Should -Be 0
        $res.Warnings.unparsed | Should -Be 2
    }
}

Describe 'E2 relations' {
    It 'pairs the claims over the cosine bar with the lower id first, hides ids from the model, and maps answers back' {
        $script:Reply = '{"pairs":[{"n":1,"relation":"supports","reason":"r"}]}'
        $res = script:Pass 'Invoke-ClaimRelationPass' 3>$null
        $script:Called.Count | Should -Be 1
        $script:Called[0] | Should -Be 'Pair 1: A: The trial cut missed visits. | B: Reminders work.'
        $script:Called[0] | Should -Not -Match 'doc-a@'
        @($res.Rows).Count | Should -Be 1
        $res.Rows[0].claim_id | Should -Be 'doc-a@a#0'; $res.Rows[0].other_claim_id | Should -Be 'doc-a@b#0'; $res.Rows[0].relation | Should -Be 'supports'
        $res.Rows[0].call_id | Should -Match ':e2:1$'
    }
    It 'writes no row for an invented, duplicate or off-list answer and counts an unanswered pair' {
        $script:Reply = '{"pairs":[{"n":7,"relation":"supports","reason":"r"},{"n":1,"relation":"agrees","reason":"r"}]}'
        $res = script:Pass 'Invoke-ClaimRelationPass' 3>$null
        @($res.Rows).Count | Should -Be 0
        $res.Warnings.unknown_pair_number | Should -Be 1; $res.Warnings.bad_label | Should -Be 1; $res.Warnings.unanswered_pair | Should -Be 1
    }
    It 'makes no call when no pair reaches the bar' {
        $script:Vectors['Reminders work.'] = (script:Vec @{ 9 = 1 })
        Remove-Item -Recurse -Force (Join-Path $script:RunDir 'enrich'); script:M { param($Root, $E) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; $m = Join-Path $run.RunDir 'manifest.json'; [System.IO.File]::WriteAllText($m, '{"run_id":"run-1","doc_id":"doc-a","enrich_current":{}}'); $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; [void](Invoke-ClaimEmbeddingPass -Run $run -Embedder $E) } @($script:Root, $script:Embedder)
        $res = script:Pass 'Invoke-ClaimRelationPass' 3>$null
        $script:Called.Count | Should -Be 0
        @($res.Rows).Count | Should -Be 0
    }
}

Describe 'E8 key-point view' {
    It 'lists eligible claims by node with stance, order and attribution, and calls no model' {
        $rows = @(
            @{ claim_id = 'doc-a@b#0'; node_id = 'saf-i-002'; rank = 1; cosine = 0.8; stance = 'disputes'; reason = 'r'; node_description_hash = 'h'; call_id = 'x'; stance_config_sha256 = 'c' }
            @{ claim_id = 'doc-a@a#0'; node_id = 'saf-i-002'; rank = 1; cosine = 0.9; stance = 'supports'; reason = 'r'; node_description_hash = 'h'; call_id = 'x'; stance_config_sha256 = 'c' }
            @{ claim_id = 'doc-a@a#0'; node_id = 'acc-b-001'; rank = 2; cosine = 0.7; stance = 'mentions'; reason = 'r'; node_description_hash = 'h'; call_id = 'x'; stance_config_sha256 = 'c' }
            @{ claim_id = 'doc-a@c#0'; node_id = 'acc-b-001'; rank = 1; cosine = 0.7; stance = 'qualifies'; reason = 'r'; node_description_hash = 'h'; call_id = 'x'; stance_config_sha256 = 'c' })
        $text = (($rows | ForEach-Object { $_ | ConvertTo-Json -Compress }) -join "`n") + "`n"
        $res = script:M { param($Root, $Text) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; [void](Write-ClaimEnrichFile -Run $run -Pass 'stance' -ConfigSha256 ('a' * 64) -Ext 'jsonl' -Text $Text); Get-ClaimKeyPointView -Run (Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a') } @($script:Root, $text)
        $script:Called.Count | Should -Be 0
        @($res.View.groups).Count | Should -Be 2
        # category order: b (acc-b-001) before i (saf-i-002); the mentions row is not a key point; claim c qualifies acc-b-001 and is accepted.
        $res.View.groups[0].node_id | Should -Be 'acc-b-001'
        @($res.View.groups[0].claims.claim_id) | Should -Be @('doc-a@c#0')
        $g = $res.View.groups[1]
        @($g.claims.claim_id) | Should -Be @('doc-a@a#0', 'doc-a@b#0')
        $g.claims[0].shown_as | Should -Be 'the document says'
        $g.claims[1].shown_as | Should -Be 'the document reports'
        $g.claims[1].unjudged | Should -BeTrue
        (Get-Content -Raw (Join-Path $script:RunDir 'manifest.json') | ConvertFrom-Json).enrich_current.keypoints | Should -Match '^enrich/keypoints\.'
    }
    It 'ships no key points without a stance pass (D-64, mentions links only): warns, returns null, writes no file, does not throw' {
        $r = script:M { param($Root) $w = $null; $o = Get-ClaimKeyPointView -Run (Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a') -WarningVariable w -WarningAction SilentlyContinue; [pscustomobject]@{ O = $o; W = "$w" } } @($script:Root)
        $r.O | Should -BeNullOrEmpty
        $r.W | Should -BeLike '*no stance pass*not shipped*'
        @(Get-ChildItem -Path $script:Root -Recurse -Filter 'keypoints.*' -ErrorAction SilentlyContinue).Count | Should -Be 0
    }
}

Describe 'E6 document analysis' {
    BeforeEach {
        $script:Reply = '{"evidence_type":"survey","numbers":["212"],"refers_to_date":null,"named_sources":["Clinic Access Group"]}'
        [void](script:Pass 'Invoke-ClaimEvidenceProfilePass' 3>$null)
        $script:Called.Clear(); Remove-Item -Recurse -Force (Join-Path $script:Root 'ledger')
        $script:Meta = [pscustomobject]@{ title = 'Reminders'; author = 'CAG'; date = '2024'; type = 'report' }
    }
    It 'sends labels not ids, maps labels back, drops a label it was not given, and fills cited works from E3 in code' {
        $script:Reply = '{"thesis":"Reminders work.","argument_structure":[{"conclusion":["c2"],"premises":["c1","c9"]}],"counterarguments_addressed":[],"concessions":["c3"],"perspective_stance":{"accelerationist":{"stance":"supports","basis":["c1"]},"safetyist":{"stance":"opposes","basis":[]},"skeptic":{"stance":"not_addressed","basis":[]}},"schools_of_thought":["behavioural economics"]}'
        $res = script:Analyse 3>$null
        $script:Called.Count | Should -Be 1
        $script:Called[0] | Should -Match '\[c1\] The trial cut missed visits\. \(document\)'
        $script:Called[0] | Should -Match '\[c2\] Reminders work\. \(reported view; the document endorses it\)'
        $script:Called[0] | Should -Not -Match 'doc-a@'
        $r = $res.Rows[0]
        @($r.argument_structure[0].premises) | Should -Be @('doc-a@a#0')
        @($r.argument_structure[0].conclusion) | Should -Be @('doc-a@b#0')
        @($r.concessions) | Should -Be @('doc-a@c#0')
        @($res.Dropped.value) | Should -Be @('c9')
        $r.perspective_stance.accelerationist.stance | Should -Be 'supports'
        $r.perspective_stance.safetyist | Should -BeNullOrEmpty
        $res.Warnings.perspective_stance_without_basis | Should -Be 1
        @($r.cited_works) | Should -Be @('Clinic Access Group')
        @($r.pol_actions).Count | Should -Be 0
    }
    It 'a reply that leaves fields out (no basis, a missing camp, no premises, no response) does not halt: the missing parts are empty, a stance without a basis is null, nothing is dropped as a bad label (t/1271 batch 4)' {
        $script:Reply = '{"thesis":"Reminders work.","argument_structure":[{"conclusion":["c2"]}],"counterarguments_addressed":[{"objection":["c1"]}],"concessions":[],"perspective_stance":{"accelerationist":{"stance":"supports"},"safetyist":{"stance":"not_addressed"}},"schools_of_thought":[]}'
        $res = script:Analyse 3>$null
        $r = $res.Rows[0]
        $r.thesis | Should -Be 'Reminders work.'
        @($r.argument_structure[0].conclusion) | Should -Be @('doc-a@b#0')
        @($r.argument_structure[0].premises).Count | Should -Be 0
        @($r.counterarguments_addressed[0].response).Count | Should -Be 0
        @($r.concessions).Count | Should -Be 0
        $r.perspective_stance.accelerationist | Should -BeNullOrEmpty
        $r.perspective_stance.safetyist.stance | Should -Be 'not_addressed'
        $r.perspective_stance.skeptic | Should -BeNullOrEmpty
        $res.Warnings.perspective_stance_without_basis | Should -Be 1
        $res.Warnings.bad_perspective_stance | Should -Be 1
        @($res.Dropped).Count | Should -Be 0
    }
    It 'reads another topic''s reply with that topic''s camps (t/2755)' {
        $Old = $env:AI_TRIAD_DATA_ROOT
        $env:AI_TRIAD_DATA_ROOT = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a'
        try {
            $script:Reply = '{"thesis":"T.","argument_structure":[],"counterarguments_addressed":[],"concessions":[],"perspective_stance":{"builder":{"stance":"supports","basis":["c1"]},"steward":{"stance":"opposes","basis":["c2"]},"witness":{"stance":"not_addressed","basis":[]}},"schools_of_thought":[]}'
            $r = (script:Analyse 3>$null).Rows[0]
        }
        finally { $env:AI_TRIAD_DATA_ROOT = $Old }
        @($r.perspective_stance.Keys) | Should -Be @('builder', 'steward', 'witness')
        $r.perspective_stance.builder.stance | Should -Be 'supports'
        $r.perspective_stance.steward.basis | Should -Be 'doc-a@b#0'
        $r.perspective_stance.witness.stance | Should -Be 'not_addressed'
    }
    It 'needs the E3 pass first' {
        Remove-Item -Recurse -Force (Join-Path $script:RunDir 'enrich'); script:M { param($Root) $m = Join-Path (Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a').RunDir 'manifest.json'; [System.IO.File]::WriteAllText($m, '{"run_id":"run-1","doc_id":"doc-a","enrich_current":{}}') } @($script:Root)
        { script:Analyse } | Should -Throw '*evidence profile*'
    }
}
}

Describe 'Survivors from the Quality sweep (E2, E8, E6)' {
    BeforeEach {
        $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) ("enq-" + [guid]::NewGuid().ToString('N')); $script:RunDir = script:NewRun $script:Root
        $script:Called.Clear(); $script:LedgerPath = Join-Path $script:Root 'ledger/ledger.jsonl'
        $script:Vectors['Reminders work.'] = (script:Vec @{ 0 = 0.9; 1 = 0.3 })   # an earlier test replaces it
    }
    AfterEach { Remove-Item -Recurse -Force $script:Root -ErrorAction SilentlyContinue }
    It 'a document with ZERO claims runs the embedding and relation passes without throwing (full run, batch 1: Cannot bind argument to parameter Ids because it is an empty array)' {
        [System.IO.File]::WriteAllText((Join-Path $script:RunDir 'claims.jsonl'), '')
        { script:Embed } | Should -Not -Throw
        $res = $null
        { $script:res = script:Pass 'Invoke-ClaimRelationPass' 3>$null } | Should -Not -Throw
        @($script:res.Rows).Count | Should -Be 0
        $script:Called.Count | Should -Be 0
    }
    It 'E2 pairs: Nearest limits each claim to its closest others (ties by id), the cosine bar is honoured, and the lower id is always A' {
        $v = [double[]]@(1) + [double[]]@(0) * 383
        $same = @{ 'c1' = $v; 'c2' = $v; 'c3' = $v; 'c4' = $v }
        $all = script:M { param($vecs) @(Get-ClaimRelationPairs -Ids @('c4', 'c3', 'c2', 'c1') -Vectors $vecs -Nearest 5) } @($same)
        $all.Count | Should -Be 6
        $one = script:M { param($vecs) @(Get-ClaimRelationPairs -Ids @('c4', 'c3', 'c2', 'c1') -Vectors $vecs -Nearest 1) } @($same)
        @($one | ForEach-Object { "$($_.A)-$($_.B)" }) | Should -Be @('c1-c2', 'c1-c3', 'c1-c4')
        $lo = [double[]]@(0.59, [Math]::Sqrt(1 - 0.59 * 0.59)) + [double[]]@(0) * 382; $hi = [double[]]@(0.61, [Math]::Sqrt(1 - 0.61 * 0.61)) + [double[]]@(0) * 382
        $x = [double[]]@(1) + [double[]]@(0) * 383
        (script:M { param($a, $b) @(Get-ClaimRelationPairs -Ids @('a', 'b') -Vectors @{ a = $a; b = $b }) } @($x, $lo)).Count | Should -Be 0
        (script:M { param($a, $b) @(Get-ClaimRelationPairs -Ids @('a', 'b') -Vectors @{ a = $a; b = $b }) } @($x, $hi)).Count | Should -Be 1
    }
    It 'E2 splits the pairs into batches (one call per batch) and warns on a duplicate answer without a second row' {
        $script:Vectors['Fund it.'] = (script:Vec @{ 0 = 0.8; 1 = 0.2 }); script:Embed
        script:M { $script:ClaimRelationBatch = 2 }
        try {
            $script:Reply = '{"pairs":[{"n":1,"relation":"supports","reason":"r"},{"n":1,"relation":"refines","reason":"r"},{"n":2,"relation":"none","reason":"r"}]}'
            $res = script:Pass 'Invoke-ClaimRelationPass' 3>$null
        }
        finally { script:M { $script:ClaimRelationBatch = 40 } }
        $pairs = script:M { param($Root) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; $e = Read-ClaimEmbeddingFile -Run $run; @(Get-ClaimRelationPairs -Ids @($run.Claims | ForEach-Object { [string]$_.claim_id }) -Vectors $e.Vectors).Count } @($script:Root)
        $pairs | Should -Be 3
        $script:Called.Count | Should -Be 2           # 3 pairs, batch size 2
        $res.Warnings.duplicate_pair_answer | Should -Be 2   # one per batch: the same reply serves both
        @($res.Rows | Where-Object { $_.claim_id -eq 'doc-a@a#0' -and $_.other_claim_id -eq 'doc-a@b#0' }).Count | Should -Be 1
    }

    It 'E8 leaves out rejected claims and non-assertions, orders claims by document position and puts an unplaced claim last' {
        script:EditClaims { param($c)
            if ($c.claim_id -eq 'doc-a@a#0') { $c.evidence[0].start = 50; $c.evidence[0].end = 60 }
            if ($c.claim_id -eq 'doc-a@b#0') { $c.evidence[0].start = 10; $c.evidence[0].end = 20 }
        }
        $mk = { param($id, $node) @{ claim_id = $id; node_id = $node; rank = 1; cosine = 0.9; stance = 'supports'; reason = 'r'; node_description_hash = 'h'; call_id = 'x'; stance_config_sha256 = 'c' } }
        $rows = @((& $mk 'doc-a@a#0' 'saf-i-001'), (& $mk 'doc-a@b#0' 'saf-i-001'), (& $mk 'doc-a@c#0' 'saf-i-001'))
        $text = (($rows | ForEach-Object { $_ | ConvertTo-Json -Compress }) -join "`n") + "`n"
        $get = { param($Root, $Text) $run = Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a'; [void](Write-ClaimEnrichFile -Run $run -Pass 'stance' -ConfigSha256 ('a' * 64) -Ext 'jsonl' -Text $Text); Get-ClaimKeyPointView -Run (Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a') }
        $res = script:M $get @($script:Root, $text)
        @($res.View.groups[0].claims.claim_id) | Should -Be @('doc-a@b#0', 'doc-a@a#0', 'doc-a@c#0')
        script:EditClaims { param($c) if ($c.claim_id -eq 'doc-a@a#0') { $c.status = 'rejected' }; if ($c.claim_id -eq 'doc-a@b#0') { $c.speech_act = 'question' } }
        Remove-Item -Recurse -Force (Join-Path $script:RunDir 'enrich')
        $res2 = script:M $get @($script:Root, $text)
        @($res2.View.groups[0].claims.claim_id) | Should -Be @('doc-a@c#0')
    }

    It 'E6 leaves rejected claims out of the call, skips a document with no eligible claim, nulls a bad perspective stance and de-duplicates labels' {
        $script:Reply = '{"evidence_type":"survey","numbers":[],"refers_to_date":null,"named_sources":[]}'
        [void](script:Pass 'Invoke-ClaimEvidenceProfilePass' 3>$null); script:EditClaims { param($c) if ($c.claim_id -eq 'doc-a@a#0') { $c.status = 'rejected' } }
        $script:Called.Clear(); Remove-Item -Recurse -Force (Join-Path $script:Root 'ledger')
        $script:Reply = '{"thesis":"T.","argument_structure":[{"conclusion":["c1"],"premises":["c2","c2"]}],"counterarguments_addressed":[],"concessions":[],"perspective_stance":{"accelerationist":{"stance":"maybe","basis":["c1"]},"safetyist":{"stance":"not_addressed","basis":[]},"skeptic":{"stance":"not_addressed","basis":[]}},"schools_of_thought":[]}'
        $res = script:Analyse 3>$null
        $script:Called[0] | Should -Not -Match 'Item 1 matters|The trial cut missed visits'   # the rejected claim a is not shown
        $script:Called[0] | Should -Match '\[c1\] Reminders work\.'
        $r = $res.Rows[0]
        @($r.argument_structure[0].premises).Count | Should -Be 1
        $r.perspective_stance.accelerationist | Should -BeNullOrEmpty
        $res.Warnings.bad_perspective_stance | Should -Be 1
        # no eligible claim at all: no call
        script:EditClaims { param($c) $c.status = 'rejected' }
        $script:Called.Clear(); Remove-Item -Recurse -Force (Join-Path $script:Root 'ledger'); Remove-Item -Recurse -Force (Join-Path $script:RunDir 'enrich/doc_analysis*')
        $res3 = script:Analyse 3>$null
        $script:Called.Count | Should -Be 0
        $res3.Warnings.no_claims | Should -Be 1
    }
}

AfterAll { Exit-IsolatedDataRoot }
