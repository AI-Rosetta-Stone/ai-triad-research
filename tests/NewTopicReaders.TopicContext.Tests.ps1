# Tag: unit (t/2798 slice 1, platform separation phase 3 A)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The five taxonomy-reading commands of the New Topic flow (Get-TaxonomyHealth, Get-IngestionPriority, Get-TopicFrequency, Find-SituationCandidates,
    Invoke-TaxonomyProposal) take their camps from the active topic.
.DESCRIPTION
    One small world (taxonomy, edges, embeddings, summaries, sources) is written twice: under the built-in AI topic, and under fixture pack-a (tidal-power), whose
    Steward camp keeps its taxonomy in steward-camp.json. Each command runs on both.
      - The AI transcript equals a golden in tests/fixtures/new-topic-readers/, recorded on the code BEFORE t/2798.
      - The pack transcript, with the pack's camp names and prefixes written as the AI ones, equals the SAME golden.
    A transcript is every host line, warning, prompt and returned value as a sorted list of lines (hash tables have no fixed order), with runs of spaces collapsed.
    Regenerate with $env:NEWTOPIC_REGEN_GOLDEN = '1', only for a deliberate change to the AI topic's output.
#>

BeforeDiscovery {
    $script:Commands = @(
        @{ Name = 'Get-TaxonomyHealth';       Params = @{ GraphMode = $true; Detailed = $true; PassThru = $true } }
        @{ Name = 'Get-IngestionPriority';    Params = @{ NoAI = $true; TopN = 50 } }
        @{ Name = 'Get-TopicFrequency';       Params = @{ NoAI = $true; TopN = 20; IncludeFactualClaims = $true } }
        @{ Name = 'Find-SituationCandidates'; Params = @{ NoAI = $true; NoNLI = $true } }
        @{ Name = 'Invoke-TaxonomyProposal';  Params = @{ Model = 'gemini-3.6-flash' } }
    )
}

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:GoldenDir = Join-Path $PSScriptRoot 'fixtures' 'new-topic-readers'
    $script:PackA = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a' 'topic.json'
    $script:Utf8 = [System.Text.UTF8Encoding]::new($false)
    $script:SavedTaxonomy = InModuleScope AITriad { $script:TaxonomyData }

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

    function script:Write-FixtureJson([string]$Path, $Object) {
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
        [System.IO.File]::WriteAllText($Path, ($Object | ConvertTo-Json -Depth 20), $script:Utf8)
    }

    # Writes the world under a new root and loads its taxonomy into the module, keyed by file name as the module's own loader does.
    function script:New-World($Camps, [switch]$Pack) {
        $root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach ($d in 'taxonomy/Origin', 'conflicts', 'summaries', 'sources') { [void][System.IO.Directory]::CreateDirectory((Join-Path $root $d)) }
        if ($Pack) { Copy-Item -LiteralPath $script:PackA -Destination (Join-Path $root 'topic.json') }
        $tax = Join-Path $root 'taxonomy' 'Origin'
        $a, $b, $c = $Camps.Prefix
        $node = { param($Id, $Cat, $Parent, $Aph) $n = [ordered]@{ id = $Id; category = $Cat; label = "Label $Id"; description = "A long enough description of the node $Id."; parent_id = $Parent; children = @(); situation_refs = @() }
            if ($Aph) { $n.graph_attributes = @{ aphorism = 'Said briefly.' } }; $n }
        # Ten POV nodes, no more: the health lists keep ten, and which tied node falls off the end follows hash-table order.
        # Camp 1 has 4 Beliefs against 1 and 1, an imbalance above every threshold; its first node has a child. One node in each camp has no aphorism.
        $nodes = @{
            0 = @((& $node "$a-beliefs-001" 'Beliefs' $null $true), (& $node "$a-beliefs-002" 'Beliefs' "$a-beliefs-001" $true), (& $node "$a-beliefs-003" 'Beliefs' $null $true), (& $node "$a-beliefs-004" 'Beliefs' $null $true),
                (& $node "$a-desires-001" 'Desires' $null $false))
            1 = @((& $node "$b-beliefs-001" 'Beliefs' $null $true), (& $node "$b-desires-001" 'Desires' $null $false))
            2 = @((& $node "$c-beliefs-001" 'Beliefs' $null $true), (& $node "$c-desires-001" 'Desires' $null $false), (& $node "$c-intentions-001" 'Intentions' $null $true))
        }
        for ($i = 0; $i -lt 3; $i++) { script:Write-FixtureJson (Join-Path $tax $Camps[$i].File) ([ordered]@{ pov = $Camps[$i].Key; nodes = $nodes[$i] }) }
        # sit-001 already interprets the pair b-desires/c-desires, so Find-SituationCandidates must skip that pair.
        script:Write-FixtureJson (Join-Path $tax 'situations.json') ([ordered]@{ nodes = @(
                    [ordered]@{ id = 'sit-001'; label = 'A situation'; description = 'A linked situation.'; linked_nodes = @("$b-desires-001", "$c-desires-001") }
                    [ordered]@{ id = 'sit-002'; label = 'An orphan situation'; description = 'Not cited.'; linked_nodes = @() }) })
        script:Write-FixtureJson (Join-Path $tax 'embeddings.json') ([ordered]@{ nodes = [ordered]@{
                    "$a-beliefs-001" = @{ pov = $Camps[0].Key; vector = @(1.0, 0.0, 0.0) }; "$b-beliefs-001" = @{ pov = $Camps[1].Key; vector = @(0.9, 0.435889894, 0.0) }
                    "$b-desires-001" = @{ pov = $Camps[1].Key; vector = @(0.0, 0.0, 1.0) }; "$c-desires-001" = @{ pov = $Camps[2].Key; vector = @(0.0, 0.2, 0.979795897) } } })
        $edge = { param($S, $T, $Type) [ordered]@{ source = $S; target = $T; type = $Type; status = 'approved' } }
        script:Write-FixtureJson (Join-Path $tax 'edges.json') ([ordered]@{ edges = @(
                    (& $edge "$a-beliefs-001" "$a-beliefs-002" 'SUPPORTS'), (& $edge "$a-beliefs-002" "$a-beliefs-003" 'SUPPORTS'), (& $edge "$a-beliefs-003" "$a-beliefs-001" 'CONTRADICTS')
                    (& $edge "$b-beliefs-001" "$b-desires-001" 'SUPPORTS'), (& $edge "$c-beliefs-001" "$a-beliefs-001" 'CONTRADICTS')) })
        $kp = { param($Id, $Stance) [ordered]@{ taxonomy_node_id = $Id; stance = $Stance; point = "On $Id" } }
        $unmapped = @([ordered]@{ concept = 'An unmapped concept'; suggested_pov = $Camps[1].Key; suggested_category = 'Beliefs'; reason = 'new' })
        for ($i = 1; $i -le 3; $i++) {
            $pov = [ordered]@{
                ($Camps[0].Key) = @{ key_points = @((& $kp "$a-beliefs-001" $(if ($i -eq 1) { 'aligned' } else { 'opposed' }))) }
                ($Camps[1].Key) = @{ key_points = @(if ($i -le 2) { & $kp "$b-beliefs-001" 'aligned' }) }
                ($Camps[2].Key) = @{ key_points = @(if ($i -eq 1) { & $kp "$c-beliefs-001" 'opposed' }) }
            }
            script:Write-FixtureJson (Join-Path $root 'summaries' "doc-$i.json") ([ordered]@{ doc_id = "doc-$i"; pov_summaries = $pov; unmapped_concepts = $unmapped
                    factual_claims = @([ordered]@{ claim = "claim $i"; linked_taxonomy_nodes = @("$c-intentions-001") }) })
            script:Write-FixtureJson (Join-Path $root 'sources' "doc-$i" 'metadata.json') ([ordered]@{ id = "doc-$i"; pov_tags = @($Camps[0].Key) })
        }
        $env:AI_TRIAD_DATA_ROOT = $root
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $root 'sources'
        $data = @{}
        foreach ($f in @($Camps.File) + 'situations.json') { $data[[System.IO.Path]::GetFileNameWithoutExtension($f).ToLower()] = Get-Content -Raw (Join-Path $tax $f) | ConvertFrom-Json }
        InModuleScope AITriad -Parameters @{ D = $data } { param($D)
            $script:TaxonomyData = $D
            $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
        }
        $root
    }

    # Every scalar under a value, one "path = value" line each, so the order of a hash table's keys never shows.
    function script:Get-ValueLine($Value, [string]$Path) {
        if ($null -eq $Value) { return "$Path = <null>" }
        # First: a string or number that came through a pipeline is wrapped, and a wrapped value also answers to [pscustomobject].
        if ($Value -is [string] -or $Value -is [valuetype]) { return "$Path = $([string]::Format([cultureinfo]::InvariantCulture, '{0}', $Value))" }
        if ($Value -is [System.Collections.IDictionary]) { foreach ($k in $Value.Keys) { script:Get-ValueLine $Value[$k] "$Path.$k" }; return }
        if ($Value -is [pscustomobject]) { foreach ($p in $Value.PSObject.Properties) { script:Get-ValueLine $p.Value "$Path.$($p.Name)" }; return }
        if ($Value -is [System.Collections.IEnumerable]) { foreach ($i in $Value) { script:Get-ValueLine $i "$Path[]" }; return }
        "$Path = $([string]::Format([cultureinfo]::InvariantCulture, '{0}', $Value))"
    }

    function script:Get-Transcript([string]$Command, [hashtable]$Params, $Camps, [switch]$Pack) {
        $root = script:New-World $Camps -Pack:$Pack
        $script:Prompts = [System.Collections.Generic.List[string]]::new()
        $script:Response = [ordered]@{ proposals = @(
                [ordered]@{ action = 'NEW'; suggested_id = "$($Camps[1].Prefix)-beliefs-009"; label = 'A new node'; pov = $Camps[1].Key; category = 'Beliefs'; description = 'New.'; rationale = 'r' }
                [ordered]@{ action = 'NEW'; suggested_id = 'sit-009'; label = 'A new situation'; pov = 'situations'; category = $null; description = 'New.'; rationale = 'r' }
                [ordered]@{ action = 'NEW'; suggested_id = 'zzz-beliefs-001'; label = 'Nobody'; pov = 'nobody'; category = 'Beliefs'; description = 'New.'; rationale = 'r' }) } | ConvertTo-Json -Depth 10
        Mock Get-Prompt -ModuleName AITriad { 'STUB PROMPT' }
        # The summary check (t/3960) makes its own call; it has its own tests, and the recorded transcripts predate it.
        Mock Invoke-SummaryFidelityCheck -ModuleName AITriad { @{ Block = $null; Results = @() } }
        Mock Get-TextEmbedding -ModuleName AITriad { $null }   # no Python model: the unmapped concept stays unmapped
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $true; Backend = 'stub'; EnvHint = 'STUB' } }
        Mock Invoke-AIApi -ModuleName AITriad { $script:Prompts.Add([string]$Prompt); [pscustomobject]@{ Text = $script:Response; Backend = 'stub' } }
        $p = $Params.Clone()
        if ($Command -eq 'Invoke-TaxonomyProposal') { $p.RepoRoot = $root }
        $records = @(& $Command @p 3>&1 6>&1)
        $lines = [System.Collections.Generic.List[string]]::new()
        foreach ($r in $records) {
            if ($r -is [System.Management.Automation.InformationRecord]) { $lines.Add("host: $($r.MessageData)") }
            elseif ($r -is [System.Management.Automation.WarningRecord]) {
                # Only the AI run has no topic.json; the reader says so once per process and data root, whichever command reads first.
                if ($r.Message -notlike 'topic.json not found at*') { $lines.Add("warning: $($r.Message)") }
            }
            else { foreach ($l in @(script:Get-ValueLine $r 'out')) { $lines.Add($l) } }
        }
        # The prompt's JSON has hash-table order inside a line, so it is pinned as its sorted words.
        foreach ($t in $script:Prompts) { foreach ($w in ($t -split '[^\w.-]+')) { if ($w) { $lines.Add("prompt word: $w") } } }
        foreach ($f in @(Get-ChildItem -LiteralPath $root -Recurse -File -Filter 'proposal-*.json')) {
            foreach ($l in @(script:Get-ValueLine (Get-Content -Raw -LiteralPath $f.FullName | ConvertFrom-Json) 'file')) { $lines.Add($l) }
        }
        $text = ($lines -join "`n").Replace($root, '<ROOT>').Replace($root.Replace('\', '/'), '<ROOT>')
        for ($i = 0; $i -lt 3; $i++) {
            $text = $text.Replace($Camps[$i].Key.ToUpperInvariant(), $script:AiCamps[$i].Key.ToUpperInvariant()).Replace($Camps[$i].Key, $script:AiCamps[$i].Key).Replace("$($Camps[$i].Prefix)-", "$($script:AiCamps[$i].Prefix)-")
        }
        # The proposal file names its own topic (t/2975); checked here to be the pack's, then compared as the AI one.
        if ($Pack) { $text = $text.Replace("file.topic_id = $((Get-Content -Raw -LiteralPath $script:PackA | ConvertFrom-Json).topic.id)", 'file.topic_id = ai-policy') }
        # Out of the comparison: times, camp colours (each topic has its own), path separators, and gap numbers (they follow hash-table order).
        $text = $text.Replace('\', '/') -replace '(?m)^(\S*generated_at) = .*$', '$1 = <TIME>' -replace '\x1b\[[0-9;]*m', '' -replace '\d{4}-\d\d-\d\d[T ]\d\d:\d\d\S*', '<TIME>' -replace 'proposal-\d{8}-\d{6}', 'proposal-<TIME>' -replace 'gap-\d+', 'gap-N' -replace '\d+ chars \(~\d+ tokens', 'N chars (~N tokens' -replace '[ \t]+', ' '
        $sorted = [string[]]@($text -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        [System.Array]::Sort($sorted, [System.StringComparer]::Ordinal)
        $sorted
    }
}

AfterAll {
    InModuleScope AITriad -Parameters @{ T = $script:SavedTaxonomy } { param($T) $script:TaxonomyData = $T; $script:TopicManifestReadCache = @{} }
    Exit-IsolatedDataRoot
}

Describe 'the New Topic flow''s taxonomy readers follow the active topic (t/2798 slice 1)' -Tag 'unit' {
    AfterEach {
        $env:AI_TRIAD_DATA_ROOT = $script:IsoRoot
        $env:AI_TRIAD_SOURCES_ROOT = Join-Path $script:IsoRoot 'sources'
    }

    It 'the AI topic is unchanged: <Name>' -ForEach $script:Commands {
        $got = script:Get-Transcript $Name $Params $script:AiCamps
        $path = Join-Path $script:GoldenDir "$Name.txt"
        if ($env:NEWTOPIC_REGEN_GOLDEN -eq '1') {
            [void][System.IO.Directory]::CreateDirectory($script:GoldenDir)
            [System.IO.File]::WriteAllText($path, (($got -join "`n") + "`n"), $script:Utf8)
        }
        $got | Should -Be @([System.IO.File]::ReadAllLines($path))
    }

    It 'pack-a gives the same answer for its own camps: <Name>' -ForEach $script:Commands {
        $got = script:Get-Transcript $Name $Params $script:PackCamps -Pack
        $got | Should -Be @([System.IO.File]::ReadAllLines((Join-Path $script:GoldenDir "$Name.txt")))
    }

    Context 'Get-TopicTaxonomyEntryMap' {
        BeforeAll {
            # Runs it with pack-a's or pack-b's topic.json and the given TaxonomyData keys; returns the buckets, the entry each got, and the warnings.
            function script:Get-MapFor([string]$PackName, [string[]]$Loaded, [switch]$CampsOnly) {
                $root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
                [void][System.IO.Directory]::CreateDirectory($root)
                Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' $PackName 'topic.json') -Destination $root
                $env:AI_TRIAD_DATA_ROOT = $root
                InModuleScope AITriad -Parameters @{ L = $Loaded; C = [bool]$CampsOnly } { param($L, $C)
                    $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
                    $script:TaxonomyData = @{}
                    foreach ($k in $L) { $script:TaxonomyData[$k] = [pscustomobject]@{ from = $k; nodes = @() } }
                    $w = $null
                    $map = Get-TopicTaxonomyEntryMap -CampsOnly:$C -WarningVariable w -WarningAction SilentlyContinue
                    $null = Get-TopicTaxonomyEntryMap -CampsOnly:$C -WarningVariable +w -WarningAction SilentlyContinue   # a second call says nothing new
                    @{ Pairs = @(foreach ($k in $map.Keys) { "$k=$($map[$k].from)" }); Warnings = @($w | ForEach-Object { [string]$_ }) }
                }
            }
        }
        It 'finds a camp by its file, not its key, and the situations by the manifest''s file, in manifest order' {
            (script:Get-MapFor 'pack-a' @('witness', 'steward-camp', 'situations', 'builder')).Pairs | Should -Be @('builder=builder', 'steward=steward-camp', 'witness=witness', 'situations=situations')
            (script:Get-MapFor 'pack-b' @('grower', 'broker', 'critic', 'contested')).Pairs | Should -Be @('grower=grower', 'broker=broker', 'critic=critic', 'situations=contested')
        }
        It '-CampsOnly leaves the situations out' {
            (script:Get-MapFor 'pack-b' @('grower', 'broker', 'critic', 'contested') -CampsOnly).Pairs | Should -Be @('grower=grower', 'broker=broker', 'critic=critic')
        }
        It 'leaves out a bucket whose file is not loaded, and names each one in a single WARN' {
            $r = script:Get-MapFor 'pack-a' @('builder', 'situations')
            $r.Pairs | Should -Be @('builder=builder', 'situations=situations')
            $r.Warnings.Count | Should -Be 1
            $r.Warnings[0] | Should -BeLike '*not loaded for: steward (steward-camp.json), witness (witness.json).*'
        }
        It 'WARNs, naming both sides, when taxonomy is loaded but none of it is the topic''s; an empty cache does not warn' {
            $r = script:Get-MapFor 'pack-a' @('skeptic', 'accelerationist')
            $r.Pairs.Count | Should -Be 0
            $r.Warnings.Count | Should -Be 1
            $r.Warnings[0] | Should -BeLike '*builder (builder.json), steward (steward-camp.json), witness (witness.json), situations (situations.json)*Loaded: accelerationist, skeptic.*'
            (script:Get-MapFor 'pack-a' @()).Warnings.Count | Should -Be 0
        }
    }
}
