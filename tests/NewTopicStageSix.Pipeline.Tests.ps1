# Tag: unit (t/2799, platform separation phase 4 B)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Fixture pack-a (tidal-power: camps builder, steward, witness) goes through stage 6's command sequence, each command reading what the one before wrote.
.DESCRIPTION
    Import-AITriadDocument, Invoke-POVSummary, Invoke-TaxonomyProposal, Approve-TaxonomyProposal, Update-TaxEmbeddings, Build-NodeSourceIndex,
    Get-TaxonomyHealth, Get-IngestionPriority (docs/design/FS-new-topic-flow.md, stage 6). The test works on a copy of the fixture. The model calls,
    the embedding encoder and the prompt files are stubs; needs no AI data and no AI key.
    AITriad's commands take the taxonomy folder from the data configuration, not from topic.json, so the test aligns the two the way
    Update-TaxEmbeddings tells a person to (taxonomy_dir = the manifest's taxonomyDir).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:PackSource = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a'
    $script:Utf8 = [System.Text.UTF8Encoding]::new($false)
}

AfterAll {
    InModuleScope AITriad { $script:DataConfig = $null; $script:TopicManifestReadCache = @{}; $script:TaxonomyData = @{}; $script:TaxonomyCacheLastCheck = $null; $script:PillarNodeIds = $null; $script:CachedEmbeddings = $null; $script:CachedSyntheticVectors = $null; $script:TaxonomySupersession = $null }
    Exit-IsolatedDataRoot
}

Describe 'stage 6 on a topic that is not the AI one (t/2799)' -Tag 'unit' {
    BeforeAll {
        $script:Root = Join-Path $TestDrive 'pack-a'
        Copy-Item -LiteralPath $script:PackSource -Destination $script:Root -Recurse
        foreach ($d in 'dictionary/standardized', 'dictionary/colloquial') { [void][System.IO.Directory]::CreateDirectory((Join-Path $script:Root $d)) }
        [System.IO.File]::WriteAllText((Join-Path $script:Root 'TAXONOMY_VERSION'), "1`n", $script:Utf8)
        $script:Tax = Join-Path $script:Root 'taxonomy' 'data'
        # The fixture embeds one node per camp. A topic reaches stage 6 with every node embedded, so the copy gets a vector for each.
        $vector = [double[]]::new(384); $vector[0] = 1.0
        $vectors = [ordered]@{}
        foreach ($f in 'builder.json', 'steward-camp.json', 'witness.json') {
            $camp = Get-Content -Raw -LiteralPath (Join-Path $script:Tax $f) | ConvertFrom-Json
            foreach ($n in $camp.nodes) { $vectors[$n.id] = @{ pov = $camp.pov; vector = $vector } }
        }
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'embeddings.json'), ([ordered]@{ model = 'all-MiniLM-L6-v2'; dimension = 384; node_count = $vectors.Count; nodes = $vectors } | ConvertTo-Json -Depth 6), $script:Utf8)
        $script:QueryVector = $vector
        $env:AI_TRIAD_DATA_ROOT = $script:Root
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $script:Root 'sources'
        InModuleScope AITriad {
            Initialize-DataConfig
            $script:DataConfig = $script:DataConfig.PSObject.Copy()
            $script:DataConfig.taxonomy_dir = 'taxonomy/data'
            $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
            $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $script:TaxonomyData = @{}; $script:TaxonomyCacheLastCheck = $null; $script:PillarNodeIds = $null
            $script:CachedEmbeddings = $null; $script:CachedSyntheticVectors = $null; $script:TaxonomySupersession = $null
        }

        $text = "# Array Siting Notes`n`nOutput rose with each new turbine design. The harbour landing silted after dredging. Nobody has published measured costs for a second array."
        # A summary copies at most a fifth of a document's words (t/3437), so the three sentences above need text around them.
        $text += "`n`n" + ((1..12 | ForEach-Object { "Site log entry $_ records the weather, the crew on duty and the tide table that was in use." }) -join ' ')
        $inbox = Join-Path $TestDrive 'array-siting-notes.md'
        [System.IO.File]::WriteAllText($inbox, $text, $script:Utf8)

        # A new topic's reply names sentences (t/3437); the program writes the words.
        $kp = { param($Node, $Sentence, $Reading) [ordered]@{ sentences = @($Sentence); other_side = @(); reading = $Reading; stance = 'aligned'; category = 'Beliefs'; taxonomy_node_id = $Node; extraction_confidence = 0.9 } }
        $script:SummaryReply = [ordered]@{
            pov_summaries     = [ordered]@{
                builder = [ordered]@{ key_points = @(, (& $kp 'bld-beliefs-002' 'S1' 'fund further turbine designs')) }
                steward = [ordered]@{ key_points = @(, (& $kp 'stw-beliefs-002' 'S2' 'study dredging before repeating it')) }
                witness = [ordered]@{ key_points = @(, (& $kp 'wit-beliefs-002' 'S3' 'publish measured costs')) }
            }
            factual_claims    = @()
            unmapped_concepts = @([ordered]@{ concept = 'Who pays for decommissioning'; suggested_label = 'Decommissioning liability'; suggested_pov = 'witness'; suggested_category = 'Beliefs'; reason = 'no node covers it' })
        } | ConvertTo-Json -Depth 20
        $script:ProposalReply = [ordered]@{ proposals = @([ordered]@{
                    action = 'NEW'; suggested_id = 'wit-beliefs-004'; pov = 'witness'; category = 'Beliefs'; label = 'Decommissioning costs are unfunded'
                    description = 'A Belief within witness discourse that no one has set money aside to remove the arrays.'; rationale = 'unmapped concept'
                    evidence_doc_ids = @(); evidence_count = 1 }) } | ConvertTo-Json -Depth 10

        $script:Prompts = [System.Collections.Generic.List[string]]::new()
        Mock Invoke-AIApi -ModuleName AITriad {
            $all = "$SystemInstruction`n$Prompt"
            $script:Prompts.Add($all)
            $reply = if ($all -like '*PROMPT:taxonomy-proposal*') { $script:ProposalReply }
            elseif ($all -like '*PROMPT:pov-summary*') { $script:SummaryReply }
            else { '{"povs":["builder","steward","witness"]}' }
            [pscustomobject]@{ Text = $reply; Backend = 'stub'; Truncated = $false; Usage = $null }
        }
        Mock Get-Prompt -ModuleName AITriad { "PROMPT:$Name" }
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $true; Backend = 'stub'; EnvHint = 'STUB' } }
        Mock Resolve-AIApiKey -ModuleName AITriad { 'stub-key' }
        Mock Assert-DataWriteAllowed -ModuleName AITriad { }
        Mock Submit-ToWaybackMachine -ModuleName AITriad { }
        Mock Get-TextEmbedding -ModuleName AITriad { $null }
        Mock Invoke-BatchEmbeddings -ModuleName AITriad { $r = @{}; foreach ($t in $Texts) { $r[$t] = $script:QueryVector }; $r }
        Mock Start-Sleep -ModuleName AITriad { }
        # The one step that needs Python: the platform's loader is stubbed, AITriad's own checks in front of it run.
        $script:Embedded = $null
        Mock Update-RSTaxEmbeddings -ModuleName AITriad { $script:Embedded = $TopicContext }

        $script:Before = @{}
        foreach ($f in Get-ChildItem -LiteralPath $script:Root -Recurse -File) { $script:Before[$f.FullName] = (Get-FileHash -LiteralPath $f.FullName).Hash }

        # ── the sequence ──
        $null = Import-AITriadDocument -File $inbox -Pov builder, steward, witness -SkipAiMeta -SkipWayback -NoSummaryQueue -Model 'gemini-3.5-flash-lite' 3>&1 6>&1
        $script:DocId = @(Get-ChildItem -LiteralPath $env:AI_TRIAD_SOURCES_ROOT -Directory | Where-Object Name -Like 'array-siting*')[0].Name
        # Import summarizes on its own; the summary is read from disk either way.
        if (-not (Test-Path -LiteralPath (Join-Path $script:Root 'summaries' "$($script:DocId).json"))) {
            $null = Invoke-POVSummary -DocId $script:DocId -RepoRoot $script:Root -Model 'gemini-3.5-flash-lite' -Confirm:$false 3>&1 6>&1
        }
        $script:Summary = Get-Content -Raw -LiteralPath (Join-Path $script:Root 'summaries' "$($script:DocId).json") | ConvertFrom-Json

        $proposalFile = Join-Path $script:Root 'proposals.json'
        $null = Invoke-TaxonomyProposal -RepoRoot $script:Root -Model 'gemini-3.5-flash-lite' -OutputFile $proposalFile -Confirm:$false 3>&1 6>&1
        $script:ProposalSaid = @(Approve-TaxonomyProposal -Path $proposalFile -ApproveAll -Confirm:$false 3>&1 6>&1 | ForEach-Object { "$_" }) -join "`n"
        $script:Proposal = @((Get-Content -Raw -LiteralPath $proposalFile | ConvertFrom-Json).proposals)

        $null = Update-TaxEmbeddings -AutoCommit:$false 3>&1 6>&1
        $script:Index = Build-NodeSourceIndex -PassThru 3>$null 6>$null
        $script:Health = Get-TaxonomyHealth -RepoRoot $script:Root -PassThru 3>$null 6>$null
        $script:PriorityFile = Join-Path $script:Root 'priority.json'
        $null = Get-IngestionPriority -NoAI -RepoRoot $script:Root -OutputFile $script:PriorityFile 3>&1 6>&1

        $script:Written = @(Get-ChildItem -LiteralPath $script:Root -Recurse -File | Where-Object { $script:Before[$_.FullName] -ne (Get-FileHash -LiteralPath $_.FullName).Hash })
    }

    AfterAll {
        $env:AI_TRIAD_DATA_ROOT = $script:IsoRoot
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $script:IsoRoot 'sources'
    }

    It 'writes a summary with key points under each camp, from a prompt that carried the topic''s nodes' {
        foreach ($camp in 'builder', 'steward', 'witness') {
            @($script:Summary.pov_summaries.$camp.key_points).Count | Should -Be 1 -Because "$camp has a key point"
        }
        $prompt = @($script:Prompts | Where-Object { $_ -like '*PROMPT:pov-summary*' }) -join "`n"
        foreach ($id in 'bld-beliefs-002', 'stw-beliefs-002', 'wit-beliefs-002') { $prompt | Should -Match $id }
    }

    It 'holds the document''s own words, no camp reading, and the sentence numbers' {
        $point = $script:Summary.pov_summaries.builder.key_points[0]
        $point.verbatim | Should -BeExactly 'Output rose with each new turbine design.'
        $point.point | Should -BeExactly 'Output rose with each new turbine design. (Section: Array Siting Notes)'
        $point.sentence_ids | Should -Be @('S1')
        $point.PSObject.Properties.Name | Should -Not -Contain 'sentences'
        $point.PSObject.Properties.Name | Should -Not -Contain 'camp_reading'
        $script:Summary.review_notes.tables_skipped | Should -Be 0
    }

    It 'applies the accepted proposal to that camp''s file with that camp''s id prefix' {
        $script:Proposal.Count | Should -Be 1
        $script:Proposal[0].status | Should -Be 'approved' -Because $script:ProposalSaid
        $nodes = (Get-Content -Raw -LiteralPath (Join-Path $script:Tax 'witness.json') | ConvertFrom-Json).nodes
        @($nodes | Where-Object id -EQ 'wit-beliefs-004').Count | Should -Be 1
    }

    It 'gives the embedding step this topic and its taxonomy folder' {
        $script:Embedded.TopicId | Should -Be 'tidal-power'
        [System.IO.Path]::GetFullPath($script:Embedded.TaxonomyDir) | Should -Be ([System.IO.Path]::GetFullPath($script:Tax))
    }

    It 'links the document to the topic''s nodes in the source index' {
        foreach ($id in 'bld-beliefs-002', 'stw-beliefs-002', 'wit-beliefs-002') {
            @($script:Index.index.$id | Where-Object source_id -EQ $script:DocId).Count | Should -Be 1 -Because "$id is linked"
        }
    }

    It 'counts each camp''s nodes by category, and answers the ingestion priority from them' {
        foreach ($camp in 'builder', 'steward', 'witness') {
            $expected = @((Get-Content -Raw -LiteralPath (Join-Path $script:Tax $(if ($camp -eq 'steward') { 'steward-camp.json' } else { "$camp.json" })) | ConvertFrom-Json).nodes).Count
            $counted = 0
            foreach ($cat in 'Beliefs', 'Desires', 'Intentions') { $counted += [int]$script:Health.CoverageBalance[$camp][$cat] }
            $counted | Should -Be $expected -Because "$camp has $expected nodes"
        }
        Test-Path -LiteralPath $script:PriorityFile | Should -BeTrue
        $report = Get-Content -Raw -LiteralPath $script:PriorityFile
        $report | Should -Match 'builder|steward|witness|bld-|stw-|wit-'
    }

    It 'puts no AI camp key, label or id prefix in any file it wrote' {
        $script:Written.Count | Should -BeGreaterThan 4
        $hits = @(foreach ($f in $script:Written) {
                foreach ($m in [regex]::Matches([System.IO.File]::ReadAllText($f.FullName), '(?i)accelerationist|safetyist|skeptic|\b(acc|saf|skp)-(beliefs|desires|intentions)')) { "$($f.Name): $($m.Value)" }
            })
        @($hits | Select-Object -Unique) | Should -BeNullOrEmpty
    }
}
