# Tag: unit (t/2262)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Test-DepDataIntegrity (section 8 of Invoke-DependencyCheck): the taxonomy file checks, the install+fix clone path, the edges.json check and the
    summaries/sources/conflicts directory counts. t/2262: 43 of 47 mutants of this function survived the old tests (found by t/1973 slice 10's gate).
    Each test pins a branch by the messages and counters it writes.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dirs = [System.Collections.Generic.List[string]]::new()
    function script:New-Dir { $d = Join-Path ([System.IO.Path]::GetTempPath()) "depdata-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory -Path $d -Force | Out-Null; $script:Dirs.Add($d); $d }
    function script:Write-File([string]$Dir, [string]$Name, [string]$Text) { [System.IO.File]::WriteAllText((Join-Path $Dir $Name), $Text, [System.Text.UTF8Encoding]::new($false)) }
    # A taxonomy directory: each named file holds the given number of nodes; a name in -Bad holds invalid JSON.
    function script:New-Tax([hashtable]$Nodes, [string[]]$Bad = @()) {
        $d = script:New-Dir
        foreach ($k in $Nodes.Keys) { $items = if ($Nodes[$k] -gt 0) { (1..$Nodes[$k] | ForEach-Object { '{"id":"n' + $_ + '"}' }) -join ',' } else { '' }; script:Write-File $d $k ('{"nodes":[' + $items + ']}') }
        foreach ($b in $Bad) { script:Write-File $d $b '{ not json' }
        $d
    }
    $script:AiFiles = @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')
    # Runs the function with the real Write-Dep* result writers and records the side-channel ones.
    function script:Invoke-Dep([string]$Tax, [string]$Repo, [bool]$Install = $false, [bool]$Fix = $false, [scriptblock]$Installer = { }, [bool]$HasGit = $true) {
        InModuleScope AITriad -Parameters @{ T = $Tax; R = $Repo; I = $Install; F = $Fix; Inst = $Installer; G = $HasGit } { param($T, $R, $I, $F, $Inst, $G)
            $script:TopicManifestReadCache = @{}
            $script:Log = [System.Collections.Generic.List[string]]::new()
            Mock Get-TaxonomyDir { $T }
            Mock Write-DepSection { $script:Log.Add("SECTION:$Message") }
            Mock Write-DepSkip { $script:Log.Add("SKIP:$Message") }
            Mock Write-DepFix { $script:Log.Add("FIX:$Message") }
            Mock Write-Host { }
            $script:InstallCalls = 0
            $script:InstallBlock = $Inst
            Mock Install-AITriadData { $script:InstallCalls++; & $script:InstallBlock }
            if (-not $G) { Mock Get-Command { $null } -ParameterFilter { $Name -eq 'git' } }
            $ctx = @{ Passed = 0; Warned = 0; Failed = 0; Fixed = 0; Outdated = 0; Results = [System.Collections.Generic.List[object]]::new() }
            $null = Test-DepDataIntegrity -Ctx $ctx -RepoRoot $R -IsInstallMode $I -Fix $F 3>$null
            @{ Ctx = $ctx; Log = @($script:Log); InstallCalls = $script:InstallCalls
               Msg = @($ctx.Results | ForEach-Object { "$($_.Status):$($_.Message)" }) }
        }
    }
    $script:Dash = [char]0x2014
}

AfterAll {
    foreach ($d in $script:Dirs) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    Exit-IsolatedDataRoot
}

Describe 'Test-DepDataIntegrity (t/2262)' -Tag 'unit' {
    Context 'taxonomy files' {
        It 'opens the DATA INTEGRITY section, and counts the nodes of every valid file in one pass line' {
            $tax = script:New-Tax @{ 'accelerationist.json' = 2; 'safetyist.json' = 3; 'skeptic.json' = 1; 'situations.json' = 4 }
            $r = script:Invoke-Dep $tax (script:New-Dir)
            $r.Log | Should -Contain 'SECTION:DATA INTEGRITY'
            $r.Msg | Should -Contain 'pass:Taxonomy valid (10 nodes across 4 POVs)'
            $r.Ctx.Failed | Should -Be 0
        }
        It 'a missing file is a failure that names it, counted, with no pass line when nothing parsed' {
            $r = script:Invoke-Dep (script:New-Dir) (script:New-Dir)
            foreach ($f in $script:AiFiles) { $r.Msg | Should -Contain "fail:$f $($script:Dash) not found in taxonomy/Origin/" }
            $r.Ctx.Failed | Should -Be 4
            ($r.Msg | Where-Object { $_ -like 'pass:Taxonomy valid*' }) | Should -BeNullOrEmpty
        }
        It 'a file that does not parse is a failure that names it, and the function goes on (it does not throw)' {
            $tax = script:New-Tax @{ 'accelerationist.json' = 2; 'skeptic.json' = 1; 'situations.json' = 1 } -Bad @('safetyist.json')
            $r = script:Invoke-Dep $tax (script:New-Dir)
            $r.Msg | Should -Contain "fail:safetyist.json $($script:Dash) failed to parse JSON"
            $r.Msg | Should -Contain 'pass:Taxonomy valid (4 nodes across 4 POVs)'
            $r.Ctx.Failed | Should -Be 1
        }
        It 'a file with no nodes is valid but adds none; all files empty gives no pass line (the count must be above zero)' {
            $tax = script:New-Tax @{ 'accelerationist.json' = 0; 'safetyist.json' = 0; 'skeptic.json' = 0; 'situations.json' = 0 }
            $r = script:Invoke-Dep $tax (script:New-Dir)
            ($r.Msg | Where-Object { $_ -like 'pass:Taxonomy valid*' }) | Should -BeNullOrEmpty
            $r.Ctx.Failed | Should -Be 0
        }
        It 'a single node is enough for the pass line' {
            $tax = script:New-Tax @{ 'accelerationist.json' = 1; 'safetyist.json' = 0; 'skeptic.json' = 0; 'situations.json' = 0 }
            (script:Invoke-Dep $tax (script:New-Dir)).Msg | Should -Contain 'pass:Taxonomy valid (1 nodes across 4 POVs)'
        }
    }

    Context 'the install + fix path' {
        It 'missing data + install mode + fix: runs the installer once, counts the fix and says so' {
            $r = script:Invoke-Dep (script:New-Dir) (script:New-Dir) $true $true
            $r.InstallCalls | Should -Be 1
            $r.Ctx.Fixed | Should -Be 1
            $r.Log | Should -Contain 'FIX:Downloading AI Triad data from GitHub...'
            $r.Msg | Should -Contain 'pass:AI Triad data installed'
        }
        It 'a failing installer is a failure that carries its message, not a throw' {
            $r = script:Invoke-Dep (script:New-Dir) (script:New-Dir) $true $true { throw 'network down' }
            $r.Msg | Should -Contain 'fail:Data clone failed: network down'
            $r.Ctx.Fixed | Should -Be 0
            ($r.Msg | Where-Object { $_ -eq 'pass:AI Triad data installed' }) | Should -BeNullOrEmpty
        }
        It 'without git it says so and does not try' {
            $r = script:Invoke-Dep (script:New-Dir) (script:New-Dir) $true $true { } $false
            $r.InstallCalls | Should -Be 0
            $r.Msg | Should -Contain "fail:Cannot clone data $($script:Dash) git is not installed"
        }
        It 'each of the three conditions must hold: not install mode, not fix, nothing missing' {
            (script:Invoke-Dep (script:New-Dir) (script:New-Dir) $false $true).InstallCalls | Should -Be 0
            (script:Invoke-Dep (script:New-Dir) (script:New-Dir) $true $false).InstallCalls | Should -Be 0
            (script:Invoke-Dep (script:New-Dir) (script:New-Dir) $false $false).InstallCalls | Should -Be 0
            $full = script:New-Tax @{ 'accelerationist.json' = 1; 'safetyist.json' = 1; 'skeptic.json' = 1; 'situations.json' = 1 }
            (script:Invoke-Dep $full (script:New-Dir) $true $true).InstallCalls | Should -Be 0
        }
    }

    Context 'edges.json' {
        It 'a valid file reports its edge count' {
            $tax = script:New-Dir
            script:Write-File $tax 'edges.json' '{"edges":[{"a":1},{"a":2},{"a":3}]}'
            (script:Invoke-Dep $tax (script:New-Dir)).Msg | Should -Contain 'pass:edges.json valid (3 edges)'
        }
        It 'an invalid file is a failure, not a throw' {
            $tax = script:New-Dir
            script:Write-File $tax 'edges.json' '{ nope'
            $r = script:Invoke-Dep $tax (script:New-Dir)
            $r.Msg | Should -Contain "fail:edges.json $($script:Dash) failed to parse"
            ($r.Msg | Where-Object { $_ -like 'pass:edges.json*' }) | Should -BeNullOrEmpty
        }
        It 'an absent file is a skip, never a failure' {
            $r = script:Invoke-Dep (script:New-Dir) (script:New-Dir)
            $r.Log | Should -Contain 'SKIP:edges.json not yet generated'
            ($r.Msg | Where-Object { $_ -like '*edges.json*' }) | Should -BeNullOrEmpty
        }
    }

    Context 'the summaries, sources and conflicts directories' {
        It 'counts what each one holds: json files for summaries and conflicts, sub-directories for sources' {
            $repo = script:New-Dir
            foreach ($d in 'summaries', 'sources', 'conflicts') { $null = New-Item -ItemType Directory -Path (Join-Path $repo $d) }
            script:Write-File (Join-Path $repo 'summaries') 'a.json' '{}'
            script:Write-File (Join-Path $repo 'summaries') 'b.json' '{}'
            script:Write-File (Join-Path $repo 'summaries') 'c.txt' 'x'
            $null = New-Item -ItemType Directory -Path (Join-Path $repo 'summaries' 'sub')
            $null = New-Item -ItemType Directory -Path (Join-Path $repo 'sources' 's1')
            $null = New-Item -ItemType Directory -Path (Join-Path $repo 'sources' 's2')
            $null = New-Item -ItemType Directory -Path (Join-Path $repo 'sources' 's3')
            script:Write-File (Join-Path $repo 'sources') 'loose.json' '{}'
            script:Write-File (Join-Path $repo 'conflicts') 'x.json' '{}'
            script:Write-File (Join-Path $repo 'conflicts') 'y.md' 'x'
            $r = script:Invoke-Dep (script:New-Dir) $repo
            $r.Msg | Should -Contain "pass:summaries/ $($script:Dash) 2 items"
            $r.Msg | Should -Contain "pass:sources/ $($script:Dash) 3 items"
            $r.Msg | Should -Contain "pass:conflicts/ $($script:Dash) 1 items"
        }
        It 'a directory holding exactly one item, or none, is counted (not a strict-mode error): 1 and 0 items' {
            $repo = script:New-Dir
            foreach ($d in 'summaries', 'sources', 'conflicts') { $null = New-Item -ItemType Directory -Path (Join-Path $repo $d) }
            script:Write-File (Join-Path $repo 'summaries') 'only.json' '{}'
            $r = script:Invoke-Dep (script:New-Dir) $repo
            $r.Msg | Should -Contain "pass:summaries/ $($script:Dash) 1 items"
            $r.Msg | Should -Contain "pass:sources/ $($script:Dash) 0 items"
            $r.Msg | Should -Contain "pass:conflicts/ $($script:Dash) 0 items"
        }
        It 'an absent directory is a skip that names it' {
            $r = script:Invoke-Dep (script:New-Dir) (script:New-Dir)
            foreach ($n in 'summaries', 'sources', 'conflicts') { $r.Log | Should -Contain "SKIP:$n/ not found" }
            ($r.Msg | Where-Object { $_ -like "pass:*/ $($script:Dash)*" }) | Should -BeNullOrEmpty
        }
    }
}
