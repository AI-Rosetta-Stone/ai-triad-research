# Tag: unit (t/1973 slice 15, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 15: Build-CompactTaxonomy (the compact id | category | label listing of the taxonomy that Invoke-DocumentSummary puts in its prompt) took a literal
    file -> section-title map (accelerationist.json = 'Accelerationist' ...). It now reads the active topic's manifest (a read path, so an invalid topic.json serves
    the built-in): each camp's file and label, then the situations file titled 'Situations'.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "compacttax-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    # Camps red/blue/green with labels Rojo/Azul/Verde and files that are NOT named after the keys; the situations file is rooms.json.
    function script:Get-RenamedPack {
        $m = script:Get-Pack
        $names = @(@('red', 'Rojo'), @('blue', 'Azul'), @('green', 'Verde'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['taxonomyFile'] = "$($names[$i][0])-camp.json"; $m['camps'][$i]['label'] = $names[$i][1] }
        $m['situations']['file'] = 'rooms.json'
        $m
    }
    function script:Write-Nodes([string]$Dir, [string]$File, [string[]]$Ids) {
        $nodes = ($Ids | ForEach-Object { '{"id":"' + $_ + '","category":"Beliefs","label":"Label ' + $_ + '"}' }) -join ','
        [System.IO.File]::WriteAllText((Join-Path $Dir $File), '{"nodes":[' + $nodes + ']}', [System.Text.UTF8Encoding]::new($false))
    }
}

AfterAll {
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    Exit-IsolatedDataRoot
}

Describe 'the compact taxonomy listing (t/1973 slice 15)' -Tag 'unit' {
    It 'characterisation: the AI pack lists its four files, in order, under the titles Accelerationist, Safetyist, Skeptic and Situations' {
        $tax = script:New-Dir
        script:Write-Nodes $tax 'accelerationist.json' @('acc-1')
        script:Write-Nodes $tax 'safetyist.json' @('saf-1')
        script:Write-Nodes $tax 'skeptic.json' @('skp-1')
        script:Write-Nodes $tax 'situations.json' @('sit-1')
        script:Write-Nodes $tax 'red-camp.json' @('rd-1')
        $text = InModuleScope AITriad -Parameters @{ T = $tax; D = (script:New-Dir) } { param($T, $D)
            $script:TopicManifestReadCache = @{}
            Mock Get-TaxonomyDir { $T }; Mock Get-DataRoot { $D }
            Build-CompactTaxonomy 3>$null
        }
        $titles = @([regex]::Matches($text, '(?m)^--- (.+?) ---?$') | ForEach-Object { $_.Groups[1].Value })
        $titles | Should -Be @('Accelerationist', 'Safetyist', 'Skeptic', 'Situations')
        $text | Should -Match '(?s)acc-1 \[Beliefs\] Label acc-1.*sit-1 \[Beliefs\] Label sit-1'
        $text | Should -Not -BeLike '*rd-1*'
    }
    It 'CONTEXT SWAP: a renamed pack lists its own files under its own labels, then Situations' {
        $root = script:New-Dir
        script:Write-Topic $root (script:Get-RenamedPack)
        $tax = script:New-Dir
        script:Write-Nodes $tax 'red-camp.json' @('rd-1')
        script:Write-Nodes $tax 'blue-camp.json' @('bl-1')
        script:Write-Nodes $tax 'green-camp.json' @('gr-1')
        script:Write-Nodes $tax 'rooms.json' @('sit-1')
        script:Write-Nodes $tax 'accelerationist.json' @('acc-1')
        $text = InModuleScope AITriad -Parameters @{ T = $tax; R = $root } { param($T, $R)
            $script:TopicManifestReadCache = @{}
            Mock Get-TaxonomyDir { $T }; Mock Get-DataRoot { $R }
            Build-CompactTaxonomy
        }
        $titles = @([regex]::Matches($text, '(?m)^--- (.+?) ---?$') | ForEach-Object { $_.Groups[1].Value })
        $titles | Should -Be @('Rojo', 'Azul', 'Verde', 'Situations')
        $text | Should -BeLike '*rd-1*bl-1*gr-1*sit-1*'
        $text | Should -Not -BeLike '*acc-1*'
    }
    It 'a file that does not exist is skipped, with no title' {
        $root = script:New-Dir
        script:Write-Topic $root (script:Get-RenamedPack)
        $tax = script:New-Dir
        script:Write-Nodes $tax 'blue-camp.json' @('bl-1')
        $text = InModuleScope AITriad -Parameters @{ T = $tax; R = $root } { param($T, $R)
            $script:TopicManifestReadCache = @{}
            Mock Get-TaxonomyDir { $T }; Mock Get-DataRoot { $R }
            Build-CompactTaxonomy
        }
        @([regex]::Matches($text, '(?m)^--- (.+?) ---?$') | ForEach-Object { $_.Groups[1].Value }) | Should -Be @('Azul')
    }
    It 'an invalid topic.json is a read here: the built-in AI files are listed, nothing refuses' {
        $bad = script:New-Dir
        [System.IO.File]::WriteAllText((Join-Path $bad 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
        $tax = script:New-Dir
        script:Write-Nodes $tax 'skeptic.json' @('skp-1')
        $r = InModuleScope AITriad -Parameters @{ T = $tax; B = $bad } { param($T, $B)
            $script:TopicManifestReadCache = @{}
            Mock Get-TaxonomyDir { $T }; Mock Get-DataRoot { $B }
            try { Build-CompactTaxonomy 3>$null } catch { "REFUSED: $($_.Exception.Message)" }
        }
        $r | Should -BeLike '*--- Skeptic ---*skp-1*'
    }
}

Describe 'Get-TopicTaxonomyFileTitleMap (t/1973 slice 15)' -Tag 'unit' {
    It 'maps each camp file to its label, then the situations file to Situations; a camp without a file is left out' {
        $r = InModuleScope AITriad { Get-TopicTaxonomyFileTitleMap -Manifest @{ camps = @(@{ taxonomyFile = 'a.json'; label = 'Alpha' }, @{ label = 'NoFile' }, @{ taxonomyFile = 'b.json'; label = 'Beta' }); situations = @{ file = 's.json' } } }
        @($r.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) | Should -Be @('a.json=Alpha', 'b.json=Beta', 's.json=Situations')
    }
    It 'without a situations file there is no Situations entry' {
        $r = InModuleScope AITriad { Get-TopicTaxonomyFileTitleMap -Manifest @{ camps = @(@{ taxonomyFile = 'a.json'; label = 'Alpha' }) } }
        @($r.Keys) | Should -Be @('a.json')
    }
}
