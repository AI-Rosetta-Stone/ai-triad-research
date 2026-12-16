# Tag: unit (t/1973 slice 13, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 13: two READ paths took a literal camp-file list: Get-LiveBeliefNodeIds (the three POV files) and Test-OntologyCompliance (a camp key -> file hashtable
    with situations). Both now use Get-TopicPovFileMapForRead, the lenient twin of Get-TopicPovFileMap: the active topic's camp key -> file map, and an
    invalid topic.json serves the built-in AI pack instead of refusing (TL t/1973#3: reads continue on the built-in).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "readmap-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    function script:Get-RenamedPack {
        $m = script:Get-Pack
        $names = @('red', 'blue', 'green')
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i]; $m['camps'][$i]['taxonomyFile'] = "$($names[$i]).json"; $m['camps'][$i]['label'] = $names[$i].ToUpper() }
        $m['situations']['file'] = 'rooms.json'
        $m
    }
    function script:Write-Nodes([string]$Dir, [string]$File, [string[]]$Ids) {
        $nodes = ($Ids | ForEach-Object { '{"id":"' + $_ + '"}' }) -join ','
        [System.IO.File]::WriteAllText((Join-Path $Dir $File), '{"nodes":[' + $nodes + ']}', [System.Text.UTF8Encoding]::new($false))
    }
}

AfterAll {
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    Exit-IsolatedDataRoot
}

Describe 'the camp key to file map for READ commands (t/1973 slice 13)' -Tag 'unit' {
    Context 'Get-TopicPovFileMapForRead' {
        It 'characterisation: the AI pack gives the three camps then situations; -CampsOnly drops situations' {
            $r = InModuleScope AITriad -Parameters @{ D = (script:New-Dir) } { param($D)
                $script:TopicManifestReadCache = @{}; Mock Get-DataRoot { $D }
                @{ All = @((Get-TopicPovFileMapForRead 3>$null).GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
                   Camps = @((Get-TopicPovFileMapForRead -CampsOnly 3>$null).Keys) }
            }
            $r.All | Should -Be @('accelerationist=accelerationist.json', 'safetyist=safetyist.json', 'skeptic=skeptic.json', 'situations=situations.json')
            $r.Camps | Should -Be @('accelerationist', 'safetyist', 'skeptic')
        }
        It 'CONTEXT SWAP: a renamed pack gives its own keys and files' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $r = InModuleScope AITriad -Parameters @{ R = $root } { param($R)
                $script:TopicManifestReadCache = @{}; Mock Get-DataRoot { $R }
                @{ All = @((Get-TopicPovFileMapForRead).GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }); Camps = @((Get-TopicPovFileMapForRead -CampsOnly).Values) }
            }
            $r.All | Should -Be @('red=red.json', 'blue=blue.json', 'green=green.json', 'situations=rooms.json')
            $r.Camps | Should -Be @('red.json', 'blue.json', 'green.json')
        }
        It 'an invalid topic.json is NOT a refusal here: the built-in AI pack is served (a read)' {
            $bad = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $bad 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
            $r = InModuleScope AITriad -Parameters @{ B = $bad } { param($B)
                $script:TopicManifestReadCache = @{}; Mock Get-DataRoot { $B }
                @((Get-TopicPovFileMapForRead 3>$null).Values)
            }
            $r | Should -Be @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
        }
        It 'a camp without a key or a taxonomyFile is left out' {
            $r = InModuleScope AITriad { Get-TopicPovFileMapForRead -Manifest @{ camps = @(@{ key = 'a'; taxonomyFile = 'a.json' }, @{ key = 'b' }, @{ taxonomyFile = 'c.json' }); situations = @{ file = 's.json' } } }
            @($r.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) | Should -Be @('a=a.json', 'situations=s.json')
        }
    }

    Context 'Get-LiveBeliefNodeIds' {
        It 'characterisation and CONTEXT SWAP: it reads the manifest''s camp files (not situations), and a missing one is named' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $tax = script:New-Dir
            script:Write-Nodes $tax 'red.json' @('rd-1')
            script:Write-Nodes $tax 'blue.json' @('bl-1')
            script:Write-Nodes $tax 'green.json' @('gr-1')
            script:Write-Nodes $tax 'rooms.json' @('sit-1')
            script:Write-Nodes $tax 'accelerationist.json' @('acc-1')
            $ai = script:New-Dir
            script:Write-Nodes $ai 'accelerationist.json' @('acc-1')
            script:Write-Nodes $ai 'safetyist.json' @('saf-1')
            script:Write-Nodes $ai 'skeptic.json' @('skp-1')
            script:Write-Nodes $ai 'situations.json' @('sit-1')
            $none = script:New-Dir
            $r = InModuleScope AITriad -Parameters @{ R = $root; T = $tax; A = $ai; N = $none } { param($R, $T, $A, $N)
                $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $R }
                $new = @((Get-LiveBeliefNodeIds -TaxonomyDir $T).All | Sort-Object)
                $err = try { Get-LiveBeliefNodeIds -TaxonomyDir $N; 'no error' } catch { $_.Exception.Message }
                $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $A }
                $old = @((Get-LiveBeliefNodeIds -TaxonomyDir $A 3>$null).All | Sort-Object)
                @{ New = $new; Err = $err; Ai = $old }
            }
            $r.New | Should -Be @('bl-1', 'gr-1', 'rd-1')
            $r.Err | Should -BeLike '*POV node file not found*red.json*'
            $r.Ai | Should -Be @('acc-1', 'saf-1', 'skp-1')
        }
    }

    Context 'Test-OntologyCompliance' {
        It 'it parses the manifest''s files: an invalid camp file of a renamed pack is reported by name' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $tax = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $tax 'red.json'), '{ not json', [System.Text.UTF8Encoding]::new($false))
            [System.IO.File]::WriteAllText((Join-Path $tax 'skeptic.json'), '{ not json either', [System.Text.UTF8Encoding]::new($false))
            $names = InModuleScope AITriad -Parameters @{ R = $root; T = $tax } { param($R, $T)
                $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $R }; Mock Get-TaxonomyDir { $T }
                $res = Test-OntologyCompliance -PassThru -Quiet 6>$null 3>$null
                @($res.Failures | ForEach-Object { $_.Check })
            }
            $names | Should -Contain 'Parse red.json'
            $names | Should -Not -Contain 'Parse skeptic.json' -Because 'a renamed pack has no skeptic file; the old name is not read'
        }
        It 'it also checks the situations file (a bad rooms.json of a renamed pack is reported), so the map is not camps-only' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $tax = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $tax 'rooms.json'), '{ not json', [System.Text.UTF8Encoding]::new($false))
            $names = InModuleScope AITriad -Parameters @{ R = $root; T = $tax } { param($R, $T)
                $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $R }; Mock Get-TaxonomyDir { $T }
                @((Test-OntologyCompliance -PassThru -Quiet 6>$null 3>$null).Failures | ForEach-Object { $_.Check })
            }
            $names | Should -Contain 'Parse rooms.json'
        }
        It 'an invalid topic.json does not make this read command refuse: it audits the built-in AI files' {
            $bad = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $bad 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
            $tax = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $tax 'accelerationist.json'), '{ not json', [System.Text.UTF8Encoding]::new($false))
            $r = InModuleScope AITriad -Parameters @{ B = $bad; T = $tax } { param($B, $T)
                $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $B }; Mock Get-TaxonomyDir { $T }
                try { @((Test-OntologyCompliance -PassThru -Quiet 6>$null 3>$null).Failures | ForEach-Object { $_.Check }) } catch { "REFUSED: $($_.Exception.Message)" }
            }
            $r | Should -Contain 'Parse accelerationist.json'
        }
    }
}
