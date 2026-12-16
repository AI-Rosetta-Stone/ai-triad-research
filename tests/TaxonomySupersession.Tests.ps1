# Tag: supersession (t/4356 PR A, mirrors t/4354; t/4877 extends parity to situation nodes, mirrors t/4872)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# The PowerShell supersession reader (scripts/AITriad/Private/TaxonomySupersession.ps1). The index is asserted
# against tests/fixtures/supersession-cases.json, which lib/debate/supersession.fixture.test.ts runs through TS
# buildSupersessionIndex (TL t/4356#7: one shared fixture, not a mirror).

BeforeDiscovery {
    $script:Cases = @((Get-Content -Raw -Path (Join-Path $PSScriptRoot 'fixtures' 'supersession-cases.json') | ConvertFrom-Json -AsHashtable).cases)
}

BeforeAll {
    # t/2238: this file mocks the data-path functions (Get-TaxonomyDir), so it works in a throwaway data root and proves it.
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot

    # Loads a fake POV cache (no disk), runs the real split, and pins the freshness cooldown so
    # Assert-TaxonomyCacheFresh doesn't reload the real data repo over it.
    function script:Set-FakeTaxonomy([hashtable]$Povs) {
        InModuleScope AITriad -Parameters @{ P = $Povs } {
            param($P)
            $script:TaxonomyData = @{}
            foreach ($k in $P.Keys) { $script:TaxonomyData[$k] = [pscustomobject]@{ nodes = @($P[$k] | ForEach-Object { [pscustomobject]$_ }) } }
            $script:TaxonomyCacheLastCheck = [DateTime]::UtcNow.AddHours(1)
            Update-TaxonomySupersessionCache 3>$null
        }
    }
    function script:N([string]$Id, [string]$By) { $h = [ordered]@{ id = $Id; label = "L $Id"; description = "D $Id" }; if ($By) { $h.superseded_by = $By }; $h }
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'New-TaxonomySupersessionIndex: shared fixture' -Tag 'supersession' {
    It '<id>' -ForEach $script:Cases {
        $r = InModuleScope AITriad -Parameters @{ C = $_ } {
            param($C)
            $warnings = [System.Collections.Generic.List[string]]::new()
            $nodes = @($C.nodes | ForEach-Object { [pscustomobject]$_ })
            $idx = New-TaxonomySupersessionIndex -Nodes $nodes -Warn { param($m) $warnings.Add($m) }
            $resolved = [ordered]@{}
            foreach ($k in $C.resolve.Keys) { $n = Resolve-TaxonomyNode -Index $idx -Id $k; $resolved[$k] = if ($n) { [string]$n.id } else { $null } }
            [pscustomobject]@{
                Selectable = [string[]]@((Select-SelectableTaxonomyNode -Nodes $nodes) | ForEach-Object id)
                Superseded = [string[]]@($idx.SupersededIds | Sort-Object)
                Resolved   = $resolved
                WarnKinds  = [string[]]@($warnings | ForEach-Object { if ($_ -match 'cycle') { 'cycle' } elseif ($_ -match 'different node kind') { 'cross_kind' } elseif ($_ -match 'not found') { 'dangling' } else { 'chain' } } | Sort-Object -Unique)
            }
        }
        $r.Selectable | Should -Be ([string[]]@($selectable))
        $r.Superseded | Should -Be ([string[]]@($superseded | Sort-Object))
        foreach ($k in $resolve.Keys) { $r.Resolved[$k] | Should -Be $resolve[$k] -Because "resolve($k)" }
        $r.WarnKinds | Should -Be ([string[]]@($warn_kinds | Sort-Object))
    }

    It 'never throws on an empty node list' {
        InModuleScope AITriad { (New-TaxonomySupersessionIndex -Nodes @()).SupersededIds.Count } | Should -Be 0
    }
}

Describe 'Module cache: selection vs lookup (AC1)' -Tag 'supersession' {
    BeforeAll {
        Set-FakeTaxonomy @{
            accelerationist = @((N 'acc-beliefs-001' 'acc-beliefs-002'), (N 'acc-beliefs-002'))
            safetyist       = @((N 'saf-beliefs-001'))
            skeptic         = @((N 'skp-beliefs-001'))
            situations      = @((N 'sit-001' 'sit-002'), (N 'sit-002'))
        }
    }

    It 'leaves a superseded node out of selection' {
        @(Get-Tax -POV accelerationist | ForEach-Object Id) | Should -Be @('acc-beliefs-002')
        InModuleScope AITriad { @($script:TaxonomyData['accelerationist'].nodes | ForEach-Object id) } | Should -Be @('acc-beliefs-002')
    }

    It 'returns the stored superseded node by exact id' {
        $n = InModuleScope AITriad { Get-TaxonomyNodeById -Id 'acc-beliefs-001' }
        $n.id | Should -BeExactly 'acc-beliefs-001'
        $n.superseded_by | Should -BeExactly 'acc-beliefs-002'
        @(Get-Tax -Id 'acc-beliefs-001' | ForEach-Object Id) | Should -Be @('acc-beliefs-001')
    }

    It 'resolves a superseded id to its survivor' {
        (InModuleScope AITriad { Get-TaxonomyNodeById -Id 'acc-beliefs-001' -Resolve }).id | Should -BeExactly 'acc-beliefs-002'
    }

    It 'keeps a wildcard -Id to selectable nodes, and -IncludeSuperseded returns every node' {
        @(Get-Tax -Id 'acc-*' | ForEach-Object Id) | Should -Be @('acc-beliefs-002')
        @(Get-Tax -POV accelerationist -IncludeSuperseded | ForEach-Object Id) | Should -Be @('acc-beliefs-001', 'acc-beliefs-002')
    }

    It 'filters a superseded situation the same way as a POV node (t/4877, mirrors t/4872)' {
        @(Get-Tax -POV situations | ForEach-Object Id) | Should -Be @('sit-002')
        InModuleScope AITriad { @($script:TaxonomyData['situations'].nodes | ForEach-Object id) } | Should -Be @('sit-002')
    }

    It 'returns the stored superseded situation by exact id, and resolves it to its survivor' {
        $n = InModuleScope AITriad { Get-TaxonomyNodeById -Id 'sit-001' }
        $n.id | Should -BeExactly 'sit-001'
        $n.superseded_by | Should -BeExactly 'sit-002'
        (InModuleScope AITriad { Get-TaxonomyNodeById -Id 'sit-001' -Resolve }).id | Should -BeExactly 'sit-002'
    }

    It 'returns $null for an unknown id' {
        InModuleScope AITriad { Get-TaxonomyNodeById -Id 'acc-beliefs-999' } | Should -BeNullOrEmpty
    }
}

Describe 'The selectable keys come from the active topic, not a literal list (t/1973)' -Tag 'supersession' {
    It 'defaults to the built-in pack: the three camp files and situations' {
        InModuleScope AITriad { Get-SupersessionSelectableKeys } | Should -Be @('accelerationist', 'safetyist', 'skeptic', 'situations')
    }

    It 'follows the topic: a camp file the topic names takes part, one it does not name passes through whole' {
        InModuleScope AITriad {
            Mock Get-TopicTaxonomyFileList { @('Alpha.json', 'beta.json', 'places.json') }
            Get-SupersessionSelectableKeys | Should -Be @('alpha', 'beta', 'places')
            $nodes = @([pscustomobject]@{ id = 'a-1'; superseded_by = 'a-2' }, [pscustomobject]@{ id = 'a-2' })
            @(Select-SelectableTaxonomyNode -Nodes $nodes -Pov 'alpha.json').Count | Should -Be 1
            @(Select-SelectableTaxonomyNode -Nodes $nodes -Pov 'accelerationist').Count | Should -Be 2 -Because 'not a file of this topic'
            $doc = [pscustomobject]@{ nodes = $nodes }
            Set-TaxonomyDocumentSelectable -Document $doc -Name 'places.json'
            @($doc.nodes).Count | Should -Be 1
        }
    }
}

Describe 'Every call site follows the renamed topic (t/1973 slice 16)' -Tag 'supersession' {
    # A topic whose taxonomy files are Alpha.json, beta.json and places.json (mixed case on purpose). 'gamma' is a stray file the topic does not name.
    BeforeAll {
        Mock Get-TopicTaxonomyFileList -ModuleName AITriad { @('Alpha.json', 'beta.json', 'places.json') }
        InModuleScope AITriad {
            function N2([string]$Id, [string]$By) { $h = [ordered]@{ id = $Id; label = "L $Id"; description = "D $Id" }; if ($By) { $h.superseded_by = $By }; [pscustomobject]$h }
            $script:TaxonomyData = @{
                alpha  = [pscustomobject]@{ nodes = @((N2 'a-1' 'a-2'), (N2 'a-2'), (N2 'a-3' 'a-2')) }
                beta   = [pscustomobject]@{ nodes = @((N2 'b-1' 'b-2'), (N2 'b-2')) }
                places = [pscustomobject]@{ nodes = @((N2 'p-1' 'p-2'), (N2 'p-2')) }
                gamma  = [pscustomobject]@{ nodes = @((N2 'g-1' 'g-2'), (N2 'g-2')) }
            }
            $script:TaxonomyCacheLastCheck = [DateTime]::UtcNow.AddHours(1)
            Update-TaxonomySupersessionCache 3>$null
        }
    }

    It 'the keys are the topic files, lower-cased' {
        (InModuleScope AITriad { @(Get-SupersessionSelectableKeys) -join ',' }) | Should -BeExactly 'alpha,beta,places'
    }

    It 'Update-TaxonomySupersessionCache narrows every file the topic names and leaves the stray one whole' {
        InModuleScope AITriad {
            ($script:TaxonomyData['alpha'].nodes | ForEach-Object id) -join ',' | Should -BeExactly 'a-2'
            ($script:TaxonomyData['beta'].nodes | ForEach-Object id) -join ',' | Should -BeExactly 'b-2'
            ($script:TaxonomyData['places'].nodes | ForEach-Object id) -join ',' | Should -BeExactly 'p-2'
            ($script:TaxonomyData['gamma'].nodes | ForEach-Object id) -join ',' | Should -BeExactly 'g-1,g-2'
            (@($script:TaxonomyAllNodesByPov.Keys) | Sort-Object) -join ',' | Should -BeExactly 'alpha,beta,places'
        }
    }

    It 'Get-TaxonomyNodeById finds a stray file''s node through the fallback, and a topic file''s superseded node through the index' {
        InModuleScope AITriad {
            (Get-TaxonomyNodeById -Id 'g-1').id | Should -BeExactly 'g-1'
            (Get-TaxonomyNodeById -Id 'b-1').id | Should -BeExactly 'b-1'
            (Get-TaxonomyNodeById -Id 'b-1' -Resolve).id | Should -BeExactly 'b-2'
            Get-TaxonomyNodeById -Id 'nope-1' | Should -BeNullOrEmpty
        }
    }

    It 'Set-TaxonomyDocumentSelectable filters the topic''s files in any case and leaves a stray file whole' {
        InModuleScope AITriad {
            foreach ($name in 'Alpha.json', 'BETA.JSON', 'places') {
                $doc = [pscustomobject]@{ nodes = @([pscustomobject]@{ id = 'x-1'; superseded_by = 'x-2' }, [pscustomobject]@{ id = 'x-2' }) }
                Set-TaxonomyDocumentSelectable -Document $doc -Name $name
                @($doc.nodes).Count | Should -Be 1 -Because $name
            }
            $doc = [pscustomobject]@{ nodes = @([pscustomobject]@{ id = 'x-1'; superseded_by = 'x-2' }, [pscustomobject]@{ id = 'x-2' }) }
            Set-TaxonomyDocumentSelectable -Document $doc -Name 'gamma.json'
            @($doc.nodes).Count | Should -Be 2
        }
    }

    It 'Select-SelectableTaxonomyNode -Pov filters the topic''s files in any case and leaves a stray file whole' {
        InModuleScope AITriad {
            $nodes = @([pscustomobject]@{ id = 'x-1'; superseded_by = 'x-2' }, [pscustomobject]@{ id = 'x-2' })
            foreach ($pov in 'ALPHA.json', 'beta', 'Places.json') { @(Select-SelectableTaxonomyNode -Nodes $nodes -Pov $pov).Count | Should -Be 1 -Because $pov }
            @(Select-SelectableTaxonomyNode -Nodes $nodes -Pov 'gamma.json').Count | Should -Be 2
        }
    }

    It 'Get-Tax with exact and wildcard ids skips superseded nodes of every topic file, and keeps the stray file''s' {
        InModuleScope AITriad {
            (@(Get-Tax -Id 'a-1', 'a-*', 'b-*', 'p-*', 'g-*') | ForEach-Object Id) -join ',' | Should -BeExactly 'a-1,a-2,b-2,g-1,g-2,p-2'
        }
    }

    It 'Read-PovTaxonomyNodes -Selectable filters only a file the topic names' {
        $dir = Join-Path $TestDrive 'rp'
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        foreach ($f in 'accelerationist', 'skeptic') {
            '{"nodes":[{"id":"x-1","superseded_by":"x-2"},{"id":"x-2"}]}' | Set-Content -LiteralPath (Join-Path $dir "$f.json")
        }
        # The topic names skeptic.json only, so accelerationist is a file this topic does not name.
        Mock Get-TopicTaxonomyFileList -ModuleName AITriad { @('skeptic.json') }
        Mock Get-TaxonomyDir -ModuleName AITriad { param([string]$ChildPath) Join-Path $script:RpDir $ChildPath }
        $script:RpDir = $dir
        InModuleScope AITriad {
            $kept = Read-PovTaxonomyNodes -Pov skeptic -Selectable; $kept.Count | Should -Be 1; $kept[0].id | Should -BeExactly 'x-2'
            $whole = Read-PovTaxonomyNodes -Pov accelerationist -Selectable; $whole.Count | Should -Be 2
        }
    }

    It 'a manifest read that throws at load (broken install) warns, builds an empty index, and does not throw' {
        Mock Get-TopicTaxonomyFileList -ModuleName AITriad { throw 'the topic schema file is missing from this installation' }
        InModuleScope AITriad {
            $w = @()
            { Update-TaxonomySupersessionCache -WarningVariable w -WarningAction SilentlyContinue } | Should -Not -Throw
            Update-TaxonomySupersessionCache -WarningVariable w -WarningAction SilentlyContinue
            ($w -join ' ') | Should -Match 'NOT filtered.*fallback'
            ($w -join ' ') | Should -Match 'topic schema file is missing'
            $script:TaxonomySupersession.SupersededIds.Count | Should -Be 0
            ($script:TaxonomyData['alpha'].nodes | ForEach-Object id) -join ',' | Should -BeExactly 'a-2' -Because 'the nodes already narrowed are untouched'
        }
    }
}

Describe 'Cross-kind supersession (t/4877, mirrors t/4872 cross_kind walk-end)' -Tag 'supersession' {
    BeforeAll {
        # Build the cache ourselves (not via script:Set-FakeTaxonomy, which swallows warnings with
        # 3>$null) so the cross-kind WARN -- emitted once, at cache-build time, not on every
        # Get-TaxonomyNodeById -Resolve read of the already-built cache -- is captured for assertion.
        InModuleScope AITriad -Parameters @{ P = @{
                accelerationist = @((N 'acc-beliefs-001' 'sit-900'), (N 'acc-beliefs-002'))
                safetyist       = @((N 'saf-beliefs-001'))
                skeptic         = @((N 'skp-beliefs-001'))
                situations      = @((N 'sit-900' 'acc-beliefs-002'), (N 'sit-901'))
            } } {
            param($P)
            $script:TaxonomyData = @{}
            foreach ($k in $P.Keys) { $script:TaxonomyData[$k] = [pscustomobject]@{ nodes = @($P[$k] | ForEach-Object { [pscustomobject]$_ }) } }
            $script:TaxonomyCacheLastCheck = [DateTime]::UtcNow.AddHours(1)
        }
        $null = InModuleScope AITriad { Update-TaxonomySupersessionCache } -WarningVariable script:CrossKindWarnings
    }

    It 'WARNs once per cross-kind link at cache-build time, naming the mismatch' {
        @($script:CrossKindWarnings | Where-Object { "$_" -match 'different node kind' }).Count | Should -Be 2
    }

    It 'a POV node superseded_by a situation id never resolves to it: treated like dangling, resolves to self' {
        $resolved = InModuleScope AITriad { Get-TaxonomyNodeById -Id 'acc-beliefs-001' -Resolve }
        $resolved.id | Should -BeExactly 'acc-beliefs-001' -Because 'acc-beliefs-001 superseded_by sit-900 is cross-kind, so it never resolves to a survivor'
    }

    It 'a situation superseded_by a POV id never resolves to it: treated like dangling, resolves to self' {
        $resolved = InModuleScope AITriad { Get-TaxonomyNodeById -Id 'sit-900' -Resolve }
        $resolved.id | Should -BeExactly 'sit-900' -Because 'sit-900 superseded_by acc-beliefs-002 is cross-kind, so it never resolves to a survivor'
    }

    It 'a cross-kind-superseded node is excluded from selection (it is still superseded), but the live cross-target is unaffected' {
        @(Get-Tax -POV accelerationist | ForEach-Object Id) | Should -Be @('acc-beliefs-002')
        @(Get-Tax -POV situations | ForEach-Object Id) | Should -Be @('sit-901')
    }
}

Describe 'Default edge views skip superseded endpoints' -Tag 'supersession' {
    BeforeAll {
        Set-FakeTaxonomy @{
            accelerationist = @((N 'acc-beliefs-001' 'acc-beliefs-002'), (N 'acc-beliefs-002'))
            safetyist       = @((N 'saf-beliefs-001'))
            skeptic         = @((N 'skp-beliefs-001'))
        }
        $edges = @{ edges = @(
                @{ source = 'acc-beliefs-001'; target = 'saf-beliefs-001'; type = 'SUPPORTS'; status = 'approved'; confidence = 0.9; bidirectional = $false; rationale = 'r'; discovered_at = '2026-01-01'; model = 'm' },
                @{ source = 'acc-beliefs-002'; target = 'saf-beliefs-001'; type = 'SUPPORTS'; status = 'approved'; confidence = 0.9; bidirectional = $false; rationale = 'r'; discovered_at = '2026-01-01'; model = 'm' },
                @{ source = 'saf-beliefs-001'; target = 'skp-beliefs-001'; type = 'SUPPORTS'; status = 'approved'; confidence = 0.9; bidirectional = $false; rationale = 'r'; discovered_at = '2026-01-01'; model = 'm' }
            ) }
        $script:EdgeDir = Join-Path $TestDrive 'tax'
        New-Item -ItemType Directory -Path $script:EdgeDir -Force | Out-Null
        $edges | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $script:EdgeDir 'edges.json') -Encoding utf8NoBOM
        foreach ($pov in 'accelerationist', 'safetyist', 'skeptic') {
            $ns = InModuleScope AITriad -Parameters @{ P = $pov } { param($P) $script:TaxonomyAllNodesByPov[$P] }
            @{ nodes = @($ns) } | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $script:EdgeDir "$pov.json") -Encoding utf8NoBOM
        }
        $d = $script:EdgeDir
        Mock -ModuleName AITriad Get-TaxonomyDir { param($ChildPath) if ($ChildPath) { Join-Path $d $ChildPath } else { $d } }.GetNewClosure()
    }

    It 'Get-Edge leaves out an edge touching a superseded node' {
        @(Get-Edge | ForEach-Object { "$($_.Source)>$($_.Target)" }) | Should -Be @('acc-beliefs-002>saf-beliefs-001', 'saf-beliefs-001>skp-beliefs-001')
    }

    It 'Get-Edge -IncludeSuperseded and -Id still reach it' {
        @(Get-Edge -IncludeSuperseded).Count | Should -Be 3
        (Get-Edge -Id 'edg-00001').Source | Should -BeExactly 'acc-beliefs-001'
    }

    It 'Find-GraphPath does not walk through a superseded node' {
        (Find-GraphPath -From 'acc-beliefs-001' -To 'skp-beliefs-001' 6>$null 3>$null).path_count | Should -Be 0
        (Find-GraphPath -From 'acc-beliefs-002' -To 'skp-beliefs-001' 6>$null 3>$null).path_count | Should -BeGreaterThan 0
        (Find-GraphPath -From 'acc-beliefs-001' -To 'skp-beliefs-001' -IncludeSuperseded 6>$null 3>$null).path_count | Should -BeGreaterThan 0
    }

    It 'Read-PovTaxonomyNodes -Selectable drops superseded nodes; without it returns the file' {
        $sel = InModuleScope AITriad { Read-PovTaxonomyNodes -Pov accelerationist -Selectable }
        @($sel | ForEach-Object id) | Should -Be @('acc-beliefs-002')
        $all = InModuleScope AITriad { Read-PovTaxonomyNodes -Pov accelerationist }
        @($all | ForEach-Object id) | Should -Be @('acc-beliefs-001', 'acc-beliefs-002')
    }
}
