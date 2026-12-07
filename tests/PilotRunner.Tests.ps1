# Tag: ingestion (t/1298)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    r5 pilot runner (t/1298): frozen-sample refusal, dry-run plan numbers from registry prices, the run's budget enforcement (cap checked before
    every call, soft stop, call limit, unpriced model refused), the t/1289 contract files, and the baseline tie-up. A MOCK model: no spend.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Small = 'gemini-3.5-flash-lite'
    $script:Strong = 'gemini-3.1-pro-preview'
    $script:Prices = @{ $script:Small = @{ inputPer1M = 1; outputPer1M = 10 }; $script:Strong = @{ inputPer1M = 10; outputPer1M = 100 } }
    function script:In([scriptblock]$Block, [object[]]$ArgumentList = @()) { & (Get-Module AITriad) $Block @ArgumentList }
    # two tiny documents with snapshots, metadata and stored summaries
    $script:Src = Join-Path $TestDrive 'sources'; $script:Sum = Join-Path $TestDrive 'summaries'
    New-Item -ItemType Directory -Force -Path $script:Sum | Out-Null
    foreach ($id in 'doc-a', 'doc-b') {
        $d = Join-Path $script:Src $id; New-Item -ItemType Directory -Force -Path $d | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $d ('snap' + 'shot.md')), "# Findings`n`nReminders cut missed visits by 31 percent in a trial of 212 clinics. The trial did not measure overtime.`n`nStaff said the system was easy to use.`n")
        [System.IO.File]::WriteAllText((Join-Path $d 'metadata.json'), '{"title":"T-' + $id + '","source_type":"pdf"}')
        $sum = @{ doc_id = $id; pov_summaries = @{ safetyist = @{ key_points = @(
                    @{ point = 'Reminders cut missed visits.'; verbatim = 'Reminders cut missed visits by 31 percent in a trial of 212 clinics.' }
                    @{ point = 'A quote that is not in the text.'; verbatim = 'This sentence appears nowhere in the document.' }
                    @{ point = 'Two spans.'; verbatim = @('Staff said the system', 'was easy to use.', '') }) } }
            factual_claims = @(@{ claim = 'Reminders cut missed visits by 31 percent.' }) }
        [System.IO.File]::WriteAllText((Join-Path $script:Sum "$id.json"), ($sum | ConvertTo-Json -Depth 8))
    }
    $script:Docs = @([pscustomobject]@{ doc = 'doc-a'; stratum = 'report' }, [pscustomobject]@{ doc = 'doc-b'; stratum = 'paper' })
    # a mock model: cites the first owned segment of the window, reports fixed token usage
    $script:Mock = {
        param($p, $s, $sc)
        $m = [regex]::Match($p, '(?m)^\[(s\d+)\] (?!\(context\))')
        $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
        [pscustomobject]@{ Text = ('{"claims":[{"p":"A claim.","e":["' + $id + '"],"t":"emp"}]}'); FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 100; ThoughtsTokens = 0 } }
    }
}

Describe 'Test-R5PilotSample' -Tag 'ingestion' {
    It 'accepts the frozen sample.json (12 documents, raw-byte sha256)' {
        $path = Join-Path $PSScriptRoot '..' 'research' 'comp-linguist' 'analyses' 'r5-pilot' 'sample.json'
        $s = In { param($p) Test-R5PilotSample -Path $p } @($path)
        @($s.sample).Count | Should -Be 12
    }
    It 'refuses a sample whose hash differs, with the expected hash in the message' {
        $path = Join-Path $PSScriptRoot '..' 'research' 'comp-linguist' 'analyses' 'r5-pilot' 'sample.json'
        $copy = Join-Path $TestDrive 'sample.json'
        [System.IO.File]::WriteAllBytes($copy, ([System.IO.File]::ReadAllBytes($path) + [byte[]](32)))
        { In { param($p) Test-R5PilotSample -Path $p } @($copy) } | Should -Throw '*640a7a4b675cb24361443228df5d7ed1426dd7ea7108d1b26afe74762d67923c*'
    }
}

Describe 'Get-R5PilotPlan (dry run)' -Tag 'ingestion' {
    It 'plans windows, calls, tokens and USD per arm from the price table, with no model call' {
        $plan = In { param($d, $s, $sm, $st, $pt) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -StrongModel $st -PriceTable $pt } @($script:Docs, $script:Src, $script:Small, $script:Strong, $script:Prices)
        $names = @($plan.Arms | ForEach-Object { $_.Arm })
        $names | Should -Be @('baseline', 'A', 'B', 'C')
        $a = $plan.Arms | Where-Object Arm -eq 'A'; $c = $plan.Arms | Where-Object Arm -eq 'C'; $b0 = $plan.Arms | Where-Object Arm -eq 'baseline'
        $b0.Calls | Should -Be 0; $b0.Usd | Should -Be 0
        $a.Windows | Should -BeGreaterThan 0
        $a.Calls | Should -Be ([int][math]::Ceiling($a.Windows * 1.05))
        $a.Usd | Should -Be ([math]::Round(($a.InputTokens * 1 + $a.OutputTokens * 10) / 1e6, 4))
        $c.Usd | Should -Be ([math]::Round(($c.InputTokens * 10 + $c.OutputTokens * 100) / 1e6, 4))   # strong model's own price
        $plan.TotalUsd | Should -Be ([math]::Round(($plan.Arms | Where-Object { $null -ne $_.Usd } | Measure-Object Usd -Sum).Sum, 4))
    }
    It 'leaves arm C unplanned when no strong model is given, and refuses an unpriced model' {
        $plan = In { param($d, $s, $sm, $pt) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -PriceTable $pt } @($script:Docs, $script:Src, $script:Small, $script:Prices)
        ($plan.Arms | Where-Object Arm -eq 'C').Calls | Should -BeNullOrEmpty
        { In { param($d, $s, $sm, $pt) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -PriceTable $pt } @($script:Docs, $script:Src, $script:Small, @{}) } | Should -Throw '*no inputPer1M/outputPer1M price*'
    }
}

Describe 'Resolve-R5QuoteSegments' -Tag 'ingestion' {
    It 'ties a quote and an array of spans to the covering segments, ignores a blank span, and returns null when a span is not found' {
        $segs = @(1..3 | ForEach-Object { [pscustomobject]@{ id = "s$_"; text = @('First sentence here.', 'Second sentence, with a comma.', 'Third one.')[$_ - 1] } })
        @(In { param($s) Resolve-R5QuoteSegments -Segments $s -Quote 'second SENTENCE with a comma' } @(, $segs)) | Should -Be @('s2')
        @(In { param($s) Resolve-R5QuoteSegments -Segments $s -Quote @('First sentence', '', 'Third one.') } @(, $segs)) | Should -Be @('s1', 's3')
        $x = In { param($s) Resolve-R5QuoteSegments -Segments $s -Quote 'nowhere in the text' } @(, $segs)
        $x | Should -BeNullOrEmpty
    }
}

Describe 'Resolve-R5QuoteSegments with the quote guard (CL p/70#381: 92 of 215 baseline key points were untraceable)' -Tag 'ingestion' {
    It 'ties a quote that page furniture interrupts (interleaved) and keeps a quote the text does not contain untraceable' {
        $segs = @(
            [pscustomobject]@{ id = 's1'; text = 'Each covered entity shall perform an impact assessment of every deployed automated decision system.' }
            [pscustomobject]@{ id = 's2'; text = 'Page 12 of 40 H.R. 6580 IH 117th Congress second session' }
            [pscustomobject]@{ id = 's3'; text = 'The entity shall also report the results to the Commission each year.' }
            [pscustomobject]@{ id = 's4'; text = 'An unrelated closing sentence about something else entirely.' })
        $quote = 'Each covered entity shall perform an impact assessment of every deployed automated decision system. The entity shall also report the results to the Commission each year.'
        $direct = In { param($s, $q) Resolve-R5QuoteSegments -Segments $s -Quote $q } @($segs, $quote)
        $direct | Should -BeNullOrEmpty    # without the guard it is not contiguous
        $ids = In { param($s, $q) $g = Get-VerbatimSource -Text (($s | ForEach-Object { [string]$_.text }) -join "`n"); Resolve-R5QuoteSegments -Segments $s -Quote $q -GuardSource $g } @($segs, $quote)
        @($ids) | Should -Contain 's1'; @($ids) | Should -Contain 's3'
        @($ids) | Should -Not -Contain 's4'
        $none = In { param($s) $g = Get-VerbatimSource -Text (($s | ForEach-Object { [string]$_.text }) -join "`n"); Resolve-R5QuoteSegments -Segments $s -Quote 'A sentence that appears nowhere in these segments at all, honestly.' -GuardSource $g } @(, $segs)
        $none | Should -BeNullOrEmpty
    }
}

Describe 'Invoke-R5PilotRun (mock model)' -Tag 'ingestion' {
    BeforeAll {
        function script:Run([hashtable]$Extra = @{}, [string]$Out = (Join-Path $TestDrive ([guid]::NewGuid().ToString('N')))) {
            $a = @{ Documents = $script:Docs; OutDir = $Out; SourcesDir = $script:Src; SummariesDir = $script:Sum; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices
                MaxCalls = 1000; MaxUsd = 50; ModelCaller = $script:Mock }
            foreach ($k in $Extra.Keys) { $a[$k] = $Extra[$k] }
            $r = In { param($a) Invoke-R5PilotRun @a } @($a)
            [pscustomobject]@{ Result = $r; Out = $Out }
        }
    }
    It 'writes the t/1289 contract: docs.json, run.json and claims.jsonl per arm, unique claim ids, first-check fields' {
        $x = Run
        $docs = Get-Content -Raw -LiteralPath (Join-Path $x.Out 'docs.json') | ConvertFrom-Json
        $docs.'doc-a'.stratum | Should -Be 'report'; $docs.'doc-a'.source_tokens | Should -BeGreaterThan 0
        $ids = [System.Collections.Generic.List[string]]::new()
        foreach ($arm in 'baseline', 'A', 'B', 'C') {
            $run = Get-Content -Raw -LiteralPath (Join-Path $x.Out "arms/$arm/run.json") | ConvertFrom-Json
            @($run.docs.PSObject.Properties.Name) | Should -Be @('doc-a', 'doc-b')
            foreach ($pr in $run.docs.PSObject.Properties) { foreach ($k in 'input_tokens', 'output_tokens', 'extract_cost_usd', 'judge_cost_usd') { $pr.Value.PSObject.Properties.Name | Should -Contain $k } }
            $claims = @(Get-Content -LiteralPath (Join-Path $x.Out "arms/$arm/claims.jsonl") | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
            $claims.Count | Should -BeGreaterThan 0
            foreach ($c in $claims) { $ids.Add($c.id); foreach ($k in 'id', 'doc', 'status', 'traceable', 'evidence', 'hard_check_failures', 'flags') { $c.PSObject.Properties.Name | Should -Contain $k } }
        }
        ($ids | Select-Object -Unique).Count | Should -Be $ids.Count
        $a = Get-Content -Raw -LiteralPath (Join-Path $x.Out 'arms/A/run.json') | ConvertFrom-Json
        $a.model_requested | Should -Be $script:Small; $a.window | Should -Be 1500; $a.prices_used.input_per_million | Should -Be 1
        $a.totals.calls | Should -BeGreaterThan 0
        (Get-Content -Raw -LiteralPath (Join-Path $x.Out 'arms/C/run.json') | ConvertFrom-Json).model | Should -Be $script:Strong
        $b = Get-Content -Raw -LiteralPath (Join-Path $x.Out 'arms/baseline/run.json') | ConvertFrom-Json
        $b.docs.'doc-a'.output_tokens | Should -BeNullOrEmpty; $b.docs.'doc-a'.extract_cost_usd | Should -Be 0
    }
    It 'ties baseline key points to segments and leaves a missing quote and every factual claim untraceable' {
        $x = Run -Extra @{ Arms = @('baseline') }
        $c = @(Get-Content -LiteralPath (Join-Path $x.Out 'arms/baseline/claims.jsonl') | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object doc -eq 'doc-a')
        ($c | Where-Object proposition -eq 'Reminders cut missed visits.').traceable | Should -BeTrue
        @(($c | Where-Object proposition -eq 'Reminders cut missed visits.').evidence).Count | Should -BeGreaterThan 0
        ($c | Where-Object proposition -eq 'A quote that is not in the text.').traceable | Should -BeFalse
        ($c | Where-Object proposition -eq 'Two spans.').traceable | Should -BeTrue
        ($c | Where-Object proposition -eq 'Two spans.').kind | Should -Be 'key_point'; ($c | Where-Object proposition -eq 'Two spans.').camp | Should -Be 'safetyist'
        ($c | Where-Object proposition -eq 'Reminders cut missed visits by 31 percent.').kind | Should -Be 'factual_claim'
        ($c | Where-Object proposition -eq 'Reminders cut missed visits by 31 percent.').traceable | Should -BeFalse
        $x.Result.Calls | Should -Be 0
    }
    It 'checks the cap BEFORE the call: a cap the next call could cross aborts with no call made' {
        $x = Run -Extra @{ Arms = @('A'); MaxUsd = 0.01 }   # the projected next call (4096 output tokens at 10 USD per million) alone is 0.04
        $x.Result.Calls | Should -Be 0
        $x.Result.StoppedBecause | Should -Match 'next call would cross the cap'
        (Get-Content -Raw -LiteralPath (Join-Path $x.Out 'arms/A/run.json') | ConvertFrom-Json).aborted | Should -Match 'cap'
    }
    It 'stops at the call limit and at the soft stop, and continues past the soft stop only when told' {
        $x = Run -Extra @{ Arms = @('A'); MaxCalls = 1 }
        $x.Result.Calls | Should -Be 1; $x.Result.StoppedBecause | Should -Match 'MaxCalls'
        # one mock call costs 0.002 USD at the small price: a soft stop of 0.0015 trips after the first call
        $y = Run -Extra @{ Arms = @('A'); SoftStopUsd = 0.0015 }
        $y.Result.Calls | Should -Be 1; $y.Result.StoppedBecause | Should -Match 'soft stop'
        $z = Run -Extra @{ Arms = @('A'); SoftStopUsd = 0.0015; ContinueAfterSoftStop = $true }
        $z.Result.Calls | Should -BeGreaterThan 1; $z.Result.StoppedBecause | Should -BeNullOrEmpty
    }
    It 'refuses an unpriced model before creating any output' {
        $out = Join-Path $TestDrive 'never'
        { Run -Extra @{ PriceTable = @{ $script:Small = @{ inputPer1M = 1; outputPer1M = 10 } } } -Out $out } | Should -Throw '*no inputPer1M/outputPer1M price*'
        Test-Path -LiteralPath $out | Should -BeFalse
    }
    It 'requires MaxCalls and MaxUsd (the function has them as mandatory parameters)' {
        $cmd = In { Get-Command Invoke-R5PilotRun }
        $cmd.Parameters['MaxCalls'].Attributes.Where({ $_ -is [System.Management.Automation.ParameterAttribute] }).Mandatory | Should -BeTrue
        $cmd.Parameters['MaxUsd'].Attributes.Where({ $_ -is [System.Management.Automation.ParameterAttribute] }).Mandatory | Should -BeTrue
    }
}

Describe 'Judge write-back after a cap stop (CL #6026)' -Tag 'ingestion' {
    It 'keeps failed claims in the item set for a re-run, keeps an unresolved claim''s status after an accept, and writes the first verdict to judge' {
        $dir = Join-Path $TestDrive 'armx'; New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $recs = @(
            [ordered]@{ id = 'A:d:w0:c1'; doc = 'd'; status = 'unjudged'; traceable = $true; evidence = @('s1'); hard_check_failures = @(); flags = @(); proposition = 'P1' }
            [ordered]@{ id = 'A:d:w0:c2'; doc = 'd'; status = 'unjudged'; traceable = $true; evidence = @('s1'); hard_check_failures = @(); flags = @(); proposition = 'P2' }
            [ordered]@{ id = 'A:d:w0:c3'; doc = 'd'; status = 'unresolved'; traceable = $true; evidence = @('s1'); hard_check_failures = @(); flags = @(); proposition = 'P3' })
        [System.IO.File]::WriteAllText((Join-Path $dir 'claims.jsonl'), ((@($recs | ForEach-Object { $_ | ConvertTo-Json -Compress })) -join "`n"))
        [System.IO.File]::WriteAllText((Join-Path $dir 'run.json'), '{"docs":{"d":{"input_tokens":1,"output_tokens":1,"extract_cost_usd":0,"judge_cost_usd":0}},"totals":{"claims":3}}')
        # the cap stops the judge after c2 (accept, fail judged; c3 not judged): first verdicts so far
        $det = [ordered]@{ 'A:d:w0:c1' = @{ verdict = 'fail'; label = 'unsupported'; reason = 'r'; cached = $false }; 'A:d:w0:c2' = @{ verdict = 'accept'; cached = $false }; 'A:d:w0:c3' = @{ verdict = 'accept'; cached = $false } }
        [System.IO.File]::WriteAllText((Join-Path $dir 'verdicts-detail.json'), ($det | ConvertTo-Json -Depth 4))
        In { param($d) Update-R5ArmAfterJudge -ArmDir $d -ArmCostUsd 0.2 } @($dir)
        $after = @(Get-Content -LiteralPath (Join-Path $dir 'claims.jsonl') | ForEach-Object { $_ | ConvertFrom-Json })
        $after[0].status | Should -Be 'unjudged'; $after[0].judge | Should -Be 'fail'      # a failed claim is NOT turned into rejected
        $after[1].status | Should -Be 'accepted'; $after[1].judge | Should -Be 'accept'
        $after[2].status | Should -Be 'unresolved'; $after[2].judge | Should -Be 'accept'  # keeps its status; the unresolved rate is not lost
        # a re-run builds items for ALL three (none is skipped as rejected), so every first verdict stays in the new verdicts-detail.json
        $segs = @{ d = @{ s1 = [pscustomobject]@{ id = 's1'; text = 'T.' } } }
        $r = In { param($c, $s) New-R5JudgeItems -Claims $c -SegmentsByDoc $s } @($after, $segs)
        @($r.Items).Count | Should -Be 3
    }
}

Describe 'Judge step (claimJudgeCli arguments and items)' -Tag 'ingestion' {
    It 'always passes --max-usd, passes --confirm-spend only when asked' {
        $dry = In { Get-R5JudgeCliArgs -ItemsPath 'i.json' -OutDir 'o' -CachePath 'c.json' -MaxUsd 1.5 }
        $dry | Should -Contain '--max-usd'; $dry[($dry.IndexOf('--max-usd') + 1)] | Should -Be '1.5'; $dry | Should -Not -Contain '--confirm-spend'
        $live = In { Get-R5JudgeCliArgs -ItemsPath 'i.json' -OutDir 'o' -CachePath 'c.json' -MaxUsd 1.5 -Model 'gemini-3.1-pro-preview' -ConfirmSpend }
        $live | Should -Contain '--confirm-spend'; $live[($live.IndexOf('--model') + 1)] | Should -Be 'gemini-3.1-pro-preview'
    }
    It 'builds items only for kept, traceable claims with evidence, with each claim''s window id' {
        $segs = @{ 'doc-a' = @{ s1 = [pscustomobject]@{ id = 's1'; text = 'Evidence text.' } } }
        $claims = @(
            [pscustomobject]@{ id = 'A:doc-a:w0:c1'; doc = 'doc-a'; status = 'unjudged'; traceable = $true; evidence = @('s1'); proposition = 'P1'; window_index = 0 }
            [pscustomobject]@{ id = 'A:doc-a:w0:c2'; doc = 'doc-a'; status = 'rejected'; traceable = $true; evidence = @('s1'); proposition = 'P2'; window_index = 0 }
            [pscustomobject]@{ id = 'baseline:doc-a:fc1'; doc = 'doc-a'; status = 'unjudged'; traceable = $false; evidence = @(); proposition = 'P3' })
        $r = In { param($c, $s) New-R5JudgeItems -Claims $c -SegmentsByDoc $s } @($claims, $segs)
        @($r.Items).Count | Should -Be 1; $r.Skipped | Should -Be 2
        $r.Items[0].claim | Should -Be 'P1'; $r.Items[0].window | Should -Be 'doc-a:w0'; $r.Items[0].evidence[0].text | Should -Be 'Evidence text.'
    }
    It 'runs the CLI per arm with a decreasing cap, stops on exit 3, and writes the items file (mock CLI, no spend)' {
        $x = Run -Extra @{ Arms = @('A', 'B') }
        $calls = [System.Collections.Generic.List[string]]::new()
        $runner = { param($cliArgs) $calls.Add(($cliArgs -join ' ')); "claimJudgeCli: 3 judged, 0 errors, cost `$0.40 -> x`nEXIT=0" }.GetNewClosure()
        $j = In { param($pd, $d, $s, $r) Invoke-R5PilotJudge -PilotDir $pd -Documents $d -SourcesDir $s -MaxUsd 1.0 -Arms @('A', 'B') -ConfirmSpend -CliRunner $r } @($x.Out, $script:Docs, $script:Src, $runner)
        $calls.Count | Should -Be 2
        $calls[0] | Should -Match '--max-usd 1 '; $calls[1] | Should -Match '--max-usd 0\.6 '
        $j.JudgeUsd | Should -Be 0.8
        Test-Path -LiteralPath (Join-Path $x.Out 'arms/A/judge-items.json') | Should -BeTrue
        # statuses and judge cost are written back after the CLI (first verdict -> the judge field; unjudged + accept -> accepted; fail leaves the status)
        $armDir = Join-Path $x.Out 'arms/A'
        $cl = @(Get-Content -LiteralPath (Join-Path $armDir 'claims.jsonl') | ForEach-Object { $_ | ConvertFrom-Json })
        $cl.Count | Should -BeGreaterOrEqual 2
        $det = [ordered]@{}
        $det[$cl[0].id] = @{ verdict = 'accept'; cached = $false }; $det[$cl[1].id] = @{ verdict = 'fail'; label = 'unsupported'; reason = 'r'; cached = $true }
        $armCli = { param($cliArgs) [System.IO.File]::WriteAllText((Join-Path $armDir 'verdicts-detail.json'), ($det | ConvertTo-Json -Depth 4)); "claimJudgeCli: ok, cost `$0.30 -> x`nEXIT=0" }.GetNewClosure()
        In { param($pd, $d, $s, $r) Invoke-R5PilotJudge -PilotDir $pd -Documents $d -SourcesDir $s -MaxUsd 1.0 -Arms @('A') -ConfirmSpend -CliRunner $r } @($x.Out, $script:Docs, $script:Src, $armCli) | Out-Null
        $after = @(Get-Content -LiteralPath (Join-Path $armDir 'claims.jsonl') | ForEach-Object { $_ | ConvertFrom-Json })
        $after[0].status | Should -Be 'accepted'; $after[0].judge | Should -Be 'accept'; $after[1].status | Should -Be $cl[1].status; $after[1].judge | Should -Be 'fail'
        $rj = Get-Content -Raw -LiteralPath (Join-Path $armDir 'run.json') | ConvertFrom-Json
        $rj.totals.judge_usd | Should -Be 0.3; $rj.totals.judge_items_judged | Should -Be 2; $rj.totals.judge_items_cached | Should -Be 1
        $rj.judge_cost_rule | Should -Match 'proportion to the items judged'
        (@($rj.docs.PSObject.Properties | ForEach-Object { $_.Value.judge_cost_usd }) | Measure-Object -Sum).Sum | Should -Be 0.3
        $stop = { param($cliArgs) "claimJudgeCli: STOPPED`nEXIT=3" }
        $j2 = In { param($pd, $d, $s, $r) Invoke-R5PilotJudge -PilotDir $pd -Documents $d -SourcesDir $s -MaxUsd 1.0 -Arms @('A', 'B') -ConfirmSpend -CliRunner $r } @($x.Out, $script:Docs, $script:Src, $stop)
        $j2.StoppedBecause | Should -Match 'arm A'
    }
}

Describe 'Invoke-R5PilotRun default caller path (CL p/70#381)' -Tag 'ingestion' {
    It 'reaches Invoke-AIApi through the module-bound caller (a detached closure could not see Invoke-ClaimModelCall) and records the temperature' {
        InModuleScope AITriad -Parameters @{ Docs = $script:Docs; Src = $script:Src; Sum = $script:Sum; Prices = $script:Prices; Small = $script:Small; Strong = $script:Strong; Out = (Join-Path $TestDrive 'defcaller') } {
            Mock Invoke-AIApi { @{ Text = '{"claims":[]}'; Truncated = $false; Usage = [pscustomobject]@{ InputTokens = 100; OutputTokens = 10; ThoughtsTokens = 0 } } }
            $r = Invoke-R5PilotRun -Documents $Docs -OutDir $Out -SourcesDir $Src -SummariesDir $Sum -SmallModel $Small -StrongModel $Strong -Arms @('A') -MaxCalls 100 -MaxUsd 50 -PriceTable $Prices
            $r.Calls | Should -BeGreaterThan 0
            Should -Invoke Invoke-AIApi -Times $r.Calls -Exactly
            $run = Get-Content -Raw -LiteralPath (Join-Path $Out 'arms/A/run.json') | ConvertFrom-Json
            $run.temperature_requested | Should -Be 0
            $run.temperature_sent | Should -Be 0
            $run.aborted | Should -BeNullOrEmpty
        }
    }
    It 'reports temperature omitted for a model the provider rejected it for' {
        & (Get-Module AIEnrich -All | Select-Object -First 1) { [void]$script:ClaudeSamplingRejected.Add('claude-sonnet-5-5') }
        try { (& (Get-Module AITriad) { Get-R5TemperatureSent -Model 'claude-sonnet-5-5' }) | Should -Be 'omitted' }
        finally { & (Get-Module AIEnrich -All | Select-Object -First 1) { [void]$script:ClaudeSamplingRejected.Remove('claude-sonnet-5-5') } }
        (& (Get-Module AITriad) { Get-R5TemperatureSent -Model 'claude-sonnet-5-5' }) | Should -Be 0
    }
}

Describe 'Subset and merge (TL p/140#319, CL p/70#392)' -Tag 'ingestion' {
    BeforeAll {
        function script:RunSub([string]$Out, [string[]]$Ids, [hashtable]$Extra = @{}) {
            $a = @{ Documents = $script:Docs; OutDir = $Out; SourcesDir = $script:Src; SummariesDir = $script:Sum; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices
                MaxCalls = 1000; MaxUsd = 50; ModelCaller = $script:Mock; Arms = @('A'); DocumentIds = $Ids }
            foreach ($k in $Extra.Keys) { $a[$k] = $Extra[$k] }
            In { param($a) Invoke-R5PilotRun @a } @($a)
        }
        function script:ClaimLines([string]$Out) { @(Get-Content -LiteralPath (Join-Path $Out 'arms/A/claims.jsonl') | Where-Object { $_.Trim() }) }
    }
    It 'runs only the named documents and refuses an id that is not in the frozen sample' {
        $out = Join-Path $TestDrive 'sub1'
        RunSub $out @('doc-b') | Out-Null
        $run = Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json
        @($run.docs.PSObject.Properties.Name) | Should -Be @('doc-b')
        { RunSub (Join-Path $TestDrive 'sub1x') @('doc-zzz') } | Should -Throw '*not in the frozen sample*'
    }
    It 'refuses to write into an arm that already has output unless -Merge, and refuses a repeated document without -Replace' {
        $out = Join-Path $TestDrive 'sub2'
        RunSub $out @('doc-a') | Out-Null
        { RunSub $out @('doc-b') } | Should -Throw '*-Merge was not given*'
        { RunSub $out @('doc-a') @{ Merge = $true } } | Should -Throw '*not overwritten without -Replace*'
    }
    It 'merges a new document into the arm: the other document''s claims lines stay byte-identical, the rows are merged and the totals summed' {
        $out = Join-Path $TestDrive 'sub3'
        RunSub $out @('doc-a') | Out-Null
        $before = ClaimLines $out; $runBefore = Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json
        RunSub $out @('doc-b') @{ Merge = $true } | Out-Null
        $after = ClaimLines $out
        @($after | Select-Object -First $before.Count) | Should -Be @($before)       # existing lines untouched, in place
        $after.Count | Should -BeGreaterThan $before.Count
        ($after | ForEach-Object { ($_ | ConvertFrom-Json).id } | Select-Object -Unique).Count | Should -Be $after.Count
        $run = Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json
        @($run.docs.PSObject.Properties.Name) | Should -Be @('doc-a', 'doc-b')
        ($run.docs.'doc-a' | ConvertTo-Json -Compress) | Should -Be ($runBefore.docs.'doc-a' | ConvertTo-Json -Compress)
        $run.totals.calls | Should -BeGreaterThan $runBefore.totals.calls
        $run.totals.claims | Should -Be $after.Count
        @($run.runs).Count | Should -Be 2
        $dj = Get-Content -Raw -LiteralPath (Join-Path $out 'docs.json') | ConvertFrom-Json
        @($dj.PSObject.Properties.Name) | Should -Be @('doc-a', 'doc-b')
    }
    It '-Replace replaces only the named document: its old claims go, its new ones come, the other document stays byte-identical, spend stays summed' {
        $out = Join-Path $TestDrive 'sub4'
        RunSub $out @('doc-a', 'doc-b') | Out-Null
        $linesB = @(ClaimLines $out | Where-Object { ($_ | ConvertFrom-Json).doc -eq 'doc-b' })
        $runBefore = Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json
        RunSub $out @('doc-a') @{ Merge = $true; Replace = @('doc-a') } | Out-Null
        $after = ClaimLines $out
        @($after | Where-Object { ($_ | ConvertFrom-Json).doc -eq 'doc-b' }) | Should -Be $linesB
        @($after | Where-Object { ($_ | ConvertFrom-Json).doc -eq 'doc-a' }).Count | Should -BeGreaterThan 0
        $run = Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json
        @($run.docs.PSObject.Properties.Name) | Should -Be @('doc-a', 'doc-b')
        @($run.replaced).Count | Should -Be 1; $run.replaced[0].doc | Should -Be 'doc-a'
        $run.totals.calls | Should -BeGreaterThan $runBefore.totals.calls            # the first doc-a run's spend is not forgotten
        { RunSub $out @('doc-b') @{ Merge = $true; Replace = @('doc-a') } } | Should -Throw '*not in this run*'
    }
    It 'refuses a merge into an arm run with another model' {
        $out = Join-Path $TestDrive 'sub5'
        RunSub $out @('doc-a') | Out-Null
        $rp = Join-Path $out 'arms/A/run.json'
        [System.IO.File]::WriteAllText($rp, ((Get-Content -Raw -LiteralPath $rp) -replace '"model":\s*"[^"]*"', '"model": "other-model"'))
        { RunSub $out @('doc-b') @{ Merge = $true } } | Should -Throw '*one arm is one model*'
    }
}

Describe 'Calibrated dry run (TL p/37#687)' -Tag 'ingestion' {
    It 'measures output per owned token and the input ratio from a finished arm, excludes a named document, and applies them to the plan' {
        $out = Join-Path $TestDrive 'cal'
        $r = In { param($d, $o, $s, $sm, $st, $pt, $m) Invoke-R5PilotRun -Documents $d -OutDir $o -SourcesDir $s -SmallModel $sm -StrongModel $st -PriceTable $pt -MaxCalls 1000 -MaxUsd 50 -ModelCaller $m -Arms @('A') } @($script:Docs, $out, $script:Src, $script:Small, $script:Strong, $script:Prices, $script:Mock)
        $ratios = In { param($o, $s) Get-R5MeasuredRatios -PilotDir $o -Arm 'A' -SourcesDir $s } @($out, $script:Src)
        @($ratios.Docs).Count | Should -Be 2
        $ratios.OutputPerOwnedToken | Should -BeGreaterThan 0
        $ratios.InputRatio | Should -BeGreaterThan 0
        $ex = In { param($o, $s) Get-R5MeasuredRatios -PilotDir $o -Arm 'A' -Exclude @('doc-a') -SourcesDir $s } @($out, $script:Src)
        @($ex.Docs) | Should -Be @('doc-b')
        (In { param($o) Get-R5MeasuredRatios -PilotDir $o -Arm 'A' } @((Join-Path $TestDrive 'nowhere'))) | Should -BeNullOrEmpty
        $plan = In { param($d, $s, $sm, $st, $pt, $rt) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -StrongModel $st -PriceTable $pt -ArmNames @('A', 'C') -Ratios $rt } @($script:Docs, $script:Src, $script:Small, $script:Strong, $script:Prices, $ratios)
        @($plan.Arms | ForEach-Object { $_.Arm }) | Should -Be @('A', 'C')
        $plan.Basis | Should -Match 'calibrated on arm A'
        $stip = In { param($d, $s, $sm, $st, $pt) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -StrongModel $st -PriceTable $pt -ArmNames @('A') } @($script:Docs, $script:Src, $script:Small, $script:Strong, $script:Prices)
        $a = $plan.Arms | Where-Object Arm -eq 'A'
        $a.OutputTokens | Should -Not -Be ($stip.Arms[0].OutputTokens)          # the measured ratio, not the stipulated 0.15, drives the output
        { In { param($d, $s, $sm, $pt) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -PriceTable $pt -ArmNames @('Z') } @($script:Docs, $script:Src, $script:Small, $script:Prices) } | Should -Throw '*No arm matches*'
    }
    It 'records the per window kind counts and the retry limitation in run.json' {
        $out = Join-Path $TestDrive 'kinds'
        In { param($d, $o, $s, $sm, $st, $pt, $m) Invoke-R5PilotRun -Documents $d -OutDir $o -SourcesDir $s -SmallModel $sm -StrongModel $st -PriceTable $pt -MaxCalls 1000 -MaxUsd 50 -ModelCaller $m -Arms @('A') } @($script:Docs, $out, $script:Src, $script:Small, $script:Strong, $script:Prices, $script:Mock) | Out-Null
        $run = Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json
        $run.window_kinds.PSObject.Properties.Name | Should -Contain 'sentence'
        $run.window_kinds.sentence.windows | Should -BeGreaterThan 0
        ($run.limitations -join ' ') | Should -Match 'retry of unresolved claims is not run'
    }
}

Describe 'Per-arm caps and the cumulative stage total (TL p/37#689)' -Tag 'ingestion' {
    BeforeAll {
        function script:RunArms([string]$Out, [string[]]$Arms, [double]$MaxUsd, [int]$MaxCalls = 1000, [hashtable]$Extra = @{}) {
            $a = @{ Documents = $script:Docs; OutDir = $Out; SourcesDir = $script:Src; SummariesDir = $script:Sum; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices
                MaxCalls = $MaxCalls; MaxUsd = $MaxUsd; ModelCaller = $script:Mock; Arms = $Arms }
            foreach ($k in $Extra.Keys) { $a[$k] = $Extra[$k] }
            In { param($a) Invoke-R5PilotRun @a } @($a)
        }
    }
    It 'records the cumulative stage total in every arm''s run.json, summed over arms and merges' {
        $out = Join-Path $TestDrive 'cap2'
        RunArms $out @('A') 50 | Out-Null
        $r = RunArms $out @('C') 50
        $a = Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json
        $c = Get-Content -Raw -LiteralPath (Join-Path $out 'arms/C/run.json') | ConvertFrom-Json
        $c.stage_total_usd_after_this_run | Should -Be ([math]::Round([double]$a.totals.usd + [double]$c.totals.usd, 6))
        $c.stage_total_by_arm_usd.A | Should -Be ([double]$a.totals.usd)
        $r.StageTotalUsd | Should -Be $c.stage_total_usd_after_this_run
        RunArms $out @('A') 50 -Extra @{ Merge = $true; Replace = @('doc-a'); DocumentIds = @('doc-a') } | Out-Null
        $a2 = Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json
        $a2.stage_total_usd_after_this_run | Should -Be ([math]::Round([double]$a2.totals.usd + [double]$c.totals.usd, 6))
        $a2.stage_total_usd_after_this_run | Should -BeGreaterThan $c.stage_total_usd_after_this_run
    }
    It 'the soft stop is checked against the stage total already on disk' {
        $out = Join-Path $TestDrive 'cap3'
        RunArms $out @('A') 50 | Out-Null
        $stage = (In { param($o) Get-R5StageTotalUsd -OutDir $o } @($out)).TotalUsd
        $stage | Should -BeGreaterThan 0
        $r = RunArms $out @('C') 50 -Extra @{ SoftStopUsd = $stage + 0.0005 }
        $r.StoppedBecause | Should -Match 'soft stop'
    }
}

Describe 'Spend-control pins (Quality p/43#380: mutants that passed 27/27)' -Tag 'ingestion' {
    BeforeAll {
        function script:RunP([string]$Out, [string[]]$Arms, [double]$MaxUsd, [hashtable]$Extra = @{}) {
            $a = @{ Documents = $script:Docs; OutDir = $Out; SourcesDir = $script:Src; SummariesDir = $script:Sum; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices
                MaxCalls = 1000; MaxUsd = $MaxUsd; ModelCaller = $script:Mock; Arms = $Arms }
            foreach ($k in $Extra.Keys) { $a[$k] = $Extra[$k] }
            In { param($a) Invoke-R5PilotRun @a } @($a)
        }
        function script:RunJson([string]$Out, [string]$Arm) { Get-Content -Raw -LiteralPath (Join-Path $Out "arms/$Arm/run.json") | ConvertFrom-Json }
        function script:StageOf([string]$Out) { In { param($o) Get-R5StageTotalUsd -OutDir $o } @($Out) }
    }
    It 'gives each arm its own -MaxUsd allowance (not cumulative) and enforces that allowance (not double)' {
        # input-priced table: a call's projected cost (cap check) is close to its real cost, so the allowance can be tight
        $px = @{ PriceTable = @{ $script:Small = @{ inputPer1M = 1000; outputPer1M = 1 }; $script:Strong = @{ inputPer1M = 1000; outputPer1M = 1 } } }
        $sA = (RunP (Join-Path $TestDrive 'pin-a') @('A') 50 $px).Results['A'].Usd
        $sB = (RunP (Join-Path $TestDrive 'pin-b') @('B') 50 $px).Results['B'].Usd
        $mx = [math]::Max($sA, $sB)
        $sA | Should -BeGreaterThan (0.6 * $mx); $sB | Should -BeGreaterThan (0.6 * $mx)   # both arms spend about the same, so A+B would cross 1.5 x max
        $both = RunP (Join-Path $TestDrive 'pin-ab') @('A', 'B') (1.5 * $mx) $px
        $both.StoppedBecause | Should -BeNullOrEmpty
        $both.Results['A'].Aborted | Should -BeNullOrEmpty
        $both.Results['B'].Aborted | Should -BeNullOrEmpty
        $tight = RunP (Join-Path $TestDrive 'pin-tight') @('A') (0.75 * $sA) $px
        $tight.Results['A'].Aborted | Should -Not -BeNullOrEmpty
        $tight.Results['A'].Usd | Should -BeLessOrEqual (0.75 * $sA)
    }
    It 'the soft stop counts the stage total already on disk (a later arm stops at the remainder, not at the whole figure)' {
        $out = Join-Path $TestDrive 'pin-soft'
        RunP $out @('C') 50 | Out-Null
        $stage = (StageOf $out).TotalUsd
        $stage | Should -BeGreaterThan 0
        # the whole figure (0.5 x stage) is far above what arm A spends, so only the on-disk stage total can stop it
        $r = RunP $out @('A') 50 @{ SoftStopUsd = 0.5 * $stage }
        $r.StoppedBecause | Should -Match 'soft stop'
        # with room above the stage total the same arm runs to the end
        $out2 = Join-Path $TestDrive 'pin-soft2'
        RunP $out2 @('C') 50 | Out-Null
        (RunP $out2 @('A') 50 @{ SoftStopUsd = (StageOf $out2).TotalUsd + 5 }).StoppedBecause | Should -BeNullOrEmpty
    }
    It 'the stage total includes judge_usd and is zero on an empty directory' {
        $out = Join-Path $TestDrive 'pin-judge'
        (StageOf $out).TotalUsd | Should -Be 0
        RunP $out @('A') 50 | Out-Null
        $rp = Join-Path $out 'arms/A/run.json'
        $j = Get-Content -Raw -LiteralPath $rp | ConvertFrom-Json
        $j.totals | Add-Member -NotePropertyName judge_usd -NotePropertyValue 0.25 -Force
        [System.IO.File]::WriteAllText($rp, ($j | ConvertTo-Json -Depth 8))
        $st = StageOf $out
        $st.JudgeUsd | Should -Be 0.25
        $st.TotalUsd | Should -Be ([math]::Round([double]$j.totals.usd + 0.25, 6))
    }
    It 'sums totals.usd on a merge, as it does tokens and calls' {
        $out = Join-Path $TestDrive 'pin-usd'
        RunP $out @('A') 50 @{ DocumentIds = @('doc-a') } | Out-Null
        $before = RunJson $out 'A'
        $r2 = RunP $out @('A') 50 @{ DocumentIds = @('doc-b'); Merge = $true }
        $after = RunJson $out 'A'
        $after.totals.usd | Should -Be ([math]::Round([double]$before.totals.usd + $r2.Results['A'].Usd, 6))
        $after.totals.usd | Should -BeGreaterThan $before.totals.usd
        $after.totals.input_tokens | Should -BeGreaterThan $before.totals.input_tokens
        (StageOf $out).ExtractionUsd | Should -Be $after.totals.usd   # the stage total is built from it
    }
    It 'calibration figures: measured over the completed documents only, applied without a token reserve, calls keep the 5% reserve' {
        $out = Join-Path $TestDrive 'pin-cal'
        RunP $out @('A') 50 | Out-Null
        $run = RunJson $out 'A'
        $rt = In { param($o, $s) Get-R5MeasuredRatios -PilotDir $o -Arm 'A' -SourcesDir $s } @($out, $script:Src)
        $rt.MeasuredOutput | Should -Be (@($run.docs.PSObject.Properties | ForEach-Object { [long]$_.Value.output_tokens } | Measure-Object -Sum).Sum)
        $rt.MeasuredInput | Should -Be (@($run.docs.PSObject.Properties | ForEach-Object { [long]$_.Value.input_tokens } | Measure-Object -Sum).Sum)
        $rt.OutputPerOwnedToken | Should -Be ([math]::Round($rt.MeasuredOutput / $rt.OwnedTokens, 4))
        $rt.InputRatio | Should -Be ([math]::Round($rt.MeasuredInput / $rt.PlannedInput, 4))
        # the calibrated plan: output = ceil(owned x ratio), input = ceil(planned x ratio), no 5% token reserve; calls keep it
        $plan = In { param($d, $s, $sm, $st, $pt, $r) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -StrongModel $st -PriceTable $pt -ArmNames @('A') -Ratios $r } @($script:Docs, $script:Src, $script:Small, $script:Strong, $script:Prices, $rt)
        $stip = In { param($d, $s, $sm, $st, $pt) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -StrongModel $st -PriceTable $pt -ArmNames @('A') } @($script:Docs, $script:Src, $script:Small, $script:Strong, $script:Prices)
        $a = $plan.Arms[0]
        $a.OutputTokens | Should -Be ([long][math]::Ceiling($rt.OwnedTokens * $rt.OutputPerOwnedToken))
        $a.InputTokens | Should -Be ([long][math]::Ceiling($rt.PlannedInput * $rt.InputRatio))
        $a.Calls | Should -Be $stip.Arms[0].Calls
        $a.Calls | Should -Be ([int][math]::Ceiling($a.Windows * 1.05))
        # an unfinished document (no output tokens) is left out of every sum
        $rp = Join-Path $out 'arms/A/run.json'
        $j = Get-Content -Raw -LiteralPath $rp | ConvertFrom-Json
        $j.docs.'doc-b'.output_tokens = 0
        [System.IO.File]::WriteAllText($rp, ($j | ConvertTo-Json -Depth 8))
        $rt1 = In { param($o, $s) Get-R5MeasuredRatios -PilotDir $o -Arm 'A' -SourcesDir $s } @($out, $script:Src)
        @($rt1.Docs) | Should -Be @('doc-a')
        $rt1.MeasuredOutput | Should -Be ([long]$run.docs.'doc-a'.output_tokens)
        $rt1.MeasuredInput | Should -Be ([long]$run.docs.'doc-a'.input_tokens)
        $rt1.OwnedTokens | Should -BeLessThan $rt.OwnedTokens
    }
    It 'replace drops the old claims lines of the replaced document, keeps every earlier replaced row, and a refused run makes no model call' {
        $out = Join-Path $TestDrive 'pin-rep'
        RunP $out @('A') 50 | Out-Null
        $lines0 = @(Get-Content -LiteralPath (Join-Path $out 'arms/A/claims.jsonl') | Where-Object { $_.Trim() })
        RunP $out @('A') 50 @{ DocumentIds = @('doc-a'); Merge = $true; Replace = @('doc-a') } | Out-Null
        RunP $out @('A') 50 @{ DocumentIds = @('doc-a'); Merge = $true; Replace = @('doc-a') } | Out-Null
        $lines2 = @(Get-Content -LiteralPath (Join-Path $out 'arms/A/claims.jsonl') | Where-Object { $_.Trim() })
        $lines2.Count | Should -Be $lines0.Count        # the old doc-a lines are gone, not left beside the new ones
        @($lines2 | ForEach-Object { ($_ | ConvertFrom-Json).id } | Select-Object -Unique).Count | Should -Be $lines2.Count
        @((RunJson $out 'A').replaced).Count | Should -Be 2
        # refusals come before any call: no -Merge on an existing arm, a repeated document without -Replace
        $cnt = @{ n = 0 }; $mock = $script:Mock
        $counting = { param($p, $s, $sc) $cnt.n++; & $mock $p $s $sc }.GetNewClosure()
        { RunP $out @('A') 50 @{ ModelCaller = $counting; DocumentIds = @('doc-a'); Replace = @('doc-a') } } | Should -Throw '*-Merge was not given*'
        { RunP $out @('A') 50 @{ ModelCaller = $counting; DocumentIds = @('doc-a'); Merge = $true } } | Should -Throw '*not overwritten without -Replace*'
        $cnt.n | Should -Be 0
    }
}

Describe 'Wider-context retry of unresolved claims (t/1329, spec step 4)' -Tag 'ingestion' {
    BeforeAll {
        # a mock model: the first call of a window returns a claim with an unresolved expression; the retry (the second call for that document) resolves it, or not
        function script:MakeMock([bool]$Resolves) {
            $state = @{}
            { param($p, $s, $sc)
                $doc = [regex]::Match($p, 'T-doc-\w').Value; if (-not $state.ContainsKey($doc)) { $state[$doc] = 0 }; $state[$doc]++
                $m = [regex]::Match($p, '(?m)^\[(s\d+)\] (?!\(context\))'); $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
                $first = ($state[$doc] -eq 1)
                $u = if ($first -or -not $Resolves) { ',"u":["it"]' } else { '' }
                [pscustomobject]@{ Text = ('{"claims":[{"p":"A claim.","e":["' + $id + '"],"t":"emp"' + $u + '}]}'); FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 100; ThoughtsTokens = 0 } }
            }.GetNewClosure()
        }
        function script:RunW([string]$Out, [scriptblock]$Caller, [switch]$Retry, [hashtable]$Extra = @{}) {
            $a = @{ Documents = $script:Docs; OutDir = $Out; SourcesDir = $script:Src; SummariesDir = $script:Sum; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices
                MaxCalls = 1000; MaxUsd = 50; ModelCaller = $Caller; Arms = @('A'); RetryUnresolved = [bool]$Retry }
            foreach ($k in $Extra.Keys) { $a[$k] = $Extra[$k] }
            In { param($a) Invoke-R5PilotRun @a } @($a)
        }
        function script:ClaimsOf([string]$Out) { @(Get-Content -LiteralPath (Join-Path $Out 'arms/A/claims.jsonl') | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json }) }
    }
    It 'without the switch there is no retry and the claim stays unresolved (arm A of the pilot)' {
        $out = Join-Path $TestDrive 'w-off'
        RunW $out (MakeMock $true) | Out-Null
        @(ClaimsOf $out | Where-Object status -eq 'unresolved').Count | Should -Be 2
        $run = Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json
        $run.totals.retry_calls | Should -Be 0
        $run.retry_unresolved | Should -BeFalse
        ($run.log -join ' ') | Should -Match 'unresolved_no_wider_context'
    }
    It 'an unresolved claim that resolves on retry is kept as unjudged, and the retry calls are in the tally' {
        $off = Join-Path $TestDrive 'w-off2'; $on = Join-Path $TestDrive 'w-on'
        $rOff = RunW $off (MakeMock $true)
        $rOn = RunW $on (MakeMock $true) -Retry
        @(ClaimsOf $on | Where-Object status -eq 'unresolved').Count | Should -Be 0
        @(ClaimsOf $on | Where-Object { @($_.flags) -contains 'x' }).Count | Should -Be 0
        $run = Get-Content -Raw -LiteralPath (Join-Path $on 'arms/A/run.json') | ConvertFrom-Json
        $run.retry_unresolved | Should -BeTrue
        $run.totals.retry_calls | Should -Be 2
        $run.totals.calls | Should -Be ($rOff.Calls + 2)             # every retry is a counted call
        $rOn.Usd | Should -BeGreaterThan $rOff.Usd                    # and a priced one
        [int]$run.docs.'doc-a'.retry_calls | Should -Be 1
    }
    It 'an unresolved claim that stays unresolved after the retry keeps status unresolved' {
        $out = Join-Path $TestDrive 'w-stay'
        RunW $out (MakeMock $false) -Retry | Out-Null
        @(ClaimsOf $out | Where-Object status -eq 'unresolved').Count | Should -Be 2
        (Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json).totals.retry_calls | Should -Be 2
    }
    It 'refuses to merge an arm started with a different retry setting, and sums retry_calls on a merge' {
        $out = Join-Path $TestDrive 'w-merge'
        RunW $out (MakeMock $true) -Retry -Extra @{ DocumentIds = @('doc-a') } | Out-Null
        { RunW $out (MakeMock $true) -Extra @{ DocumentIds = @('doc-b'); Merge = $true } } | Should -Throw '*one arm is one configuration*'
        RunW $out (MakeMock $true) -Retry -Extra @{ DocumentIds = @('doc-b'); Merge = $true } | Out-Null
        (Get-Content -Raw -LiteralPath (Join-Path $out 'arms/A/run.json') | ConvertFrom-Json).totals.retry_calls | Should -Be 2
    }
    It 'Get-R5WiderContext gives the section opening and the preceding window as context lines, never what the window owns, and caps each part' {
        $mk = { param($i, $hp, $blk, $t) [pscustomobject]@{ id = "s$i"; kind = 'sentence'; text = $t; heading_path = $hp; block = $blk; eligible = $true } }
        $segs = @(
            (& $mk 1 'Intro' 1 'Opening sentence of the section.'), (& $mk 2 'Intro' 1 'Second sentence of the opening.'), (& $mk 3 'Intro' 2 'Later text.'),
            (& $mk 4 'Intro' 2 'More later text.'), (& $mk 5 'Intro' 3 'Window two owns this.'))
        $prev = [pscustomobject]@{ index = 0; owned = @('s3', 's4') }
        $cur = [pscustomobject]@{ index = 1; heading_path = 'Intro'; owned = @('s5') }
        $t = In { param($c, $p, $s) Get-R5WiderContext -Window $c -PreviousWindow $p -Segments $s } @($cur, $prev, $segs)
        $t | Should -Match "Opening of the section 'Intro':"
        $t | Should -Match '\[s1\] \(context\) Opening sentence'
        $t | Should -Match '\[s2\] \(context\)'
        $t | Should -Match 'Preceding window:'
        $t | Should -Match '\[s3\] \(context\)'
        $t | Should -Match '\[s4\] \(context\)'
        $t | Should -Not -Match '\[s5\]'
        # the window owning the opening paragraph gets no opening from it, and no preceding window gives no preceding part
        $cur0 = [pscustomobject]@{ index = 0; heading_path = 'Intro'; owned = @('s1', 's2') }
        $t0 = In { param($c, $s) Get-R5WiderContext -Window $c -PreviousWindow $null -Segments $s } @($cur0, $segs)
        $t0 | Should -BeNullOrEmpty
        # the preceding part is capped in tokens: the last segments are kept, the earlier ones dropped
        $capped = In { param($c, $p, $s) Get-R5WiderContext -Window $c -PreviousWindow $p -Segments $s -PrecedingCapTokens 1 } @($cur, $prev, $segs)
        $capped | Should -Match '\[s4\]'
        $capped | Should -Not -Match '\[s3\]'
    }
    It 'Get-R5WiderContext: the preceding part never holds what the window owns and keeps document order; the section part is capped and excludes owned segments' {
        $mk = { param($i, $hp, $blk, $t) [pscustomobject]@{ id = "s$i"; kind = 'sentence'; text = $t; heading_path = $hp; block = $blk; eligible = $true } }
        $segs = @((& $mk 1 'Intro' 1 'First of the opening paragraph.'), (& $mk 2 'Intro' 1 'Second of the opening paragraph.'), (& $mk 3 'Intro' 2 'Earlier A.'), (& $mk 4 'Intro' 2 'Earlier B.'), (& $mk 5 'Intro' 3 'Owned now.'))
        $prev = [pscustomobject]@{ index = 0; owned = @('s3', 's4', 's5') }       # the previous window overlaps what this window owns
        $cur = [pscustomobject]@{ index = 1; heading_path = 'Intro'; owned = @('s5') }
        $t = In { param($c, $p, $s) Get-R5WiderContext -Window $c -PreviousWindow $p -Segments $s } @($cur, $prev, $segs)
        $t | Should -Not -Match '\[s5\]'
        $t.IndexOf('[s3]') | Should -BeGreaterThan -1
        $t.IndexOf('[s3]') | Should -BeLessThan $t.IndexOf('[s4]')                  # document order, not reversed
        $c1 = In { param($c, $s) Get-R5WiderContext -Window $c -PreviousWindow $null -Segments $s -SectionCapTokens 1 } @($cur, $segs)
        $c1 | Should -Match '\[s1\]'
        $c1 | Should -Not -Match '\[s2\]'                                          # the cap stops the section part after its first segment
    }
    It 'the retry prompt carries the PREVIOUS window (not the next, not none) when a document has several windows' {
        $d = Join-Path $script:Src 'doc-long'; New-Item -ItemType Directory -Force -Path $d | Out-Null
        $paras = 1..40 | ForEach-Object { "Paragraph $_ opens here. " + ('It says that this matters for reason number {0}. ' -f $_) * 12 }
        [System.IO.File]::WriteAllText((Join-Path $d ('snap' + 'shot.md')), ("# Long`n`n" + ($paras -join "`n`n") + "`n"))
        [System.IO.File]::WriteAllText((Join-Path $d 'metadata.json'), '{"title":"T-doc-long","source_type":"pdf"}')
        $seen = [System.Collections.Generic.List[string]]::new()
        $caller = {
            param($p, $s, $sc)
            $seen.Add($p)
            $m = [regex]::Match($p, '(?m)^\[(s\d+)\] (?!\(context\))'); $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
            $retry = $p -match 'Preceding window:'
            $u = if ($retry) { '' } else { ',"u":["it"]' }
            [pscustomobject]@{ Text = ('{"claims":[{"p":"A claim.","e":["' + $id + '"],"t":"emp"' + $u + '}]}'); FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 100; OutputTokens = 10; ThoughtsTokens = 0 } }
        }.GetNewClosure()
        $out = Join-Path $TestDrive 'w-long'
        $a = @{ Documents = @([pscustomobject]@{ doc = 'doc-long'; stratum = 'report' }); OutDir = $out; SourcesDir = $script:Src; SummariesDir = $script:Sum; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices
            MaxCalls = 5000; MaxUsd = 500; ModelCaller = $caller; Arms = @('A'); RetryUnresolved = $true }
        In { param($a) Invoke-R5PilotRun @a } @($a) | Out-Null
        $firsts = @($seen | Where-Object { $_ -notmatch 'Preceding window:' })
        $retries = @($seen | Where-Object { $_ -match 'Preceding window:' })
        $firsts.Count | Should -BeGreaterThan 2
        $retries.Count | Should -BeGreaterThan 1
        # window 0 has no preceding window: its retry carries none (so it is not in $retries); every retry names a context segment owned by an EARLIER window
        $ownedOf = { param($prompt) @([regex]::Matches($prompt, '(?m)^\[(s\d+)\] (?!\(context\))') | ForEach-Object { [int]$_.Groups[1].Value.Substring(1) }) }
        $ctxOf = { param($prompt) @([regex]::Matches($prompt, '(?m)^\[(s\d+)\] \(context\)') | ForEach-Object { [int]$_.Groups[1].Value.Substring(1) }) }
        foreach ($r in $retries) {
            $own = & $ownedOf $r; $ctx = & $ctxOf $r
            $own.Count | Should -BeGreaterThan 0
            $prevPart = $r.Substring($r.IndexOf('Preceding window:'))
            $pc = & $ctxOf $prevPart
            $pc.Count | Should -BeGreaterThan 0
            ($pc | Measure-Object -Maximum).Maximum | Should -BeLessThan ($own | Measure-Object -Minimum).Minimum
        }
    }
}

Describe 'Lever-validation runner changes (t/1270): thinking and cached tokens, -PromptFile' -Tag 'ingestion' {
    BeforeAll {
        # a mock model with provider usage metadata: thinking and cached tokens reported apart from visible output and uncached input
        $script:UsageMock = {
            param($p, $s, $sc)
            $m = [regex]::Match($p, '(?m)^\[(s\d+)\] (?!\(context\))'); $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
            [pscustomobject]@{ Text = ('{"claims":[{"p":"A claim.","e":["' + $id + '"],"t":"emp"}]}'); FinishedByLength = $false
                Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 100; ThoughtsTokens = 30; CachedTokens = 200 } }
        }
        function script:RunL([string]$Out, [hashtable]$Extra = @{}) {
            $a = @{ Documents = $script:Docs; OutDir = $Out; SourcesDir = $script:Src; SummariesDir = $script:Sum; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices
                MaxCalls = 1000; MaxUsd = 50; ModelCaller = $script:UsageMock; Arms = @('A') }
            foreach ($k in $Extra.Keys) { $a[$k] = $Extra[$k] }
            In { param($a) Invoke-R5PilotRun @a } @($a)
        }
        function script:RunJ([string]$Out) { Get-Content -Raw -LiteralPath (Join-Path $Out 'arms/A/run.json') | ConvertFrom-Json }
        $script:ProdPrompt = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Prompts' 'claim-extract-r5.prompt'
        $script:Variants = Join-Path $TestDrive 'variants'; New-Item -ItemType Directory -Force -Path $script:Variants | Out-Null
        Copy-Item -LiteralPath $script:ProdPrompt -Destination (Join-Path $script:Variants 'v0-control.prompt')
        [System.IO.File]::WriteAllText((Join-Path $script:Variants 'v1-variant.prompt'), "You extract claims. VARIANT PROMPT FOR THE TEST.`n")
    }
    It 'records thinking, visible output, cached and uncached input apart, per document and in the totals (billed output stays visible + thinking)' {
        $out = Join-Path $TestDrive 'lv-tokens'
        RunL $out | Out-Null
        $run = RunJ $out
        $calls = [int]$run.totals.calls
        $calls | Should -BeGreaterThan 1
        $run.totals.visible_output_tokens | Should -Be (100 * $calls)
        $run.totals.thoughts_tokens | Should -Be (30 * $calls)
        $run.totals.output_tokens | Should -Be (130 * $calls)               # billed output: unchanged meaning
        $run.totals.cached_input_tokens | Should -Be (200 * $calls)
        $run.totals.uncached_input_tokens | Should -Be (800 * $calls)
        $run.totals.input_tokens | Should -Be (1000 * $calls)
        $sumTh = 0; $sumVis = 0; $sumCa = 0; $sumUn = 0
        foreach ($d in $run.docs.PSObject.Properties) { $sumTh += $d.Value.thoughts_tokens; $sumVis += $d.Value.visible_output_tokens; $sumCa += $d.Value.cached_input_tokens; $sumUn += $d.Value.uncached_input_tokens }
        $sumTh | Should -Be $run.totals.thoughts_tokens; $sumVis | Should -Be $run.totals.visible_output_tokens
        $sumCa | Should -Be $run.totals.cached_input_tokens; $sumUn | Should -Be $run.totals.uncached_input_tokens
        # cost: cached input at the cached rate (here the table has none, so the registry-style fallback applies), thinking at the output rate
        $expected = ((800 * $script:Prices[$script:Small].inputPer1M) + (200 * $(if ($script:Prices[$script:Small].ContainsKey('cachedInputPer1M')) { $script:Prices[$script:Small].cachedInputPer1M } else { $script:Prices[$script:Small].inputPer1M })) + (130 * $script:Prices[$script:Small].outputPer1M)) / 1e6 * $calls
        [double]$run.totals.usd | Should -Be ([math]::Round($expected, 6))
    }
    It 'sums the thinking and cached tokens on a merge' {
        $out = Join-Path $TestDrive 'lv-merge'
        RunL $out @{ DocumentIds = @('doc-a') } | Out-Null
        $before = RunJ $out
        RunL $out @{ DocumentIds = @('doc-b'); Merge = $true } | Out-Null
        $after = RunJ $out
        $after.totals.thoughts_tokens | Should -Be (30 * [int]$after.totals.calls)
        $after.totals.thoughts_tokens | Should -BeGreaterThan $before.totals.thoughts_tokens
        $after.totals.cached_input_tokens | Should -Be (200 * [int]$after.totals.calls)
    }
    It 'the default path sends exactly the prompt and system text it sent before this change (pinned sha256 of both)' {
        $segs = @(
            [pscustomobject]@{ id = 's1'; kind = 'sentence'; text = 'Reminders cut missed visits by 31 percent in a trial of 212 clinics.'; heading_path = 'Findings'; eligible = $true },
            [pscustomobject]@{ id = 's2'; kind = 'sentence'; text = 'The trial did not measure overtime.'; heading_path = 'Findings'; eligible = $true })
        $win = [pscustomobject]@{ index = 0; heading_path = 'Findings'; owned = @('s1', 's2'); context_before = @(); context_after = @(); table_header = $null; table_caption = $null }
        $seen = In { param($w, $sg) $s = [System.Collections.Generic.List[string]]::new()
            $inv = { param($p, $sy, $sc) $s.Add($p); $s.Add('SYS:' + $sy); [pscustomobject]@{ Text = '{"claims":[{"p":"A claim.","e":["s1"],"t":"emp"}]}'; FinishedByLength = $false } }.GetNewClosure()
            $null = Invoke-ClaimWindowExtraction -Window $w -Segments $sg -Metadata ([pscustomobject]@{ title = 'T' }) -Invoke $inv
            , @($s) } @($win, $segs)
        $sha = [System.Security.Cryptography.SHA256]::Create()
        $hashes = @($seen | ForEach-Object { ($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($_)) | ForEach-Object { $_.ToString('x2') }) -join '' })
        $hashes[0] | Should -Be 'bd219f0995860d308a963e8e3a71cc6329148fbf999d14571b38ece16b5a8d11'   # measured on main before the change
        $hashes[1] | Should -Be 'e1bcccc7220ba4e24f73962142294c12e38b5e8b73effe869b881e5b23ffaa5a'   # system prompt = production claim-extract-r5 with the v5 rule 4 (t/1477, D-60); was b6505b9c... with the old rule 4
    }
    It '-PromptFile with the control copy sends the same system text as the default; a variant sends its own text' {
        $segs = @([pscustomobject]@{ id = 's1'; kind = 'sentence'; text = 'One sentence.'; heading_path = 'H'; eligible = $true })
        $win = [pscustomobject]@{ index = 0; heading_path = 'H'; owned = @('s1'); context_before = @(); context_after = @(); table_header = $null; table_caption = $null }
        $sysOf = { param($file) In { param($w, $sg, $f) $box = @{ s = $null }
                $inv = { param($p, $sy, $sc) $box.s = $sy; [pscustomobject]@{ Text = '{"claims":[]}'; FinishedByLength = $false } }.GetNewClosure()
                $null = Invoke-ClaimWindowExtraction -Window $w -Segments $sg -Invoke $inv -PromptFile $f
                $box.s } @($win, $segs, $file) }
        $default = & $sysOf $null
        (& $sysOf (Join-Path $script:Variants 'v0-control.prompt')) | Should -Be $default
        (& $sysOf (Join-Path $script:Variants 'v1-variant.prompt')) | Should -Match 'VARIANT PROMPT FOR THE TEST'
    }
    It 'refuses a missing or non-.prompt -PromptFile before any call or file is written' {
        $cnt = @{ n = 0 }; $mock = $script:UsageMock
        $counting = { param($p, $s, $sc) $cnt.n++; & $mock $p $s $sc }.GetNewClosure()
        $out = Join-Path $TestDrive 'lv-missing'
        { RunL $out @{ ModelCaller = $counting; PromptFile = (Join-Path $script:Variants 'nope.prompt') } } | Should -Throw '*not an existing *.prompt file*'
        { RunL $out @{ ModelCaller = $counting; PromptFile = $script:Variants } } | Should -Throw '*not an existing *.prompt file*'
        $cnt.n | Should -Be 0
        Test-Path -LiteralPath $out | Should -BeFalse
    }
    It 'run.json records the prompt sha256 (and the file for a variant); the variant changes the config hash, the default one stays the old formula' {
        $d = Join-Path $TestDrive 'lv-def'; $v = Join-Path $TestDrive 'lv-var'
        RunL $d | Out-Null
        RunL $v @{ PromptFile = (Join-Path $script:Variants 'v1-variant.prompt') } | Out-Null
        $rd = RunJ $d; $rv = RunJ $v
        $rd.prompt_sha256 | Should -Be ((Get-FileHash -LiteralPath $script:ProdPrompt -Algorithm SHA256).Hash.ToLowerInvariant())
        $rd.prompt_name | Should -Be 'claim-extract-r5'
        $rd.PSObject.Properties['prompt_file'] | Should -BeNullOrEmpty
        $rv.prompt_sha256 | Should -Be ((Get-FileHash -LiteralPath (Join-Path $script:Variants 'v1-variant.prompt') -Algorithm SHA256).Hash.ToLowerInvariant())
        $rv.prompt_file | Should -BeLike '*v1-variant.prompt'
        $rv.config_hash | Should -Not -Be $rd.config_hash
        $old = In { param($m) Get-R5ConfigHash -Config @{ arm = 'A'; model = $m; window = 1500; prompt = (Get-Prompt -Name 'claim-extract-r5') } } @($script:Small)
        $rd.config_hash | Should -Be $old                                  # the default path hashes exactly as before
    }
    It 'refuses to merge a variant into a production-prompt arm and the reverse' {
        $out = Join-Path $TestDrive 'lv-mix'
        RunL $out @{ DocumentIds = @('doc-a') } | Out-Null
        { RunL $out @{ DocumentIds = @('doc-b'); Merge = $true; PromptFile = (Join-Path $script:Variants 'v1-variant.prompt') } } | Should -Throw '*one arm is one prompt*'
        $out2 = Join-Path $TestDrive 'lv-mix2'
        RunL $out2 @{ DocumentIds = @('doc-a'); PromptFile = (Join-Path $script:Variants 'v1-variant.prompt') } | Out-Null
        { RunL $out2 @{ DocumentIds = @('doc-b'); Merge = $true } } | Should -Throw '*one arm is one prompt*'
        RunL $out2 @{ DocumentIds = @('doc-b'); Merge = $true; PromptFile = (Join-Path $script:Variants 'v1-variant.prompt') } | Out-Null
        @((RunJ $out2).docs.PSObject.Properties.Name) | Should -Be @('doc-a', 'doc-b')
    }
    It 'a live run with a variant sends the VARIANT text as the system prompt on every extraction call (not the production prompt) ' {
        $systems = [System.Collections.Generic.List[string]]::new(); $mock = $script:UsageMock
        $recording = { param($p, $s, $sc) $systems.Add([string]$s); & $mock $p $s $sc }.GetNewClosure()
        $out = Join-Path $TestDrive 'lv-sys'
        RunL $out @{ ModelCaller = $recording; PromptFile = (Join-Path $script:Variants 'v1-variant.prompt'); RetryUnresolved = $true } | Out-Null
        $variantText = In { param($f) (Resolve-ClaimExtractPrompt -PromptFile $f).Text } @((Join-Path $script:Variants 'v1-variant.prompt'))
        $prodText = In { Get-Prompt -Name 'claim-extract-r5' }
        $variantText | Should -Not -Be $prodText
        $extraction = @($systems | Where-Object { $_ })       # repair calls send no system text
        $extraction.Count | Should -BeGreaterThan 1
        @($extraction | Where-Object { $_ -ne $variantText }).Count | Should -Be 0
        # the default run sends the production text
        $systems.Clear()
        RunL (Join-Path $TestDrive 'lv-sys-def') @{ ModelCaller = $recording } | Out-Null
        @($systems | Where-Object { $_ -and $_ -ne $prodText }).Count | Should -Be 0
        $systems.Count | Should -BeGreaterThan 1
    }
    It 'refuses an existing file that is not a .prompt file' {
        $txt = Join-Path $script:Variants 'notes.txt'; [System.IO.File]::WriteAllText($txt, 'hello')
        { In { param($f) Resolve-ClaimExtractPrompt -PromptFile $f } @($txt) } | Should -Throw '*not an existing *.prompt file*'
    }
    It 'the dry-run plan and the calibration measure the VARIANT prompt, not the production one' {
        $variant = Join-Path $script:Variants 'v1-variant.prompt'
        $planDef = In { param($d, $s, $sm, $st, $pt) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -StrongModel $st -PriceTable $pt -ArmNames @('A') } @($script:Docs, $script:Src, $script:Small, $script:Strong, $script:Prices)
        $planVar = In { param($d, $s, $sm, $st, $pt, $f) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -StrongModel $st -PriceTable $pt -ArmNames @('A') -PromptFile $f } @($script:Docs, $script:Src, $script:Small, $script:Strong, $script:Prices, $variant)
        $planCtl = In { param($d, $s, $sm, $st, $pt, $f) Get-R5PilotPlan -Documents $d -SourcesDir $s -SmallModel $sm -StrongModel $st -PriceTable $pt -ArmNames @('A') -PromptFile $f } @($script:Docs, $script:Src, $script:Small, $script:Strong, $script:Prices, (Join-Path $script:Variants 'v0-control.prompt'))
        $planVar.Arms[0].InputTokens | Should -BeLessThan $planDef.Arms[0].InputTokens      # the variant is a one-line prompt
        $planCtl.Arms[0].InputTokens | Should -Be $planDef.Arms[0].InputTokens             # the control copy plans exactly like the default
        $out = Join-Path $TestDrive 'lv-cal'; RunL $out | Out-Null
        $rDef = In { param($o, $s) Get-R5MeasuredRatios -PilotDir $o -Arm 'A' -SourcesDir $s } @($out, $script:Src)
        $rVar = In { param($o, $s, $f) Get-R5MeasuredRatios -PilotDir $o -Arm 'A' -SourcesDir $s -PromptFile $f } @($out, $script:Src, $variant)
        $rVar.PlannedInput | Should -BeLessThan $rDef.PlannedInput
    }
    It 'Invoke-R5Pilot.ps1 passes -PromptFile to its plan (dry run, no spend): a variant plans fewer input tokens, the control copy plans like the default' {
        $id = 'copyright-labeling-ethical-ai-reporting-act-clear-act-2026'
        $src = Join-Path $TestDrive 'script-src'; $d = Join-Path $src $id; New-Item -ItemType Directory -Force -Path $d | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $d ('snap' + 'shot.md')), "# Findings`n`nReminders cut missed visits by 31 percent in a trial of 212 clinics. The trial did not measure overtime.`n")
        [System.IO.File]::WriteAllText((Join-Path $d 'metadata.json'), '{"title":"T","source_type":"pdf"}')
        $script = Join-Path $PSScriptRoot '..' 'scripts' 'Invoke-R5Pilot.ps1'
        $run = { param($pf) $a = @{ SourcesDir = $src; SummariesDir = $script:Sum; Docs = @($id); Arms = @('A'); StrongModel = $script:Strong }; if ($pf) { $a['PromptFile'] = $pf }; (& $script @a *>&1 | Out-String) }
        $tbl = { param($txt) ([regex]::Match($txt, '(?m)^\s*A\s+\S+\s+\d+\s+\d+\s+\d+\s+(?<in>\d+)\s+(?<out>\d+)')).Groups['in'].Value }
        $def = & $tbl (& $run $null); $var = & $tbl (& $run (Join-Path $script:Variants 'v1-variant.prompt')); $ctl = & $tbl (& $run (Join-Path $script:Variants 'v0-control.prompt'))
        $def | Should -Not -BeNullOrEmpty
        [int]$var | Should -BeLessThan ([int]$def)
        $ctl | Should -Be $def
    }
}

Describe 'Pilot runner follow-ups (Quality on #6042 and #6026)' -Tag 'ingestion' {
    It 'Resolve-R5QuoteSegments refuses a span the guard accepts with no pieces, even when another span ties' {
        $segs = @([pscustomobject]@{ id = 's1'; text = 'Reminders cut missed visits by 31 percent.' }, [pscustomobject]@{ id = 's2'; text = 'The trial did not measure overtime.' })
        $r = In { param($sg)
            Mock Resolve-VerbatimQuote { [pscustomobject]@{ Decision = 'exact'; Texts = @() } }
            Resolve-R5QuoteSegments -Segments $sg -Quote @('Reminders cut missed visits', 'a span that is not contiguous anywhere') -GuardSource ([pscustomobject]@{ text = 'x' }) } @(, $segs) 2>$null
        $r | Should -BeNullOrEmpty
    }
    It 'Invoke-R5Pilot.ps1 defaults the soft stop to 3.90 USD, and a dry run writes nothing' {
        $script = Join-Path $PSScriptRoot '..' 'scripts' 'Invoke-R5Pilot.ps1'
        $ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $script).Path, [ref]$null, [ref]$null)
        $p = $ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'SoftStopUsd' }
        $p.DefaultValue.Extent.Text | Should -Be '3.90'
        $id = 'copyright-labeling-ethical-ai-reporting-act-clear-act-2026'
        $src = Join-Path $TestDrive 'fu-src'; $d = Join-Path $src $id; New-Item -ItemType Directory -Force -Path $d | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $d ('snap' + 'shot.md')), "# Findings`n`nReminders cut missed visits by 31 percent in a trial of 212 clinics.`n")
        [System.IO.File]::WriteAllText((Join-Path $d 'metadata.json'), '{"title":"T","source_type":"pdf"}')
        $out = Join-Path $TestDrive 'fu-out'
        $text = & $script -SourcesDir $src -SummariesDir $script:Sum -Docs @($id) -Arms @('A') -StrongModel $script:Strong -OutDir $out -MaxCalls 5 -MaxUsd 1 *>&1 | Out-String
        $text | Should -Match 'DRY RUN'
        Test-Path -LiteralPath $out | Should -BeFalse
    }
}

Describe 'Pilot runner gaps (t/1353)' -Tag 'ingestion' {
    It 'Test-R5PilotSample refuses a sample that does not hold 12 documents even when its hash matches the expected one' {
        $copy = Join-Path $TestDrive 'eleven.json'
        $docs = 1..11 | ForEach-Object { @{ doc = "d$_"; stratum = 'report' } }
        [System.IO.File]::WriteAllText($copy, (@{ sample = $docs } | ConvertTo-Json -Depth 4))
        $hash = (Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash.ToLowerInvariant()
        { In { param($p, $h) Test-R5PilotSample -Path $p -ExpectedSha256 $h } @($copy, $hash) } | Should -Throw '*holds 11 documents, not 12*'
    }
    It 'Update-R5ArmAfterJudge: an error verdict is recorded but not counted, a fail keeps the status, an accept makes an unjudged claim accepted, an unresolved claim keeps its status; cost is spread over judged items' {
        $arm = Join-Path $TestDrive 'judge-arm'; New-Item -ItemType Directory -Force -Path $arm | Out-Null
        $claims = @(
            @{ id = 'A:d1:c1'; doc = 'd1'; status = 'unjudged' }, @{ id = 'A:d1:c2'; doc = 'd1'; status = 'unjudged' }, @{ id = 'A:d2:c1'; doc = 'd2'; status = 'unjudged' },
            @{ id = 'A:d2:c2'; doc = 'd2'; status = 'unresolved' }, @{ id = 'A:d2:c3'; doc = 'd2'; status = 'unjudged' })
        [System.IO.File]::WriteAllText((Join-Path $arm 'claims.jsonl'), (($claims | ForEach-Object { $_ | ConvertTo-Json -Compress }) -join "`n"))
        $run = [ordered]@{ model = 'm'; docs = [ordered]@{ d1 = [ordered]@{ judge_cost_usd = 0.0 }; d2 = [ordered]@{ judge_cost_usd = 0.0 } }; totals = [ordered]@{ claims = 5; usd = 1.0 } }
        [System.IO.File]::WriteAllText((Join-Path $arm 'run.json'), ($run | ConvertTo-Json -Depth 6))
        $detail = @{ 'A:d1:c1' = @{ verdict = 'accept'; cached = $true }; 'A:d1:c2' = @{ verdict = 'fail' }; 'A:d2:c1' = @{ verdict = 'error' }; 'A:d2:c2' = @{ verdict = 'accept' }; 'A:d2:c3' = @{ verdict = 'accept' } }
        [System.IO.File]::WriteAllText((Join-Path $arm 'verdicts-detail.json'), ($detail | ConvertTo-Json -Depth 4))
        In { param($d) Update-R5ArmAfterJudge -ArmDir $d -ArmCostUsd 0.3 } @($arm)
        $after = @(Get-Content -LiteralPath (Join-Path $arm 'claims.jsonl') | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json }) | Group-Object id -AsHashTable -AsString
        $after['A:d1:c1'].status | Should -Be 'accepted'; $after['A:d1:c1'].judge | Should -Be 'accept'
        $after['A:d1:c2'].status | Should -Be 'unjudged'; $after['A:d1:c2'].judge | Should -Be 'fail'
        $after['A:d2:c1'].status | Should -Be 'unjudged'; $after['A:d2:c1'].judge | Should -Be 'error'     # recorded, status untouched
        $after['A:d2:c2'].status | Should -Be 'unresolved'; $after['A:d2:c2'].judge | Should -Be 'accept'
        $after['A:d2:c3'].status | Should -Be 'accepted'
        $r = Get-Content -Raw -LiteralPath (Join-Path $arm 'run.json') | ConvertFrom-Json
        $r.totals.judge_items_judged | Should -Be 4              # the error verdict is not a judged item
        $r.totals.judge_items_cached | Should -Be 1
        [double]$r.totals.judge_usd | Should -Be 0.3
        [double]$r.docs.d1.judge_cost_usd | Should -Be 0.15      # 2 of 4 judged items
        [double]$r.docs.d2.judge_cost_usd | Should -Be 0.15      # 2 of 4 (the error one does not count)
    }
    It 'Get-R5BaselineClaims ties a stored quote that page furniture interrupts (needs the quote guard), and leaves a quote the text lacks untraceable' {
        $sums = Join-Path $TestDrive 'bl-sum'; New-Item -ItemType Directory -Force -Path $sums | Out-Null
        $sum = @{ doc_id = 'bl'; pov_summaries = @{ saf = @{ key_points = @(
                    @{ point = 'Furniture splits it.'; verbatim = 'Reminders cut missed visits by thirty one percent in the trial' }
                    @{ point = 'Not in the text.'; verbatim = 'A sentence that appears nowhere in this document at all' }) } }; factual_claims = @() }
        [System.IO.File]::WriteAllText((Join-Path $sums 'bl.json'), ($sum | ConvertTo-Json -Depth 8))
        $store = [pscustomobject]@{ segments = @(
                [pscustomobject]@{ id = 's1'; text = 'Reminders cut missed visits by thirty'; eligible = $true },
                [pscustomobject]@{ id = 's2'; text = 'Page 12 of 40'; eligible = $true },
                [pscustomobject]@{ id = 's3'; text = 'one percent in the trial.'; eligible = $true }) }
        $out = In { param($st, $sd) Get-R5BaselineClaims -DocId 'bl' -Store $st -SummariesDir $sd } @($store, $sums)
        @($out | Where-Object { $_.proposition -eq 'Furniture splits it.' })[0].traceable | Should -BeTrue
        @($out | Where-Object { $_.proposition -eq 'Not in the text.' })[0].traceable | Should -BeFalse
    }
    It 'Update-R5ArmAfterJudge spreads the judge cost in proportion to the judged items per document (3 against 1), not equally' {
        $arm = Join-Path $TestDrive 'judge-arm-uneven'; New-Item -ItemType Directory -Force -Path $arm | Out-Null
        $claims = @(1..3 | ForEach-Object { @{ id = "A:d1:c$_"; doc = 'd1'; status = 'unjudged' } }) + @(@{ id = 'A:d2:c1'; doc = 'd2'; status = 'unjudged' })
        [System.IO.File]::WriteAllText((Join-Path $arm 'claims.jsonl'), (($claims | ForEach-Object { $_ | ConvertTo-Json -Compress }) -join "`n"))
        $run = [ordered]@{ model = 'm'; docs = [ordered]@{ d1 = [ordered]@{ judge_cost_usd = 0.0 }; d2 = [ordered]@{ judge_cost_usd = 0.0 } }; totals = [ordered]@{ claims = 4; usd = 1.0 } }
        [System.IO.File]::WriteAllText((Join-Path $arm 'run.json'), ($run | ConvertTo-Json -Depth 6))
        $detail = @{}; foreach ($c in $claims) { $detail[$c.id] = @{ verdict = 'accept' } }
        [System.IO.File]::WriteAllText((Join-Path $arm 'verdicts-detail.json'), ($detail | ConvertTo-Json -Depth 4))
        In { param($d) Update-R5ArmAfterJudge -ArmDir $d -ArmCostUsd 0.4 } @($arm)
        $r = Get-Content -Raw -LiteralPath (Join-Path $arm 'run.json') | ConvertFrom-Json
        [double]$r.docs.d1.judge_cost_usd | Should -Be 0.3
        [double]$r.docs.d2.judge_cost_usd | Should -Be 0.1
    }
}
