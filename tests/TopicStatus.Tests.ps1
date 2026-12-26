# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Get-TopicStatus and Get-TopicCoverage (t/3181)' -Tag 'topic' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psm1') -Force -WarningAction SilentlyContinue

        function New-TestPack {
            $root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
            $null = New-TopicPack -Path $root -Name 'Tidal power'
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' 'builtin-ai-manifest.json') -Destination (Join-Path $root 'topic.json')
            foreach ($id in 'doc-1', 'doc-2', 'doc-3') {
                $sourceDir = Join-Path $root 'sources' $id
                New-Item -ItemType Directory -Path $sourceDir -Force | Out-Null
                @{ id = $id; title = $id; pov_tags = @('accelerationist'); summary_status = 'pending' } |
                    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $sourceDir 'metadata.json')
            }
            $summaries = Join-Path $root 'summaries'
            New-Item -ItemType Directory -Path $summaries -Force | Out-Null
            $tax = Join-Path $root 'taxonomy' 'Origin'
            New-Item -ItemType Directory -Path $tax -Force | Out-Null
            $nodes = @(
                @{ id = 'acc-beliefs-001'; label = 'Solar expansion'; description = 'Solar power expansion'; category = 'Beliefs' },
                @{ id = 'acc-beliefs-002'; label = 'Wind baseload'; description = 'Wind energy and turbines'; category = 'Beliefs' },
                @{ id = 'acc-beliefs-003'; label = 'Carbon capture'; description = 'Carbon removal'; category = 'Beliefs' },
                @{ id = 'acc-beliefs-004'; label = 'Unindexed idea'; description = 'Unindexed concept'; category = 'Beliefs' }
            )
            @{ nodes = $nodes } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $tax 'accelerationist.json')
            foreach ($file in 'safetyist.json', 'skeptic.json', 'situations.json') {
                @{ nodes = @() } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $tax $file)
            }
            $index = [ordered]@{
                schemaVersion = 1; builder = 'Build-NodeSourceIndex'; builderVersion = '1.3.0'
                inputHash = & (Get-Module AITriad) { param($P) Get-SummariesInputHash -SummariesDir $P } $summaries
                totals = [ordered]@{ nodes = 3; entries = 3; byLinkSource = [ordered]@{ key_point = 2; factual_claim = 1 } }
                index = [ordered]@{
                    'acc-beliefs-001' = @(
                        [pscustomobject]@{ source_id = 'doc-1'; link_source = 'key_point'; quote = 'solar' },
                        [pscustomobject]@{ source_id = 'doc-2'; link_source = 'factual_claim'; quote = 'wind' }
                    )
                    'acc-beliefs-002' = @([pscustomobject]@{ source_id = 'doc-3'; link_source = 'citation' })
                    'acc-beliefs-003' = @()
                }
            }
            $index | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $tax 'source_index.json')
            $setup = Join-Path $root 'setup'
            @{ schemaVersion = 1; subtopics = @(
                @{ id = 'solar'; label = 'Solar'; description = 'Solar energy and photovoltaic power'; tensions = @() },
                @{ id = 'wind'; label = 'Wind'; description = 'Wind energy and turbines'; tensions = @() }
            ) } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $setup 'subtopics.json')
            return $root
        }

        function Approve-TestStages {
            param([Parameter(Mandatory)][string]$Path, [int]$Through = 9)
            & (Get-Module RosettaStone) { param($P, $N)
                Update-RSSetupFlow -Path $P -Change {
                    param($f)
                    foreach ($n in 1..$N) {
                        $entry = Get-RSSetupStage -Flow $f -Stage $n
                        $entry['state'] = 'approved'
                        $entry['approved'] = [ordered]@{ by = 'Test Person'; at = '2026-12-24T00:00:00Z' }
                    }
                }
            } $Path $Through
        }
        function Complete-TestPackForDebate {
            param([Parameter(Mandatory)][string]$Path)
            $manifestPath = Join-Path $Path 'topic.json'
            $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
            $manifest.camps = @($manifest.camps[0], $manifest.camps[1])
            if ($manifest.PSObject.Properties['compat'] -and $manifest.compat.PSObject.Properties['campFields']) {
                $manifest.compat.PSObject.Properties.Remove('campFields')
            }
            $manifest | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $manifestPath
            $tax = Join-Path $Path 'taxonomy' 'Origin'
            $acc = Get-Content -Raw -LiteralPath (Join-Path $tax 'accelerationist.json') | ConvertFrom-Json
            $safNodes = @($acc.nodes | ForEach-Object {
                [pscustomobject]@{ id = ($_.id -replace '^acc-', 'saf-'); label = $_.label; description = $_.description; category = $_.category }
            })
            @{ nodes = $safNodes } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $tax 'safetyist.json')
            $indexPath = Join-Path $tax 'source_index.json'
            $index = Get-Content -Raw -LiteralPath $indexPath | ConvertFrom-Json
            $index.index.'acc-beliefs-002' = @(
                [pscustomobject]@{ source_id = 'doc-3'; link_source = 'citation' },
                [pscustomobject]@{ source_id = 'doc-4'; link_source = 'citation' }
            )
            foreach ($node in $safNodes) {
                $source = if ($node.id -eq 'saf-beliefs-001') { @([pscustomobject]@{ source_id = 'doc-1'; link_source = 'key_point' }, [pscustomobject]@{ source_id = 'doc-2'; link_source = 'factual_claim' }) }
                    elseif ($node.id -eq 'saf-beliefs-002') { @([pscustomobject]@{ source_id = 'doc-3'; link_source = 'citation' }, [pscustomobject]@{ source_id = 'doc-4'; link_source = 'citation' }) }
                    else { @() }
                $index.index | Add-Member -NotePropertyName $node.id -NotePropertyValue $source
            }
            $index | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $indexPath
            @{ minDocumentsPerCamp = 0 } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Path 'setup' 'thresholds.json')
        }
    }

    BeforeEach { $script:Pack = New-TestPack }

    It 'counts the documents where the configuration keeps them, for a data root without a sources folder (t/3466)' {
        $data = New-TestPack
        $sources = Join-Path $TestDrive 'separate-sources'
        Move-Item -LiteralPath (Join-Path $data 'sources') -Destination $sources
        $oldData = $env:AI_TRIAD_DATA_ROOT; $oldSources = $env:AI_TRIAD_SOURCES_ROOT
        $env:AI_TRIAD_DATA_ROOT = $data; $env:AI_TRIAD_SOURCES_ROOT = $sources
        try {
            & (Get-Module AITriad) { Initialize-DataConfig; $script:TopicContextCache = @{}; $script:TopicManifestReadCache = @{} }
            (Get-TopicStatus -Path $data 3>$null).Measures.Documents | Should -Be 3
            # The configured context is cached and reused: a second call must not fail on it.
            (Get-TopicStatus -Path $data -ErrorAction Stop 3>$null).Measures.Documents | Should -Be 3
            # A relative path is read from the PowerShell location, not the process's folder (t/3468).
            $oldDirectory = [Environment]::CurrentDirectory
            [Environment]::CurrentDirectory = $sources
            Push-Location -LiteralPath (Split-Path -Parent $data)
            try {
                $relative = Join-Path '.' (Split-Path -Leaf $data)
                (Get-TopicStatus -Path $relative 3>$null).Measures.Documents | Should -Be 3
                (Get-TopicCoverage -Path $relative 3>$null) | Should -Not -BeNullOrEmpty
                { Get-TopicStatus -Path './no-such-topic' } | Should -Throw '*does not exist*'
            }
            finally { Pop-Location; [Environment]::CurrentDirectory = $oldDirectory }
            # Another folder is not the configured data root: it keeps its own (empty) count.
            (Get-TopicStatus -Path $script:Pack 3>$null).Measures.Documents | Should -Be 3
        }
        finally {
            $env:AI_TRIAD_DATA_ROOT = $oldData; $env:AI_TRIAD_SOURCES_ROOT = $oldSources
            & (Get-Module AITriad) { Initialize-DataConfig; $script:TopicContextCache = @{}; $script:TopicManifestReadCache = @{} }
        }
    }

    It 'says the next step with the screens'' words and the camps'' and sub-topics'' names (t/3472)' {
        $root = Join-Path $TestDrive 'next-step-words'
        $null = New-Item -ItemType Directory -Force -Path (Join-Path $root 'setup')
        '{ "subtopics": [ { "id": "st-1", "label": "Storage" } ] }' | Set-Content -LiteralPath (Join-Path $root 'setup' 'subtopics.json')
        $r = & (Get-Module RosettaStone) {
            param($root)
            $context = [pscustomobject]@{ PackRoot = $root; Flow = $null; Manifest = @{ camps = @(@{ key = 'bld'; label = 'Grid builders' }); topic = @{ subtopics = @() } } }
            $thresholds = @{ minDocumentsPerCamp = 0 }
            $summary = [pscustomobject]@{ AwaitingReview = 0; DocumentsByCamp = @{}; ThinCells = @([pscustomobject]@{ Camp = 'bld'; Subtopic = 'st-1'; Documents = 1 }); Imbalance = $null; ReadyToDebate = $false }
            (Get-TopicNextAction -Context $context -Summary $summary -Thresholds $thresholds).reason
            $summary.ThinCells = @(); $summary.Imbalance = [pscustomobject]@{ Category = 'Beliefs'; SmallestCamp = 'bld'; Minimum = 2; Maximum = 9 }
            (Get-TopicNextAction -Context $context -Summary $summary -Thresholds $thresholds).reason
            $summary.AwaitingReview = 1
            (Get-TopicNextAction -Context $context -Summary $summary -Thresholds $thresholds).reason
            $context.Flow = @{ stages = @{} }
            (Get-TopicNextAction -Context $context -Summary $summary -Thresholds $thresholds).reason
        } $root
        $r | Should -Be @(
            'Find documents for Grid builders on Storage: it has only 1 document.'
            'Add beliefs for Grid builders: it has 2, far fewer than the 9 of the perspective with the most.'
            'Review the 1 item waiting for a decision.'
            'Finish step 1, Frame the topic: it is not approved yet.'
        )
    }

    It 'returns the setup contract and separates evidence states from unindexed nodes' {
        $r = Get-TopicStatus -Path $script:Pack
        $r.State | Should -Be 'InSetup'
        $r.TopicId | Should -Be 'ai-policy'
        $r.Issue | Should -Be 'The rapid development and deployment of advanced AI'
        $r.Stages.Count | Should -Be 9
        $r.Stages[0].State | Should -Be 'not_started'
        $r.Stages[0].Running | Should -BeFalse
        $r.Measures.Evidenced | Should -Be 1
        $r.Measures.CitedNotEvidenced | Should -Be 1
        $r.Measures.NoSource | Should -Be 1
        $r.Measures.NodesNotIndexed | Should -Be 1
        $r.Measures.Documents | Should -Be 3
        $r.Measures.AwaitingReview | Should -Be 0
        $r.Measures.Issue | Should -Be 'The rapid development and deployment of advanced AI'
        $r.Measures.IndexCurrent | Should -BeNullOrEmpty
        $r.NextAction.command | Should -Be 'Set-TopicIssue'
    }

    It 'makes index freshness opt-in and detects a summary added since the rebuild' {
        $fresh = Get-TopicStatus -Path $script:Pack -CheckIndex
        $fresh.Measures.IndexCurrent | Should -BeTrue
        $summaryPath = Join-Path $script:Pack 'summaries' 'new.json'
        @{ doc_id = 'doc-new'; pov_summaries = @{} } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $summaryPath
        $stale = Get-TopicStatus -Path $script:Pack -CheckIndex
        $stale.Measures.IndexCurrent | Should -BeFalse
        $stale.Measures.NodesNotIndexed | Should -Be 1
        $stale.Measures.NoSource | Should -Be 1
    }

    It 'does not count a replaced node as live evidence or as unindexed' {
        $taxonomyPath = Join-Path $script:Pack 'taxonomy' 'Origin' 'accelerationist.json'
        $taxonomy = Get-Content -Raw $taxonomyPath | ConvertFrom-Json
        $taxonomy.nodes[0] | Add-Member -NotePropertyName superseded_by -NotePropertyValue 'acc-beliefs-004'
        $taxonomy | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $taxonomyPath
        $r = Get-TopicStatus -Path $script:Pack
        $r.Measures.Evidenced | Should -Be 0
        $r.Measures.CitedNotEvidenced | Should -Be 1
        $r.Measures.NoSource | Should -Be 1
        $r.Measures.NodesNotIndexed | Should -Be 1
    }

    It 'reports a running stage from the lock' {
        Lock-RSTopicStage -Path $script:Pack -Stage 1
        try {
            $r = Get-TopicStatus -Path $script:Pack
            $r.Stages[0].Running | Should -BeTrue
        }
        finally { Unlock-RSTopicStage -Path $script:Pack -Stage 1 }
        $after = Get-TopicStatus -Path $script:Pack
        $after.Stages[0].Running | Should -BeFalse
    }

    It 'moves to the next unfinished stage before other advice' {
        Approve-TestStages -Path $script:Pack -Through 5
        $r = Get-TopicStatus -Path $script:Pack
        $r.NextAction.command | Should -Be 'Invoke-BatchSummary'
        $r.NextAction.stage | Should -Be 6
    }

    It 'returns coverage cells with an unassigned bucket and no model call' {
        $cells = @(Get-TopicCoverage -Path $script:Pack)
        $cells.Count | Should -Be 9
        $acc = @($cells | Where-Object { $_.Camp -eq 'accelerationist' })
        $acc.Count | Should -Be 3
        $acc[0].Subtopic | Should -Be 'solar'
        $acc[0].Documents | Should -Be 2
        $acc[0].Nodes | Should -Be 1
        $acc[0].SourcedNodes | Should -Be 1
        $acc[1].Subtopic | Should -Be 'wind'
        $acc[1].Nodes | Should -Be 1
        $acc[2].Subtopic | Should -Be 'unassigned'
        $acc[2].Nodes | Should -Be 2
        $acc[2].Documents | Should -Be 0
    }

    It 'places ideas by their embeddings once the topic has them' {
        $root = New-TestPack
        # The vectors disagree with the words: the solar idea's vector sits with wind, and the reverse.
        @{ nodes = @{
                'acc-beliefs-001' = @{ vector = @(1.0, 0.0) }; 'acc-beliefs-002' = @{ vector = @(0.0, 1.0) }
                'acc-beliefs-003' = @{ vector = @(0.0, 1.0) } } } |
            ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $root 'taxonomy' 'Origin' 'embeddings.json')
        $acc = @(@(Get-TopicCoverage -Path $root) | Where-Object { $_.Camp -eq 'accelerationist' })
        # Carbon capture shares no word with either sub-topic, so only its vector can place it.
        ($acc | Where-Object Subtopic -EQ 'wind').Nodes | Should -Be 2
        { Get-TopicStatus -Path $root } | Should -Not -Throw
    }

    It 'handles an empty source-index object without treating nodes as cited' {
        $indexPath = Join-Path $script:Pack 'taxonomy' 'Origin' 'source_index.json'
        $index = Get-Content -Raw -LiteralPath $indexPath | ConvertFrom-Json
        $index.index = [pscustomobject]@{}
        $index | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $indexPath
        $r = Get-TopicStatus -Path $script:Pack
        $r.Measures.NodesNotIndexed | Should -Be 4
        $r.Measures.NoSource | Should -Be 0
        $r.Measures.Evidenced | Should -Be 0
    }

    It 'does not let the unassigned bucket block a fully covered topic' {
        $root = New-TestPack
        Complete-TestPackForDebate -Path $root
        Approve-TestStages -Path $root
        $r = Get-TopicStatus -Path $root
        $r.NextAction.command | Should -Be 'Invoke-AITDebate'
        $r.NextAction.reason | Should -Match 'ready to debate'
        $cells = @(Get-TopicCoverage -Path $root)
        @($cells | Where-Object Subtopic -EQ 'unassigned').Count | Should -Be 2
    }

    It 'returns no grid before stage 3 and does not invent the AI topic from pending setup' {
        $root = Join-Path $TestDrive 'no-subtopics'
        $null = New-TopicPack -Path $root -Name 'No subtopics'
        # Stage 2 can exist before stage 3 writes topic.json: pending setup must still expose no AI camps.
        @{ subtopics = @(@{ id = 'wind'; label = 'Wind'; description = 'Wind power' }) } |
            ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $root 'setup' 'subtopics.json')
        @(Get-TopicCoverage -Path $root).Count | Should -Be 0
        $status = Get-TopicStatus -Path $root
        $status.Measures.Documents | Should -Be 0
        $status.Measures.AwaitingReview | Should -Be 0
        $status.TopicId | Should -Be ''
        $status.Name | Should -Be 'No subtopics'
        $status.Issue | Should -Be ''
    }

    It 'does not turn a damaged pending flow into the AI topic' {
        $root = Join-Path $TestDrive 'damaged-flow'
        $null = New-TopicPack -Path $root -Name 'Tidal power'
        '{' | Set-Content -LiteralPath (Join-Path $root 'setup' 'flow.json')
        $r = Get-TopicStatus -Path $root 3>$null
        $r.State | Should -Be 'InSetup'
        $r.TopicId | Should -Be ''
        $r.Name | Should -Be ''
        $r.Issue | Should -Be ''
        $r.Measures.NodesNotIndexed | Should -Be 0
        @(Get-TopicCoverage -Path $root).Count | Should -Be 0
    }

    It 'uses the AI topic shape with no setup stages or sub-topics' {
        $root = Join-Path $TestDrive 'ai-shape'
        New-Item -ItemType Directory -Path $root -Force | Out-Null
        $r = Get-TopicStatus -Path $root
        $r.State | Should -Be 'Ready'
        $r.TopicId | Should -Be 'ai-policy'
        $r.Stages.Count | Should -Be 0
        $r.Flagged.Count | Should -Be 0
        $r.Measures.NodesNotIndexed | Should -Be 0
        $r.NextAction.command | Should -Be 'Get-IngestionPriority'
        @(Get-TopicCoverage -Path $root).Count | Should -Be 0
    }

    It 'returns flags and the finished-stage next action when thresholds allow debate' {
        $root = New-TestPack
        Complete-TestPackForDebate -Path $root
        $thresholds = Join-Path $root 'setup' 'thresholds.json'
        @{ minDocumentsPerCamp = 0; unknownThresholdName = 5 } | ConvertTo-Json | Set-Content -LiteralPath $thresholds
        Approve-TestStages -Path $root
        & (Get-Module RosettaStone) { param($P)
            Update-RSSetupFlow -Path $P -Change {
                param($f)
                $f['flagged'] = @(@{ kind = 'node'; id = 'acc-beliefs-001'; stage = '2'; at = '2026-12-24T00:00:00Z' })
            }
        } $root
        $r = Get-TopicStatus -Path $root
        $r.State | Should -Be 'Ready'
        $r.Flagged.Count | Should -Be 1
        $r.NextAction.command | Should -Be 'Invoke-AITDebate'
        $r.NextAction.reason | Should -Match 'ready to debate'
    }
}
