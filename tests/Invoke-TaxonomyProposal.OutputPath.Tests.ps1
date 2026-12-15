# Tag: unit (t/1978)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1978: the default proposal output lives under the DATA root, and an explicit path inside the
    code repository (outside the data root) gets a WARN.
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Code = Join-Path ([System.IO.Path]::GetTempPath()) "t1978-code-$([guid]::NewGuid().ToString('N').Substring(0,6))"
    $script:Data = Join-Path ([System.IO.Path]::GetTempPath()) "t1978-data-$([guid]::NewGuid().ToString('N').Substring(0,6))"
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'Resolve-TaxonomyProposalOutputPath (t/1978)' -Tag 'unit' {
    BeforeEach { $d = $script:Data; Mock Get-DataRoot -ModuleName AITriad ({ $d }.GetNewClosure()) }
    It 'defaults to the data root taxonomy/proposals folder, not the code repository' {
        $r = InModuleScope AITriad -Parameters @{ C = $script:Code; D = $script:Data } {
            param($C, $D)
            Resolve-TaxonomyProposalOutputPath -RepoRoot $C -OutputFile ''
        }
        $r | Should -BeLike "$(Join-Path (Join-Path $script:Data 'taxonomy') 'proposals')*proposal-*.json"
        $r | Should -Not -BeLike "$($script:Code)*"
    }
    It 'warns for an explicit path inside the code repo and still returns it' {
        $p = Join-Path (Join-Path $script:Code 'taxonomy') 'proposals/x.json'
        $r = InModuleScope AITriad -Parameters @{ C = $script:Code; D = $script:Data; P = $p } {
            param($C, $D, $P)
            $all = @(Resolve-TaxonomyProposalOutputPath -RepoRoot $C -OutputFile $P 3>&1)
            @{ Out = @($all | Where-Object { $_ -is [string] })[0]; W = (@($all | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }) | ForEach-Object Message) -join ' ' }
        }
        $r.Out | Should -Be $p
        $r.W | Should -BeLike '*inside the code repository*data root*'
    }
    It 'does not warn for an explicit path in the data root, or elsewhere' {
        foreach ($p in @((Join-Path $script:Data 'taxonomy/proposals/x.json'), (Join-Path ([System.IO.Path]::GetTempPath()) 't1978-elsewhere/x.json'))) {
            $w = InModuleScope AITriad -Parameters @{ C = $script:Code; D = $script:Data; P = $p } {
                param($C, $D, $P)
                    $all = @(Resolve-TaxonomyProposalOutputPath -RepoRoot $C -OutputFile $P 3>&1)
                (@($all | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }) | ForEach-Object Message) -join ' '
            }
            $w | Should -BeNullOrEmpty
        }
    }
    It 'Test-ProposalPathInRoot is a path-prefix test, not a string-prefix test' {
        InModuleScope AITriad -Parameters @{ C = $script:Code } {
            param($C)
            Test-ProposalPathInRoot -Path "$C-sibling/x.json" -Root $C | Should -BeFalse
            Test-ProposalPathInRoot -Path (Join-Path $C 'a/b.json') -Root $C | Should -BeTrue
        }
    }
}

Describe 'Save-TaxonomyProposalDebugFile (t/1978)' -Tag 'unit' {
    It 'writes the raw reply under the DATA root proposals folder, never the code repository, and still throws' {
        $r = InModuleScope AITriad -Parameters @{ D = $script:Data; C = $script:Code } {
            param($D, $C)
            Mock Get-DataRoot { if ($IgnoreEnvOverride) { Join-Path ([System.IO.Path]::GetTempPath()) 't1978-protected-root' } else { $D } }   # the protected (configured) root is not the scratch one
            Mock Write-Fail { }
            $err = $null; $script:E = $null
            $prev = $env:AI_TRIAD_DATA_ROOT; $env:AI_TRIAD_DATA_ROOT = $D   # a scratch root, so the test-run write check (t/4454) lets the write through
            try { Save-TaxonomyProposalDebugFile -RawText 'not json' -ParseError 'bad' } catch { $err = $_ } finally { $env:AI_TRIAD_DATA_ROOT = $prev }
            @{ Err = [bool]$err; Msg = [string]$err; DataFiles = @(Get-ChildItem -LiteralPath (Join-Path (Join-Path $D 'taxonomy') 'proposals') -Filter 'proposal-debug-*.txt' -ErrorAction SilentlyContinue).Count; CodeDir = (Test-Path -LiteralPath (Join-Path $C 'taxonomy')) }
        }
        $r.Err | Should -BeTrue -Because $r.Msg
        $r.DataFiles | Should -Be 1 -Because $r.Msg
        $r.CodeDir | Should -BeFalse
    }
}
