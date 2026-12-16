# Tag: unit (t/1973 slice 14, platform separation phase 2 H)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Slice 14: three batch commands that WRITE took a literal camp-file list (Invoke-AphorismBatch, Invoke-DebateGroundingBatch) or a file -> camps map
    (Invoke-BatchSummary). They now read the strict manifest map (Get-TopicPovFileMap): camp files in manifest order, situations left out of the first two,
    and the situations file mapped to every camp plus 'situations' in Invoke-BatchSummary. An invalid topic.json refuses (TL t/1973#3).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "batchfm-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Write-Topic([string]$Dir, $Manifest) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), ($Manifest | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false)) }
    function script:Get-RenamedPack {
        $m = script:Get-Pack
        $names = @('red', 'blue', 'green')
        for ($i = 0; $i -lt 3; $i++) { $m['camps'][$i]['key'] = $names[$i]; $m['camps'][$i]['taxonomyFile'] = "$($names[$i])-camp.json"; $m['camps'][$i]['label'] = $names[$i].ToUpper() }
        $m['situations']['file'] = 'rooms.json'
        $m
    }
    function script:Write-Bad([string]$Dir) { [System.IO.File]::WriteAllText((Join-Path $Dir 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false)) }
}

AfterAll {
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    Exit-IsolatedDataRoot
}

Describe 'the camp-file lists of the batch commands (t/1973 slice 14)' -Tag 'unit' {
    foreach ($cmd in 'Invoke-AphorismBatch', 'Invoke-DebateGroundingBatch') {
        Context $cmd {
            It 'characterisation and CONTEXT SWAP: it looks for the manifest''s camp files, in order, and never the situations file' -TestCases @(@{ Cmd = $cmd }) {
                param($Cmd)
                $empty = script:New-Dir
                $root = script:New-Dir
                script:Write-Topic $root (script:Get-RenamedPack)
                $r = InModuleScope AITriad -Parameters @{ T = $empty; R = $root; C = $Cmd } { param($T, $R, $C)
                    $script:TopicManifestReadCache = @{}
                    $ask = { & $C -TaxonomyPath $T -WhatIf 3>&1 6>$null | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { [string]$_.Message } }
                    Mock Get-DataRoot { $R }
                    $new = @(& $ask)
                    $script:TopicManifestReadCache = @{}
                    Mock Get-DataRoot { $T }
                    $ai = @(& $ask)
                    @{ New = ($new -join '|'); Ai = ($ai -join '|') }
                }
                $r.New | Should -BeLike '*red-camp.json*blue-camp.json*green-camp.json*'
                $r.New | Should -Not -BeLike '*rooms.json*'
                $r.Ai | Should -BeLike '*accelerationist.json*safetyist.json*skeptic.json*'
                $r.Ai | Should -Not -BeLike '*situations.json*'
            }
            It 'it REFUSES on an invalid topic.json' -TestCases @(@{ Cmd = $cmd }) {
                param($Cmd)
                $empty = script:New-Dir
                $bad = script:New-Dir
                script:Write-Bad $bad
                $msg = InModuleScope AITriad -Parameters @{ T = $empty; B = $bad; C = $Cmd } { param($T, $B, $C)
                    $script:TopicManifestReadCache = @{}
                    Mock Get-DataRoot { $B }
                    try { & $C -TaxonomyPath $T -WhatIf -ErrorAction Stop 3>$null 6>$null; 'no error' } catch { $_.Exception.Message }
                }
                $msg | Should -BeLike '*topic.json*'
            }
        }
    }

    Context 'Invoke-DebateGroundingBatch camp names' {
        It 'the camp it puts in each prompt is the manifest key, not the file name' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $tax = script:New-Dir
            foreach ($k in 'red', 'blue', 'green') {
                [System.IO.File]::WriteAllText((Join-Path $tax "$k-camp.json"), ('{"nodes":[{"id":"x-beliefs-001","label":"L","description":"A description that is long enough to be processed."}]}'), [System.Text.UTF8Encoding]::new($false))
            }
            $camps = InModuleScope AITriad -Parameters @{ R = $root; T = $tax } { param($R, $T)
                $script:TopicManifestReadCache = @{}
                $script:Camps = [System.Collections.Generic.List[string]]::new()
                Mock Get-DataRoot { $R }
                Mock Get-Prompt { $script:Camps.Add([string]$Replacements['CAMP']); 'prompt' }
                $null = Invoke-DebateGroundingBatch -TaxonomyPath $T -WhatIf 6>$null 3>$null
                @($script:Camps)
            }
            $camps | Should -Be @('red', 'blue', 'green')
        }
    }

    Context 'Invoke-BatchSummary' {
        BeforeAll {
            # Runs the command just far enough to see the file map it builds: the two steps that take it are mocked, the second one stops the run.
            function script:Get-BatchMap([string]$DataRoot) {
                InModuleScope AITriad -Parameters @{ D = $DataRoot } { param($D)
                    $script:TopicManifestReadCache = @{}
                    $script:SeenFiles = $null; $script:SeenMap = $null
                    Mock Get-DataRoot { $D }
                    Mock Get-AIModelBackend { 'gemini' }
                    Mock Resolve-AIApiKey { 'k' }
                    Mock Assert-BatchSummaryEnvironment { }
                    Mock Get-VersionFile { Join-Path $D 'version.txt' }
                    Mock Get-Content { '1.0' } -ParameterFilter { $Path -like '*version.txt' }
                    Mock Write-BatchSummaryBanner { }
                    Mock Read-BatchSummaryTaxonomy { $script:SeenFiles = @($FileName); @{} }
                    Mock Get-BatchChangedTaxonomyFile { $script:SeenMap = [ordered]@{} + $PovFileMap; throw 'STOP-AFTER-MAP' }
                    $err = try { Invoke-BatchSummary -DryRun 6>$null 3>$null; 'no error' } catch { $_.Exception.Message }
                    @{ Files = @($script:SeenFiles); Map = $(if ($script:SeenMap) { @($script:SeenMap.GetEnumerator() | ForEach-Object { "$($_.Key)=$(@($_.Value) -join ',')" }) } else { @() }); Err = $err }
                }
            }
        }
        It 'characterisation: the AI pack maps each camp file to its camp and the situations file to every camp plus situations' {
            $r = script:Get-BatchMap (script:New-Dir)
            $r.Files | Should -Be @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
            $r.Map | Should -Be @('accelerationist.json=accelerationist', 'safetyist.json=safetyist', 'skeptic.json=skeptic', 'situations.json=accelerationist,safetyist,skeptic,situations')
        }
        It 'CONTEXT SWAP: a renamed pack maps its own files' {
            $root = script:New-Dir
            script:Write-Topic $root (script:Get-RenamedPack)
            $r = script:Get-BatchMap $root
            $r.Files | Should -Be @('red-camp.json', 'blue-camp.json', 'green-camp.json', 'rooms.json')
            $r.Map | Should -Be @('red-camp.json=red', 'blue-camp.json=blue', 'green-camp.json=green', 'rooms.json=red,blue,green,situations')
        }
        It 'it REFUSES on an invalid topic.json' {
            $bad = script:New-Dir
            script:Write-Bad $bad
            $r = script:Get-BatchMap $bad
            $r.Err | Should -BeLike '*topic.json*'
            $r.Files | Should -BeNullOrEmpty
        }
    }
}
