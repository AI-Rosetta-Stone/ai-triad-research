# Tag: unit (t/2205)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Get-AITriadTopicContext returns the SAME context while its inputs are unchanged, and builds a new one when any input changes (t/2205, PA t/2205#1, TL p/37#1321).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Builtin = Join-Path $PSScriptRoot '..' 'lib' 'topic' 'builtin-ai-manifest.json'
    function script:New-Root([string]$Json) {
        $d = Join-Path ([System.IO.Path]::GetTempPath()) "ctx-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Path $d | Out-Null
        if ($Json) { [System.IO.File]::WriteAllText((Join-Path $d 'topic.json'), $Json) }
        $d
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'Get-AITriadTopicContext cache (t/2205)' -Tag 'unit' {
    BeforeEach { InModuleScope AITriad { $script:TopicContextCache = @{}; $script:TopicManifestReadCache = @{}; $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new() } }

    It 'returns the very same object on a second call while nothing changed' {
        $root = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $r = InModuleScope AITriad -Parameters @{ R = $root } { param($R) $a = Get-AITriadTopicContext -DataRoot $R 3>$null; $b = Get-AITriadTopicContext -DataRoot $R 3>$null; [object]::ReferenceEquals($a, $b) }
        $r | Should -BeTrue
    }

    It 'builds a NEW context when topic.json is rewritten (same size)' {
        $root = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $json = Get-Content -Raw -LiteralPath $script:Builtin
        $r = InModuleScope AITriad -Parameters @{ R = $root; J = $json } {
            param($R, $J)
            $a = Get-AITriadTopicContext -DataRoot $R 3>$null
            # Same length (one letter changed); the write time moves, as it does for any real edit.
            $path = Join-Path $R 'topic.json'
            $stamp = (Get-Item -LiteralPath $path).LastWriteTimeUtc
            [System.IO.File]::WriteAllText($path, $J.Replace('"ai-policy"', '"ai-poliqy"'))
            (Get-Item -LiteralPath $path).LastWriteTimeUtc = $stamp.AddSeconds(5)
            $b = Get-AITriadTopicContext -DataRoot $R 3>$null
            @{ Same = [object]::ReferenceEquals($a, $b); IdA = $a.TopicId; IdB = $b.TopicId }
        }
        $r.Same | Should -BeFalse
        $r.IdA | Should -Be 'ai-policy'
        $r.IdB | Should -Be 'ai-poliqy'
    }

    It 'a rewrite that keeps the length AND the write time still gives a new context built from the NEW manifest (PA t/2205#2)' {
        $root = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $json = Get-Content -Raw -LiteralPath $script:Builtin
        $r = InModuleScope AITriad -Parameters @{ R = $root; J = $json } {
            param($R, $J)
            $a = Get-AITriadTopicContext -DataRoot $R 3>$null
            $path = Join-Path $R 'topic.json'
            $stamp = (Get-Item -LiteralPath $path).LastWriteTimeUtc
            [System.IO.File]::WriteAllText($path, $J.Replace('"ai-policy"', '"ai-poliqy"'))
            (Get-Item -LiteralPath $path).LastWriteTimeUtc = $stamp
            $b = Get-AITriadTopicContext -DataRoot $R 3>$null
            @{ Same = [object]::ReferenceEquals($a, $b); IdB = $b.TopicId }
        }
        $r.Same | Should -BeFalse
        $r.IdB | Should -Be 'ai-poliqy'
    }

    It 'a topic.json that cannot be read does not break reads: the context is invalid, nothing is cached, and it recovers when the file is free (PA t/2205#1)' {
        $root = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $path = Join-Path $root 'topic.json'
        $fs = [System.IO.File]::Open($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        try {
            $held = InModuleScope AITriad -Parameters @{ R = $root } {
                param($R)
                $err = $null; $c = $null
                try { $c = Get-AITriadTopicContext -DataRoot $R -WarningAction SilentlyContinue 3>$null } catch { $err = $_ }
                @{ Err = [bool]$err; Cached = $script:TopicContextCache.ContainsKey($R); Valid = $(if ($c) { $c.IsValid } else { $null }); TopicId = $(if ($c) { $c.TopicId } else { $null }) }
            }
        }
        finally { $fs.Dispose() }
        $held.Err | Should -BeFalse -Because 'an unreadable topic.json must not turn into a throw for every wrapped command'
        $held.Cached | Should -BeFalse
        $held.TopicId | Should -Be 'ai-policy' -Because 'a read falls back to the built-in pack'
        $after = InModuleScope AITriad -Parameters @{ R = $root } { param($R) $c = Get-AITriadTopicContext -DataRoot $R 3>$null; @{ Valid = $c.IsValid; Cached = $script:TopicContextCache.ContainsKey($R) } }
        $after.Valid | Should -BeTrue
        $after.Cached | Should -BeTrue
    }

    It 'builds a new context when topic.json appears after an absent one, and when it is removed' {
        $root = script:New-Root $null
        $r = InModuleScope AITriad -Parameters @{ R = $root; J = (Get-Content -Raw -LiteralPath $script:Builtin) } {
            param($R, $J)
            $a = Get-AITriadTopicContext -DataRoot $R 3>$null
            [System.IO.File]::WriteAllText((Join-Path $R 'topic.json'), $J.Replace('"ai-policy"', '"zoo-topic"'))
            $b = Get-AITriadTopicContext -DataRoot $R 3>$null
            Remove-Item -LiteralPath (Join-Path $R 'topic.json')
            $c = Get-AITriadTopicContext -DataRoot $R 3>$null
            @{ AB = [object]::ReferenceEquals($a, $b); BC = [object]::ReferenceEquals($b, $c); IdB = $b.TopicId; IdC = $c.TopicId }
        }
        $r.AB | Should -BeFalse
        $r.BC | Should -BeFalse
        $r.IdB | Should -Be 'zoo-topic'
        $r.IdC | Should -Be 'ai-policy'
    }

    It 'builds a new context when the sources root or the conflicts directory changes' {
        $root = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $script:S = Join-Path $R 'src1'; $script:C = Join-Path $R 'conflicts'
            Mock Get-SourcesDir { $script:S }
            Mock Get-ConflictsDir { $script:C }
            $a = Get-AITriadTopicContext -DataRoot $R 3>$null
            $script:S = Join-Path $R 'src2'
            $b = Get-AITriadTopicContext -DataRoot $R 3>$null
            $script:C = Join-Path $R 'other-conflicts'
            $c = Get-AITriadTopicContext -DataRoot $R 3>$null
            @{ AB = [object]::ReferenceEquals($a, $b); BC = [object]::ReferenceEquals($b, $c); SrcB = $b.SourcesRoot; ConfC = $c.ConflictsDir }
        }
        $r.AB | Should -BeFalse
        $r.BC | Should -BeFalse
        $r.SrcB | Should -BeLike '*src2'
        $r.ConfC | Should -BeLike '*other-conflicts'
    }

    It 'two data roots keep two contexts' {
        $r1 = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin); $r2 = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $r = InModuleScope AITriad -Parameters @{ A = $r1; B = $r2 } {
            param($A, $B)
            $a1 = Get-AITriadTopicContext -DataRoot $A 3>$null; $b1 = Get-AITriadTopicContext -DataRoot $B 3>$null
            $a2 = Get-AITriadTopicContext -DataRoot $A 3>$null; $b2 = Get-AITriadTopicContext -DataRoot $B 3>$null
            @{ A = [object]::ReferenceEquals($a1, $a2); B = [object]::ReferenceEquals($b1, $b2); AB = [object]::ReferenceEquals($a1, $b1) }
        }
        $r.A | Should -BeTrue
        $r.B | Should -BeTrue
        $r.AB | Should -BeFalse
    }

    It 'never caches a failure: an unreadable topic.json state that throws is retried, and a valid file afterwards works' {
        $root = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            Mock Get-AITriadTopicManifestForRead { throw 'boom' }
            $err = try { $null = Get-AITriadTopicContext -DataRoot $R 3>$null; $null } catch { $_ }
            $cached = $script:TopicContextCache.ContainsKey($R)
            Mock Get-AITriadTopicManifestForRead { Get-AITriadDefaultTopicManifest }
            $ok = Get-AITriadTopicContext -DataRoot $R 3>$null
            @{ Err = [bool]$err; Cached = $cached; Ok = $ok.IsValid }
        }
        $r.Err | Should -BeTrue
        $r.Cached | Should -BeFalse
        $r.Ok | Should -BeTrue
    }

    It 'an invalid topic.json gives an invalid context, once-per-process ERROR line, and the same object on the next call' {
        $root = script:New-Root '{"packFormat":1}'
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $w1 = $null; $a = Get-AITriadTopicContext -DataRoot $R -WarningVariable w1 -WarningAction SilentlyContinue
            $w2 = $null; $b = Get-AITriadTopicContext -DataRoot $R -WarningVariable w2 -WarningAction SilentlyContinue
            @{ Same = [object]::ReferenceEquals($a, $b); Valid = $a.IsValid; Problem = $a.ValidityProblem; W1 = @($w1).Count; W2 = @($w2).Count }
        }
        $r.Same | Should -BeTrue
        $r.Valid | Should -BeFalse
        $r.Problem | Should -Not -BeNullOrEmpty
        $r.W1 | Should -BeGreaterThan 0
        $r.W2 | Should -Be 0
    }

    It 'an unresolvable sources root is a warning with the reason, and the context has no SourcesRoot' {
        $root = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            Mock Get-SourcesDir { throw 'no sources here' }
            $w = $null; $c = Get-AITriadTopicContext -DataRoot $R -WarningVariable w -WarningAction SilentlyContinue
            @{ W = @($w | ForEach-Object { "$_" }); S = $c.SourcesRoot }
        }
        $r.S | Should -Be ''
        $r.W | Should -Contain 'Get-AITriadTopicContext: the sources root could not be resolved (no sources here); the context has no SourcesRoot.'
    }

    It 'the validity problem of an invalid topic.json is its first Error/Problem line, without leading space; a bare failure names the file' {
        $root = script:New-Root '{"packFormat":1}'
        $r = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $c1 = Get-AITriadTopicContext -DataRoot $R -WarningAction SilentlyContinue 3>$null
            $script:TopicContextCache = @{}
            Mock Get-AITriadTopicManifest { throw 'plain failure with no marker line' }
            $c2 = Get-AITriadTopicContext -DataRoot $R -WarningAction SilentlyContinue 3>$null
            @{ P1 = $c1.ValidityProblem; P2 = $c2.ValidityProblem }
        }
        $r.P1 | Should -BeLike 'Error:*'
        $r.P1 | Should -Not -BeLike ' *'
        $r.P2 | Should -Be "topic.json at '$(Join-Path $root 'topic.json')' is invalid"
    }

    It 'the conflicts directory: inside the data root it is kept (any case, either separator); outside or refused it is left out with ONE warning that says why' {
        $root = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $outside = script:New-Root $null
        $r = InModuleScope AITriad -Parameters @{ R = $root; O = $outside } {
            param($R, $O)
            $script:CD = Join-Path $R 'conflicts'
            Mock Get-ConflictsDir { $script:CD }
            $script:TopicContextConflictsWarned = [System.Collections.Generic.HashSet[string]]::new()
            $out = @{}
            $w = $null; $out.In = (Get-AITriadTopicContext -DataRoot $R -WarningVariable w -WarningAction SilentlyContinue).ConflictsDir; $out.InW = @($w).Count
            $script:TopicContextCache = @{}
            $script:CD = ($R.ToUpperInvariant() + '/Conflicts'); $out.UpperIn = (Get-AITriadTopicContext -DataRoot $R 3>$null).ConflictsDir
            $script:TopicContextCache = @{}; $script:CD = $O
            $w = $null; $out.Out = (Get-AITriadTopicContext -DataRoot $R -WarningVariable w -WarningAction SilentlyContinue).ConflictsDir; $out.OutW = @($w | ForEach-Object { "$_" })
            $script:TopicContextCache = @{}
            $w = $null; $null = Get-AITriadTopicContext -DataRoot $R -WarningVariable w -WarningAction SilentlyContinue; $out.OutAgain = @($w).Count
            $script:TopicContextCache = @{}; $script:CD = Join-Path $R 'con'
            $w = $null; $out.Bad = (Get-AITriadTopicContext -DataRoot $R -WarningVariable w -WarningAction SilentlyContinue).ConflictsDir; $out.BadW = @($w | ForEach-Object { "$_" })
            $out
        }
        $r.In | Should -Be ([System.IO.Path]::Combine($root, 'conflicts'))
        $r.InW | Should -Be 0
        if ($IsWindows) { $r.UpperIn | Should -Not -BeNullOrEmpty -Because 'the comparison is case-insensitive on Windows' }
        $r.Out | Should -Be ''
        @($r.OutW).Count | Should -Be 1
        $r.OutW[0] | Should -BeLike "*the conflicts directory '$outside*' cannot be part of the topic context (it is outside the data root '$root')*Set conflicts_dir in .aitriad.json*"
        $r.OutAgain | Should -Be 0 -Because 'one warning per process and directory'
        $r.Bad | Should -Be ''
        $r.BadW[0] | Should -BeLike "*cannot be part of the topic context (ConflictsDir 'con' is not a relative directory*"
    }

    It 'a context built with a conflicts directory inside the root is cached, and not when topic.json is unreadable' {
        $root = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $path = Join-Path $root 'topic.json'
        $fs = [System.IO.File]::Open($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        try {
            $held = InModuleScope AITriad -Parameters @{ R = $root } {
                param($R)
                $script:CD = Join-Path $R 'conflicts'; Mock Get-ConflictsDir { $script:CD }
                $null = Get-AITriadTopicContext -DataRoot $R -WarningAction SilentlyContinue 3>$null
                $script:TopicContextCache.ContainsKey($R)
            }
        }
        finally { $fs.Dispose() }
        $held | Should -BeFalse
        $free = InModuleScope AITriad -Parameters @{ R = $root } { param($R) $script:CD = Join-Path $R 'conflicts'; Mock Get-ConflictsDir { $script:CD }; $null = Get-AITriadTopicContext -DataRoot $R 3>$null; $script:TopicContextCache.ContainsKey($R) }
        $free | Should -BeTrue
    }

    It 'the worktree main root is kept once found, and an unresolvable one is asked again (PA t/2205 note)' {
        $r = InModuleScope AITriad {
            $script:WorktreeMainRootCache = @{}
            $script:Calls = 0
            Mock Get-WorktreeMainRoot { $script:Calls++; if ($script:Calls -le 2) { $null } else { 'C:/main' } }
            $a = Get-WorktreeMainRootCached -Path 'C:/x'; $b = Get-WorktreeMainRootCached -Path 'C:/x'
            $c = Get-WorktreeMainRootCached -Path 'C:/x'; $d = Get-WorktreeMainRootCached -Path 'C:/x'
            @{ A = $a; B = $b; C = $c; D = $d; Calls = $script:Calls }
        }
        $r.A | Should -BeNullOrEmpty
        $r.B | Should -BeNullOrEmpty
        $r.C | Should -Be 'C:/main'
        $r.D | Should -Be 'C:/main'
        $r.Calls | Should -Be 3 -Because 'two misses asked again, the found root asked once'
    }

    It 'a warm call is fast (the PR states the measured figure; this bound is loose so a slow runner does not flake)' {
        $root = script:New-Root (Get-Content -Raw -LiteralPath $script:Builtin)
        $ms = InModuleScope AITriad -Parameters @{ R = $root } {
            param($R)
            $null = Get-AITriadTopicContext -DataRoot $R 3>$null
            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            1..30 | ForEach-Object { $null = Get-AITriadTopicContext -DataRoot $R 3>$null }
            $sw.Elapsed.TotalMilliseconds / 30
        }
        Write-Host "warm Get-AITriadTopicContext: $([math]::Round($ms, 2)) ms per call"
        $ms | Should -BeLessThan 10
    }
}
