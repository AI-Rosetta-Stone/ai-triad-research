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
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) "t2039-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    New-Item -ItemType Directory -Path $script:Root | Out-Null
}
AfterAll { Remove-Item -LiteralPath $script:Root -Recurse -Force -ErrorAction SilentlyContinue }

AfterAll {
    Exit-IsolatedDataRoot
}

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
    It 'writes <Where>; by default the run-dir copy exists only without a sources copy (t/2679)' -ForEach @(@{ Where = 'the sources copy'; UseSrc = $true }, @{ Where = 'no sources copy (SourcesRoot null)'; UseSrc = $false }) {
        $res = InModuleScope AITriad -Parameters @{ Store = $script:Store; Src = $script:Src2; UseSrc = $UseSrc } {
            param($Store, $Src, $UseSrc)
            $text = 'Alpha holds.'
            $sha = Get-ClaimSha256Hex -Text $text
            $p = @{ StoreRoot = $Store; DocId = 'doc-a'; RunId = 'r1'; CanonicalText = $text; CanonicalSha256 = $sha; JudgeRate = 1.0; ArchiveRoot = (Join-Path (Split-Path -Parent $Store) 'archive-t2039'); SourcesRoot = $(if ($UseSrc) { $Src } else { $null }) }
            $null = Write-ClaimRun @p -WarningAction SilentlyContinue
            @{ RunExists = (Test-Path -LiteralPath (Join-Path $Store 'doc-a/runs/r1/canonical.txt')); Src = (Join-Path $Src 'doc-a/derived/r1/canonical.txt') }
        }
        $res.RunExists | Should -Be (-not $UseSrc)
        if ($UseSrc) { [System.IO.File]::ReadAllText($res.Src) | Should -BeExactly 'Alpha holds.' } else { Test-Path -LiteralPath $res.Src | Should -BeFalse }
    }
}

# Quality p/43#634: the guard, the wiring and the readers, pinned.
Describe 'Get-ClaimCanonicalSourcesRoot guard (t/2039)' -Tag 'unit' {
    BeforeEach {
        $script:G = Join-Path $script:Root "g-$([guid]::NewGuid().ToString('N').Substring(0,6))"
        $script:GData = Join-Path $script:G 'data'
        $script:GSrc = Join-Path $script:G 'sources'
        New-Item -ItemType Directory -Path (Join-Path $script:GData 'claims/v2'), $script:GSrc, "$($script:GData)-x" -Force | Out-Null
    }
    It 'gives the sources dir for a path <Where> the data root' -ForEach @(
        @{ Where = 'inside'; Sub = 'claims/v2'; Sep = '' }
        @{ Where = 'equal to'; Sub = ''; Sep = '' }
        @{ Where = 'inside (trailing slash on the path)'; Sub = 'claims/v2'; Sep = '/' }
        @{ Where = 'equal to (trailing slash on the path)'; Sub = ''; Sep = '/' }
    ) {
        $r = InModuleScope AITriad -Parameters @{ D = $script:GData; S = $script:GSrc; Sub = $Sub; Sep = $Sep } {
            param($D, $S, $Sub, $Sep)
            Mock Get-DataRoot { $D }; Mock Get-SourcesDir { $S }
            $p = if ($Sub) { Join-Path $D $Sub } else { $D }
            Get-ClaimCanonicalSourcesRoot -ForPath ($p + $Sep)
        }
        $r | Should -Be $script:GSrc
    }
    It 'gives the sources dir when the data root itself has a trailing slash' {
        $r = InModuleScope AITriad -Parameters @{ D = $script:GData; S = $script:GSrc } {
            param($D, $S)
            Mock Get-DataRoot { "$D/" }; Mock Get-SourcesDir { $S }
            Get-ClaimCanonicalSourcesRoot -ForPath (Join-Path $D 'claims/v2')
        }
        $r | Should -Be $script:GSrc
    }
    It 'gives $null for <Where>' -ForEach @(
        @{ Where = 'a path outside the data root'; Path = 'elsewhere' }
        @{ Where = 'a sibling that shares the data root as a name prefix (<root>-x)'; Path = 'data-x' }
    ) {
        $r = InModuleScope AITriad -Parameters @{ G = $script:G; D = $script:GData; S = $script:GSrc; Path = $Path } {
            param($G, $D, $S, $Path)
            Mock Get-DataRoot { $D }; Mock Get-SourcesDir { $S }
            Get-ClaimCanonicalSourcesRoot -ForPath (Join-Path $G $Path)
        }
        $r | Should -BeNullOrEmpty
    }
    It 'gives $null when there is no data root (Get-DataRoot throws or returns nothing)' -ForEach @(@{ Mode = 'throws' }, @{ Mode = 'empty' }) {
        $r = InModuleScope AITriad -Parameters @{ D = $script:GData; S = $script:GSrc; Mode = $Mode } {
            param($D, $S, $Mode)
            if ($Mode -eq 'throws') { Mock Get-DataRoot { throw 'no data root' } } else { Mock Get-DataRoot { $null } }
            Mock Get-SourcesDir { $S }
            Get-ClaimCanonicalSourcesRoot -ForPath $D
        }
        $r | Should -BeNullOrEmpty
    }
    It 'applies no guard without -ForPath' {
        $r = InModuleScope AITriad -Parameters @{ S = $script:GSrc } { param($S) Mock Get-DataRoot { throw 'must not be needed' }; Mock Get-SourcesDir { $S }; Get-ClaimCanonicalSourcesRoot }
        $r | Should -Be $script:GSrc
    }
    It 'gives $null when the sources dir is <Case> (no stray folders)' -ForEach @(@{ Case = 'configured but missing' }, @{ Case = 'empty' }, @{ Case = 'null' }, @{ Case = 'not resolvable (Get-SourcesDir throws)' }) {
        $r = InModuleScope AITriad -Parameters @{ D = $script:GData; G = $script:G; Case = $Case } {
            param($D, $G, $Case)
            Mock Get-DataRoot { $D }
            switch ($Case) {
                'configured but missing' { $m = Join-Path $G 'no-such-sources'; Mock Get-SourcesDir { $m }.GetNewClosure() }
                'empty' { Mock Get-SourcesDir { '' } }
                'null' { Mock Get-SourcesDir { $null } }
                default { Mock Get-SourcesDir { throw 'no sources' } }
            }
            Get-ClaimCanonicalSourcesRoot -ForPath $D
        }
        $r | Should -BeNullOrEmpty
    }
}

Describe 'Resolve and Write helpers (t/2039)' -Tag 'unit' {
    BeforeEach {
        $script:H = Join-Path $script:Root "h-$([guid]::NewGuid().ToString('N').Substring(0,6))"
        $script:HSrc = Join-Path $script:H 'sources'
        $script:HRun = Join-Path $script:H 'run'
        New-Item -ItemType Directory -Path (Join-Path $script:HSrc 'doc-h/derived/r1'), $script:HRun -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $script:HSrc 'doc-h/derived/r1/canonical.txt') -Value 'NEW' -NoNewline
        Set-Content -LiteralPath (Join-Path $script:HRun 'canonical.txt') -Value 'OLD' -NoNewline
    }
    It 'names the origin: sources when the new place has it, data when only the run directory does' {
        $r = InModuleScope AITriad -Parameters @{ S = $script:HSrc; RD = $script:HRun } {
            param($S, $RD)
            @{
                New = Resolve-ClaimCanonicalFile -DocId 'doc-h' -RunId 'r1' -RunDir $RD -SourcesRoot $S
                Old = Resolve-ClaimCanonicalFile -DocId 'doc-h' -RunId 'r2' -RunDir $RD -SourcesRoot $S 3>$null
                None = Resolve-ClaimCanonicalFile -DocId 'doc-h' -RunId 'r1' -RunDir $RD -SourcesRoot $null
            }
        }
        $r.New.Origin | Should -BeExactly 'sources'
        $r.Old.Origin | Should -BeExactly 'data'
        $r.None.Origin | Should -BeExactly 'data'
    }
    It 'warns once per RUN, so two runs of one document each warn once' {
        $n = InModuleScope AITriad -Parameters @{ S = $script:HSrc; RD = $script:HRun; U = [guid]::NewGuid().ToString('N').Substring(0, 6) } {
            param($S, $RD, $U)
            $all = foreach ($run in "ra-$U", "rb-$U", "ra-$U") { Resolve-ClaimCanonicalFile -DocId 'doc-h' -RunId $run -RunDir $RD -SourcesRoot $S 3>&1 }
            @($all | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count
        }
        $n | Should -Be 2
    }
    It 'Write-ClaimCanonicalToSources with <Root> as the sources root warns and writes nothing' -ForEach @(@{ Root = 'null' }, @{ Root = 'empty' }) {
        $r = InModuleScope AITriad -Parameters @{ Root = $Root } {
            param($Root)
            $v = if ($Root -eq 'null') { $null } else { '' }
            $all = @(Write-ClaimCanonicalToSources -DocId 'doc-h' -RunId 'r1' -Text 'x' -SourcesRoot $v 3>&1)
            @{ Out = @($all | Where-Object { $_ -is [string] }); Warn = @($all | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count }
        }
        $r.Out.Count | Should -Be 0
        $r.Warn | Should -Be 1
    }
    It 'Read-ClaimCanonicalText without -SourcesRoot asks for the guarded root with -ForPath = the run directory; a bound root skips that' {
        $r = InModuleScope AITriad -Parameters @{ S = $script:HSrc; RD = $script:HRun } {
            param($S, $RD)
            Mock Get-ClaimCanonicalSourcesRoot { $S }
            $run = [pscustomobject]@{ DocId = 'doc-h'; RunId = 'r1'; RunDir = $RD }
            $t1 = Read-ClaimCanonicalText -Run $run
            Should -Invoke Get-ClaimCanonicalSourcesRoot -Times 1 -Exactly -ParameterFilter { $ForPath -eq $RD }
            $t2 = Read-ClaimCanonicalText -Run $run -SourcesRoot $null
            Should -Invoke Get-ClaimCanonicalSourcesRoot -Times 1 -Exactly
            @($t1, $t2)
        }
        $r[0] | Should -BeExactly 'NEW'
        $r[1] | Should -BeExactly 'OLD'
    }
}

Describe 'Write-ClaimRun wiring (t/2039)' -Tag 'unit' {
    It 'defaults ClaimCanonicalKeepRunDirCopy to false (D-223 / t/2679)' {
        InModuleScope AITriad { $script:ClaimCanonicalKeepRunDirCopy } | Should -BeFalse
    }
    BeforeEach {
        $script:W = Join-Path $script:Root "w-$([guid]::NewGuid().ToString('N').Substring(0,6))"
        $script:WStore = Join-Path $script:W 'store'
        $script:WSrc = Join-Path $script:W 'src'
        New-Item -ItemType Directory -Path $script:WStore, (Join-Path $script:WSrc 'doc-w') -Force | Out-Null
    }
    It 'unbound: asks for the guarded root with -ForPath = the store root, and writes the sources copy there' {
        $r = InModuleScope AITriad -Parameters @{ Store = $script:WStore; Src = $script:WSrc } {
            param($Store, $Src)
            Mock Get-ClaimCanonicalSourcesRoot { $Src }
            $text = 'Alpha holds.'
            $null = Write-ClaimRun -StoreRoot $Store -DocId 'doc-w' -RunId 'r1' -CanonicalText $text -CanonicalSha256 (Get-ClaimSha256Hex -Text $text) -JudgeRate 1.0 -ArchiveRoot (Join-Path (Split-Path -Parent $Store) 'arch') -WarningAction SilentlyContinue
            Should -Invoke Get-ClaimCanonicalSourcesRoot -Times 1 -Exactly -ParameterFilter { $ForPath -eq $Store }
            Test-Path -LiteralPath (Join-Path $Src 'doc-w/derived/r1/canonical.txt')
        }
        $r | Should -BeTrue
    }
    It 'a bound -SourcesRoot is used and the default lookup is not consulted; a bound $null writes no sources copy' {
        $r = InModuleScope AITriad -Parameters @{ Store = $script:WStore; Src = $script:WSrc; Other = (Join-Path $script:W 'other') } {
            param($Store, $Src, $Other)
            New-Item -ItemType Directory -Path (Join-Path $Other 'doc-w') -Force | Out-Null
            Mock Get-ClaimCanonicalSourcesRoot { $Other }
            $text = 'Alpha holds.'; $sha = Get-ClaimSha256Hex -Text $text; $arch = Join-Path (Split-Path -Parent $Store) 'arch'
            $null = Write-ClaimRun -StoreRoot $Store -DocId 'doc-w' -RunId 'r1' -CanonicalText $text -CanonicalSha256 $sha -JudgeRate 1.0 -ArchiveRoot $arch -SourcesRoot $Src -WarningAction SilentlyContinue
            Should -Invoke Get-ClaimCanonicalSourcesRoot -Times 0 -Exactly
            $null = Write-ClaimRun -StoreRoot $Store -DocId 'doc-w' -RunId 'r2' -CanonicalText $text -CanonicalSha256 $sha -JudgeRate 1.0 -ArchiveRoot $arch -SourcesRoot $null -WarningAction SilentlyContinue
            @{ Bound = (Test-Path -LiteralPath (Join-Path $Src 'doc-w/derived/r1/canonical.txt')); Other = (Test-Path -LiteralPath (Join-Path $Other 'doc-w/derived/r1/canonical.txt')); NullRun = (Test-Path -LiteralPath (Join-Path $Src 'doc-w/derived/r2/canonical.txt')) }
        }
        $r.Bound | Should -BeTrue
        $r.Other | Should -BeFalse
        $r.NullRun | Should -BeFalse
    }
    It 'with the run-dir copy switched off: kept when there is no sources root, dropped when the sources copy was written' -ForEach @(@{ UseSrc = $false; Expect = $true }, @{ UseSrc = $true; Expect = $false }) {
        $r = InModuleScope AITriad -Parameters @{ Store = $script:WStore; Src = $script:WSrc; UseSrc = $UseSrc } {
            param($Store, $Src, $UseSrc)
            $script:ClaimCanonicalKeepRunDirCopy = $false
            try {
                $text = 'Alpha holds.'
                $root = if ($UseSrc) { $Src } else { $null }
                $null = Write-ClaimRun -StoreRoot $Store -DocId 'doc-w' -RunId 'r1' -CanonicalText $text -CanonicalSha256 (Get-ClaimSha256Hex -Text $text) -JudgeRate 1.0 -ArchiveRoot (Join-Path (Split-Path -Parent $Store) 'arch') -SourcesRoot $root -WarningAction SilentlyContinue
            } finally { $script:ClaimCanonicalKeepRunDirCopy = $false }
            Test-Path -LiteralPath (Join-Path $Store 'doc-w/runs/r1/canonical.txt')
        }
        $r | Should -Be $Expect
    }
}

Describe 'the four canonical.txt readers go through Read-ClaimCanonicalText (t/2039)' -Tag 'unit' {
    BeforeEach {
        $script:RR = Join-Path $script:Root "rr-$([guid]::NewGuid().ToString('N').Substring(0,6))"
        New-Item -ItemType Directory -Path $script:RR -Force | Out-Null
    }
    It 'Invoke-ClaimEvidenceProfilePass reads canonical text through the resolver' {
        InModuleScope AITriad -Parameters @{ RR = $script:RR } {
            param($RR)
            Mock Read-ClaimCanonicalText { 'X' }
            $run = [pscustomobject]@{ DocId = 'doc-r'; RunId = 'r1'; RunDir = $RR; Claims = @() }
            try { $null = Invoke-ClaimEvidenceProfilePass -Run $run -Ledger ([pscustomobject]@{}) -Caller { } -Model 'gemini-3.5-flash-lite' -WarningAction SilentlyContinue 3>$null } catch { $null = $_ }
            Should -Invoke Read-ClaimCanonicalText -Times 1 -Exactly
        }
    }
    It 'Invoke-ClaimEntityPass reads canonical text through the resolver' {
        InModuleScope AITriad -Parameters @{ RR = $script:RR } {
            param($RR)
            Mock Read-ClaimCanonicalText { 'X' }
            Mock Invoke-ClaimNodeCli { [pscustomobject]@{ error = [pscustomobject]@{ code = 'stop'; message = 'stop' } } }
            $run = [pscustomobject]@{ DocId = 'doc-r'; RunId = 'r1'; RunDir = $RR; Claims = @() }
            try { $null = Invoke-ClaimEntityPass -Run $run -Session ([pscustomobject]@{}) -WarningAction SilentlyContinue } catch { $null = $_ }
            Should -Invoke Read-ClaimCanonicalText -Times 1 -Exactly
        }
    }
    It 'Invoke-ClaimVocabularyPass reads canonical text through the resolver' {
        InModuleScope AITriad -Parameters @{ RR = $script:RR } {
            param($RR)
            Mock Read-ClaimCanonicalText { 'X' }
            Mock Assert-ClaimModelPinned { }
            Mock Invoke-ClaimNodeCli { [pscustomobject]@{ error = [pscustomobject]@{ code = 'stop'; message = 'stop' } } }
            $run = [pscustomobject]@{ DocId = 'doc-r'; RunId = 'r1'; RunDir = $RR; Claims = @() }
            try { $null = Invoke-ClaimVocabularyPass -Run $run -Session ([pscustomobject]@{}) -Ledger ([pscustomobject]@{}) -Caller { } -Model 'gemini-3.5-flash-lite' -WarningAction SilentlyContinue } catch { $null = $_ }
            Should -Invoke Read-ClaimCanonicalText -Times 1 -Exactly
        }
    }
    It 'Export-ClaimJudgeItems reads canonical text through the resolver' {
        $out = Join-Path $script:RR 'items.json'
        InModuleScope AITriad -Parameters @{ RR = $script:RR; Out = $out } {
            param($RR, $Out)
            Mock Read-ClaimCanonicalText { 'X' }
            Mock Get-ClaimEnrichRun { [pscustomobject]@{ DocId = 'doc-r'; RunId = 'r1'; RunDir = $RR; Claims = @() } }
            try { $null = Export-ClaimJudgeItems -Documents @([pscustomobject]@{ doc_id = 'doc-r'; run_id = 'r1' }) -StoreRoot $RR -OutFile $Out -Remaining -WarningAction SilentlyContinue 6>$null } catch { $null = $_ }
            Should -Invoke Read-ClaimCanonicalText -Times 1 -Exactly
        }
    }
}
