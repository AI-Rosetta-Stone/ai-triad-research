# Tag: unit (t/1973 slice 12, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 12: Set-PovNodeTags and Set-IssueTypeTags routed a node to its taxonomy file through a literal prefix hashtable (acc/saf/skp[/sit] -> file). Both now use
    Get-TopicFileByPrefix, which joins the manifest's id prefixes to its taxonomy files through the strict map (Get-TopicPovFileMap): an invalid topic.json refuses.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "filebypfx-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    # camps red/blue/green with prefixes rd/bl/gr and files red.json..., situations file rooms.json (prefix fixed 'sit').
    function script:Get-RenamedPack {
        $m = script:Get-Pack
        $names = @(@('red', 'rd'), @('blue', 'bl'), @('green', 'gr'))
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i][0]; $m['camps'][$i]['prefix'] = $names[$i][1]; $m['camps'][$i]['taxonomyFile'] = "$($names[$i][0]).json"; $m['camps'][$i]['label'] = $names[$i][0].ToUpper() }
        $m['situations']['file'] = 'rooms.json'   # the schema fixes the situations prefix at 'sit'
        $m
    }
    function script:Format-Map($m) { @($m.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) }
}

AfterAll {
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    Exit-IsolatedDataRoot
}

Describe 'the id prefix to file map (t/1973 slice 12)' -Tag 'unit' {
    Context 'Get-TopicFileByPrefix' {
        It 'characterisation: the AI pack gives the three camps then situations, and -CampsOnly drops situations' {
            $r = InModuleScope AITriad -Parameters @{ D = (script:New-Dir) } { param($D)
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                @{ All = @((Get-TopicFileByPrefix -DataRoot $D 3>$null).GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
                   Camps = @((Get-TopicFileByPrefix -CampsOnly -DataRoot $D 3>$null).GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) }
            }
            $r.All | Should -Be @('acc=accelerationist.json', 'saf=safetyist.json', 'skp=skeptic.json', 'sit=situations.json')
            $r.Camps | Should -Be @('acc=accelerationist.json', 'saf=safetyist.json', 'skp=skeptic.json')
        }
        It 'CONTEXT SWAP: a renamed pack gives its own prefixes and files; the old prefixes are gone' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $r = InModuleScope AITriad -Parameters @{ R = $root } { param($R)
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                $m = Get-TopicFileByPrefix -DataRoot $R
                @{ All = @($m.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }); Camps = @((Get-TopicFileByPrefix -CampsOnly -DataRoot $R).Keys); OldAcc = $m.Contains('acc') }
            }
            $r.All | Should -Be @('rd=red.json', 'bl=blue.json', 'gr=green.json', 'sit=rooms.json')
            $r.Camps | Should -Be @('rd', 'bl', 'gr')
            $r.OldAcc | Should -BeFalse
        }
        It 'a bucket the file map does not have is left out, not mapped to nothing (the schema requires taxonomyFile, so this guards a map built from a hand-edited manifest)' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $r = InModuleScope AITriad -Parameters @{ R = $root } { param($R)
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                Mock Get-TopicPovFileMap { [ordered]@{ red = 'red.json'; situations = 'rooms.json' } }
                @((Get-TopicFileByPrefix -DataRoot $R).GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
            }
            $r | Should -Be @('rd=red.json', 'sit=rooms.json')
        }
        It 'it REFUSES on an invalid topic.json (it is for writers)' {
            $bad = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $bad 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
            $msg = InModuleScope AITriad -Parameters @{ B = $bad } { param($B)
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                try { Get-TopicFileByPrefix -DataRoot $B -ErrorAction Stop 3>$null; 'no error' } catch { $_.Exception.Message }
            }
            $msg | Should -BeLike '*topic.json*'
        }
    }

    Context 'the two commands route by it' {
        It 'Set-PovNodeTags writes a node to the file its manifest prefix names (renamed pack), and refuses a prefix the manifest does not have' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $tax = script:New-Dir
            $r = InModuleScope AITriad -Parameters @{ R = $root; T = $tax } { param($R, $T)
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                $script:Paths = [System.Collections.Generic.List[string]]::new()
                Mock Get-DataRoot { $R }
                Mock Invoke-PovTagsValidation { }
                Mock Format-PovTaxonomyFile { }   # the edit above is mocked, so there is no file to re-format
                Mock Save-JsonNodeFieldEdits { $script:Paths.Add([System.IO.Path]::GetFileName($Path)); [pscustomobject]@{ Applied = 1; NotFound = @() } }
                $a = [PovTagAssignment]::new()
                $a.NodeId = 'bl-beliefs-001'; $a.Tags = @('x')
                $null = Set-PovNodeTags -Assignment $a -TargetPath $T -Confirm:$false 3>$null
                $b = [PovTagAssignment]::new()
                $b.NodeId = 'acc-beliefs-001'; $b.Tags = @('x')
                $err = try { Set-PovNodeTags -Assignment $b -TargetPath $T -Confirm:$false 3>$null; 'no error' } catch { $_.Exception.Message }
                @{ Written = @($script:Paths); Err = $err }
            }
            $r.Written | Should -Be @('blue.json')
            $r.Err | Should -BeLike "*node 'acc-beliefs-001' has no recognized POV file prefix*"
        }
        It 'Set-PovNodeTags does not route a situations id (camps only), and the AI pack still routes acc- to accelerationist.json' {
            $tax = script:New-Dir
            $r = InModuleScope AITriad -Parameters @{ T = $tax; D = (script:New-Dir) } { param($T, $D)
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                $script:Paths = [System.Collections.Generic.List[string]]::new()
                Mock Get-DataRoot { $D }
                Mock Invoke-PovTagsValidation { }
                Mock Format-PovTaxonomyFile { }   # the edit above is mocked, so there is no file to re-format
                Mock Save-JsonNodeFieldEdits { $script:Paths.Add([System.IO.Path]::GetFileName($Path)); [pscustomobject]@{ Applied = 1; NotFound = @() } }
                $a = [PovTagAssignment]::new(); $a.NodeId = 'acc-beliefs-001'; $a.Tags = @('x')
                $null = Set-PovNodeTags -Assignment $a -TargetPath $T -Confirm:$false 3>$null
                $s = [PovTagAssignment]::new(); $s.NodeId = 'sit-001'; $s.Tags = @('x')
                $err = try { Set-PovNodeTags -Assignment $s -TargetPath $T -Confirm:$false 3>$null; 'no error' } catch { $_.Exception.Message }
                @{ Written = @($script:Paths); Err = $err }
            }
            $r.Written | Should -Be @('accelerationist.json')
            $r.Err | Should -BeLike "*node 'sit-001' has no recognized POV file prefix*"
        }
    }
    Context 'Set-IssueTypeTags' {
        It 'writes a node to the file its manifest prefix names, situations included (renamed pack), and refuses a prefix the manifest does not have' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $tax = script:New-Dir
            $r = InModuleScope AITriad -Parameters @{ R = $root; T = $tax } { param($R, $T)
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                $script:Paths = [System.Collections.Generic.List[string]]::new()
                Mock Get-DataRoot { $R }
                Mock Save-JsonNodeFieldEdits { $script:Paths.Add([System.IO.Path]::GetFileName($Path)); [pscustomobject]@{ Applied = 1; NotFound = @() } }
                function script:New-Assignment([string]$Id) {
                    $a = [IssueTypeAssignment]::new()
                    $a.NodeId = $Id; $a.Types = @('misuse')
                    $a.Provenance = @{ Method = 'm'; PromptVersion = 'v'; RunId = 'r'; Rationale = 'x'; ClassifiedAt = '2026-12-16T00:00:00Z' }
                    $a
                }
                $null = Set-IssueTypeTags -Assignment @((New-Assignment 'gr-beliefs-001'), (New-Assignment 'sit-001')) -TargetPath $T -Confirm:$false 3>$null
                $err = try { Set-IssueTypeTags -Assignment (New-Assignment 'acc-beliefs-001') -TargetPath $T -Confirm:$false 3>$null; 'no error' } catch { $_.Exception.Message }
                @{ Written = @($script:Paths); Err = $err }
            }
            $r.Written | Should -Be @('green.json', 'rooms.json')
            $r.Err | Should -BeLike "*node 'acc-beliefs-001' has no recognized taxonomy file prefix*"
        }
    }
}
