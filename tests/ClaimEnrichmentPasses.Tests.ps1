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
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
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
    It 'needs the stance pass first' {
        { script:M { param($Root) Get-ClaimKeyPointView -Run (Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a') } @($script:Root) } | Should -Throw '*stance pass*'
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
    It 'needs the E3 pass first' {
        Remove-Item -Recurse -Force (Join-Path $script:RunDir 'enrich'); script:M { param($Root) $m = Join-Path (Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a').RunDir 'manifest.json'; [System.IO.File]::WriteAllText($m, '{"run_id":"run-1","doc_id":"doc-a","enrich_current":{}}') } @($script:Root)
        { script:Analyse } | Should -Throw '*evidence profile*'
    }
}
}
