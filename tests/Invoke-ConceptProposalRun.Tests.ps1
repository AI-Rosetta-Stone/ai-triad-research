# Tag: ingestion (t/1273)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Invoke-ConceptProposalRun (t/1273, r5 step 8): one schema-constrained call per cluster, the answer checked and stored with its citations, the cost measured, a cap, a dry run.
.DESCRIPTION
    The model is never called: -Caller returns canned answers. The prompt text and the user template are pinned by their hash (Comp-Linguist's, t/1273), so an edit to either shows up here.
#>

$script:Good = '{"shared_concept":true,"why_not":"","covered_by":null,"covered_reason":"","label":"L","kind":"K","differentia":"D","excludes":"E","kind_hint":"belief","cites":[1,2]}'

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: never the real data root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:In([scriptblock]$Block, [object[]]$ArgumentList = @()) { & (Get-Module AITriad) $Block @ArgumentList }
    $script:Model = 'gemini-3.1-pro-preview'   # $2 / $12 per 1M in ai-models.json

    function script:Put([string]$Path, [string]$Text) { New-Item -ItemType Directory -Force -Path (Split-Path $Path -Parent) | Out-Null; [System.IO.File]::WriteAllText($Path, $Text, [System.Text.UTF8Encoding]::new($false)) }

    # a store with 3 documents, a taxonomy dir with two nodes, and a clusters file with 3 clusters (sizes 5, 4, 3)
    function script:New-Fixture([string]$Root) {
        $store = Join-Path $Root 'store'; $tax = Join-Path $Root 'tax'
        foreach ($d in 'doc-a', 'doc-b', 'doc-c') {
            script:Put (Join-Path $store "$d/current.json") '{"run_id":"r1"}'
            $rows = 1..4 | ForEach-Object { (@{ claim_id = "$d@0-9#$($_ - 1)"; doc_id = $d; proposition = "Claim $_ of $d about compute." } | ConvertTo-Json -Compress) }
            script:Put (Join-Path $store "$d/runs/r1/claims.jsonl") (($rows -join "`n") + "`n")
        }
        script:Put (Join-Path $tax 'skeptic.json') (@{ nodes = @(
                    @{ id = 'skp-beliefs-001'; label = 'Compute is cheap'; description = (@(1..80 | ForEach-Object { "w$_" }) -join ' ') },
                    @{ id = 'skp-beliefs-002'; label = 'Scaling stalls'; description = 'Short description.' }) } | ConvertTo-Json -Depth 5)
        script:Put (Join-Path $tax 'situations.json') (@{ nodes = @(@{ id = 'sit-001'; label = 'Chip export controls'; description = 'A contested topic.' }) } | ConvertTo-Json -Depth 5)
        $rep = { param($d, $i, $node, $sim) @{ claim_id = "$d@0-9#$i"; doc_id = $d; centroid_sim = 0.9; best_node = $node; best_node_sim = $sim } }
        $clusters = @(
            @{ cluster_id = 'c001'; size = 5; doc_count = 3; members = @('x'); reps = @((& $rep 'doc-a' 0 'skp-beliefs-001' 0.41), (& $rep 'doc-b' 0 'skp-beliefs-002' 0.44), (& $rep 'doc-c' 0 'sit-001' 0.30), (& $rep 'doc-a' 1 'skp-beliefs-001' 0.40)) },
            @{ cluster_id = 'c002'; size = 4; doc_count = 3; members = @('x'); reps = @((& $rep 'doc-a' 2 'skp-beliefs-002' 0.42), (& $rep 'doc-b' 2 'skp-beliefs-002' 0.43), (& $rep 'doc-c' 2 'skp-beliefs-001' 0.20)) },
            @{ cluster_id = 'c003'; size = 3; doc_count = 3; members = @('x'); reps = @((& $rep 'doc-a' 3 'sit-001' 0.35), (& $rep 'doc-b' 3 'sit-001' 0.34), (& $rep 'doc-c' 3 'sit-001' 0.33)) })
        $cf = Join-Path $Root 'clusters.json'
        script:Put $cf (@{ tau = 0.65; threshold_best_node = 0.45; embedding_model = 'all-MiniLM-L6-v2'; clusters = $clusters } | ConvertTo-Json -Depth 8)
        [pscustomobject]@{ Store = $store; Tax = $tax; Clusters = $cf; Out = (Join-Path $Root 'out') }
    }
    $script:NewConcept = '{"shared_concept":true,"why_not":"","covered_by":null,"covered_reason":"","label":"Compute cost trend","kind":"an empirical claim about hardware","differentia":"It is about price per unit of compute.","excludes":"Energy use.","kind_hint":"belief","cites":[1,2]}'
    $script:Covered = '{"shared_concept":true,"why_not":"","covered_by":"skp-beliefs-002","covered_reason":"The claims are about scaling limits.","label":"","kind":"","differentia":"","excludes":"","kind_hint":"unclear","cites":[1,2,3]}'
    $script:NoConcept = '{"shared_concept":false,"why_not":"The claims only share the word compute.","covered_by":null,"covered_reason":"","label":"","kind":"","differentia":"","excludes":"","kind_hint":"unclear","cites":[]}'
}

Describe 'Invoke-ConceptProposalRun' -Tag 'ingestion' {
    BeforeEach {
        $script:Fx = script:New-Fixture (Join-Path $TestDrive ([guid]::NewGuid().ToString('N')))
        $global:CprTax = $script:Fx.Tax
        Mock -ModuleName AITriad Get-TaxonomyDir { $global:CprTax }
        $global:CprPrompts = [System.Collections.Generic.List[string]]::new()
        $global:CprAnswers = @($script:NewConcept, $script:Covered, $script:NoConcept)
        $global:CprCall = 0
        $global:CprUsage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 200 }
        $script:Caller = { param($Prompt, $System, $Model, $Schema)
            $global:CprPrompts.Add($Prompt); $i = $global:CprCall; $global:CprCall++
            [pscustomobject]@{ Text = $global:CprAnswers[[Math]::Min($i, $global:CprAnswers.Count - 1)]; FinishedByLength = $false; Usage = $global:CprUsage } }
        function script:Run([hashtable]$Extra = @{}) {
            $p = @{ ClustersPath = $script:Fx.Clusters; StoreRoot = $script:Fx.Store; OutDir = $script:Fx.Out; Model = $script:Model; First = 3; CapUsd = 5 }
            foreach ($k in $Extra.Keys) { $p[$k] = $Extra[$k] }
            Invoke-ConceptProposalRun @p -WarningAction SilentlyContinue
        }
    }

    It 'pins both prompts with the user template: v2 (the default) is 45fc68836d92edee and v1 is 980cb2abde286fc1, as Comp-Linguist froze them, and the name is recorded' {
        $v2 = script:Run
        $v2.PromptName | Should -Be 'claim-concept-r5.v2'
        $v2.PromptSha256 | Should -BeLike '45fc68836d92edee*'
        (script:Run @{ PromptName = 'claim-concept-r5' }).PromptSha256 | Should -BeLike '980cb2abde286fc1*'
    }
    It 'estimates with the extra charge for a stored prompt once it applies (t/3922, from <From>)' -ForEach @(
        @{ From = '2000-01-01'; Factor = 1.25 }
        @{ From = '2999-01-01'; Factor = 1.0 }
    ) {
        $global:CprFrom = $From
        Mock -ModuleName AITriad Get-AICostPricing { [pscustomobject]@{ Pricing = @{ 'gemini-3.1-pro-preview' = [pscustomobject]@{
                        inputPer1M = 1000.0; outputPer1M = 0.0; uncountedCacheWriteMultiplier = 1.25; cacheWriteFrom = $global:CprFrom } } } }
        $r = script:Run
        $r.EstimatedCostUsd | Should -Be ([Math]::Round($r.EstimatedInputTokens * 1000.0 * $Factor / 1e6, 4))
    }

    It '-OrderBy Documents ranks by distinct documents, then size, then id, and -ExcludeClusterId leaves clusters out' {
        $cl = Get-Content -Raw $script:Fx.Clusters | ConvertFrom-Json
        $cl.clusters[0].doc_count = 3; $cl.clusters[0].size = 9
        $cl.clusters[1].doc_count = 5; $cl.clusters[1].size = 4
        $cl.clusters[2].doc_count = 5; $cl.clusters[2].size = 6
        $cl | ConvertTo-Json -Depth 8 | Set-Content $script:Fx.Clusters -Encoding utf8
        @((script:Run @{ OrderBy = 'Documents' }).ClusterIds) | Should -Be @('c003', 'c002', 'c001')
        @((script:Run).ClusterIds) | Should -Be @('c001', 'c002', 'c003') -Because 'the default keeps the file order'
        @((script:Run @{ OrderBy = 'Documents'; ExcludeClusterId = @('c003'); First = 1 }).ClusterIds) | Should -Be @('c002')
    }

    It 'prices an Azure reply by the model that answered (t/3916)' {
        $caller = { param($Prompt, $System, $Model, $Schema)
            [pscustomobject]@{ Text = $global:CprAnswers[0]; FinishedByLength = $false; Usage = $global:CprUsage; ReportedModel = 'gpt-4.1' } }
        $r = script:Run @{ Apply = $true; Caller = $caller; Model = 'azure-gpt-4o-mini' }
        $r.MeasuredCostUsd | Should -Be 0.0108   # 3 calls of 1000 in at 2 and 200 out at 8 per 1M
    }

    It 'refuses an -OutDir under the data root (dry run or apply), and writes nothing there' {
        $global:CprData = Join-Path $TestDrive 'dataroot'
        Mock -ModuleName AITriad Get-DataRoot { $global:CprData }
        $inside = Join-Path $global:CprData 'work/run1'
        { script:Run @{ OutDir = $inside; Apply = $true; Caller = $script:Caller } } | Should -Throw '*under the data root*'
        { script:Run @{ OutDir = $inside } } | Should -Throw '*under the data root*'
        $global:CprCall | Should -Be 0
        Test-Path $inside | Should -BeFalse
        $r = script:Run @{ OutDir = (Join-Path $TestDrive 'elsewhere/run1') }
        $r.Clusters | Should -Be 3
    }

    It 'a dry run plans and calls nothing: no output directory, no call, an estimate under the cap' {
        $r = script:Run
        $r.Applied | Should -BeFalse
        $r.Clusters | Should -Be 3
        @($r.ClusterIds) | Should -Be @('c001', 'c002', 'c003')
        $r.EstimatedCostUsd | Should -BeGreaterThan 0
        $global:CprCall | Should -Be 0
        Test-Path $script:Fx.Out | Should -BeFalse
    }

    It 'applies: one call per cluster, the answers stored with citations resolved to claim ids, the embedding model, thresholds, prompt hash and the measured cost' {
        $r = script:Run @{ Apply = $true; Caller = $script:Caller }
        $r.Calls | Should -Be 3
        $r.Proposals | Should -Be 1; $r.Covered | Should -Be 1; $r.NoConcept | Should -Be 1; $r.Invalid | Should -Be 0
        $rows = @(Get-Content (Join-Path $script:Fx.Out 'proposals.jsonl') | ForEach-Object { $_ | ConvertFrom-Json })
        $rows.Count | Should -Be 3
        $rows[0].cluster_id | Should -Be 'c001'
        $rows[0].status | Should -Be 'ok'
        $rows[0].answer.label | Should -Be 'Compute cost trend'
        @($rows[0].cited_claim_ids) | Should -Be @('doc-a@0-9#0', 'doc-b@0-9#0')
        $rows[0].embedding_model | Should -Be 'all-MiniLM-L6-v2'
        $rows[0].threshold_best_node | Should -Be 0.45
        $rows[0].tau | Should -Be 0.65
        $rows[0].model | Should -Be $script:Model
        $rows[0].prompt_sha256 | Should -BeLike '45fc68836d92edee*'
        $rows[0].prompt_name | Should -Be 'claim-concept-r5.v2'
        # 1000 in * $2/M + 200 out * $12/M = $0.0044 per call
        $rows[0].cost_usd | Should -Be 0.0044
        $r.MeasuredCostUsd | Should -Be 0.0132
        (Get-Content -Raw (Join-Path $script:Fx.Out 'cost.json') | ConvertFrom-Json).usd | Should -Be 0.0132
        $rows[1].answer.covered_by | Should -Be 'skp-beliefs-002'
        $rows[2].answer.shared_concept | Should -BeFalse
    }

    It 'builds the user message from the frozen template: numbered claims with their document, up to 3 listed positions by similarity, descriptions cut at 60 words' {
        $null = script:Run @{ Apply = $true; Caller = $script:Caller; First = 1 }
        $u = $global:CprPrompts[0]
        $u.StartsWith("Claims (each from a different document unless noted):`n1. Claim 1 of doc-a about compute. [document: doc-a]`n2. Claim 1 of doc-b about compute. [document: doc-b]`n") | Should -BeTrue
        $u | Should -Match '(?m)^3\. Claim 1 of doc-c about compute\. \[document: doc-c\]$'
        $u | Should -Match '(?m)^4\. Claim 2 of doc-a about compute\. \[document: doc-a\]$'
        $u | Should -Match 'Existing positions most similar to these claims \(you may name one in covered_by\):'
        $lines = @($u -split "`n" | Where-Object { $_ -match '\(similarity ' })
        $lines.Count | Should -Be 3
        $lines[0] | Should -Be 'skp-beliefs-002 Scaling stalls: Short description. (similarity 0.44)'
        $lines[1] | Should -Match '^skp-beliefs-001 Compute is cheap: w1 w2 .* w60\.\.\. \(similarity 0\.41\)$'
        $lines[1] | Should -Not -Match 'w61'
        $lines[2] | Should -Be 'sit-001 Chip export controls: A contested topic. (similarity 0.30)'
    }

    It 'a bad answer is retried once and stored as invalid with its reason when it is still bad: nothing is guessed from prose' {
        $global:CprAnswers = @('Sure! Here is the concept: compute.', 'still not json')
        $r = script:Run @{ Apply = $true; Caller = $script:Caller; First = 1 }
        $r.Calls | Should -Be 2
        $r.Invalid | Should -Be 1
        $row = Get-Content (Join-Path $script:Fx.Out 'proposals.jsonl') | ForEach-Object { $_ | ConvertFrom-Json }
        $row.status | Should -Be 'invalid'
        $row.invalid_reason | Should -Be 'not a JSON object'
        $row.attempts | Should -Be 2
        $row.answer | Should -BeNullOrEmpty
        Get-Content -Raw (Join-Path $script:Fx.Out 'raw/c001.1.txt') | Should -Be 'Sure! Here is the concept: compute.'
        Test-Path (Join-Path $script:Fx.Out 'raw/c001.2.txt') | Should -BeTrue
    }

    It 'a bad first answer followed by a good one is accepted on the second attempt and both calls are charged' {
        $global:CprAnswers = @('prose', $script:NewConcept)
        $r = script:Run @{ Apply = $true; Caller = $script:Caller; First = 1 }
        $r.Calls | Should -Be 2
        $r.Proposals | Should -Be 1
        $row = Get-Content (Join-Path $script:Fx.Out 'proposals.jsonl') | ForEach-Object { $_ | ConvertFrom-Json }
        $row.attempts | Should -Be 2
        $row.cost_usd | Should -Be 0.0088
        $row.input_tokens | Should -Be 2000 -Because 'both attempts are summed'
        $row.output_tokens | Should -Be 400
    }

    It 'stops before a call once the measured cost has reached the cap, says so, and a re-run skips the clusters already stored' {
        $global:CprUsage = [pscustomobject]@{ InputTokens = 100000; OutputTokens = 10000 }   # $0.32 per call
        $r = script:Run @{ Apply = $true; Caller = $script:Caller; CapUsd = 0.5 }
        $r.Calls | Should -Be 2 -Because 'after two calls $0.64 is past the $0.50 cap'
        $r.Stopped | Should -BeLike 'cap:*c003*'
        @(Get-Content (Join-Path $script:Fx.Out 'proposals.jsonl')).Count | Should -Be 2
        $global:CprUsage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 200 }
        $r2 = script:Run @{ Apply = $true; Caller = $script:Caller; CapUsd = 5 }
        $r2.Calls | Should -Be 1 -Because 'c001 and c002 are already stored'
        @(Get-Content (Join-Path $script:Fx.Out 'proposals.jsonl')).Count | Should -Be 3
    }

    It 'a retry is not made once the cap has been reached by the first attempt' {
        $global:CprAnswers = @('prose')
        $global:CprUsage = [pscustomobject]@{ InputTokens = 100000; OutputTokens = 10000 }   # $0.32 per call
        $r = script:Run @{ Apply = $true; Caller = $script:Caller; First = 1; CapUsd = 0.3 }
        $r.Calls | Should -Be 1
        $r.Invalid | Should -Be 1
    }
    It '-RetryInvalid redoes only the invalid rows (moved aside) and keeps the valid ones; the output limit passed to the model is 4096 by default and settable' {
        $global:CprAnswers = @($script:NewConcept, 'prose', 'prose', $script:NoConcept)
        $r1 = script:Run @{ Apply = $true; Caller = $script:Caller; First = 2 }
        $r1.Invalid | Should -Be 1
        $global:CprAnswers = @($script:Covered)
        $global:CprCall = 0
        $r2 = script:Run @{ Apply = $true; Caller = $script:Caller; First = 2; RetryInvalid = $true }
        $r2.Calls | Should -Be 1 -Because 'only c002 was invalid'
        $rows = @(Get-Content (Join-Path $script:Fx.Out 'proposals.jsonl') | ForEach-Object { $_ | ConvertFrom-Json })
        @($rows | ForEach-Object { $_.cluster_id }) | Should -Be @('c001', 'c002')
        @($rows | ForEach-Object { $_.status }) | Should -Be @('ok', 'ok')
        @(Get-Content (Join-Path $script:Fx.Out 'proposals.invalid.jsonl')).Count | Should -Be 1
        (Get-Content (Join-Path $script:Fx.Out 'proposals.invalid.jsonl') | ConvertFrom-Json).cluster_id | Should -Be 'c002'
        (Get-Command Invoke-ConceptProposalRun).Parameters['MaxTokens'].Attributes.MaxRange | Should -Contain 16384
        (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Public' 'Invoke-ConceptProposalRun.ps1')) | Should -Match '-MaxTokens \$MaxTokens'
    }
    It 'the model is asked for 4096 output tokens by default and for -MaxTokens when given (the real caller, mocked at the model call)' {
        $global:CprMaxSeen = @()
        Mock Invoke-ClaimModelCall -ModuleName AITriad { $global:CprMaxSeen += $MaxTokens; [pscustomobject]@{ Text = $global:CprAnswers[0]; FinishedByLength = $false; Usage = $global:CprUsage } }
        $global:CprAnswers = @($script:NoConcept)
        $null = script:Run @{ Apply = $true; First = 1 }
        @($global:CprMaxSeen) | Should -Be @(4096)
        Remove-Item $script:Fx.Out -Recurse -Force
        $global:CprMaxSeen = @()
        $null = script:Run @{ Apply = $true; First = 1; MaxTokens = 8192 }
        @($global:CprMaxSeen) | Should -Be @(8192)
    }
    It 'a run whose measured cost EQUALS the cap stops before the next call' {
        $global:CprUsage = [pscustomobject]@{ InputTokens = 500000; OutputTokens = 0 }   # exactly $1.00 at $2 per 1M
        $r = script:Run @{ Apply = $true; Caller = $script:Caller; CapUsd = 1.0 }
        $r.Calls | Should -Be 1
        $r.MeasuredCostUsd | Should -Be 1.0
        $r.Stopped | Should -BeLike 'cap:*c002*'
    }
    It '-Skip and -First select clusters from the largest-first file' {
        @((script:Run @{ First = 1; Skip = 1 }).ClusterIds) | Should -Be @('c002')
        { script:Run @{ First = 1; Skip = 3 } } | Should -Throw '*selects no cluster*'
    }

    It 'refuses a representative that is not in the store' {
        Remove-Item (Join-Path $script:Fx.Store 'doc-b/runs/r1/claims.jsonl')
        { script:Run } | Should -Throw '*is not in the store*'
    }
}

Describe 'Get-ConceptProposalSchema' -Tag 'ingestion' {
    It 'survives the Gemini conversion with every property and every required name (a first live call was rejected when the properties were an ordered dictionary)' {
        $schema = In { Get-ConceptProposalSchema }
        $g = & (Get-Module -All | Where-Object Name -eq 'AIEnrich' | Select-Object -First 1) { param($s) ConvertTo-GeminiSchema -Schema $s } $schema
        @($g['properties'].Keys).Count | Should -Be 10
        foreach ($r in @($g['required'])) { $g['properties'].ContainsKey($r) | Should -BeTrue -Because "$r is required" }
        $g['properties']['covered_by']['nullable'] | Should -BeTrue
        $g['properties']['covered_by']['type'] | Should -Be 'STRING'
        @($g['properties']['kind_hint']['enum']).Count | Should -Be 5
        $g['properties']['cites']['items']['type'] | Should -Be 'INTEGER'
    }
}

Describe 'Test-ConceptProposalAnswer' -Tag 'ingestion' {
    BeforeAll {
        $script:Good = '{"shared_concept":true,"why_not":"","covered_by":null,"covered_reason":"","label":"L","kind":"K","differentia":"D","excludes":"E","kind_hint":"belief","cites":[1,2]}'
        function script:Check([string]$Json, [int]$N = 3, [string[]]$Nodes = @('skp-beliefs-001')) { In { param($j, $n, $nodes) Test-ConceptProposalAnswer -Answer ($j | ConvertFrom-Json) -ClaimCount $n -ListedNodeIds $nodes } @($Json, $N, $Nodes) }
    }
    It 'accepts a valid new concept, a valid covered answer and a valid no-concept answer' {
        script:Check $script:Good | Should -BeNullOrEmpty
        script:Check '{"shared_concept":true,"why_not":"","covered_by":"skp-beliefs-001","covered_reason":"r","label":"","kind":"","differentia":"","excludes":"","kind_hint":"unclear","cites":[1]}' | Should -BeNullOrEmpty
        script:Check '{"shared_concept":false,"why_not":"w","covered_by":null,"covered_reason":"","label":"","kind":"","differentia":"","excludes":"","kind_hint":"unclear","cites":[]}' | Should -BeNullOrEmpty
    }
    It 'refuses: <Name>' -ForEach @(
        @{ Name = 'a missing field'; Json = '{"shared_concept":true}'; Why = "missing field 'why_not'" }
        @{ Name = 'a string for shared_concept'; Json = ($script:Good -replace '"shared_concept":true', '"shared_concept":"yes"'); Why = 'shared_concept is not a boolean' }
        @{ Name = 'a kind_hint outside the five'; Json = ($script:Good -replace '"belief"', '"principle"'); Why = "kind_hint 'principle'*" }
        @{ Name = 'a cite beyond the claim count'; Json = ($script:Good -replace '\[1,2\]', '[1,4]'); Why = 'cites 4 is not one of the 3 claims' }
        @{ Name = 'a cite of zero'; Json = ($script:Good -replace '\[1,2\]', '[0,1]'); Why = 'cites 0 is not one of the 3 claims' }
        @{ Name = 'a repeated cite'; Json = ($script:Good -replace '\[1,2\]', '[1,1]'); Why = 'cites repeats a number' }
        @{ Name = 'a covered_by that was not listed'; Json = ($script:Good -replace '"covered_by":null', '"covered_by":"skp-beliefs-999"'); Why = "covered_by 'skp-beliefs-999'*" }
        @{ Name = 'a new concept with no label'; Json = ($script:Good -replace '"label":"L"', '"label":""'); Why = 'a new concept needs a non-empty label' }
        @{ Name = 'a new concept with no cites'; Json = ($script:Good -replace '\[1,2\]', '[]'); Why = 'a new concept needs cites' }
        @{ Name = 'no shared concept but a label'; Json = ($script:Good -replace '"shared_concept":true', '"shared_concept":false' -replace '"cites":\[1,2\]', '"cites":[]'); Why = 'shared_concept is false but the proposal fields are not empty' }
        @{ Name = 'no shared concept and no reason'; Json = '{"shared_concept":false,"why_not":"","covered_by":null,"covered_reason":"","label":"","kind":"","differentia":"","excludes":"","kind_hint":"unclear","cites":[]}'; Why = 'shared_concept is false but why_not is empty' }
        @{ Name = 'covered_by with proposal fields'; Json = ($script:Good -replace '"covered_by":null', '"covered_by":"skp-beliefs-001"' -replace '"covered_reason":""', '"covered_reason":"r"'); Why = 'covered_by is set but the proposal fields are not empty' }
        @{ Name = 'covered_by with no reason'; Json = '{"shared_concept":true,"why_not":"","covered_by":"skp-beliefs-001","covered_reason":"","label":"","kind":"","differentia":"","excludes":"","kind_hint":"unclear","cites":[1]}'; Why = 'covered_by is set but covered_reason is empty' }
    ) {
        script:Check $Json | Should -BeLike $Why
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
