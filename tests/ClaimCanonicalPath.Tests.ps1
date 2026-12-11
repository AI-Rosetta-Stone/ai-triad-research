# Tag: unit (t/2039)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/2039 (D-146 D): the PowerShell twin of lib/claims/canonicalPath.ts, pinned to the SAME fixture
    (lib/claims/__fixtures__/canonical-path-cases.json), plus the new-place-first read, the fallback WARN and the writer.
#>

BeforeDiscovery {
    $Fx = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'claims' '__fixtures__' 'canonical-path-cases.json') -Encoding UTF8 | ConvertFrom-Json -AsHashtable -NoEnumerate
    $script:ValidCases = @($Fx['valid'] | ForEach-Object { @{ Case = $_; Name = "$($_['docId']) / $($_['runId'])" } })
    $script:InvalidCases = @($Fx['invalid'] | ForEach-Object { @{ Case = $_; Name = "doc='$($_['docId'])' run='$($_['runId'])'" } })
}

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) "t2039-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    New-Item -ItemType Directory -Path $script:Root | Out-Null
}
AfterAll { Remove-Item -LiteralPath $script:Root -Recurse -Force -ErrorAction SilentlyContinue }

Describe 'canonical path resolver pinned to the shared fixture (t/2039)' -Tag 'unit' {
    It 'gives the fixture paths for <Name>' -ForEach $script:ValidCases {
        $r = InModuleScope AITriad -Parameters @{ D = $Case['docId']; R = $Case['runId'] } { param($D, $R) Get-ClaimCanonicalRelPath -DocId $D -RunId $R }
        $r.SourcesPath | Should -BeExactly $Case['sourcesPath']
        $r.DataPath | Should -BeExactly $Case['dataPath']
    }
    It 'refuses <Name>' -ForEach $script:InvalidCases {
        { InModuleScope AITriad -Parameters @{ D = $Case['docId']; R = $Case['runId'] } { param($D, $R) Get-ClaimCanonicalRelPath -DocId $D -RunId $R } } | Should -Throw
    }
    It 'refuses a trailing newline (\z, not $)' {
        { InModuleScope AITriad { Get-ClaimCanonicalRelPath -DocId "doc`n" -RunId 'r1' } } | Should -Throw
    }
}

Describe 'read order, fallback WARN and writer (t/2039)' -Tag 'unit' {
    BeforeEach {
        $script:Src = Join-Path $script:Root "src-$([guid]::NewGuid().ToString('N').Substring(0,6))"
        $script:Run = Join-Path $script:Root "run-$([guid]::NewGuid().ToString('N').Substring(0,6))"
        New-Item -ItemType Directory -Path (Join-Path $script:Src 'doc-a') -Force | Out-Null
        New-Item -ItemType Directory -Path $script:Run -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $script:Run 'canonical.txt'), 'OLD TEXT', [System.Text.UTF8Encoding]::new($false))
        InModuleScope AITriad { $script:ClaimCanonicalFallbackWarned.Clear() }
    }
    It 'reads the new place first' {
        $new = Join-Path $script:Src 'doc-a/derived/r1'
        New-Item -ItemType Directory -Path $new -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $new 'canonical.txt'), 'NEW TEXT', [System.Text.UTF8Encoding]::new($false))
        $t = InModuleScope AITriad -Parameters @{ S = $script:Src; RD = $script:Run } { param($S, $RD) Read-ClaimCanonicalText -Run ([pscustomobject]@{ DocId = 'doc-a'; RunId = 'r1'; RunDir = $RD }) -SourcesRoot $S }
        $t | Should -BeExactly 'NEW TEXT'
    }
    It 'falls back to the run dir with ONE warning per run when a sources root is configured' {
        $r = InModuleScope AITriad -Parameters @{ S = $script:Src; RD = $script:Run } {
            param($S, $RD)
            $run = [pscustomobject]@{ DocId = 'doc-a'; RunId = 'r1'; RunDir = $RD }
            $all = @(1..2 | ForEach-Object { Read-ClaimCanonicalText -Run $run -SourcesRoot $S 3>&1 })
            @{ Texts = @($all | Where-Object { $_ -is [string] }); Warns = @($all | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }) }
        }
        $r.Texts | Should -Be @('OLD TEXT', 'OLD TEXT')
        $r.Warns.Count | Should -Be 1
        $r.Warns[0].Message | Should -BeLike '*doc-a/derived/r1/canonical.txt*transition fallback*'
    }
    It 'does not warn when no sources root is configured' {
        $r = InModuleScope AITriad -Parameters @{ RD = $script:Run } {
            param($RD)
            $all = @(Read-ClaimCanonicalText -Run ([pscustomobject]@{ DocId = 'doc-a'; RunId = 'r1'; RunDir = $RD }) -SourcesRoot $null 3>&1)
            @{ Warns = @($all | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count; Text = @($all | Where-Object { $_ -is [string] })[0] }
        }
        $r.Warns | Should -Be 0
        $r.Text | Should -BeExactly 'OLD TEXT'
    }
    It 'throws when neither place has the file' {
        { InModuleScope AITriad -Parameters @{ S = $script:Src } { param($S) Read-ClaimCanonicalText -Run ([pscustomobject]@{ DocId = 'doc-a'; RunId = 'r9'; RunDir = (Join-Path $S 'nope') }) -SourcesRoot $S } } | Should -Throw
    }
    It 'writes the sources layout with exact bytes (no BOM, no newline added) and creates no stray document folder' {
        $p = InModuleScope AITriad -Parameters @{ S = $script:Src } { param($S) Write-ClaimCanonicalToSources -DocId 'doc-a' -RunId 'r1' -Text "caf$([char]0xE9)`nline" -SourcesRoot $S }
        $p | Should -Be (Join-Path $script:Src 'doc-a/derived/r1/canonical.txt')
        $bytes = [System.IO.File]::ReadAllBytes($p)
        [System.Text.UTF8Encoding]::new($false).GetString($bytes) | Should -BeExactly "caf$([char]0xE9)`nline"
        $bytes[0] | Should -Be ([byte][char]'c')
        $none = InModuleScope AITriad -Parameters @{ S = $script:Src } { param($S) Write-ClaimCanonicalToSources -DocId 'no-such-doc' -RunId 'r1' -Text 'x' -SourcesRoot $S 3>$null }
        $none | Should -BeNullOrEmpty
        Test-Path -LiteralPath (Join-Path $script:Src 'no-such-doc') | Should -BeFalse
    }
}

Describe 'Write-ClaimRun writes the sources layout (t/2039)' -Tag 'unit' {
    BeforeEach {
        $script:Store = Join-Path $script:Root "store-$([guid]::NewGuid().ToString('N').Substring(0,6))"
        $script:Src2 = Join-Path $script:Root "src2-$([guid]::NewGuid().ToString('N').Substring(0,6))"
        New-Item -ItemType Directory -Path (Join-Path $script:Src2 'doc-a') -Force | Out-Null
        New-Item -ItemType Directory -Path $script:Store -Force | Out-Null
    }
    It 'writes <Where> and keeps the run-dir copy' -ForEach @(@{ Where = 'the sources copy'; UseSrc = $true }, @{ Where = 'no sources copy (SourcesRoot null)'; UseSrc = $false }) {
        $res = InModuleScope AITriad -Parameters @{ Store = $script:Store; Src = $script:Src2; UseSrc = $UseSrc } {
            param($Store, $Src, $UseSrc)
            $text = 'Alpha holds.'
            $sha = Get-ClaimSha256Hex -Text $text
            $p = @{ StoreRoot = $Store; DocId = 'doc-a'; RunId = 'r1'; CanonicalText = $text; CanonicalSha256 = $sha; JudgeRate = 1.0; ArchiveRoot = (Join-Path (Split-Path -Parent $Store) 'archive-t2039'); SourcesRoot = $(if ($UseSrc) { $Src } else { $null }) }
            $null = Write-ClaimRun @p -WarningAction SilentlyContinue
            @{ Run = [System.IO.File]::ReadAllText((Join-Path $Store 'doc-a/runs/r1/canonical.txt')); Src = (Join-Path $Src 'doc-a/derived/r1/canonical.txt') }
        }
        $res.Run | Should -BeExactly 'Alpha holds.'
        if ($UseSrc) { [System.IO.File]::ReadAllText($res.Src) | Should -BeExactly 'Alpha holds.' } else { Test-Path -LiteralPath $res.Src | Should -BeFalse }
    }
}
