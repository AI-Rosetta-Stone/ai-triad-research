# Tag: unit (t/1973 slice 11, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 11: Set-TaxonomyHierarchy and Invoke-HierarchyProposal took a hard-coded camp-key -> file hashtable (accelerationist.json, safetyist.json,
    skeptic.json, situations.json). Both now read the strict manifest map (Get-TopicPovFileMap): camp keys in manifest order, then 'situations'. They write
    under the data root, so an invalid topic.json refuses (TL t/1973#3).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "hierfm-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    function script:Get-RenamedPack {
        $m = script:Get-Pack
        $names = @('red', 'blue', 'green')
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i]; $m['camps'][$i]['taxonomyFile'] = "$($names[$i]).json"; $m['camps'][$i]['label'] = $names[$i].ToUpper() }
        $m['situations']['file'] = 'rooms.json'
        $m
    }
    # One taxonomy directory holding every file the AI pack and the renamed pack name, each with an empty node list.
    function script:New-Tax {
        $d = script:New-Dir
        foreach ($f in 'accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json', 'red.json', 'blue.json', 'green.json', 'rooms.json') {
            [System.IO.File]::WriteAllText((Join-Path $d $f), '{"nodes":[]}', [System.Text.UTF8Encoding]::new($false))
        }
        $d
    }
}

AfterAll {
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    Exit-IsolatedDataRoot
}

Describe 'the camp-key to file map of the hierarchy commands (t/1973 slice 11)' -Tag 'unit' {
    Context 'Invoke-HierarchyProposal' {
        It 'characterisation and CONTEXT SWAP: it hands the manifest''s map, camp keys in order then situations, to the taxonomy loader' {
            $tax = script:New-Tax
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $out = InModuleScope AITriad -Parameters @{ T = $tax; R = $root } { param($T, $R)
                $script:Seen = $null
                Mock Get-TaxonomyDir { $T }
                Mock Resolve-HierarchyOutputDir { $T }
                Mock Import-HierarchyTaxonomy { $script:Seen = [ordered]@{} + $PovFileMap; @{} }
                Mock Import-HierarchyEmbeddingTable { @{} }
                Mock Import-HierarchyApprovedEdgeList { @() }
                $res = @{}
                $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
                Mock Get-DataRoot { $R }
                try { $null = Invoke-HierarchyProposal -DryRun 6>$null 3>$null } catch { }
                $res.New = @($script:Seen.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
                $script:Seen = $null; $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $T }   # no topic.json here: the built-in AI pack
                try { $null = Invoke-HierarchyProposal -DryRun 6>$null 3>$null } catch { }
                $res.Ai = @($script:Seen.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
                $res
            }
            $out.New | Should -Be @('red=red.json', 'blue=blue.json', 'green=green.json', 'situations=rooms.json')
            $out.Ai | Should -Be @('accelerationist=accelerationist.json', 'safetyist=safetyist.json', 'skeptic=skeptic.json', 'situations=situations.json')
        }
        It 'it REFUSES on an invalid topic.json rather than run on the built-in map' {
            $tax = script:New-Tax
            $bad = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $bad 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
            $msg = InModuleScope AITriad -Parameters @{ T = $tax; B = $bad } { param($T, $B)
                $script:TopicManifestReadCache = @{}
                Mock Get-TaxonomyDir { $T }; Mock Resolve-HierarchyOutputDir { $T }; Mock Get-DataRoot { $B }
                Mock Import-HierarchyTaxonomy { @{} }
                try { Invoke-HierarchyProposal -DryRun -ErrorAction Stop 6>$null 3>$null; 'no error' } catch { $_.Exception.Message }
            }
            $msg | Should -BeLike '*topic.json*'
        }
    }

    Context 'the helpers that take the map' {
        It 'every PovFileMap parameter of the hierarchy steps accepts an ordered dictionary (the strict map is one; a [hashtable] parameter would not bind)' {
            $r = InModuleScope AITriad {
                $names = @(Get-Command -CommandType Function | Where-Object { $_.ScriptBlock.File -like '*InvokeHierarchyProposalSteps.ps1' -and $_.Parameters.ContainsKey('PovFileMap') } | ForEach-Object { $_.Name })
                @{ Names = $names; Types = @($names | ForEach-Object { (Get-Command $_).Parameters['PovFileMap'].ParameterType.FullName } | Select-Object -Unique) }
            }
            $r.Names.Count | Should -BeGreaterThan 7
            $r.Types | Should -Be @('System.Collections.IDictionary')
        }
        It 'Find-HierarchyTaxonomyNode searches the files in the map''s order: the same id in two files returns the first file''s node' {
            $r = InModuleScope AITriad {
                $map = [ordered]@{ red = 'red.json'; blue = 'blue.json' }
                $all = @{ red = [pscustomobject]@{ nodes = @([pscustomobject]@{ id = 'x-1'; label = 'from red' }) }; blue = [pscustomobject]@{ nodes = @([pscustomobject]@{ id = 'x-1'; label = 'from blue' }) } }
                $rev = [ordered]@{ blue = 'blue.json'; red = 'red.json' }
                @{ First = (Find-HierarchyTaxonomyNode -Id 'x-1' -AllTaxData $all -PovFileMap $map).label
                   Reversed = (Find-HierarchyTaxonomyNode -Id 'x-1' -AllTaxData $all -PovFileMap $rev).label
                   Missing = (Find-HierarchyTaxonomyNode -Id 'nope' -AllTaxData $all -PovFileMap $map) }
            }
            $r.First | Should -Be 'from red'
            $r.Reversed | Should -Be 'from blue'
            $r.Missing | Should -BeNullOrEmpty
        }
    }

    Context 'Set-TaxonomyHierarchy' {
        It 'characterisation and CONTEXT SWAP: it loads the manifest''s files that exist, in the manifest''s order' {
            $tax = script:New-Tax
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $proposal = Join-Path (script:New-Dir) 'proposal.json'
            [System.IO.File]::WriteAllText($proposal, '{"buckets":[]}', [System.Text.UTF8Encoding]::new($false))
            $out = InModuleScope AITriad -Parameters @{ T = $tax; R = $root; P = $proposal } { param($T, $R, $P)
                $script:Read = [System.Collections.Generic.List[string]]::new()
                Mock Get-TaxonomyDir { $T }
                Mock Read-PovTaxonomyFile { $script:Read.Add([System.IO.Path]::GetFileName($Path)); [pscustomobject]@{ nodes = @() } }
                $res = @{}
                $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
                Mock Get-DataRoot { $R }
                try { $null = Set-TaxonomyHierarchy -ProposalFile $P -DryRun 6>$null 3>$null } catch { }
                $res.New = @($script:Read)
                $script:Read.Clear(); $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $T }
                try { $null = Set-TaxonomyHierarchy -ProposalFile $P -DryRun 6>$null 3>$null } catch { }
                $res.Ai = @($script:Read)
                $res
            }
            $out.New | Should -Be @('red.json', 'blue.json', 'green.json', 'rooms.json')
            $out.Ai | Should -Be @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
        }
        It 'it REFUSES on an invalid topic.json' {
            $tax = script:New-Tax
            $bad = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $bad 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
            $proposal = Join-Path (script:New-Dir) 'proposal.json'
            [System.IO.File]::WriteAllText($proposal, '{"buckets":[]}', [System.Text.UTF8Encoding]::new($false))
            $msg = InModuleScope AITriad -Parameters @{ T = $tax; B = $bad; P = $proposal } { param($T, $B, $P)
                $script:TopicManifestReadCache = @{}
                Mock Get-TaxonomyDir { $T }; Mock Get-DataRoot { $B }
                Mock Read-PovTaxonomyFile { [pscustomobject]@{ nodes = @() } }
                try { Set-TaxonomyHierarchy -ProposalFile $P -DryRun -ErrorAction Stop 6>$null 3>$null; 'no error' } catch { $_.Exception.Message }
            }
            $msg | Should -BeLike '*topic.json*'
        }
    }
}
