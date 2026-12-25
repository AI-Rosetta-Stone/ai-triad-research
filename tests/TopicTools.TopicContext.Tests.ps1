# Tag: unit (t/3271, platform separation phase 3 A)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The checks, readers and writers a person needs while building a topic use the ACTIVE topic's camps and files (t/3271).
.DESCRIPTION
    Every case runs on the same small world under three topics: the built-in AI topic; fixture pack-a (tidal-power), whose Steward camp keeps its taxonomy in
    steward-camp.json; and pack-a with its third camp in skeptic.json, the name AI uses too, as a topic built from the camp template can have. The faults and the
    data under test sit in the second camp. The AI cases passed on the code before t/3271.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Fixtures = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__'
    $script:Utf8 = [System.Text.UTF8Encoding]::new($false)

    function script:Write-FixtureJson([string]$Path, $Object) {
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
        [System.IO.File]::WriteAllText($Path, ($Object | ConvertTo-Json -Depth 20), $script:Utf8)
    }
    function script:Read-Nodes([string]$File) { @((Get-Content -Raw -LiteralPath (Join-Path $script:Tax $File) | ConvertFrom-Json).nodes) }

    # Writes a clean, fully linked world for one topic and points the module at it. $script:K = camp keys, $script:F = camp files, $script:N = each camp's node id.
    # -Edit changes the second camp's node (and may change the situation) before the files are written.
    function script:Enter-World([string]$World, [scriptblock]$Edit) {
        $Pack = $World -ne 'AI topic'
        $third = if ($World -eq 'pack-a') { 'witness' } else { 'skeptic' }
        $script:K = if ($Pack) { 'builder', 'steward', $third } else { 'accelerationist', 'safetyist', $third }
        $script:F = if ($Pack) { 'builder.json', 'steward-camp.json', "$third.json" } else { 'accelerationist.json', 'safetyist.json', "$third.json" }
        $script:N = @(if ($Pack) { 'bld', 'stw', 'wit' } else { 'acc', 'saf', 'skp' }) | ForEach-Object { "$_-beliefs-001" }
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:Tax = Join-Path $script:Root 'taxonomy' 'Origin'
        foreach ($d in 'taxonomy/Origin', 'summaries', 'sources') { [void][System.IO.Directory]::CreateDirectory((Join-Path $script:Root $d)) }
        $manifest = if ($Pack) { Join-Path $script:Fixtures 'two-pack' 'pack-a' 'topic.json' } else { Join-Path $script:Fixtures 'ai-pack-topic.json' }
        $topic = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json -AsHashtable
        $topic['topic']['taxonomyDir'] = 'taxonomy/Origin'
        $topic['camps'][2]['key'] = $third
        $topic['camps'][2]['taxonomyFile'] = "$third.json"
        script:Write-FixtureJson (Join-Path $script:Root 'topic.json') $topic

        $nodes = foreach ($id in $script:N) {
            [ordered]@{ id = $id; category = 'Beliefs'; label = "Label $id"; description = "About $id."; parent_id = $null; children = @(); situation_refs = @('sit-001')
                graph_attributes = [ordered]@{ policy_actions = @([ordered]@{ policy_id = 'pol-001'; action = 'Act'; framing = "f $id" }) } }
        }
        $sit = [ordered]@{ id = 'sit-001'; label = 'A situation'; description = 'About sit-001.'; linked_nodes = @($script:N) }
        if ($Edit) { & $Edit $nodes[1] $sit }
        for ($i = 0; $i -lt 3; $i++) { script:Write-FixtureJson (Join-Path $script:Tax $script:F[$i]) ([ordered]@{ pov = $script:K[$i]; last_modified = '2026-01-01'; nodes = @($nodes[$i]) }) }
        script:Write-FixtureJson (Join-Path $script:Tax 'situations.json') ([ordered]@{ last_modified = '2026-01-01'; nodes = @($sit) })
        script:Write-FixtureJson (Join-Path $script:Tax 'policy_actions.json') ([ordered]@{ policies = @([ordered]@{ id = 'pol-001'; action = 'Act'; source_povs = $script:K; member_count = 3 }) })
        script:Write-FixtureJson (Join-Path $script:Tax 'edges.json') ([ordered]@{ _schema_version = '1.0.0'; last_modified = '2026-01-01'; edges = @([ordered]@{ source = $script:N[0]; target = $script:N[1]; type = 'SUPPORTS'; status = 'approved' }, [ordered]@{ source = $script:N[2]; target = 'sit-001'; type = 'SUPPORTS'; status = 'approved' }) })

        $env:AI_TRIAD_DATA_ROOT = $script:Root
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $script:Root 'sources'
        script:Reset-ModuleState
        Mock Assert-DataWriteAllowed -ModuleName AITriad { }
        Mock Assert-CleanDataTree -ModuleName AITriad { }
    }
    # Points the active data root at a world of a DIFFERENT topic, so -RepoRoot works only if the command reads the topic of the root it was given.
    function script:Use-OtherDataRoot([string]$World) {
        $keep = $script:K, $script:F, $script:N, $script:Root, $script:Tax
        script:Enter-World -World $(if ($World -eq 'AI topic') { 'pack-a' } else { 'AI topic' })
        $script:K, $script:F, $script:N, $script:Root, $script:Tax = $keep
    }
    function script:Reset-ModuleState {
        InModuleScope AITriad {
            $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
            $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $script:TaxonomyData = @{}; $script:TaxonomyCacheLastCheck = $null; $script:TaxonomySupersession = $null
            $script:OrganizationsCache = $null; $script:OrganizationsCachePath = $null
        }
    }
    function script:Write-Orgs([object[]]$Alignments) {
        $n = 0
        $orgs = foreach ($a in $Alignments) { $n++; [ordered]@{ id = "org-00$n"; name = "Org $n"; short_name = "O$n"; type = 'academic'; pov_alignment = $a } }
        script:Write-FixtureJson (Join-Path $script:Tax 'organizations.json') ([ordered]@{ org_count = $n; organizations = @($orgs) })
    }
    # One summary: each camp has one key point that names its node and links one entity.
    function script:Write-Summary {
        $povs = [ordered]@{}
        for ($i = 0; $i -lt 3; $i++) { $povs[$script:K[$i]] = [ordered]@{ key_points = @([ordered]@{ stance = 'aligned'; category = 'Beliefs'; taxonomy_node_id = $script:N[$i]; point = "p$i"; entity_refs = @([ordered]@{ ref = "ent-$i"; surface = "s$i"; method = 'exact' }) }) } }
        script:Write-FixtureJson (Join-Path $script:Root 'summaries' 'doc-1.json') ([ordered]@{ doc_id = 'doc-1'; generated_at = '2026-01-01'; ai_model = 'm'; pov_summaries = $povs; factual_claims = @(); unmapped_concepts = @() })
    }
    # One edge from the second camp to the third, and a model that gives this answer. $script:Asked = the prompts it got.
    function script:Use-EdgeModel([string]$Answer) {
        script:Write-FixtureJson (Join-Path $script:Tax 'edges.json') ([ordered]@{ _schema_version = '1.0.0'; last_modified = '2026-01-01'; edges = @([ordered]@{ source = $script:N[1]; target = $script:N[2]; type = 'SUPPORTS'; status = 'approved'; bidirectional = $false; rationale = 'r' }) })
        script:Set-FakeAnswer $Answer
    }
    # A model that gives this answer to every call. $script:Asked = the prompts it got.
    function script:Set-FakeAnswer([string]$Answer) {
        $script:Asked = [System.Collections.Generic.List[string]]::new()
        $script:Answer = $Answer
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $true; Backend = 'b'; EnvHint = 'e' } }
        Mock Invoke-AIApi -ModuleName AITriad { $script:Asked.Add($Prompt); [pscustomobject]@{ Text = $script:Answer } }
    }
    # The lineage cache, with one enriched entry.
    function script:Write-LineageCache([string]$Url) {
        script:Write-FixtureJson (Join-Path $script:Root 'calibration' 'core' 'lineage-enrichments.json') ([ordered]@{ 'Old Idea' = [ordered]@{ description = 'A view.'; url = $Url; category = 'movement' } })
    }
    # File name -> text, for "nothing was written" checks.
    function script:Get-TaxText { $h = @{}; Get-ChildItem -LiteralPath $script:Tax -File | ForEach-Object { $h[$_.Name] = [System.IO.File]::ReadAllText($_.FullName) }; $h }
}

AfterAll {
    InModuleScope AITriad { $script:TopicManifestReadCache = @{}; $script:TaxonomyData = @{}; $script:TaxonomyCacheLastCheck = $null; $script:OrganizationsCache = $null }
    Exit-IsolatedDataRoot
}

Describe 'Topic tools use the active topic''s camps: <World>' -Tag 'unit' -ForEach @(@{ World = 'AI topic' }, @{ World = 'pack-a' }, @{ World = 'pack-a with skeptic.json' }) {

    Context 'Test-TaxonomyIntegrity' {
        It 'reads every camp file: a clean topic has 4 nodes and no reference or policy-count issue' {
            script:Enter-World -World $World
            $r = Test-TaxonomyIntegrity -PassThru 6>$null
            $r.Nodes | Should -Be 4
            @($r.Details.Check | Where-Object { $_ -match 'Dangling|Edge|Reciprocity|MemberCount|Orphaned|PolicyRef' }) | Should -BeNullOrEmpty
        }
        It 'finds a dangling child, parent and situation reference in the second camp' {
            script:Enter-World -World $World -Edit { param($n) $n.children = @('gone-1'); $n.parent_id = 'gone-2'; $n.situation_refs = @('sit-001', 'sit-999') }
            $r = Test-TaxonomyIntegrity -PassThru 6>$null
            $d = @($r.Details | Where-Object Check -In 'DanglingChild', 'DanglingParent', 'DanglingSitRef')
            $d.Check | Should -Be @('DanglingChild', 'DanglingParent', 'DanglingSitRef')
            foreach ($x in $d) { $x.Count | Should -Be 1; $x.Detail | Should -Match ([regex]::Escape($script:N[1])) }
        }
        It 'finds a one-sided situation link of the second camp' {
            script:Enter-World -World $World -Edit { param($n) $n.situation_refs = @() }
            $r = Test-TaxonomyIntegrity -PassThru 6>$null
            $x = @($r.Details | Where-Object Check -EQ 'SituationReciprocity')
            $x.Count | Should -Be 1
            $x[0].Count | Should -Be 1
        }
        It '-Repair removes only the dangling reference and keeps every valid link and edge' {
            script:Enter-World -World $World -Edit { param($n) $n.children = @('gone-1') }
            $before = script:Get-TaxText
            Test-TaxonomyIntegrity -Repair 6>$null 3>$null
            $after = script:Get-TaxText
            @((script:Read-Nodes 'situations.json')[0].linked_nodes) | Should -Be $script:N
            @((script:Read-Nodes $script:F[1])[0].children) | Should -BeNullOrEmpty
            foreach ($f in 'situations.json', 'edges.json', $script:F[0], $script:F[2]) { $after[$f] | Should -BeExactly $before[$f] -Because "$f had nothing to repair" }
        }
    }

    Context 'Test-DepEmbeddingsFile' {
        It 'counts the nodes of every loaded file of the topic (<Count> embeddings: stale is <Stale>)' -ForEach @(@{ Count = 3; Stale = $true }, @{ Count = 4; Stale = $false }) {
            script:Enter-World -World $World
            script:Write-FixtureJson (Join-Path $script:Tax 'embeddings.json') ([ordered]@{ node_count = $Count; nodes = @{} })
            $ctx = InModuleScope AITriad -Parameters @{ Tax = $script:Tax; Files = @($script:F) + 'situations.json' } {
                param($Tax, $Files)
                foreach ($f in $Files) { $script:TaxonomyData[[System.IO.Path]::GetFileNameWithoutExtension($f)] = Get-Content -Raw -LiteralPath (Join-Path $Tax $f) | ConvertFrom-Json }
                $c = @{ Passed = 0; Warned = 0; Failed = 0; Outdated = 0; Results = [System.Collections.Generic.List[object]]::new() }
                Test-DepEmbeddingsFile -Ctx $c -IsTestMode $true 6>$null
                $c
            }
            $ctx.Outdated | Should -Be ([int]$Stale)
        }
    }

    Context 'Organizations' {
        It 'Test-OrganizationIntegrity accepts the topic''s camps, checks their scores, and warns about any other name' {
            script:Enter-World -World $World
            script:Write-Orgs @([ordered]@{ $script:K[1] = [ordered]@{ score = 3.0; rationale = 'r' }; elsewhere = [ordered]@{ score = 0.1; rationale = 'r' } })
            $issues = InModuleScope AITriad { @((Test-OrganizationIntegrity).Issues) }
            @($issues.Field) | Should -Be @("pov_alignment.$($script:K[1]).score", 'pov_alignment.elsewhere')
            $issues[1].Message | Should -BeExactly "Unknown POV 'elsewhere' (expected: $($script:K -join ', '))"
        }
        It 'Compare-OrganizationPositions gives one row per camp, in topic order, with its scores' {
            script:Enter-World -World $World
            script:Write-Orgs @([ordered]@{ $script:K[1] = [ordered]@{ score = 0.5; rationale = 'r' } }, [ordered]@{ $script:K[2] = [ordered]@{ score = -0.5; rationale = 'r' } })
            $rows = @(Compare-OrganizationPositions -Id 'org-001', 'org-002')
            $rows.POV | Should -Be $script:K
            $rows[1].O1 | Should -Be 0.5
            $rows[2].O2 | Should -Be -0.5
            $rows[0].O1 | Should -BeNullOrEmpty
        }
        It 'Set-OrgAssessedAt re-dates an assessment whose second camp changed, and keeps the date of an unchanged one' {
            script:Enter-World -World $World
            $dates = InModuleScope AITriad -Parameters @{ Camp = $script:K[1] } {
                param($Camp)
                $mk = { param($Score, $At) $a = [ordered]@{ $Camp = [ordered]@{ score = $Score; rationale = 'r' } }; if ($At) { $a.assessed_at = $At }; [ordered]@{ pov_alignment = $a } | ConvertTo-Json -Depth 5 | ConvertFrom-Json }
                foreach ($s in 0.5, 0.9) { (Set-OrgAssessedAt -Existing (& $mk 0.5 'before') -Incoming (& $mk $s $null)).pov_alignment.assessed_at }
            }
            $dates[0] | Should -Be 'before'
            $dates[1] | Should -Match '^\d{4}-\d\d-\d\d$'
        }
    }

    Context 'Readers' {
        It 'Get-Summary counts and lists the key points of every camp' {
            script:Enter-World -World $World
            $povs = [ordered]@{}
            for ($i = 0; $i -lt 3; $i++) { $povs[$script:K[$i]] = [ordered]@{ key_points = @(1..($i + 1) | ForEach-Object { [ordered]@{ stance = 'aligned'; category = 'Beliefs'; taxonomy_node_id = $script:N[$i]; point = "p$_" } }) } }
            script:Write-FixtureJson (Join-Path $script:Root 'summaries' 'doc-1.json') ([ordered]@{ doc_id = 'doc-1'; generated_at = '2026-01-01'; ai_model = 'm'; pov_summaries = $povs })
            $s = Get-Summary -Detailed
            foreach ($i in 0..2) { $s.PointCounts[$script:K[$i]] | Should -Be ($i + 1) }
            $s.PointCounts.Count | Should -Be 3
            $s.KeyPoints.POV | Should -Be @($script:K[0], $script:K[1], $script:K[1], $script:K[2], $script:K[2], $script:K[2])
        }
        It 'Get-Policy -IncludeUsage lists the nodes of every camp' {
            script:Enter-World -World $World
            $u = (Get-Policy -Id 'pol-001' -IncludeUsage).Usage
            $u.NodeId | Should -Be $script:N
            $u.POV | Should -Be $script:K
        }
        It 'Find-GraphPath finds the path between two camps and names them' {
            script:Enter-World -World $World
            $p = Find-GraphPath -From $script:N[0] -To $script:N[1] 6>$null
            $p.path_count | Should -Be 1
            $p.paths[0].steps.pov | Should -Be @($script:K[0], $script:K[1])
        }
        It 'entity extraction matches the labels of every camp, and leaves a retired node out' {
            script:Enter-World -World $World
            $file = Join-Path $script:Tax $script:F[1]
            $d = Get-Content -Raw -LiteralPath $file | ConvertFrom-Json -AsHashtable
            $d.nodes += @{ id = 'old-1'; label = 'Retired label'; superseded_by = $script:N[1] }
            script:Write-FixtureJson $file $d
            $ids = InModuleScope AITriad -Parameters @{ Tax = $script:Tax } { param($Tax) $ix = @{}; Add-TaxonomyLabelMatch -Index $ix -TaxDir $Tax; @($ix.Values | ForEach-Object { $_.Id }) }
            @($ids | Sort-Object) | Should -Be @(@($script:N) + 'sit-001' | Sort-Object)
        }
        It 'Show-FallacyInfo -Summary lists a flagged node of the second camp' {
            script:Enter-World -World $World -Edit { param($n) $n.graph_attributes.possible_fallacies = @([ordered]@{ fallacy = 'straw_man'; confidence = 'likely'; explanation = 'because' }) }
            $said = @(Show-FallacyInfo -Name 'straw_man' -Summary -NoBrowser 6>&1 | ForEach-Object { "$_" }) -join ''
            $said | Should -Match ([regex]::Escape("$($script:N[1]) [likely] Label $($script:N[1])"))
            $said | Should -Match '1 node\(s\) flagged'
        }
        It 'Test-ExtractionQuality counts the key points of every camp against the gold file' {
            script:Enter-World -World $World
            script:Write-Summary
            $gold = Join-Path $script:Root 'gold'
            script:Write-FixtureJson (Join-Path $gold 'doc-1.gold.json') ([ordered]@{ expected_key_points = @($script:N | ForEach-Object { [ordered]@{ taxonomy_node_id = $_ } }); expected_factual_claims = @(); expected_unmapped_concepts = @() })
            $r = @(Test-ExtractionQuality -DocId 'doc-1' -GoldDir $gold -PassThru 6>$null)
            $r[0].KPRecall | Should -Be 100
            $r[0].KPPrecision | Should -Be 100
        }
        It 'Test-ExtractionQuality -EntityLinkAudit finds the entity links in the key points of every camp' {
            script:Enter-World -World $World
            script:Write-Summary
            Mock Invoke-AIApi -ModuleName AITriad { [pscustomobject]@{ Text = '{"verdict":"genuine"}' } }
            Test-ExtractionQuality -EntityLinkAudit -Model 'gemini-3.5-flash-lite' 6>$null 3>$null
            $row = Get-Content -LiteralPath (Join-Path $script:Root 'calibration' 'core' 'extraction-metrics.jsonl') | ConvertFrom-Json
            $row.refs_found | Should -Be 3
            $row.n_genuine | Should -Be 3
        }
        It 'Compare-DebateRuns averages the taxonomy use of every camp' {
            script:Enter-World -World $World
            $cov = [ordered]@{}
            for ($i = 0; $i -lt 3; $i++) { $cov[$script:K[$i]] = [ordered]@{ utilization_rate = @(0.1, 0.2, 0.6)[$i] } }
            $file = Join-Path $script:Root 'debate.json'
            script:Write-FixtureJson $file ([ordered]@{ transcript = @(); taxonomy_gap_analysis = [ordered]@{ pov_coverage = $cov } })
            (Compare-DebateRuns -SessionA $file -SessionB $file -PassThru).metrics.tax_utilization.a | Should -Be 30
        }
        It 'Measure-TaxonomyBaseline counts the key points of every camp, and knows its name in a description' {
            script:Enter-World -World $World -Edit { param($n) $n.description = "A Belief within $($script:K[1]) discourse that something holds." }
            script:Write-Summary
            [void][System.IO.Directory]::CreateDirectory((Join-Path $script:Root 'debates'))
            $conflict = [ordered]@{ claim_id = 'c1'; instances = @('one'); status = 'open' }   # the AI topic keeps a file per conflict; every other topic keeps one file (t/3185)
            if ($World -eq 'AI topic') { script:Write-FixtureJson (Join-Path $script:Root 'conflicts' 'c1.json') $conflict }
            else { script:Write-FixtureJson (Join-Path $script:Root 'conflicts' 'conflicts.json') ([ordered]@{ conflicts = @($conflict) }) }
            $r = Measure-TaxonomyBaseline 6>$null 3>$null
            $r.node_mapping.total_key_points | Should -Be 3
            $r.descriptions.genus_differentia_pattern | Should -Be 1
            $r.metadata.conflict_count | Should -Be 1
        }
        It 'Measure-TaxonomyBaseline reports on a new topic with no summary, edge, conflict or debate yet' {
            script:Enter-World -World $World
            foreach ($d in 'conflicts', 'debates') { [void][System.IO.Directory]::CreateDirectory((Join-Path $script:Root $d)) }
            Remove-Item -LiteralPath (Join-Path $script:Tax 'edges.json')
            $r = Measure-TaxonomyBaseline 6>$null 3>$null
            $r.metadata.edge_count, $r.metadata.conflict_count, $r.metadata.summary_count | Should -Be @(0, 0, 0)
            $r.node_mapping.total_key_points | Should -Be 0
        }
        It 'Invoke-HierarchyProposal -DryRun plans a bucket for the second camp, then the situations' {
            script:Enter-World -World $World
            $file = Join-Path $script:Tax $script:F[1]
            $d = Get-Content -Raw -LiteralPath $file | ConvertFrom-Json -AsHashtable
            $d.nodes += @{ id = "$($script:N[1])b"; category = 'Beliefs'; label = 'Another'; description = 'About another.'; parent_id = $null }
            script:Write-FixtureJson $file $d
            $said = @(Invoke-HierarchyProposal -DryRun 6>&1 3>$null | ForEach-Object { "$_" }) -join "`n"
            $said | Should -Match '2 buckets to process'
            $said | Should -Match "(?s)$($script:K[1]) / Beliefs: 2 nodes.*situations / \(all\): 1 nodes"
        }
        It 'Invoke-ConceptProposalRun names a node of the second camp to the model' {
            script:Enter-World -World $World
            $work = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))   # outside the data root, as the command requires
            script:Write-FixtureJson (Join-Path $work 'store' 'doc-a' 'current.json') ([ordered]@{ run_id = 'r1' })
            [void][System.IO.Directory]::CreateDirectory((Join-Path $work 'store' 'doc-a' 'runs' 'r1'))
            [System.IO.File]::WriteAllText((Join-Path $work 'store' 'doc-a' 'runs' 'r1' 'claims.jsonl'), '{"claim_id":"doc-a@0-9#0","doc_id":"doc-a","proposition":"A claim."}' + "`n", $script:Utf8)
            $rep = [ordered]@{ claim_id = 'doc-a@0-9#0'; doc_id = 'doc-a'; centroid_sim = 0.9; best_node = $script:N[1]; best_node_sim = 0.4 }
            script:Write-FixtureJson (Join-Path $work 'clusters.json') ([ordered]@{ tau = 0.65; threshold_best_node = 0.45; embedding_model = 'e'; clusters = @([ordered]@{ cluster_id = 'c1'; size = 1; doc_count = 1; members = @('x'); reps = @($rep) }) })
            $seen = [System.Collections.Generic.List[string]]::new()
            $caller = { param($Prompt, $System, $Model, $Schema) $seen.Add($Prompt); [pscustomobject]@{ Text = '{"shared_concept":false,"why_not":"w","covered_by":null,"covered_reason":"","label":"","kind":"","differentia":"","excludes":"","kind_hint":"unclear","cites":[]}'; FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 1; OutputTokens = 1 } } }.GetNewClosure()
            $null = Invoke-ConceptProposalRun -ClustersPath (Join-Path $work 'clusters.json') -StoreRoot (Join-Path $work 'store') -OutDir (Join-Path $work 'out') -Model 'gemini-3.1-pro-preview' -First 1 -CapUsd 1 -Apply -Caller $caller 6>$null 3>$null
            $seen.Count | Should -Be 1
            $seen[0] | Should -Match ([regex]::Escape("$($script:N[1]) Label $($script:N[1]): About $($script:N[1])."))
        }
    }

    Context 'Edge checks that ask the model (t/3357)' {
        It 'Invoke-EdgeWeightEvaluation names the nodes of every camp to the model, and weighs by their confidence' {
            script:Enter-World -World $World -Edit { param($n) $n.confidence = 0.5 }
            script:Use-EdgeModel '[{"index":0,"weight":0.8}]'
            Invoke-EdgeWeightEvaluation -Model 'gemini-3.5-flash-lite' 6>$null
            $script:Asked[0] | Should -Match ([regex]::Escape("`"Label $($script:N[1])`" ($($script:N[1])) — About $($script:N[1]). → `"Label $($script:N[2])`" ($($script:N[2])) — About $($script:N[2])."))
            $e = (Get-Content -Raw -LiteralPath (Join-Path $script:Tax 'edges.json') | ConvertFrom-Json).edges[0]
            $e.weight | Should -Be 0.8
            $e.modulated_weight | Should -Be 0.4
        }
        It 'Test-EdgeDirection names the nodes of every camp to the model, and marks the edge' {
            script:Enter-World -World $World
            script:Use-EdgeModel '[{"index":0,"suspect":true,"reason":"r"}]'
            Test-EdgeDirection -Model 'gemini-3.5-flash-lite' -Status approved 6>$null 3>$null
            $script:Asked[0] | Should -Match ([regex]::Escape("`"Label $($script:N[1])`" ($($script:N[1])) → `"Label $($script:N[2])`" ($($script:N[2]))"))
            (Get-Content -Raw -LiteralPath (Join-Path $script:Tax 'edges.json') | ConvertFrom-Json).edges[0].direction_flag | Should -Be 'suspect'
        }
    }

    Context 'Writers' {
        It 'Find-PossibleFallacy saves what the model finds in a node of the second camp' {
            script:Enter-World -World $World
            script:Set-FakeAnswer "{`"$($script:N[1])`":{`"possible_fallacies`":[{`"fallacy`":`"straw_man`",`"confidence`":`"likely`",`"explanation`":`"e`"}]}}"
            Find-PossibleFallacy -Id $script:N[1] -Model 'gemini-3.1-pro-preview' -Confirm:$false 6>$null 3>$null
            $script:Asked.Count | Should -Be 1
            (script:Read-Nodes $script:F[1])[0].graph_attributes.possible_fallacies[0].fallacy | Should -Be 'straw_man'
        }
        It 'Invoke-BDIWeightAssignment weighs the nodes of every camp by default, and only the camp asked for with -POV' {
            script:Enter-World -World $World
            $before = script:Get-TaxText
            Invoke-BDIWeightAssignment -AsOf '2026-01-02' -WhatIf 6>$null 3>$null
            foreach ($f in $before.Keys) { (script:Get-TaxText)[$f] | Should -BeExactly $before[$f] }
            $said = @(Invoke-BDIWeightAssignment -AsOf '2026-01-02' -POV $script:K[1] -Confirm:$false 6>&1 3>$null | ForEach-Object { "$_" })
            $said | Should -Contain "  Saved $($script:F[1])"
            @($script:F | ForEach-Object { [bool](script:Read-Nodes $_)[0].PSObject.Properties['confidence'] }) | Should -Be @($false, $true, $false)
            Invoke-BDIWeightAssignment -AsOf '2026-01-02' -Confirm:$false 6>$null 3>$null
            @($script:F | ForEach-Object { [bool](script:Read-Nodes $_)[0].PSObject.Properties['confidence'] }) | Should -Be @($true, $true, $true)
            (script:Get-TaxText)['situations.json'] | Should -BeExactly $before['situations.json'] -Because 'situations are not weighed'
        }
        It 'Invoke-PolicyRefinement names the camps to the model and rewrites the action in every camp file' {
            script:Enter-World -World $World
            script:Set-FakeAnswer '{"refined_action":"A neutral act"}'
            Invoke-PolicyRefinement -Model 'gemini-3.1-pro-preview' -Confirm:$false 6>$null 3>$null
            $script:Asked[0] | Should -Match ([regex]::Escape("(not biased toward any camp:") + '\r?\n' + [regex]::Escape("$($script:K[0]), $($script:K[1]), or $($script:K[2])).") )
            foreach ($i in 0..2) {
                $script:Asked[0] | Should -Match ([regex]::Escape("- Node $($script:N[$i]) [$($script:K[$i])]"))
                (script:Read-Nodes $script:F[$i])[0].graph_attributes.policy_actions[0].action | Should -Be 'A neutral act'
            }
        }
        It 'Repair-PovDescriptions gives a description of the second camp its opening' {
            script:Enter-World -World $World -Edit { param($n) $n.description = "Something. Encompasses: a. Excludes: b." }
            Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $false; Backend = 'b'; EnvHint = 'e' } }
            Mock Set-NodeAphorism -ModuleName AITriad { }
            Repair-PovDescriptions -Confirm:$false 6>$null 3>$null
            (script:Read-Nodes $script:F[1])[0].description | Should -BeExactly "A Belief within $($script:K[1]) discourse that describes the following: Something. Encompasses: a. Excludes: b."
        }
        It 'Repair-PovLineage enriches the lineage of a second-camp node from the cache' {
            script:Enter-World -World $World -Edit { param($n) $n.graph_attributes.intellectual_lineage = @('Old Idea') }
            script:Write-LineageCache 'https://example.org/a'
            script:Set-FakeAnswer '[]'
            $said = @(Repair-PovLineage -SkipUrlValidation -Confirm:$false 6>&1 3>$null | ForEach-Object { "$_" })
            $said | Should -Contain "  Saved $($script:F[1])"
            @((script:Read-Nodes $script:F[1])[0].graph_attributes.intellectual_lineage)[0].description | Should -Be 'A view.'
        }
        It 'Repair-PovLineage -FixUrls corrects the link in a second-camp node' {
            script:Enter-World -World $World -Edit { param($n) $n.graph_attributes.intellectual_lineage = @([ordered]@{ name = 'Old Idea'; description = 'A view.'; url = 'https://example.org/dead'; category = 'movement' }) }
            script:Write-LineageCache 'https://example.org/dead'
            Mock Test-LineageUrl -ModuleName AITriad { $args -match 'wikipedia' -or $Url -match 'wikipedia' }
            $said = @(Repair-PovLineage -FixUrls -Confirm:$false 6>&1 3>$null | ForEach-Object { "$_" })
            $said | Should -Contain "  Saved $($script:F[1])"
            @((script:Read-Nodes $script:F[1])[0].graph_attributes.intellectual_lineage)[0].url | Should -Be 'https://en.wikipedia.org/wiki/Old_Idea'
        }
        It 'Invoke-SchemaMigration counts the nodes and policy actions of every camp' {
            script:Enter-World -World $World
            $said = @(Invoke-SchemaMigration -DryRun 6>&1 3>$null | ForEach-Object { "$_" }) -join "`n"
            $said | Should -Match 'Total nodes scanned   : 4'
            $said | Should -Match 'Policy actions found  : 3'
            $said | Should -Match 'Detected schema       : 1\.1\.0'
        }
        It 'Repair-SituationReciprocity adds the missing side of a link in the second camp (<Mode>)' -ForEach @(@{ Mode = 'data root' }, @{ Mode = '-RepoRoot' }) {
            script:Enter-World -World $World -Edit { param($n) $n.situation_refs = @() }
            $a = @{}
            if ($Mode -eq '-RepoRoot') { $a.RepoRoot = $script:Root; script:Use-OtherDataRoot -World $World }
            $null = Repair-SituationReciprocity @a -Confirm:$false 6>$null
            @((script:Read-Nodes $script:F[1])[0].situation_refs) | Should -Be @('sit-001')
        }
        It 'Repair-SituationReciprocity adds a missing link to the situation' {
            script:Enter-World -World $World -Edit { param($n, $s) $s.linked_nodes = @($s.linked_nodes | Where-Object { $_ -ne $n.id }) }
            $null = Repair-SituationReciprocity -Confirm:$false 6>$null
            @((script:Read-Nodes 'situations.json')[0].linked_nodes) | Should -Contain $script:N[1]
        }
        It 'Add-SituationEvidenceLink links a node of the second camp in both files (<Mode>)' -ForEach @(@{ Mode = 'data root' }, @{ Mode = '-RepoRoot' }) {
            script:Enter-World -World $World -Edit { param($n, $s) $n.situation_refs = @(); $s.linked_nodes = @() }
            $prop = Join-Path $script:Root 'proposal.json'
            script:Write-FixtureJson $prop @(, [ordered]@{ situation_id = 'sit-001'; camp = $script:K[1]; node_id = $script:N[1]; score = 0.9; rank = 1 })
            $a = @{}
            if ($Mode -eq '-RepoRoot') { $a.RepoRoot = $script:Root; script:Use-OtherDataRoot -World $World }
            $r = Add-SituationEvidenceLink @a -ProposalPath $prop -Confirm:$false 6>$null
            $r.LinksAdded | Should -Be 1
            $r.SkippedDangling | Should -Be 0
            @((script:Read-Nodes $script:F[1])[0].situation_refs) | Should -Be @('sit-001')
            @((script:Read-Nodes 'situations.json')[0].linked_nodes) | Should -Be @($script:N[1])
        }
    }
}

Describe 'A topic with two camps (t/3358)' -Tag 'unit' {
    It 'Invoke-PolicyRefinement names both camps to the model' {
        script:Enter-World -World 'pack-a'
        $file = Join-Path $script:Root 'topic.json'
        $topic = Get-Content -Raw -LiteralPath $file | ConvertFrom-Json -AsHashtable
        $topic['camps'] = @($topic['camps'][0, 1])
        script:Write-FixtureJson $file $topic
        script:Reset-ModuleState
        script:Set-FakeAnswer '{"refined_action":"A neutral act"}'
        Invoke-PolicyRefinement -Model 'gemini-3.1-pro-preview' -Confirm:$false 6>$null 3>$null
        $script:Asked[0] | Should -Match 'biased toward any camp:\r?\nbuilder or steward\)\.'
    }
}

Describe 'An invalid topic.json: writers refuse, and write nothing' -Tag 'unit' {
    It '<Name> refuses' -ForEach @(
        @{ Name = 'Test-TaxonomyIntegrity -Repair'; Run = { Test-TaxonomyIntegrity -Repair 6>$null 3>$null } }
        @{ Name = 'Repair-SituationReciprocity'; Run = { Repair-SituationReciprocity -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Add-SituationEvidenceLink -Purge'; Run = { Add-SituationEvidenceLink -Purge -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'entity extraction''s label index'; Run = { InModuleScope AITriad -Parameters @{ Tax = $script:Tax } { param($Tax) Add-TaxonomyLabelMatch -Index @{} -TaxDir $Tax } } }
        @{ Name = 'Find-PossibleFallacy'; Run = { Find-PossibleFallacy -Model 'gemini-3.1-pro-preview' -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Invoke-BDIWeightAssignment'; Run = { Invoke-BDIWeightAssignment -AsOf '2026-01-02' -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Invoke-PolicyRefinement'; Run = { Invoke-PolicyRefinement -Model 'gemini-3.1-pro-preview' -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Repair-PovDescriptions'; Run = { Repair-PovDescriptions -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Repair-PovLineage'; Run = { Repair-PovLineage -SkipUrlValidation -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Invoke-SchemaMigration'; Run = { Invoke-SchemaMigration -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Invoke-EdgeWeightEvaluation'; Run = { Invoke-EdgeWeightEvaluation -Model 'gemini-3.5-flash-lite' 6>$null 3>$null } }
        @{ Name = 'Test-EdgeDirection'; Run = { Test-EdgeDirection -Model 'gemini-3.5-flash-lite' -Status approved 6>$null 3>$null } }
        @{ Name = 'Set-OrgAssessedAt'; Run = { InModuleScope AITriad { $o = '{"pov_alignment":{"builder":{"score":1}}}'; Set-OrgAssessedAt -Existing ($o | ConvertFrom-Json) -Incoming ($o | ConvertFrom-Json) } } }
    ) {
        script:Set-FakeAnswer '{}'
        script:Enter-World -World 'pack-a' -Edit { param($n) $n.situation_refs = @(); $n.children = @('gone-1') }
        [System.IO.File]::WriteAllText((Join-Path $script:Root 'topic.json'), '{ "packFormat": 1 }', $script:Utf8)
        script:Reset-ModuleState
        $before = script:Get-TaxText
        $Run | Should -Throw '*topic.json*'
        $after = script:Get-TaxText
        foreach ($f in $before.Keys) { $after[$f] | Should -BeExactly $before[$f] }
        $after.Count | Should -Be $before.Count
    }
}

Describe 'A topic and its folder that do not agree: nothing is written (t/3271)' -Tag 'unit' {
    It '-Repair refuses when a camp file topic.json names is missing' {
        script:Enter-World -World 'pack-a' -Edit { param($n) $n.children = @('gone-1') }
        Remove-Item -LiteralPath (Join-Path $script:Tax 'witness.json')
        $before = script:Get-TaxText
        { Test-TaxonomyIntegrity -Repair 6>$null 3>$null } | Should -Throw '*witness.json*'
        $after = script:Get-TaxText
        foreach ($f in $before.Keys) { $after[$f] | Should -BeExactly $before[$f] }
    }
    It '<Name> refuses when topic.json names another taxonomy folder' -ForEach @(
        @{ Name = 'Test-TaxonomyIntegrity -Repair'; Run = { Test-TaxonomyIntegrity -Repair 6>$null 3>$null } }
        @{ Name = 'Repair-SituationReciprocity'; Run = { Repair-SituationReciprocity -Confirm:$false 6>$null } }
        @{ Name = 'Repair-SituationReciprocity -RepoRoot'; Run = { Repair-SituationReciprocity -RepoRoot $script:Root -Confirm:$false 6>$null } }
        @{ Name = 'Add-SituationEvidenceLink'; Run = { Add-SituationEvidenceLink -Purge -Confirm:$false 6>$null } }
        @{ Name = 'Find-PossibleFallacy'; Run = { Find-PossibleFallacy -Model 'gemini-3.1-pro-preview' -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Invoke-BDIWeightAssignment'; Run = { Invoke-BDIWeightAssignment -AsOf '2026-01-02' -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Invoke-PolicyRefinement'; Run = { Invoke-PolicyRefinement -Model 'gemini-3.1-pro-preview' -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Repair-PovDescriptions'; Run = { Repair-PovDescriptions -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Repair-PovLineage'; Run = { Repair-PovLineage -SkipUrlValidation -Confirm:$false 6>$null 3>$null } }
        @{ Name = 'Invoke-SchemaMigration'; Run = { Invoke-SchemaMigration -Confirm:$false 6>$null 3>$null } }
    ) {
        script:Set-FakeAnswer '{}'
        script:Enter-World -World 'pack-a' -Edit { param($n, $s) $n.situation_refs = @(); $n.children = @('gone-1'); $s.linked_nodes = @($n.id) }
        $file = Join-Path $script:Root 'topic.json'
        $topic = Get-Content -Raw -LiteralPath $file | ConvertFrom-Json -AsHashtable
        $topic['topic'].Remove('taxonomyDir')   # the schema's default: 'taxonomy'
        script:Write-FixtureJson $file $topic
        script:Reset-ModuleState
        $before = script:Get-TaxText
        $Run | Should -Throw "*is not the one topic.json names*Location: $(($Name -split ' ')[0])*"
        $after = script:Get-TaxText
        foreach ($f in $before.Keys) { $after[$f] | Should -BeExactly $before[$f] }
    }
    It 'the embeddings check does not report a pass when the topic cannot be read' {
        script:Enter-World -World 'pack-a'
        script:Write-FixtureJson (Join-Path $script:Tax 'embeddings.json') ([ordered]@{ node_count = 4; nodes = @{} })
        Mock Get-TopicTaxonomyEntryMap -ModuleName AITriad { throw 'the topic schema is missing' }
        { InModuleScope AITriad { Test-DepEmbeddingsFile -Ctx @{ Passed = 0; Results = [System.Collections.Generic.List[object]]::new() } -IsTestMode $true 6>$null } } | Should -Throw '*topic schema is missing*'
    }
}

Describe 'A missing taxonomy file is named, not skipped in silence (t/3275): <World>' -Tag 'unit' -ForEach @(@{ World = 'AI topic' }, @{ World = 'pack-a' }) {
    BeforeEach {
        script:Enter-World -World $World
        $script:Gone = Join-Path $script:Tax $script:F[1]   # the second camp's file
        # The warnings of a call, whether it writes them as warnings or as console text.
        function script:Get-Said([scriptblock]$Run) { @(& $Run 3>&1 6>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] -or $_ -is [System.Management.Automation.InformationRecord] } | ForEach-Object { "$_" }) }
    }

    It '<Name>' -ForEach @(
        @{ Name = 'Get-Policy -IncludeUsage'; Effect = "its nodes are left out of the policies' usage"; Run = { Get-Policy -Id 'pol-001' -IncludeUsage } }
        @{ Name = 'Find-GraphPath'; Effect = 'its nodes cannot be found or walked through'; Run = { Find-GraphPath -From $script:N[1] -To $script:N[0] } }
        @{ Name = 'Show-FallacyInfo'; Effect = 'its flagged nodes are not listed'; Run = { Show-FallacyInfo -Name 'straw_man' -Summary -NoBrowser } }
        @{ Name = 'Invoke-EdgeWeightEvaluation'; Effect = 'edges to its nodes are weighed without their labels and descriptions'; Run = { script:Use-EdgeModel '[]'; Invoke-EdgeWeightEvaluation -Model 'gemini-3.5-flash-lite' } }
        @{ Name = 'Test-EdgeDirection'; Effect = 'edges to its nodes are checked without their labels'; Run = { script:Use-EdgeModel '[]'; Test-EdgeDirection -Model 'gemini-3.5-flash-lite' -Status approved } }
        @{ Name = 'Invoke-PolicyRefinement'; Effect = 'the framings in its nodes are left out'; Run = { Invoke-PolicyRefinement -Model 'gemini-3.1-pro-preview' -DryRun } }
        @{ Name = 'Repair-PovDescriptions'; Effect = 'its descriptions are not checked'; Run = { Repair-PovDescriptions -WhatIf } }
        @{ Name = 'Repair-PovLineage'; Effect = 'the lineage of its nodes is not repaired'; Run = { Repair-PovLineage -SkipUrlValidation -WhatIf } }
        @{ Name = 'Invoke-SchemaMigration'; Effect = 'its nodes are not counted when the schema version is detected'; Run = { Invoke-SchemaMigration -DryRun } }
        @{ Name = 'Invoke-EntityExtraction'; Effect = 'proposals that match its node labels may be created as new entities'; Run = { InModuleScope AITriad -Parameters @{ Tax = $script:Tax } { param($Tax) Add-TaxonomyLabelMatch -Index @{} -TaxDir $Tax } } }
    ) {
        $want = "$Name`: the topic's taxonomy file $($script:Gone) is missing, so $Effect. Restore it, or check that topic.json is valid and names the right file, and that taxonomy_dir in .aitriad.json names the right folder."
        script:Get-Said $Run | Should -Not -Contain $want
        Remove-Item -LiteralPath $script:Gone
        @(script:Get-Said $Run | Where-Object { $_ -eq $want }).Count | Should -Be 1
    }
    It 'Find-GraphPath leaves out a path through a node it cannot load, and says so' {
        $edges = foreach ($i in 0, 1) { [ordered]@{ source = $script:N[$i]; target = $script:N[$i + 1]; type = 'SUPPORTS'; status = 'approved' } }
        script:Write-FixtureJson (Join-Path $script:Tax 'edges.json') ([ordered]@{ edges = @($edges) })
        $find = { Find-GraphPath -From $script:N[0] -To $script:N[2] }
        (& $find 6>$null).paths[0].steps.id | Should -Be $script:N
        script:Get-Said $find | Should -Not -Match 'Left out'
        Remove-Item -LiteralPath $script:Gone
        $r = & $find 6>$null 3>$null
        $r.path_count | Should -Be 0
        @(script:Get-Said $find | Where-Object { $_ -match "Left out 1 node\(s\) .* such as $($script:N[1])\. Paths through them are not shown\." }).Count | Should -Be 1
    }
    It 'the commands still use the files that are there' {
        Remove-Item -LiteralPath $script:Gone
        (Get-Policy -Id 'pol-001' -IncludeUsage 3>$null).Usage.NodeId | Should -Be @($script:N[0], $script:N[2])
        $ids = InModuleScope AITriad -Parameters @{ Tax = $script:Tax } { param($Tax) $ix = @{}; Add-TaxonomyLabelMatch -Index $ix -TaxDir $Tax 3>$null; @($ix.Values | ForEach-Object { $_.Id }) }
        @($ids | Sort-Object) | Should -Be @(@($script:N[0], $script:N[2], 'sit-001') | Sort-Object)
    }
    It 'entity extraction names a missing policy_actions.json' {
        $path = Join-Path $script:Tax 'policy_actions.json'
        Remove-Item -LiteralPath $path
        $said = script:Get-Said { InModuleScope AITriad -Parameters @{ Tax = $script:Tax } { param($Tax) Add-PolicyActionMatch -Index @{} -TaxDir $Tax } }
        @($said | Where-Object { $_.StartsWith("Invoke-EntityExtraction: the topic's taxonomy file $path is missing, so proposals that match a policy action may be created as new entities.") }).Count | Should -Be 1
    }
    It 'Test-OrganizationEdgeIntegrity -ResolveRefs reports <File> as an issue, and the check still passes' -ForEach @(@{ File = 'organizations.json'; Refs = 'org-* reference' }, @{ File = 'situations.json'; Refs = 'sit-* target' }, @{ File = 'policy_actions.json'; Refs = 'pol-* target' }) {
        script:Write-Orgs @([ordered]@{ $script:K[1] = [ordered]@{ score = 0.5; rationale = 'r' } })
        $edges = Join-Path $script:Tax 'organization_edges.json'
        script:Write-FixtureJson $edges ([ordered]@{ edges = @() })
        $check = { InModuleScope AITriad -Parameters @{ P = $edges } { param($P) Test-OrganizationEdgeIntegrity -Path $P -ResolveRefs } }
        @((& $check).Issues) | Should -BeNullOrEmpty
        $path = Join-Path $script:Tax $File
        Remove-Item -LiteralPath $path
        $r = & $check
        @($r.Issues).Count | Should -Be 1
        $r.Issues[0].Severity | Should -Be 'Warning'
        $r.Issues[0].Field | Should -Be 'ResolveRefs'
        $r.Issues[0].Message | Should -BeExactly "$path is missing, so no $Refs was checked against it. If this topic doesn't have one yet, there is nothing to fix. Otherwise restore it, or check that topic.json is valid and names the right file, and that taxonomy_dir in .aitriad.json names the right folder."
        $r.Pass | Should -BeTrue
    }
    It 'Test-OrganizationIntegrity -ResolveRefs reports <File> as an issue, and the check still passes' -ForEach @(@{ File = 'situations.json'; Refs = 'topic_ref' }, @{ File = 'policy_actions.json'; Refs = 'policy_ref' }) {
        script:Write-Orgs @([ordered]@{ $script:K[1] = [ordered]@{ score = 0.5; rationale = 'r' } })
        $check = { InModuleScope AITriad { Test-OrganizationIntegrity -ResolveRefs } }
        @((& $check).Issues) | Should -BeNullOrEmpty
        $path = Join-Path $script:Tax $File
        Remove-Item -LiteralPath $path
        $r = & $check
        @($r.Issues).Count | Should -Be 1
        $r.Issues[0].Severity | Should -Be 'Warning'
        $r.Issues[0].Field | Should -Be 'ResolveRefs'
        $r.Issues[0].Message | Should -BeExactly "$path is missing, so no $Refs was checked against it. If this topic doesn't have one yet, there is nothing to fix. Otherwise restore it, or check that topic.json is valid and names the right file, and that taxonomy_dir in .aitriad.json names the right folder."
        $r.Pass | Should -BeTrue
    }
}

Describe 'Commands that know a camp by its id prefix, and commands for the AI topic only (t/3359): <World>' -Tag 'unit' -ForEach @(@{ World = 'AI topic' }, @{ World = 'pack-a' }, @{ World = 'pack-a with skeptic.json' }) {
    BeforeAll {
        # Loads the topic's files into the module, as the import does for the open topic.
        function script:Import-WorldTaxonomy {
            InModuleScope AITriad -Parameters @{ Tax = $script:Tax; Files = @($script:F) + 'situations.json' } {
                param($Tax, $Files)
                foreach ($f in $Files) { $script:TaxonomyData[[System.IO.Path]::GetFileNameWithoutExtension($f)] = Get-Content -Raw -LiteralPath (Join-Path $Tax $f) | ConvertFrom-Json }
            }
        }
        # A site that serves this topic. $script:Paths = what it was asked for.
        function script:Use-Site([string[]]$Camps, [switch]$NoTopic) {
            $script:Paths = [System.Collections.Generic.List[string]]::new()
            $script:SiteCamps = $Camps; $script:NoTopic = $NoTopic
            Mock Invoke-RemoteCheck -ModuleName AITriad {
                $script:Paths.Add($Path)
                $no = [pscustomobject]@{ Success = $false; StatusCode = 404; ResponseMs = 1; Body = $null; Error = 'HTTP 404' }
                $body = if ($Path -eq '/api/topic') { if ($script:NoTopic) { return $no }; [pscustomobject]@{ manifest = [pscustomobject]@{ camps = @($script:SiteCamps | ForEach-Object { [pscustomobject]@{ key = $_ } }) } } }
                elseif ($Path -like '/api/taxonomy/*') {
                    if (($Path -split '/')[-1] -notin (@($script:SiteCamps) + 'situations')) { return $no }
                    [pscustomobject]@{ nodes = @([pscustomobject]@{ id = 'x'; label = 'L'; description = 'D'; category = 'Beliefs'; graph_attributes = [pscustomobject]@{ epistemic_type = 'e' } }) }
                }
                else { [pscustomobject]@{ available = $true; branch = 'b'; github = [pscustomobject]@{ rateLimit = [pscustomobject]@{ remaining = 5 } } } }
                [pscustomobject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $body; Error = $null }
            }
        }
    }

    It 'Test-OrganizationEdgeIntegrity accepts a stance on a node of any camp, and no other prefix' {
        script:Enter-World -World $World
        $edges = Join-Path $script:Tax 'organization_edges.json'
        script:Write-FixtureJson $edges ([ordered]@{ edges = @(foreach ($t in @($script:N) + 'zzz-beliefs-001') { [ordered]@{ source = 'org-001'; target = $t; type = 'ADVOCATES_FOR'; status = 'approved'; confidence = 0.9; rationale = 'r' } }) })
        $r = InModuleScope AITriad -Parameters @{ P = $edges } { param($P) Test-OrganizationEdgeIntegrity -Path $P }
        @($r.Issues | Where-Object Field -EQ 'target').Target | Should -Be @('zzz-beliefs-001')
    }
    It 'Get-SyntheticStatement names the topic''s prefixes when an id has none' {
        script:Enter-World -World $World
        $said = @(Get-SyntheticStatement -NodeId 'nothing' 3>&1 | ForEach-Object { "$_" })
        $said | Should -Contain "Node id 'nothing' has no POV prefix ({$(@($script:N | ForEach-Object { $_.Split('-')[0] }) -join '|')}-…) — cannot locate its synthetic corpus."
    }
    It 'Invoke-IssueTypeClassification names the node''s own camp to the model' {
        script:Enter-World -World $World
        script:Import-WorldTaxonomy
        script:Set-FakeAnswer '{"types":[],"rationale":"x"}'
        $script:Povs = [System.Collections.Generic.List[string]]::new()
        Mock Get-Prompt -ModuleName AITriad { $script:Povs.Add("$($Replacements.label)=$($Replacements.pov)"); 'prompt' }
        InModuleScope AITriad { $script:TaxonomyData['other'] = [pscustomobject]@{ nodes = @([pscustomobject]@{ id = 'zzz-001'; label = 'Odd'; description = 'D' }) } }
        $null = Invoke-IssueTypeClassification -NodeIds (@($script:N) + 'sit-001', 'zzz-001') -SkipCrossCheck -OutputPath (Join-Path $TestDrive "$([guid]::NewGuid()).json") 6>$null 3>$null
        $want = @(0..2 | ForEach-Object { "Label $($script:N[$_])=$($script:K[$_])" }) + 'A situation=situations', 'Odd=situations'
        @($script:Povs | Sort-Object -Unique) | Should -Be @($want | Sort-Object)
    }
    It 'Invoke-OrgClaimMatching matches a claim to a node of the second camp, and names that camp to both checks' {
        script:Enter-World -World $World
        script:Import-WorldTaxonomy
        $claims = Join-Path $script:Root 'claims.json'; $emb = Join-Path $script:Root 'emb.json'
        script:Write-FixtureJson $claims @{ claims = @(@{ org_id = 'org-001'; source_id = 'doc-1'; polarity = 'asserts'; extraction_confidence = 0.9; canonical_proposition = 'A claim.'; text = 'A claim.'; text_verbatim = 'A claim.' }) }
        script:Write-FixtureJson $emb @{ nodes = @{ $script:N[1] = @{ vector = @(1.0, 0.0) }; 'zzz-beliefs-001' = @{ vector = @(1.0, 0.0) }; 'pol-001' = @{ vector = @(1.0, 0.0) } } }
        $r = InModuleScope AITriad -Parameters @{ C = $claims; E = $emb } {
            param($C, $E)
            function python { process { $o = [ordered]@{}; foreach ($i in ($input | Out-String | ConvertFrom-Json)) { $o[$i.id] = @(1.0, 0.0) }; $o | ConvertTo-Json -Depth 5 -Compress } }
            Mock Get-OrganizationEdgesStore { [pscustomobject]@{ edges = @() } }
            Mock Get-OrgDisplayNameMap { @{} }
            Mock Get-OrgEdgeDocumentTitle { '' }
            Mock Test-NliDirectionalGateFrozen { $false }
            $script:SeenPov = [System.Collections.Generic.List[string]]::new()
            Mock Test-DirectionalAgreement { foreach ($p in $Pair) { $script:SeenPov.Add($p.NodePov); [pscustomobject]@{ Id = $p.Id; Direction = 'agrees'; Confidence = 0.9; Method = 'm' } } }
            Mock Test-OrgEndorsement { foreach ($p in $Pair) { $script:SeenPov.Add($p.NodePov); [pscustomobject]@{ Id = $p.Id; Endorsement = 'endorses'; Verdict = 'endorses'; Reason = 'r'; Method = 'm'; Rationale = 'r'; Model = 'm' } } }
            $o = Invoke-OrgClaimMatching -ClaimsPath $C -EmbeddingsPath $E -MatchThreshold 0.60 -Confirm:$false 3>$null 6>$null
            [pscustomobject]@{ Nodes = @($o.Proposals.NodeId); Povs = @($script:SeenPov | Sort-Object -Unique) }
        }
        $r.Nodes | Should -Be @($script:N[1])
        $r.Povs | Should -Be @($script:K[1])
    }
    It 'Test-CitationLinkIntegrity knows the nodes of every camp, and a missing one is a missing idea' {
        script:Enter-World -World $World
        script:Write-Summary
        $run = { @((Test-CitationLinkIntegrity -SkipSourceResolution -WarningAction SilentlyContinue 6>$null).results | Where-Object leg -EQ 'a').offenders }
        @(& $run) | Should -BeNullOrEmpty
        $gone = $script:N[1] -replace '001$', '999'
        $file = Join-Path $script:Root 'summaries' 'doc-1.json'
        [System.IO.File]::WriteAllText($file, [System.IO.File]::ReadAllText($file).Replace($script:N[1], $gone))
        $bad = @(& $run)
        $bad.ref | Should -Be @($gone)
        $bad.class | Should -Be @('belief')
    }
    It 'Import-AITriadDocument tells the metadata step which camps the topic has' {
        script:Enter-World -World $World
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $true; Backend = 'gemini'; EnvHint = 'e' } }
        $script:CampsGiven = $null
        Mock Get-AIMetadata -ModuleName AITriad { $script:CampsGiven = $CampKey; $null }
        Mock Invoke-TopicBudgetedCall -ModuleName AITriad { & $Caller }
        $file = Join-Path $TestDrive "$([guid]::NewGuid()).md"
        [System.IO.File]::WriteAllText($file, "# A paper`n`nSome text about the topic.`n", $script:Utf8)
        $null = Import-AITriadDocument -File $file -SkipWayback -NoSummarize 6>$null 3>$null
        $script:CampsGiven | Should -Be $script:K
    }

    It 'the site checks <Name> asks for the camps the site serves' -ForEach @(@{ Name = 'Test-CuiData001'; Says = 'All 3 POVs loaded' }, @{ Name = 'Test-CuiTax001'; Says = '' }, @{ Name = 'Test-CuiTax003'; Says = '3/3 POVs loaded' }) {
        script:Enter-World -World $World
        script:Use-Site 'red', 'blue'   # not the topic open here
        $r = InModuleScope AITriad -Parameters @{ N = $Name } { param($N) & $N -BaseUrl 'http://site' }
        $r.Pass | Should -BeTrue
        @($script:Paths | Where-Object { $_ -like '/api/taxonomy/*' } | Sort-Object -Unique) | Should -Be @('/api/taxonomy/blue', '/api/taxonomy/red', '/api/taxonomy/situations')
        if ($Says) { @($r.Details.Detail) | Should -Contain $Says }
    }
    It 'the site checks <Name> reads the first camp the site serves' -ForEach @(@{ Name = 'Test-CuiTax002' }, @{ Name = 'Test-CuiData002' }) {
        script:Enter-World -World $World
        script:Use-Site 'red', 'blue'
        $r = InModuleScope AITriad -Parameters @{ N = $Name } { param($N) & $N -BaseUrl 'http://site' }
        $r.Pass | Should -BeTrue
        @($script:Paths | Where-Object { $_ -like '/api/taxonomy/*' } | Sort-Object -Unique) | Should -Be @('/api/taxonomy/red')
        Should -Invoke Invoke-RemoteCheck -ModuleName AITriad -Times 1 -Exactly -ParameterFilter { $Path -eq '/api/taxonomy/red' -and $ExpectedField -eq 'nodes' }
    }
    It 'the site check for speaker labels looks for the site''s camps and the system' {
        script:Enter-World -World $World
        script:Use-Site 'red', 'blue'
        $js = InModuleScope AITriad -Parameters @{ Dir = $TestDrive } {
            param($Dir)
            $script:Js = [System.Collections.Generic.List[string]]::new()
            Mock Connect-CdpSession { [pscustomobject]@{} }
            foreach ($f in 'Invoke-UxNavigate', 'Invoke-UxClick', 'Disconnect-CdpSession', 'Start-Sleep') { if (Get-Command $f -ErrorAction Ignore) { Mock $f { } } }
            Mock Invoke-UxWaitForSelector { $true }
            Mock Invoke-UxElementExists { $true }
            Mock Invoke-UxScreenshot { 'shot.png' }
            Mock Invoke-UxEvaluate { $script:Js.Add($Expression); $true }
            $null = Test-CuiDeb003Ux -BaseUrl 'http://site' -ScreenshotDir $Dir
            @($script:Js)
        }
        ($js -join "`n") | Should -Match ([regex]::Escape('const speakers = ["red","blue","system"];'))
    }
    It 'a topic answer without <What> falls back to the open topic''s camps, with a warning' -ForEach @(
        @{ What = 'a manifest'; Body = [pscustomobject]@{ id = 'x' } }, @{ What = 'camps'; Body = [pscustomobject]@{ manifest = [pscustomobject]@{ name = 'x' } } }
        @{ What = 'any camp in the list'; Body = [pscustomobject]@{ manifest = [pscustomobject]@{ camps = @() } } }, @{ What = 'camp keys'; Body = [pscustomobject]@{ manifest = [pscustomobject]@{ camps = @([pscustomobject]@{ label = 'x' }, [pscustomobject]@{ key = '' }) } } }
        @{ What = 'a body'; Body = $null }
    ) {
        script:Enter-World -World $World
        $script:TopicBody = $Body
        Mock Invoke-RemoteCheck -ModuleName AITriad { [pscustomobject]@{ Success = $true; Body = $script:TopicBody; Error = $null } }
        $out = @(InModuleScope AITriad { Get-CuiTopicCampKey -BaseUrl 'http://site' } 3>&1)
        @($out | Where-Object { $_ -is [string] }) | Should -Be $script:K
        @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { "$_" }) | Should -Contain "http://site/api/topic gave no camps (no camp list in the answer); checking the camps of the topic open on this machine: $($script:K -join ', ')."
        Should -Invoke Invoke-RemoteCheck -ModuleName AITriad -Times 1 -Exactly -ParameterFilter { $ExpectedField -eq 'manifest' }
    }
    It 'a site that does not name its camps is checked for the open topic''s camps, with a warning' {
        script:Enter-World -World $World
        script:Use-Site $script:K -NoTopic
        $out = @(InModuleScope AITriad { Get-CuiTopicCampKey -BaseUrl 'http://site' } 3>&1)
        @($out | Where-Object { $_ -is [string] }) | Should -Be $script:K
        @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { "$_" }) | Should -Contain "http://site/api/topic gave no camps (HTTP 404); checking the camps of the topic open on this machine: $($script:K -join ', ')."
    }

    It 'Compare-DebateRuns averages a debate of another topic over its own camps, and says so' {
        script:Enter-World -World $World
        $file = Join-Path $script:Root 'debate.json'
        script:Write-FixtureJson $file ([ordered]@{ transcript = @(); taxonomy_gap_analysis = [ordered]@{ pov_coverage = [ordered]@{ red = [ordered]@{ utilization_rate = 0.2 }; blue = [ordered]@{ utilization_rate = 0.4 } } } })
        $out = @(Compare-DebateRuns -SessionA $file -SessionB $file -PassThru 3>&1 6>$null)
        @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[-1].metrics.tax_utilization.a | Should -Be 30
        @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { "$_" }) | Should -Contain "Compare-DebateRuns: $file has none of the open topic's camps ($($script:K -join ', ')); its taxonomy use is averaged over its own: red, blue."
    }
    It 'Compare-DebateRuns leaves out a camp the debate file does not have' {
        script:Enter-World -World $World
        $file = Join-Path $script:Root 'debate.json'
        script:Write-FixtureJson $file ([ordered]@{ transcript = @(); taxonomy_gap_analysis = [ordered]@{ pov_coverage = [ordered]@{ $script:K[1] = [ordered]@{ utilization_rate = 0.2 }; other = [ordered]@{ utilization_rate = 0.8 } } } })
        (Compare-DebateRuns -SessionA $file -SessionB $file -PassThru 3>$null 6>$null).metrics.tax_utilization.a | Should -Be 20
    }
    It '<Name> writes to the AI topic only: on <Site> it is skipped before anything is sent' -ForEach @(
        foreach ($n in @(@('Test-CuiAuth001', 'CUI-AUTH-001'), @('Test-CuiAuth002', 'CUI-AUTH-002'), @('Test-CuiTax010', 'CUI-TAX-010'), @('Test-CuiDeb004', 'CUI-DEB-004'), @('Test-CuiDeb001', 'CUI-DEB-001'), @('Test-CuiDeb002', 'CUI-DEB-002'), @('Test-CuiDeb005', 'CUI-DEB-005'), @('Test-CuiCom002', 'CUI-COM-002'), @('Test-CuiTax011', 'CUI-TAX-011'))) {
            @{ Name = $n[0]; Id = $n[1]; Site = 'a site of another topic'; Reply = [pscustomobject]@{ Success = $true; Body = [pscustomobject]@{ id = 'tidal-power' }; Error = $null }; Why = "the site serves 'tidal-power'" }
            @{ Name = $n[0]; Id = $n[1]; Site = 'a site that does not answer'; Reply = [pscustomobject]@{ Success = $false; Body = $null; Error = 'HTTP 404' }; Why = 'the site did not say which topic it serves (HTTP 404)' }
            @{ Name = $n[0]; Id = $n[1]; Site = 'a site that gives no id'; Reply = [pscustomobject]@{ Success = $true; Body = [pscustomobject]@{ x = 1 }; Error = $null }; Why = 'the site did not say which topic it serves (no topic id in the answer)' }
        }
    ) {
        script:Enter-World -World $World
        $script:Paths = [System.Collections.Generic.List[string]]::new(); $script:Reply = $Reply
        Mock Invoke-RemoteCheck -ModuleName AITriad { $script:Paths.Add("$Path $ExpectedField"); $script:Reply }
        Mock Invoke-WebRequest -ModuleName AITriad { throw 'nothing may be sent' }
        $r = InModuleScope AITriad -Parameters @{ N = $Name } { param($N) & $N -BaseUrl 'http://site/' }
        $r.CuiId, $r.Skipped, $r.Pass, $r.Checks | Should -Be @($Id, $true, $false, 0)
        $r.Domain, $r.Priority | Should -Be @((Get-CriticalInteraction | Where-Object Id -EQ $Id).Domain, (Get-CriticalInteraction | Where-Object Id -EQ $Id).Priority)
        $r.Error | Should -BeExactly "Skipped: this check writes to the AI topic, and $Why. Nothing was sent."
        $script:Paths | Should -Be @('/api/topic id')
        Should -Invoke Invoke-WebRequest -ModuleName AITriad -Times 0 -Exactly
    }
    It 'Test-CriticalInteractions counts a skipped check as neither passed nor failed, and names it' {
        script:Enter-World -World $World
        Mock Invoke-RemoteCheck -ModuleName AITriad { [pscustomobject]@{ Success = $true; Body = [pscustomobject]@{ id = 'tidal-power' }; Error = $null; ResponseMs = 1; StatusCode = 200 } }
        $out = @(Test-CriticalInteractions -BaseUrl 'http://site' -Level API -CuiId 'CUI-DEB-004' 6>&1 | ForEach-Object { if ($_ -is [System.Management.Automation.InformationRecord]) { "$_" } })
        $out | Should -Contain '  Overall: 0/0 passed'
        $out | Should -Contain "  CUI-DEB-004: Skipped: this check writes to the AI topic, and the site serves 'tidal-power'. Nothing was sent."
        @($out | Where-Object { $_ -match '^  P\d:' }) | Should -BeNullOrEmpty
    }
    It 'a write check may run only on a site that answers with the AI topic''s own id: <Site>' -ForEach @(
        @{ Site = 'the AI topic'; Reply = [pscustomobject]@{ Success = $true; Body = [pscustomobject]@{ id = 'ai-policy' }; Error = $null }; Want = '' }
        @{ Site = 'an error that carries the id'; Reply = [pscustomobject]@{ Success = $false; Body = [pscustomobject]@{ id = 'ai-policy' }; Error = 'HTTP 500' }; Want = 'Skipped: this check writes to the AI topic, and the site did not say which topic it serves (HTTP 500). Nothing was sent.' }
        @{ Site = 'an id in capitals'; Reply = [pscustomobject]@{ Success = $true; Body = [pscustomobject]@{ id = 'AI-Policy' }; Error = $null }; Want = "Skipped: this check writes to the AI topic, and the site serves 'AI-Policy'. Nothing was sent." }
    ) {
        $script:Reply = $Reply
        Mock Invoke-RemoteCheck -ModuleName AITriad { $script:Reply }
        InModuleScope AITriad { Get-CuiAITopicSkipReason -BaseUrl 'http://site' } | Should -BeExactly $Want
    }
    It 'New-CuiTestResult never passes a skipped check, nor a failed one' {
        InModuleScope AITriad {
            $a = @{ CuiId = 'CUI-X-001'; Domain = 'X'; Priority = 'P0'; DurationMs = 1 }
            $good = New-CuiCheckResult -Check 'c' -Pass $true; $bad = New-CuiCheckResult -Check 'c' -Pass $false
            $r = @((New-CuiTestResult @a -Details @($good)), (New-CuiTestResult @a -Details @($good) -Skipped), (New-CuiTestResult @a -Details @($bad)))
            $r.Pass | Should -Be @($true, $false, $false)
            $r.Skipped | Should -Be @($false, $true, $false)
        }
    }
    It 'Test-CriticalInteractions counts by priority and colours the total: <Case>' -ForEach @(
        @{ Case = 'one failed, one skipped'; Runs = @('P0 pass', 'P0 fail', 'P1 pass', 'P2 skip'); Lines = @('  P0: 1/2 passed|Red', '  P1: 1/1 passed|Green', '  Overall: 2/3 passed|Red') }
        @{ Case = 'all that ran passed'; Runs = @('P0 skip', 'P1 pass', 'P2 pass', 'P2 pass'); Lines = @('  P1: 1/1 passed|Green', '  P2: 2/2 passed|Green', '  Overall: 3/3 passed|Green') }
        @{ Case = 'all skipped'; Runs = @('P0 skip', 'P0 skip', 'P1 skip', 'P2 skip'); Lines = @('  Overall: 0/0 passed|Yellow') }
    ) {
        $script:Lines = [System.Collections.Generic.List[string]]::new()
        Mock Write-Host -ModuleName AITriad { $script:Lines.Add("$Object|$ForegroundColor") }
        Mock Get-CriticalInteraction -ModuleName AITriad { foreach ($id in 'CUI-AUTH-001', 'CUI-AUTH-002', 'CUI-TAX-010', 'CUI-DEB-004') { [pscustomobject]@{ Id = $id; Domain = 'X'; Priority = 'P0' } } }
        $i = 0
        foreach ($fn in 'Test-CuiAuth001', 'Test-CuiAuth002', 'Test-CuiTax010', 'Test-CuiDeb004') {
            $p, $how = $Runs[$i++] -split ' '
            $result = [pscustomobject]@{ CuiId = "CUI-$i"; Domain = 'X'; Priority = $p; Pass = $how -eq 'pass'; Skipped = $how -eq 'skip'; Error = 'why' }
            Mock $fn -ModuleName AITriad { $result }.GetNewClosure()
        }
        $null = Test-CriticalInteractions -BaseUrl 'http://site' -Level API
        @($script:Lines | Where-Object { $_ -match '^  (P\d|Overall):' }) | Should -Be $Lines
        @($script:Lines | Where-Object { $_ -match '^  CUI-\d: why\|Yellow$' }).Count | Should -Be @($Runs -match 'skip').Count
    }
    It 'Set-TaxonomyHierarchy gives a new parent idea the prefix of its own camp, and the next free number' {
        script:Enter-World -World $World
        $file = Join-Path $script:Root 'proposal.json'
        $parent = [ordered]@{ promoted_from = $null; label = 'Parent'; description = 'About the parent.'; children = @([ordered]@{ node_id = $script:N[1]; relationship = 'is_a'; rationale = 'r' }) }
        script:Write-FixtureJson $file ([ordered]@{ buckets = @([ordered]@{ pov = $script:K[1]; category = 'Beliefs'; parents = @($parent) }) })
        Set-TaxonomyHierarchy -ProposalFile $file -Confirm:$false 6>$null 3>$null
        $id = $script:N[1] -replace '001$', '002'
        $nodes = script:Read-Nodes $script:F[1]
        $nodes.id | Should -Be @($script:N[1], $id)
        $nodes[0].parent_id | Should -Be $id
        @($nodes[1].children) | Should -Be @($script:N[1])
    }
    It 'Get-ConflictEvolution -Analyze asks for the position of every camp of the topic, on the topic''s subject' {
        script:Enter-World -World $World
        script:Set-FakeAnswer '{"convergence_trend":"stable"}'
        Mock Invoke-AIApi -ModuleName AITriad { $script:Asked.Add($Prompt); $script:Schema = $ResponseSchema; [pscustomobject]@{ Text = $script:Answer } }
        Mock Get-AITriadConflictRecord -ModuleName AITriad { [pscustomobject]@{ Data = [pscustomobject]@{ claim_id = 'c-1'; claim_label = 'A claim'; status = 'open'; linked_taxonomy_nodes = @(); instances = @() } } }
        [void][System.IO.Directory]::CreateDirectory((Join-Path $script:Root 'conflicts'))
        $null = Get-ConflictEvolution -Analyze -Model 'gemini-3.5-flash-lite' 6>$null 3>$null
        $subject = if ($World -eq 'AI topic') { 'AI policy' } else { 'tidal energy policy' }
        $k = $script:K
        $want = "  `"pov_positions`": {`n    `"$($k[0])`": `"Summary of $($k[0]) stance on this conflict`",`n    `"$($k[1])`": `"Summary of $($k[1]) stance`",`n    `"$($k[2])`": `"Summary of $($k[2]) stance`"`n  },"
        $asked = $script:Asked[0] -replace "`r`n", "`n"
        $asked.Substring($asked.IndexOf('  "pov_positions"'), $want.Length) | Should -BeExactly $want
        $asked | Should -Match "factual conflict in the $subject debate\."
        @($script:Schema.properties.pov_positions.properties.Keys) | Should -Be $k
        @($script:Schema.properties.pov_positions.properties.Values.type) | Should -Be @('string', 'string', 'string')
    }
    It 'Get-AITDebate -Debater takes a camp of the topic, in any case, and names the camps when it gets another' {
        script:Enter-World -World $World
        $dir = Join-Path $script:Root 'debates'
        for ($i = 1; $i -le 2; $i++) { script:Write-FixtureJson (Join-Path $dir "debate-$i.json") ([ordered]@{ id = "$i"; title = "T$i"; active_povers = @($script:K[0], $script:K[$i]); transcript = @() }) }
        $script:DebDir = $dir
        Mock Get-DebatesDir -ModuleName AITriad { $script:DebDir }
        @(Get-AITDebate -Debater $script:K[1].ToUpper()).Id | Should -Be @('1')
        @(Get-AITDebate).Count | Should -Be 2
        { Get-AITDebate -Debater 'nobody' } | Should -Throw "*`"nobody`" does not belong to the set `"$($script:K -join ',')`"*"
        (TabExpansion2 'Get-AITDebate -Debater ' 23).CompletionMatches.CompletionText | Should -Be @($script:K | Sort-Object)
    }
    It 'CUI-DEB-002 saves only a debate it made itself, and deletes it' {
        script:Enter-World -World $World
        $script:Sent = [System.Collections.Generic.List[string]]::new(); $script:NoDelete = $false
        Mock Invoke-RemoteCheck -ModuleName AITriad {
            $body = if ($Path -eq '/api/topic') { [pscustomobject]@{ id = 'ai-policy' } } elseif ($Path -eq '/api/debates') { @([pscustomobject]@{ id = 'somebodys-debate' }) } else { [pscustomobject]@{ id = ($Path -split '/')[-1]; transcript = @() } }
            [pscustomobject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $body; Error = $null }
        }
        Mock Invoke-WebRequest -ModuleName AITriad {
            $id = if ($Method -eq 'PUT') { ($Body | ConvertFrom-Json).id } else { ($Uri.AbsolutePath -split '/')[-1] }
            $script:Sent.Add("$Method $id"); if ($Method -eq 'PUT') { $ContentType | Should -Be 'application/json' }; if ($Method -eq 'DELETE' -and $script:NoDelete) { throw 'HTTP 500' }; [pscustomobject]@{ StatusCode = 200; Content = '{"text":"words"}' }
        }
        $r = InModuleScope AITriad { Test-CuiDeb002 -BaseUrl 'http://site' }
        $r.Pass, $r.Checks | Should -Be @($true, 4)
        $made = ($script:Sent[0] -split ' ')[1]
        $made | Should -Match '^cui-turn-test-\d{14}$'
        $script:Sent | Should -Be @("PUT $made", 'POST generate', "PUT $made", "DELETE $made")
        $script:NoDelete = $true
        $out = @(InModuleScope AITriad { Test-CuiDeb002 -BaseUrl 'http://site' } 3>&1)
        "$($out[0])" | Should -Match '^CUI-DEB-002: the test debate cui-turn-test-\d{14} could not be deleted \(HTTP 500\)\. Delete it by hand\.$'
        $out[1].Pass | Should -BeTrue
        $script:Sent.Clear()
        Mock Invoke-WebRequest -ModuleName AITriad { $script:Sent.Add("$Method"); throw 'HTTP 401' }
        $r = InModuleScope AITriad { Test-CuiDeb002 -BaseUrl 'http://site' }
        $r.Pass, $r.Passed, $r.Checks | Should -Be @($false, 1, 4)
        $r.Details[1].Detail | Should -BeExactly 'Create failed (may need auth), so there is no debate to load'
        $script:Sent | Should -Be @('PUT', 'POST')
        $script:Sent.Clear()   # a create that times out may still have been saved
        Mock Invoke-WebRequest -ModuleName AITriad {
            $script:Sent.Add("$Method $(if ($Method -eq 'PUT') { ($Body | ConvertFrom-Json).id } else { ($Uri.AbsolutePath -split '/')[-1] })")
            if ($Method -eq 'PUT') { throw [System.Threading.Tasks.TaskCanceledException]::new('The request was canceled') }; [pscustomobject]@{ StatusCode = 200; Content = '{"text":"words"}' }
        }
        $r = InModuleScope AITriad { Test-CuiDeb002 -BaseUrl 'http://site' }
        $made = ($script:Sent[0] -split ' ')[1]
        $r.Pass | Should -BeFalse
        $script:Sent | Should -Be @("PUT $made", 'POST generate', "DELETE $made")
    }

    It '<Name> runs on the AI topic only' -ForEach @(
        @{ Name = 'Show-TriadDialogue'; Run = { Show-TriadDialogue -Topic 'T' -Model 'gemini-3.5-flash-lite' 6>$null 3>$null }; Reason = 'Its three debaters are written for that topic.'; Goal = 'Run a debate' }
        @{ Name = 'Invoke-LogicalFormPass'; Run = { Invoke-LogicalFormPass -MaxClaims 1 6>$null 3>$null }; Reason = 'The saved format has a place for that topic''s three camps only.'; Goal = 'Write logical forms of claims' }
    ) {
        script:Enter-World -World $World
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $false; Backend = 'b'; EnvHint = 'e' } }
        Mock Invoke-AIApi -ModuleName AITriad { throw 'no model may be asked' }
        $before = script:Get-TaxText
        $err = try { $null = & $Run; '' } catch { $_.Exception.Message }
        if ($World -eq 'AI topic') { $err | Should -Not -Match 'AI topic only' }
        else { $err | Should -Match ([regex]::Escape("$Name runs on the built-in AI topic only, and the active topic is 'tidal-power'. $Reason")); $err | Should -Match $Goal; $err | Should -Match 'Run it with a data root whose topic\.json is the AI topic \(or that has none\)\.' }
        $after = script:Get-TaxText
        $after.Keys.Count | Should -Be $before.Keys.Count
    }
}

Describe 'The write guard, function by function (t/3271)' -Tag 'unit' {
    BeforeAll {
        # Runs a private function of the module and gives its result, or the message it threw.
        function script:Invoke-Guard([string]$Name, [hashtable]$With) {
            InModuleScope AITriad -Parameters @{ Name = $Name; With = $With } { param($Name, $With) try { & $Name @With } catch { "THROWN: $($_.Exception.Message)" } }
        }
        # The same folder in other letter case: one folder on Windows, another one elsewhere.
        function script:Get-OtherCase([string]$Path) { Join-Path (Split-Path -Parent $Path) (Split-Path -Leaf $Path).ToUpperInvariant() }
    }
    BeforeEach { script:Enter-World -World 'pack-a' }

    It 'names the folder topic.json gives, or the schema''s default when it gives none' {
        script:Invoke-Guard Get-TopicTaxonomyWriteDir @{ DataRoot = $script:Root } | Should -BeExactly ([System.IO.Path]::GetFullPath($script:Tax))
        $manifest = Join-Path $script:Root 'topic.json'
        $topic = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json -AsHashtable
        $topic['topic'].Remove('taxonomyDir')
        script:Write-FixtureJson $manifest $topic
        script:Reset-ModuleState
        script:Invoke-Guard Get-TopicTaxonomyWriteDir @{ DataRoot = $script:Root } | Should -BeExactly ([System.IO.Path]::GetFullPath((Join-Path $script:Root 'taxonomy')))
    }
    It 'knows a file of the topic, and says no to any other' {
        script:Invoke-Guard Test-TopicTaxonomyFilePath @{ Path = (Join-Path $script:Tax 'steward-camp.json') } | Should -BeExactly $true
        script:Invoke-Guard Test-TopicTaxonomyFilePath @{ Path = (Join-Path $script:Tax 'other.json') } | Should -BeExactly $false
        script:Invoke-Guard Test-TopicTaxonomyFilePath @{ Path = (Join-Path $script:Root 'steward-camp.json') } | Should -BeExactly $false
    }
    It 'says no when there is no topic.json above the file' {
        Remove-Item -LiteralPath (Join-Path $script:Root 'topic.json')
        script:Invoke-Guard Test-TopicTaxonomyFilePath @{ Path = (Join-Path $script:Tax 'steward-camp.json') } | Should -BeExactly $false
    }
    It 'compares folders as the operating system does' {
        script:Invoke-Guard Test-TopicTaxonomyFilePath @{ Path = (Join-Path (script:Get-OtherCase $script:Tax) 'steward-camp.json') } | Should -BeExactly ([bool]$IsWindows)
        $said = script:Invoke-Guard Assert-TopicTaxonomyWritable @{ DataRoot = $script:Root; TaxonomyDir = (script:Get-OtherCase $script:Tax); Command = 'Some-Command' }
        if ($IsWindows) { $said | Should -BeNullOrEmpty } else { $said | Should -BeLike 'THROWN:*' }
    }
    It 'does not check a data root without a topic.json' {
        Remove-Item -LiteralPath (Join-Path $script:Root 'topic.json')
        script:Invoke-Guard Assert-TopicTaxonomyWritable @{ DataRoot = $script:Root; TaxonomyDir = (Join-Path $script:Root 'elsewhere'); Command = 'Some-Command'; RequireFiles = $true } | Should -BeNullOrEmpty
    }
    It 'checks for missing files only when asked, and then names each one and what to do' {
        foreach ($f in 'builder.json', 'witness.json') { Remove-Item -LiteralPath (Join-Path $script:Tax $f) }
        $with = @{ DataRoot = $script:Root; TaxonomyDir = $script:Tax; Command = 'Some-Command' }
        script:Invoke-Guard Assert-TopicTaxonomyWritable $with | Should -BeNullOrEmpty
        $said = script:Invoke-Guard Assert-TopicTaxonomyWritable ($with + @{ RequireFiles = $true })
        foreach ($part in 'THROWN:*Write the topic''s taxonomy files*', "*topic.json names taxonomy files that are not in $($script:Tax): builder.json, witness.json. Every link to their nodes would look broken and be removed. Nothing was written.*",
            '*Some-Command*', "*Restore or create the missing files, or correct the names in $(Join-Path $script:Root 'topic.json')*", '*Run Some-Command again*') { $said | Should -BeLike $part }
    }
    It 'names both folders and what to do when they differ' {
        $other = Join-Path $script:Root 'elsewhere'
        $said = script:Invoke-Guard Assert-TopicTaxonomyWritable @{ DataRoot = $script:Root; TaxonomyDir = $other; Command = 'Some-Command' }
        foreach ($part in 'THROWN:*Write the topic''s taxonomy files*', "*The taxonomy directory this command uses ($other) is not the one topic.json names ($($script:Tax)). Nothing was written.*",
            '*Make taxonomy_dir in .aitriad.json and topic.taxonomyDir in topic.json name the same directory*', '*Run Some-Command again*') { $said | Should -BeLike $part }
    }
}

Describe 'The canonical writer accepts a topic''s own files only (t/3271)' -Tag 'unit' {
    It 'writes <File>: <Ok>' -ForEach @(
        @{ File = 'steward-camp.json'; Ok = $true }      # named by topic.json, not in the registry
        @{ File = 'situations.json'; Ok = $true }
        @{ File = 'other.json'; Ok = $false }            # in the same folder, named by nothing
        @{ File = 'edges.json'; Ok = $false }            # the registry gives it another format
        @{ File = 'sub/steward-camp.json'; Ok = $false } # the right name in the wrong folder
    ) {
        script:Enter-World -World 'pack-a'
        $path = Join-Path $script:Tax $File
        script:Write-FixtureJson $path ([ordered]@{ nodes = @() })
        $before = [System.IO.File]::ReadAllText($path)
        $write = { InModuleScope AITriad -Parameters @{ Path = $path } { param($Path) Write-PovTaxonomyFile -Path $Path -Data ([pscustomobject]@{ changed = 1 }) } }
        if ($Ok) { & $write; [System.IO.File]::ReadAllText($path) | Should -BeExactly "{`n  `"changed`": 1`n}`n" }
        else { $write | Should -Throw '*json-canonical*'; [System.IO.File]::ReadAllText($path) | Should -BeExactly $before }
    }
    It 'refuses a platform file even when topic.json names it (<File>)' -ForEach @(@{ File = 'entities.json' }, @{ File = 'Edges.json' }) {
        script:Enter-World -World 'pack-a'
        $manifest = Join-Path $script:Root 'topic.json'
        $topic = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json -AsHashtable
        $topic['camps'][0]['taxonomyFile'] = $File
        script:Write-FixtureJson $manifest $topic
        script:Reset-ModuleState
        $path = Join-Path $script:Tax $File
        script:Write-FixtureJson $path ([ordered]@{ keep = 1 })
        $before = [System.IO.File]::ReadAllText($path)
        { InModuleScope AITriad -Parameters @{ Path = $path } { param($Path) Write-PovTaxonomyFile -Path $Path -Data ([pscustomobject]@{ changed = 1 }) } } | Should -Throw
        [System.IO.File]::ReadAllText($path) | Should -BeExactly $before
    }
}
