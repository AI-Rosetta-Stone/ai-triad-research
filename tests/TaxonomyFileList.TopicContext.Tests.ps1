# Tag: unit (t/1973 slice 10, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 10: four hard-coded taxonomy file lists (accelerationist.json, safetyist.json, skeptic.json, situations.json) come from the active topic's manifest:
    Get-PipelineFullTaxonomyJson, Show-POVSummaryDryRun and Test-DepDataIntegrity read it (Get-TopicTaxonomyFileList), and Invoke-VernacularBatch, which
    WRITES, reads it strictly (Get-TopicPovFileMap: an invalid topic.json refuses, TL t/1973#3).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "filelist10-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    # A pack whose camp files are red/blue/green.json and whose situations file is rooms.json.
    function script:Get-RenamedPack {
        $m = script:Get-Pack
        $names = @('red', 'blue', 'green')
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i]; $m['camps'][$i]['taxonomyFile'] = "$($names[$i]).json"; $m['camps'][$i]['label'] = $names[$i].ToUpper() }
        $m['situations']['file'] = 'rooms.json'
        $m
    }
    # A taxonomy directory with every file of the given names, each holding one node.
    function script:New-TaxDir([string[]]$Files) {
        $d = script:New-Dir
        foreach ($f in $Files) { [System.IO.File]::WriteAllText((Join-Path $d $f), '{"nodes":[{"id":"x-1"}]}', [System.Text.UTF8Encoding]::new($false)) }
        $d
    }
    $script:AiFiles = @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
    $script:NewFiles = @('red.json', 'blue.json', 'green.json', 'rooms.json')
}

AfterAll {
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    Exit-IsolatedDataRoot
}

Describe 'taxonomy file lists from the manifest (t/1973 slice 10)' -Tag 'unit' {
    Context 'Get-PipelineFullTaxonomyJson' {
        It 'characterisation: the AI pack injects the four files, in order, and ignores any other file' {
            $tax = script:New-TaxDir ($script:AiFiles + @('extra.json'))
            $keys = InModuleScope AITriad -Parameters @{ T = $tax } { param($T)
                $script:TopicManifestReadCache = @{}
                Mock Get-TaxonomyDir { $T }
                @((Get-PipelineFullTaxonomyJson | ConvertFrom-Json -AsHashtable).Keys)
            }
            $keys | Should -Be $script:AiFiles
        }
        It 'the injected documents carry only the selectable nodes (a superseded node is dropped) and the call says so at -Verbose' {
            $tax = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $tax 'accelerationist.json'), '{"nodes":[{"id":"acc-live-001"},{"id":"acc-gone-001","superseded_by":"acc-live-001"}]}', [System.Text.UTF8Encoding]::new($false))
            $r = InModuleScope AITriad -Parameters @{ T = $tax } { param($T)
                $script:TopicManifestReadCache = @{}
                Mock Get-TaxonomyDir { $T }
                $VerbosePreference = 'Continue'
                $all = @(Get-PipelineFullTaxonomyJson 4>&1)
                @{ Json = ($all | Where-Object { $_ -is [string] }) -join ''; Verbose = @($all | Where-Object { $_ -is [System.Management.Automation.VerboseRecord] } | ForEach-Object { $_.Message }) }
            }
            $r.Json | Should -Match 'acc-live-001'
            $r.Json | Should -Not -Match 'acc-gone-001'
            $r.Verbose | Should -Contain 'Pipeline: full taxonomy injected'
        }
        It 'CONTEXT SWAP: a renamed pack injects its own files, and the old names are no longer read' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $tax = script:New-TaxDir ($script:NewFiles + $script:AiFiles)
            $keys = InModuleScope AITriad -Parameters @{ T = $tax; R = $root } { param($T, $R)
                $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
                Mock Get-DataRoot { $R }
                Mock Get-TaxonomyDir { $T }
                @((Get-PipelineFullTaxonomyJson | ConvertFrom-Json -AsHashtable).Keys)
            }
            $keys | Should -Be $script:NewFiles
        }
    }

    Context 'Show-POVSummaryDryRun' {
        It 'characterisation and CONTEXT SWAP: the prompt preview carries the manifest''s files' {
            $tax = script:New-TaxDir ($script:NewFiles + $script:AiFiles)
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $r = InModuleScope AITriad -Parameters @{ T = $tax; R = $root } { param($T, $R)
                $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
                $out = @{}
                Mock Get-DataRoot { $R }
                $out.New = (Show-POVSummaryDryRun -TaxonomyDir $T -SnapshotText 'one two' 6>&1 | Out-String)
                $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $T }   # a data root with no topic.json: the built-in AI pack
                $out.Ai = (Show-POVSummaryDryRun -TaxonomyDir $T -SnapshotText 'one two' 3>$null 6>&1 | Out-String)
                $out
            }
            $r.New | Should -Match '"red\.json"'
            $r.New | Should -Match '"rooms\.json"'
            $r.New | Should -Not -Match '"skeptic\.json"'
            $r.Ai | Should -Match '"accelerationist\.json"'
            $r.Ai | Should -Not -Match '"red\.json"'
        }
    }

    Context 'Show-POVSummaryDryRun transcript' {
        It 'prints the whole preview in order: banner, system prompt, taxonomy (superseded nodes dropped), document, schema, closing banner' {
            $tax = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $tax 'accelerationist.json'), '{"nodes":[{"id":"acc-live-001"},{"id":"acc-gone-001","superseded_by":"acc-live-001"}]}', [System.Text.UTF8Encoding]::new($false))
            $out = InModuleScope AITriad -Parameters @{ T = $tax } { param($T)
                $script:TopicManifestReadCache = @{}
                (Show-POVSummaryDryRun -TaxonomyDir $T -SnapshotText 'SNAPSHOT-MARK one two' 6>&1 | Out-String)
            }
            $bar = [string]::new([char]0x2500, 72)
            $dash = [char]0x2014
            $out | Should -Match "(?s)$bar\s+DRY RUN: FULL PROMPT PREVIEW\s+$bar\s+\[SYSTEM PROMPT\]\s+[^\s\[].*?\[TAXONOMY CONTEXT $dash first 500 chars\]\s+.*acc-live-001.*?\.\.\. \(truncated for display\)\s+\[DOCUMENT CONTENT $dash first 500 chars\]\s+SNAPSHOT-MARK one two\s+\.\.\. \(truncated for display\)\s+\[OUTPUT SCHEMA\]\s+[^\s].*?$bar\s+DRY RUN complete\. No API call made\. No files written\.\s+$bar"
            $out | Should -Not -Match 'acc-gone-001'
        }
    }

    Context 'Test-DepDataIntegrity' {
        It 'characterisation and CONTEXT SWAP: the files it looks for are the manifest''s; a missing one is named' {
            $empty = script:New-Dir
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $r = InModuleScope AITriad -Parameters @{ T = $empty; R = $root } { param($T, $R)
                $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
                $script:Msgs = [System.Collections.Generic.List[string]]::new()
                Mock Write-DepSection { }; Mock Write-DepPass { }; Mock Write-DepWarn { }; Mock Write-DepSkip { }; Mock Write-DepFix { }; Mock Write-DepStale { }
                Mock Write-DepFail { $script:Msgs.Add($Message) }
                Mock Get-TaxonomyDir { $T }
                $out = @{}
                Mock Get-DataRoot { $R }
                $null = Test-DepDataIntegrity -Ctx @{} -RepoRoot $R -IsInstallMode $false -Fix $false 3>$null
                $out.New = @($script:Msgs | Where-Object { $_ -like '*not found in taxonomy/Origin/*' })
                $script:Msgs.Clear(); $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $T }
                $null = Test-DepDataIntegrity -Ctx @{} -RepoRoot $R -IsInstallMode $false -Fix $false 3>$null
                $out.Ai = @($script:Msgs | Where-Object { $_ -like '*not found in taxonomy/Origin/*' })
                $out
            }
            $r.New.Count | Should -Be 4
            ($r.New -join '|') | Should -BeLike '*red.json*blue.json*green.json*rooms.json*'
            $r.Ai.Count | Should -Be 4
            ($r.Ai -join '|') | Should -BeLike '*accelerationist.json*safetyist.json*skeptic.json*situations.json*'
        }
    }

    Context 'Invoke-VernacularBatch (a writer)' {
        It 'characterisation and CONTEXT SWAP: it looks for the manifest''s files, and names the one that is missing' {
            $empty = script:New-Dir
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $r = InModuleScope AITriad -Parameters @{ T = $empty; R = $root } { param($T, $R)
                $script:TopicManifestReadCache = @{}; $script:TopicReadPending.Clear()
                Mock Get-DataRoot { $R }
                $new = @(Invoke-VernacularBatch -TaxonomyPath $T -WhatIf 3>&1 6>$null | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { [string]$_.Message })
                $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $T }
                $ai = @(Invoke-VernacularBatch -TaxonomyPath $T -WhatIf 3>&1 6>$null | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { [string]$_.Message })
                @{ New = $new; Ai = $ai }
            }
            ($r.New -join '|') | Should -BeLike '*red.json*blue.json*green.json*rooms.json*'
            ($r.Ai -join '|') | Should -BeLike '*accelerationist.json*safetyist.json*skeptic.json*situations.json*'
        }
        It 'it REFUSES on an invalid topic.json (a write never runs on the built-in in place of a broken manifest)' {
            $empty = script:New-Dir
            $bad = script:New-Dir
            [System.IO.File]::WriteAllText((Join-Path $bad 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
            $msg = InModuleScope AITriad -Parameters @{ T = $empty; B = $bad } { param($T, $B)
                $script:TopicManifestReadCache = @{}
                Mock Get-DataRoot { $B }
                try { Invoke-VernacularBatch -TaxonomyPath $T -WhatIf -ErrorAction Stop 3>$null 6>$null; 'no error' } catch { $_.Exception.Message }
            }
            $msg | Should -BeLike '*topic.json*'
        }
    }
}
