# Tag: summary (t/2798 slice 2, platform separation phase 3 A)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The summary commands (Invoke-POVSummary, Invoke-BatchSummary, Import-AITriadDocument) take their camps from the active topic.
.DESCRIPTION
    One small world is written twice: under the built-in AI topic, and under fixture pack-a (tidal-power). The model and the embeddings are stubs; everything between is real.
      - The AI transcript equals a golden in tests/fixtures/summary-commands/, recorded on the code BEFORE t/2798 slice 2.
      - The pack transcript, with the pack's camp names and prefixes written as the AI ones, equals the SAME golden.
    A transcript is every host line, warning, prompt word, and value of the summary and metadata files, as a sorted list of lines.
    The camp-bridge filter runs for the AI topic only (PA ruling p/493#72), so its lines are left out of the comparison and tested on their own.
    Regenerate with $env:SUMMARYTOPIC_REGEN_GOLDEN = '1', only for a deliberate change to the AI topic's output.
#>

BeforeDiscovery {
    $script:Commands = @(
        @{ Name = 'Invoke-POVSummary' }
        @{ Name = 'Invoke-BatchSummary' }
        @{ Name = 'Import-AITriadDocument' }
    )
}

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:GoldenDir = Join-Path $PSScriptRoot 'fixtures' 'summary-commands'
    $script:PackA = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a' 'topic.json'
    $script:Utf8 = [System.Text.UTF8Encoding]::new($false)

    $script:AiCamps = @(
        @{ Key = 'accelerationist'; Prefix = 'acc'; File = 'accelerationist.json' }
        @{ Key = 'safetyist'; Prefix = 'saf'; File = 'safetyist.json' }
        @{ Key = 'skeptic'; Prefix = 'skp'; File = 'skeptic.json' }
    )
    $script:PackCamps = @(
        @{ Key = 'builder'; Prefix = 'bld'; File = 'builder.json' }
        @{ Key = 'steward'; Prefix = 'stw'; File = 'steward-camp.json' }
        @{ Key = 'witness'; Prefix = 'wit'; File = 'witness.json' }
    )
    $script:Snapshot = "# A Study of Turbines`n`nOpen models spread quickly across small laboratories. Twelve teams reported the same pattern in the survey. Rules lag behind deployment in every region."

    function script:Write-FixtureJson([string]$Path, $Object) {
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
        [System.IO.File]::WriteAllText($Path, ($Object | ConvertTo-Json -Depth 20), $script:Utf8)
    }

    function script:New-World($Camps, [switch]$Pack) {
        $root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach ($d in 'taxonomy/Origin', 'conflicts', 'summaries', 'sources', 'dictionary/standardized') { [void][System.IO.Directory]::CreateDirectory((Join-Path $root $d)) }
        if ($Pack) { Copy-Item -LiteralPath $script:PackA -Destination (Join-Path $root 'topic.json') }
        [System.IO.File]::WriteAllText((Join-Path $root 'TAXONOMY_VERSION'), "2.0.0`n", $script:Utf8)
        $tax = Join-Path $root 'taxonomy' 'Origin'
        $vectors = [ordered]@{}
        $n = 0
        foreach ($c in $Camps) {
            $nodes = @(foreach ($cat in 'Beliefs', 'Desires') {
                    $id = "$($c.Prefix)-$($cat.ToLower())-001"
                    $n++
                    $vectors[$id] = @{ pov = $c.Key; vector = @(1.0, (0.1 * $n), 0.0) }
                    [ordered]@{ id = $id; category = $cat; label = "Label $id"; description = "A description of $id. Encompasses: turbines."; parent_id = $null; children = @(); situation_refs = @() }
                })
            script:Write-FixtureJson (Join-Path $tax $c.File) ([ordered]@{ pov = $c.Key; nodes = $nodes })
            script:Write-FixtureJson (Join-Path $root 'dictionary' 'standardized' "$($c.File)") ([ordered]@{
                    canonical_form = "term_$($c.Prefix)"; display_form = "term ($($c.Prefix)-sense)"; primary_camp_origin = $c.Key; definition = "What $($c.Key) means by it." })
        }
        $vectors['sit-001'] = @{ pov = 'situations'; vector = @(1.0, 0.0, 0.2) }
        script:Write-FixtureJson (Join-Path $tax 'situations.json') ([ordered]@{ nodes = @([ordered]@{ id = 'sit-001'; label = 'A situation'; description = 'A linked situation.'; linked_nodes = @() }) })
        script:Write-FixtureJson (Join-Path $tax 'embeddings.json') ([ordered]@{ model = 'all-MiniLM-L6-v2'; dimension = 3; nodes = $vectors })
        $env:AI_TRIAD_DATA_ROOT = $root
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $root 'sources'
        InModuleScope AITriad {
            $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
            $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
            $script:CachedEmbeddings = $null; $script:CachedSyntheticVectors = $null; $script:TaxonomySupersession = $null
            # An empty cache is always re-read; a filled one is trusted for 30 seconds, which would show this world the last one's nodes.
            $script:TaxonomyData = @{}; $script:TaxonomyCacheLastCheck = $null; $script:PillarNodeIds = $null
        }
        $root
    }

    # What the stub model answers. Camp 3 has no key points. Camp 1 has a duplicate pair, a cross-camp node and an unmapped point; one label is shaped like a node id.
    function script:New-ModelReply($Camps, [string]$ExtraPoint = '') {
        $a, $b, $c = $Camps.Prefix
        $kp = { param($Point, $Node, $Quote, $Cat = 'Beliefs') [ordered]@{ point = $Point; stance = 'aligned'; category = $Cat; taxonomy_node_id = $Node; verbatim = $Quote; excerpt_context = 'Body'; extraction_confidence = 0.9 } }
        $second = @(& $kp 'Rules arrive after the systems they govern.' "$b-desires-001" 'Rules lag behind deployment in every region.' 'Desires')
        if ($ExtraPoint) { $second += & $kp $ExtraPoint $null 'Twelve teams reported the same pattern in the survey.' }
        $pov = [ordered]@{
            ($Camps[0].Key) = [ordered]@{ key_points = @(
                    (& $kp 'Open models spread quickly across 40 small laboratories in the survey.' "$a-beliefs-001" 'Open models spread quickly across small laboratories.')
                    (& $kp 'Open models spread quickly across 40 small laboratories in the survey.' "$a-beliefs-001" 'Open models spread quickly across small laboratories.')
                    (& $kp 'Teams agree with each other about the pattern.' "$b-beliefs-001" 'Words that are nowhere in the source at all.')
                    (& $kp 'A point nobody has mapped to anything yet.' $null 'Twelve teams reported the same pattern in the survey.')) }
            ($Camps[1].Key) = [ordered]@{ key_points = $second }
            ($Camps[2].Key) = [ordered]@{ key_points = @() }
        }
        $claim = { param($Text, $Label, $Nodes, $Sentence) $c = [ordered]@{ claim = $Text; claim_label = $Label; doc_position = 'supports'; linked_taxonomy_nodes = $Nodes; extraction_confidence = 0.9; evidence_criteria = @{ specificity = 'precise' } }
            if ($Sentence) { $c['verbatim'] = $Sentence }; $c }
        [ordered]@{
            pov_summaries     = $pov
            factual_claims    = @(
                (& $claim 'Twelve teams reported the same pattern.' 'twelve teams' @("$c-beliefs-001", 'sit-001', "$a-beliefs-001") 'Twelve teams reported the same pattern in the survey.')
                (& $claim 'Open models spread quickly.' 'fast spread' @('sit-001', "$b-beliefs-001"))
                (& $claim 'Rules lag behind deployment.' 'rules lag' @('zzz-beliefs-001')))
            unmapped_concepts = @([ordered]@{ concept = 'A concept about turbines that no node covers'; suggested_label = "$c-beliefs-009"; suggested_pov = $Camps[2].Key; suggested_category = 'Beliefs'; reason = 'new' })
        } | ConvertTo-Json -Depth 20
    }

    function script:Get-ValueLine($Value, [string]$Path) {
        if ($null -eq $Value) { return "$Path = <null>" }
        if ($Value -is [string] -or $Value -is [valuetype]) { return "$Path = $([string]::Format([cultureinfo]::InvariantCulture, '{0}', $Value))" }
        if ($Value -is [System.Collections.IDictionary]) { foreach ($k in $Value.Keys) { script:Get-ValueLine $Value[$k] "$Path.$k" }; return }
        if ($Value -is [pscustomobject]) { foreach ($p in $Value.PSObject.Properties) { script:Get-ValueLine $p.Value "$Path.$($p.Name)" }; return }
        if ($Value -is [System.Collections.IEnumerable]) { $i = 0; foreach ($e in $Value) { script:Get-ValueLine $e "$Path[$i]"; $i++ }; if ($i -eq 0) { "$Path = []" }; return }
        "$Path = $([string]::Format([cultureinfo]::InvariantCulture, '{0}', $Value))"
    }

    # Runs one command on a fresh world; returns the raw lines, the written summary, and its document's metadata.
    function script:Invoke-InWorld([string]$Command, $Camps, [switch]$Pack, [string]$ExtraPoint = '', [string[]]$Tags = @($Camps[0].Key, $Camps[1].Key)) {
        $root = script:New-World $Camps -Pack:$Pack
        $script:Prompts = [System.Collections.Generic.List[string]]::new()
        $script:Reply = script:New-ModelReply $Camps $ExtraPoint
        $script:Classified = @{ povs = @($Camps[0].Key, $Camps[1].Key) } | ConvertTo-Json -Compress
        Mock Invoke-AIApi -ModuleName AITriad {
            $script:Prompts.Add("$SystemInstruction`n$Prompt")
            [pscustomobject]@{ Text = $(if ($MaxTokens -gt 4000) { $script:Reply } else { $script:Classified }); Backend = 'stub'; Truncated = $false; Usage = $null }
        }
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $true; Backend = 'stub'; EnvHint = 'STUB' } }
        Mock Get-Prompt -ModuleName AITriad { "PROMPT:$Name" }   # the prompt files' own wording is not pinned here
        # The summary check (t/3960) makes its own call; it has its own tests, and the golden transcripts predate it.
        Mock Get-FidelityModel -ModuleName AITriad { 'gemini-3.8-flash' }   # the same whether or not ai-models.json names one yet
        Mock Invoke-SummaryFidelityCheck -ModuleName AITriad { @{ Block = $null; Results = @() } }
        # A new topic's replies name sentences (t/3437, tested in SentenceSummary.Tests.ps1). This file pins which topic's camps the
        # commands follow, so both topics answer in the same form.
        Mock Get-SentenceSummaryContext -ModuleName AITriad { $null }
        Mock Resolve-AIApiKey -ModuleName AITriad { 'stub-key' }
        Mock Assert-DataWriteAllowed -ModuleName AITriad { }
        Mock Update-AITSourceIndex -ModuleName AITriad { }
        Mock Submit-ToWaybackMachine -ModuleName AITriad { }
        Mock Get-TextEmbedding -ModuleName AITriad { $null }   # no Python model: dedup compares text, unmapped concepts stay unmapped
        Mock Invoke-BatchEmbeddings -ModuleName AITriad { $r = @{}; foreach ($t in $Texts) { $r[$t] = [double[]]@(1.0, 0.0, 0.0) }; $r }

        $file = Join-Path $root 'study.md'
        $doc = 'doc-1'
        if ($Command -eq 'Import-AITriadDocument') {
            [System.IO.File]::WriteAllText($file, $script:Snapshot, $script:Utf8)
            $run = { Import-AITriadDocument -File $file -Pov $Camps[0].Key, $Camps[1].Key -SkipAiMeta -SkipWayback -NoSummaryQueue -Model 'gemini-3.5-flash-lite' }
        }
        else {
            script:Write-FixtureJson (Join-Path $root 'sources' $doc 'metadata.json') ([ordered]@{ id = $doc; title = 'A Study'; pov_tags = $Tags; topic_tags = @('t'); summary_status = 'pending'; source_type = 'report' })
            [System.IO.File]::WriteAllText((Join-Path $root 'sources' $doc 'snapshot.md'), $script:Snapshot, $script:Utf8)
            $run = if ($Command -eq 'Invoke-POVSummary') { { Invoke-POVSummary -DocId $doc -RepoRoot $root -Model 'gemini-3.5-flash-lite' -Force -Confirm:$false } }
            else { { Invoke-BatchSummary -DocId $doc -Model 'gemini-3.5-flash-lite' -Confirm:$false } }
        }
        $records = @(& $run 3>&1 6>&1)
        $summary = @(Get-ChildItem -LiteralPath (Join-Path $root 'summaries') -Filter '*.json')
        $meta = @(Get-ChildItem -LiteralPath (Join-Path $root 'sources') -Filter 'metadata.json' -Recurse)
        @{
            Root = $root; Records = $records
            Summary  = $(if ($summary.Count -eq 1) { Get-Content -Raw -LiteralPath $summary[0].FullName | ConvertFrom-Json })
            Metadata = $(if ($meta.Count -eq 1) { Get-Content -Raw -LiteralPath $meta[0].FullName | ConvertFrom-Json })
        }
    }

    function script:Get-Transcript([string]$Command, $Camps, [switch]$Pack) {
        $r = script:Invoke-InWorld $Command $Camps -Pack:$Pack
        $lines = [System.Collections.Generic.List[string]]::new()
        foreach ($rec in $r.Records) {
            if ($rec -is [System.Management.Automation.InformationRecord]) { $lines.Add("host: $($rec.MessageData)") }
            elseif ($rec -is [System.Management.Automation.WarningRecord]) {
                if ($rec.Message -notlike 'topic.json not found at*' -and $rec.Message -notlike '*camp-bridge filter not applied*' -and $rec.Message -notlike '*has no web address*') { $lines.Add("warning: $($rec.Message)") }
            }
            else { foreach ($l in @(script:Get-ValueLine $rec 'out')) { $lines.Add($l) } }
        }
        # The prompt's length follows the length of the camps' names, so what is measured in prompt characters is masked.
        foreach ($stage in @($r.Summary.context_rot.stages)) { if ($stage.in_units -eq 'prompt_chars') { $stage.in_count = '<LENGTH>'; $stage.ratio = '<LENGTH>' } }
        if ($r.Metadata.PSObject.Properties['context_rot'] -and $r.Metadata.context_rot.PSObject.Properties['extraction_density']) { $r.Metadata.context_rot.extraction_density = '<LENGTH>' }
        foreach ($t in $script:Prompts) {
            # Intended (t/3361): a new topic's relevance question names its own domain.
            if ($Pack) { $t = $t -replace '(?<=Classify which ).+?(?= perspectives)', 'AI policy' -replace '(?<=PROMPT:pov-summary)-sentences', '' }
            foreach ($w in ($t -split '[^\w.-]+')) { if ($w) { $lines.Add("prompt word: $w") } }
        }
        foreach ($l in @(script:Get-ValueLine $r.Summary 'summary') + @(script:Get-ValueLine $r.Metadata 'metadata')) { if ($l -notmatch '\.camp_bridge_(dropped|trimmed) = ') { $lines.Add($l) } }
        $code = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
        $text = ($lines -join "`n").Replace($code, '<CODE>').Replace($r.Root, '<ROOT>').Replace($r.Root.Replace('\', '/'), '<ROOT>')
        for ($i = 0; $i -lt 3; $i++) {
            $ai = $script:AiCamps[$i]
            $text = $text.Replace([System.IO.Path]::GetFileNameWithoutExtension($Camps[$i].File), $ai.Key).Replace($Camps[$i].Key.ToUpperInvariant(), $ai.Key.ToUpperInvariant()).Replace($Camps[$i].Key, $ai.Key).Replace("$($Camps[$i].Prefix)-", "$($ai.Prefix)-").Replace("_$($Camps[$i].Prefix)", "_$($ai.Prefix)")
        }
        $text = $text.Replace('\', '/') -replace '\x1b\[[0-9;]*m', '' -replace 'study-turbines-\d{4}', 'study-turbines-<YEAR>' -replace '\d{4}-\d\d-\d\d([T ]\d\d:\d\d\S*)?', '<TIME>' -replace '\d\d/\d\d/\d{4} \d\d:\d\d:\d\d', '<TIME>' -replace '\d+([.,]\d+)?\s?s\b', '<SECS>' -replace '(?m)^(\S*(elapsed|sha256|hash)\S*) = .*$', '$1 = <VARIES>'
        $sorted = [string[]]@($text -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        [System.Array]::Sort($sorted, [System.StringComparer]::Ordinal)
        $sorted
    }

    # Runs a script block in the module with the camps and prefixes of one topic, on that topic's world.
    function script:Invoke-ForTopic([scriptblock]$Body, [switch]$Pack) {
        $camps = if ($Pack) { $script:PackCamps } else { $script:AiCamps }
        $root = script:New-World $camps -Pack:$Pack
        InModuleScope AITriad -Parameters @{ Body = $Body; K = @($camps.Key); P = @($camps.Prefix); Root = $root } { param($Body, $K, $P, $Root)
            & ([scriptblock]::Create($Body.ToString())) $K $P $Root
        }
    }
}

AfterAll {
    InModuleScope AITriad { $script:TopicManifestReadCache = @{}; $script:CachedEmbeddings = $null; $script:CachedSyntheticVectors = $null; $script:TaxonomySupersession = $null; $script:TaxonomyData = @{}; $script:TaxonomyCacheLastCheck = $null; $script:PillarNodeIds = $null }
    Exit-IsolatedDataRoot
}

Describe 'the summary commands follow the active topic (t/2798 slice 2)' -Tag 'summary' {
    AfterEach {
        $env:AI_TRIAD_DATA_ROOT = $script:IsoRoot
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $script:IsoRoot 'sources'
    }

    It 'the AI topic is unchanged: <Name>' -ForEach $script:Commands {
        $got = script:Get-Transcript $Name $script:AiCamps
        $path = Join-Path $script:GoldenDir "$Name.txt"
        if ($env:SUMMARYTOPIC_REGEN_GOLDEN -eq '1') {
            [void][System.IO.Directory]::CreateDirectory($script:GoldenDir)
            [System.IO.File]::WriteAllText($path, (($got -join "`n") + "`n"), $script:Utf8)
        }
        $got | Should -Be @([System.IO.File]::ReadAllLines($path))
    }

    It 'pack-a gives the same answer for its own camps: <Name>' -ForEach $script:Commands {
        # Intended differences: a new topic keeps one conflicts.json and logs conflicts from a batch too (t/3185, TopicConflicts.Tests.ps1),
        # and it checks a claim's figure against the document's sentence and counts unhedged camp readings (t/3395, SummaryClaimSentence.Tests.ps1).
        $Conflict = 'Created new conflict|Appended to .*conflict|is missing potential_conflict_id|claim-sentence: |camp_readings_unhedged'
        $got = @(script:Get-Transcript $Name $script:PackCamps -Pack | Where-Object { $_ -notmatch $Conflict })
        $got | Should -Be @([System.IO.File]::ReadAllLines((Join-Path $script:GoldenDir "$Name.txt")) | Where-Object { $_ -notmatch $Conflict })
    }

    Context 'helpers the commands reach only on some documents: <Topic>' -ForEach @(@{ Topic = 'the AI topic'; Pack = $false }, @{ Topic = 'pack-a'; Pack = $true }) {
        It 'Get-SummaryClaimPovCounts writes the camps and the situations in ordinal order' {
            $r = script:Invoke-ForTopic -Pack:$Pack { param($K, $P)
                $c = Get-SummaryClaimPovCounts -FactualClaims @([pscustomobject]@{ linked_taxonomy_nodes = @("$($P[1])-beliefs-001", 'sit-001', 'nobody-1') }, [pscustomobject]@{ linked_taxonomy_nodes = @('sit-002') })
                $keys = [string[]]@($K + 'situations'); [System.Array]::Sort($keys, [System.StringComparer]::Ordinal)
                @{ Same = (@($c.NodeRefs.Keys) -join ',') -ceq ($keys -join ',') -and (@($c.Primary.Keys) -join ',') -ceq ($keys -join ','); Refs = @($c.NodeRefs[$K[0]], $c.NodeRefs[$K[1]], $c.NodeRefs[$K[2]], $c.NodeRefs['situations']); Primary = @($c.Primary[$K[1]], $c.Primary['situations']) }
            }
            $r.Same | Should -BeTrue
            $r.Refs | Should -Be @(0, 1, 0, 2)
            $r.Primary | Should -Be @(1, 1)
        }
        It 'Get-BatchSummaryFileStat and Get-BatchNearDuplicateLabelCount count every camp''s key points' {
            $r = script:Invoke-ForTopic -Pack:$Pack { param($K, $P, $Root)
                $kp = { param($Label) [ordered]@{ label = $Label; point = 'p' } }
                $s = [ordered]@{ pov_summaries = [ordered]@{ $K[0] = @{ key_points = @((& $kp 'one two three'), (& $kp 'other words here')) }; $K[1] = @{ key_points = @(, (& $kp 'one two three')) }; $K[2] = @{ key_points = @(, (& $kp 'one two three')) } }; factual_claims = @(@{ claim = 'c' }); unmapped_concepts = @() }
                [System.IO.File]::WriteAllText("$Root/summaries/d.json", ($s | ConvertTo-Json -Depth 10))
                @{ Stat = Get-BatchSummaryFileStat -SummaryPath "$Root/summaries/d.json"; Dup = Get-BatchNearDuplicateLabelCount -Succeeded @([pscustomobject]@{ DocId = 'd' }) -SummariesDir "$Root/summaries" }
            }
            $r.Stat.TotalPoints | Should -Be 4
            $r.Stat.FactualCount | Should -Be 1
            $r.Dup | Should -Be 3
        }
        It 'Measure-SummarySentenceOneNumber checks each camp' {
            $r = script:Invoke-ForTopic -Pack:$Pack { param($K)
                $pov = [ordered]@{}; foreach ($k in $K) { $pov[$k] = [pscustomobject]@{ key_points = @([pscustomobject]@{ point = 'There are 40 of them.'; verbatim = 'There are many.' }) } }
                Measure-SummarySentenceOneNumber -SummaryObject ([pscustomobject]@{ pov_summaries = [pscustomobject]$pov }) -ThisDocId 'd' -WarningAction SilentlyContinue
            }
            $r.Checked | Should -Be 3
            $r.Flagged | Should -Be 3
        }
        It 'Test-FireRequired counts every camp''s key points as evidence' {
            $r = script:Invoke-ForTopic -Pack:$Pack { param($K)
                $few = [ordered]@{}; $many = [ordered]@{}
                foreach ($k in $K) {
                    $few[$k] = [pscustomobject]@{ key_points = @() }
                    $many[$k] = [pscustomobject]@{ key_points = @(1..6 | ForEach-Object { [pscustomobject]@{ point = "p$_"; taxonomy_node_id = $null } }) }
                }
                foreach ($s in $few, $many) { [string](Test-FireRequired -SummaryObject ([pscustomobject]@{ pov_summaries = [pscustomobject]$s; factual_claims = @(); unmapped_concepts = @() })).Reason }
            }
            $r[0] | Should -Not -BeExactly $r[1]
        }
        It 'Get-PovCampVectorGroups groups by the topic''s prefixes and leaves other ids out' {
            $r = script:Invoke-ForTopic -Pack:$Pack { param($K, $P)
                $g = Get-PovCampVectorGroups -Embeddings @{ "$($P[0])-beliefs-001" = @(1.0, 0.0); "$($P[0])-beliefs-002" = @(0.0, 1.0); "$($P[2])-beliefs-001" = @(1.0, 1.0); 'sit-001' = @(1.0, 0.0); 'zzz-1' = @(1.0, 0.0) }
                @(foreach ($k in $K) { @($g[$k]).Count }) + $g.Count
            }
            $r | Should -Be @(2, 0, 1, 3)
        }
        It 'Get-RelevantTaxonomyNodes names each node''s camp, the situations, and drops an id of no camp' {
            $r = script:Invoke-ForTopic -Pack:$Pack { param($K, $P)
                $all = @(Get-RelevantTaxonomyNodes -Query 'q' -QueryVectors @(, [double[]]@(1.0, 0.0, 0.0)) -MaxTotal 20 -MinPerCategory 3 -Threshold 0 -IncludeSituations -Format objects)
                $one = @(Get-RelevantTaxonomyNodes -Query 'q' -QueryVectors @(, [double[]]@(1.0, 0.0, 0.0)) -MaxTotal 20 -MinPerCategory 3 -Threshold 0 -POV $K[1] -Format objects)
                @{ All = @($all | ForEach-Object { "$($_.POV)" } | Group-Object | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Count)" }); One = @($one | ForEach-Object { "$($_.POV)" } | Select-Object -Unique) ; K = $K }
            }
            $r.All | Should -Be @(@($r.K | ForEach-Object { "$_=2" }) + 'situations=1' | Sort-Object)
            $r.One | Should -Be @($r.K[1])
        }
        It 'Build-PolarityDirectionalPairs names the node''s camp, and none for a situation' {
            $r = script:Invoke-ForTopic -Pack:$Pack { param($K, $P)
                $gated = [System.Collections.Generic.List[PSObject]]::new()
                foreach ($id in "$($P[1])-beliefs-001", 'sit-001') { $gated.Add([pscustomobject]@{ KeyPoint = [pscustomobject]@{ verbatim = 'v' }; NodeId = $id; POV = $K[0] }) }
                $map = @{}; for ($i = 0; $i -lt 3; $i++) { $map[$P[$i]] = $K[$i] }
                @((Build-PolarityDirectionalPairs -Gated $gated -NodeTextById @{} -PovByPrefix $map -RepNames @('verbatim')).Pairs | ForEach-Object { $_.NodePov }) + $K[1]
            }
            $r[0] | Should -BeExactly $r[2]
            $r[1] | Should -BeExactly ''
        }
        It 'Repair-IdShapedSuggestedLabel replaces a label shaped like one of the topic''s ids, not another topic''s' {
            $r = script:Invoke-ForTopic -Pack:$Pack { param($K, $P)
                $other = if ($P[0] -eq 'acc') { 'bld' } else { 'acc' }
                $c = @("$($P[0])-beliefs-001", "$($P[2])-intentions-12", 'sit-004', 'cc-009', 'pol-001', "$other-beliefs-001", 'free text') | ForEach-Object { [pscustomobject]@{ concept = 'the text'; suggested_label = $_ } }
                @(Repair-IdShapedSuggestedLabel -Concepts $c -WarningAction SilentlyContinue) + @($c.suggested_label[5..6])
            }
            $r[0] | Should -Be 5
            $r[1] | Should -Match '^(bld|acc)-beliefs-001$'
            $r[2] | Should -BeExactly 'free text'
        }
    }

    Context 'the camp-bridge filter (PA ruling p/493#72)' {
        It 'runs for the AI topic: a bridging point of an untagged camp is dropped, counted, and leaves the totals: <Name>' -ForEach @(@{ Name = 'Invoke-POVSummary' }, @{ Name = 'Invoke-BatchSummary' }) {
            $r = script:Invoke-InWorld $Name $script:AiCamps -ExtraPoint 'Skeptics would reject this approach.' -Tags 'accelerationist'
            $r.Summary.model_info.camp_bridge_dropped | Should -Be 1
            $r.Summary.model_info.camp_bridge_trimmed | Should -Be 0
            @($r.Summary.pov_summaries.safetyist.key_points).Count | Should -Be 1
            $r.Metadata.total_facts | Should -Be 4
        }
        It 'is not applied for another topic: the point stays, both counters are null (never 0), and one WARN says so: <Name>' -ForEach @(@{ Name = 'Invoke-POVSummary' }, @{ Name = 'Invoke-BatchSummary' }) {
            $r = script:Invoke-InWorld $Name $script:PackCamps -Pack -ExtraPoint 'Skeptics would reject this approach.' -Tags 'builder'
            foreach ($f in 'camp_bridge_dropped', 'camp_bridge_trimmed') {
                $r.Summary.model_info.PSObject.Properties[$f] | Should -Not -BeNullOrEmpty -Because "$f is recorded"
                $r.Summary.model_info.$f | Should -BeNullOrEmpty
            }
            @($r.Summary.pov_summaries.steward.key_points).Count | Should -Be 2
            $r.Metadata.total_facts | Should -Be 5
            $said = @($r.Records | Where-Object { $_ -is [System.Management.Automation.WarningRecord] -and $_.Message -like '*camp-bridge filter not applied*' })
            $said.Count | Should -Be 1
            $said[0].Message | Should -BeLike "*'tidal-power'*"
            @($r.Records | Where-Object { "$_" -like '*camp-bridge:*' }).Count | Should -Be 0
        }
        It 'is said once for a topic, not once per document' {
            $said = script:Invoke-ForTopic -Pack { param($K)
                $s = [pscustomobject]@{ pov_summaries = [pscustomobject]@{} }
                $out = @(foreach ($d in 'a', 'b') { Invoke-SummaryCampBridgeFilter -SummaryObject $s -ThisDocId $d -PovTags $K[0] 3>&1 })
                @{ Warned = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count; Nulls = @($out | Where-Object { $null -eq $_ }).Count }
            }
            $said.Warned | Should -Be 1
            $said.Nulls | Should -Be 2
        }
    }
}
