# Tag: unit (t/2718)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/2718 (D-228 b): the per-document extract-coverage cap (0.50) at the two writers of claims.jsonl, with the REAL writers.
    Spec: research/comp-linguist/docs/extract-coverage-cap-spec.md (t/2716). An over-cap run is trimmed with a WARN (whole claims,
    judge-rejected first), never refused; exactly 0.50 passes.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) "t2718-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    New-Item -ItemType Directory -Path $script:Root | Out-Null
    # Ten distinct 50-character blocks (no two share a 40-character window). A claim that quotes block n covers exactly its 50 characters.
    $script:Blk = @(1..10 | ForEach-Object { $n = $_; $rng = [System.Random]::new(1000 + $n); -join (1..50 | ForEach-Object { [char](97 + $rng.Next(0, 26)) }) })
    $script:Doc = $script:Blk -join ''   # 500 characters, no whitespace
}
AfterAll { Remove-Item -LiteralPath $script:Root -Recurse -Force -ErrorAction SilentlyContinue }

Describe 'Get-ClaimCoverageShare (t/2718)' -Tag 'unit' {
    It 'counts the characters of the document that the propositions reproduce in 40-character windows' {
        InModuleScope AITriad -Parameters @{ Doc = $script:Doc; B = $script:Blk } {
            param($Doc, $B)
            Get-ClaimCoverageShare -DocumentText $Doc -Propositions @($B[0], $B[1]) | Should -Be 0.2
            Get-ClaimCoverageShare -DocumentText $Doc -Propositions @($B[0].Substring(0, 39)) | Should -Be 0.0   # shorter than one window
            Get-ClaimCoverageShare -DocumentText '' -Propositions @($B[0]) | Should -Be 0.0
        }
    }
    It 'collapses whitespace on both sides' {
        InModuleScope AITriad -Parameters @{ B = $script:Blk } {
            param($B)
            # Document: block 0 with runs of whitespace inside it; proposition: the same block with different whitespace. After collapsing both read
            # "aaaaaaaaaa aaaaaaaaaa ..." with single spaces, so the whole block (52 characters) is covered.
            $doc = $B[0].Insert(10, "`n`n").Insert(21, '   ') + ' ' + $B[1]
            $prop = $B[0].Insert(10, "`t").Insert(20, ' ')
            Get-ClaimCoverageShare -DocumentText $doc -Propositions @($prop) | Should -BeGreaterThan 0.4
        }
    }
}

Describe 'Invoke-ClaimCoverageTrim (t/2718)' -Tag 'unit' {
    BeforeAll {
        $script:MkClaims = {
            param($B, [int[]]$Idx, [int[]]$Rejected = @())
            @(foreach ($i in $Idx) { [ordered]@{ claim_id = ('c{0:D2}' -f $i); proposition = $B[$i]; status = $(if ($Rejected -contains $i) { 'rejected' } else { 'accepted' }) } })
        }
    }
    It 'exactly 0.50 passes untouched (the cap is inclusive)' {
        InModuleScope AITriad -Parameters @{ Doc = $script:Doc; B = $script:Blk; Mk = $script:MkClaims } {
            param($Doc, $B, $Mk)
            $r = Invoke-ClaimCoverageTrim -DocumentText $Doc -Claims (& $Mk $B 0, 1, 2, 3, 4) -DocId d -WarningVariable w -WarningAction SilentlyContinue
            @($r.Kept).Count | Should -Be 5
            @($r.Dropped).Count | Should -Be 0
            @($w).Count | Should -Be 0
        }
    }
    It 'over the cap: drops whole claims, rejected first, until the share is at or under 0.50, and WARNs once' {
        InModuleScope AITriad -Parameters @{ Doc = $script:Doc; B = $script:Blk; Mk = $script:MkClaims } {
            param($Doc, $B, $Mk)
            $claims = & $Mk $B (0..7) @(3, 6)   # 8 blocks = 0.80; c03 and c06 are judge-rejected
            $r = Invoke-ClaimCoverageTrim -DocumentText $Doc -Claims $claims -DocId doc-x -WarningVariable w -WarningAction SilentlyContinue
            @($w).Count | Should -Be 1
            "$($w[0])" | Should -Match 'doc-x'
            "$($w[0])" | Should -Match 'dropped 3 whole claim'
            @($r.Dropped | ForEach-Object { $_['claim_id'] }) | Should -Be @('c03', 'c06', 'c00')   # rejected first (ties by claim_id), then the rest
            @($r.Kept).Count | Should -Be 5
            $r.ShareBefore | Should -Be 0.8
            $r.ShareAfter | Should -Be 0.5
            Get-ClaimCoverageShare -DocumentText $Doc -Propositions @($r.Kept | ForEach-Object { $_['proposition'] }) | Should -BeLessOrEqual 0.5
            foreach ($k in $r.Kept) { $k['proposition'] | Should -BeIn $B }   # a claim is never shortened
        }
    }
}

Describe 'Invoke-ClaimCoverageTrim on real-file-shaped text (t/2718, CL review notes)' -Tag 'unit' {
    It 'non-ASCII text: measures and trims the same way, and ties break on the claim id ORDINALLY (the Python reference), not by culture' {
        InModuleScope AITriad {
            $a = 'Überraschend, die Lösung für große Probleme: „naïve“ Ansätze – wie café-Politik – scheitern häufig.'   # 97 chars, non-ASCII
            $b = 'Les régimes d exception, déjà évoqués à Zürich, ne résolvent ni la crise ni l accès à l énergie propre.'
            $doc = $a + ' ' + $b
            $claims = @(
                [ordered]@{ claim_id = 'a1'; proposition = $a; status = 'accepted'; evidence = @() },
                [ordered]@{ claim_id = 'B1'; proposition = $b; status = 'accepted'; evidence = @() })
            Get-ClaimCoverageShare -DocumentText $doc -Propositions @($a, $b) | Should -BeGreaterThan 0.95
            $r = Invoke-ClaimCoverageTrim -DocumentText $doc -Claims $claims -DocId nonascii -WarningAction SilentlyContinue
            @($r.Kept).Count | Should -Be 1
            $r.ShareAfter | Should -BeLessOrEqual 0.5
            $rng = [System.Random]::new(77); $alpha = 'äöüéèñçßabcdefghijklmnopqrstuvwxyz'.ToCharArray()
            $p1 = -join (1..60 | ForEach-Object { $alpha[$rng.Next(0, $alpha.Length)] }); $p2 = -join (1..60 | ForEach-Object { $alpha[$rng.Next(0, $alpha.Length)] })
            $docT = $p1 + $p2
            $tie = @(
                [ordered]@{ claim_id = 'a1'; proposition = $p1; status = 'accepted'; evidence = @() },
                [ordered]@{ claim_id = 'B1'; proposition = $p2; status = 'accepted'; evidence = @() })
            $r2 = Invoke-ClaimCoverageTrim -DocumentText $docT -Claims $tie -DocId tie -Cap 0.5 -WarningAction SilentlyContinue
            @($r2.Dropped | ForEach-Object { $_['claim_id'] }) | Should -Be @('B1')   # ordinal: 'B' (66) sorts before 'a' (97); a culture-aware sort would drop a1
        }
    }
}

Describe 'the two writers apply the cap (t/2718)' -Tag 'unit' {
    It 'Write-ClaimRun trims an over-cap run, logs the WARN and writes only the kept claims' {
        $store = Join-Path $script:Root 'store'; New-Item -ItemType Directory -Path $store -Force | Out-Null
        $res = InModuleScope AITriad -Parameters @{ Store = $store; Doc = $script:Doc; B = $script:Blk; Arch = (Join-Path $script:Root 'arch') } {
            param($Store, $Doc, $B, $Arch)
            $claims = @(0..7 | ForEach-Object { [ordered]@{ claim_id = ('c{0:D2}' -f $_); proposition = $B[$_]; status = 'accepted'; evidence = @() } })
            $null = Write-ClaimRun -StoreRoot $Store -DocId 'doc-cap' -RunId 'r1' -CanonicalText $Doc -CanonicalSha256 (Get-ClaimSha256Hex -Text $Doc) -JudgeRate 1.0 -Claims $claims -ArchiveRoot $Arch -SourcesRoot $null -WarningVariable w -WarningAction SilentlyContinue
            @{ Warns = @($w | ForEach-Object { "$_" }); Lines = @([System.IO.File]::ReadAllLines((Join-Path $Store 'doc-cap/runs/r1/claims.jsonl')) | Where-Object { $_ }) }
        }
        @($res.Warns | Where-Object { $_ -match 'coverage|over the' }).Count | Should -BeGreaterThan 0
        $res.Lines.Count | Should -Be 5
    }
    It 'Write-ClaimRun leaves a run at or under the cap alone' {
        $store = Join-Path $script:Root 'store2'; New-Item -ItemType Directory -Path $store -Force | Out-Null
        $n = InModuleScope AITriad -Parameters @{ Store = $store; Doc = $script:Doc; B = $script:Blk; Arch = (Join-Path $script:Root 'arch2') } {
            param($Store, $Doc, $B, $Arch)
            $claims = @(0..4 | ForEach-Object { [ordered]@{ claim_id = ('c{0:D2}' -f $_); proposition = $B[$_]; status = 'accepted'; evidence = @() } })
            $null = Write-ClaimRun -StoreRoot $Store -DocId 'doc-ok' -RunId 'r1' -CanonicalText $Doc -CanonicalSha256 (Get-ClaimSha256Hex -Text $Doc) -JudgeRate 1.0 -Claims $claims -ArchiveRoot $Arch -SourcesRoot $null -WarningAction SilentlyContinue
            @([System.IO.File]::ReadAllLines((Join-Path $Store 'doc-ok/runs/r1/claims.jsonl')) | Where-Object { $_ }).Count
        }
        $n | Should -Be 5
    }
    It 'Save-ClaimJudgedRun (the judge import writer) trims too, judge-rejected claims first, and keeps manifest.claims in step' {
        $runDir = Join-Path $script:Root 'judge/doc-j/runs/r1'; New-Item -ItemType Directory -Path $runDir -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $runDir 'canonical.txt'), $script:Doc)
        [System.IO.File]::WriteAllText((Join-Path $runDir 'manifest.json'), '{"run_id":"r1","claims":8}')
        $out = InModuleScope AITriad -Parameters @{ RunDir = $runDir; B = $script:Blk } {
            param($RunDir, $B)
            $claims = @(0..7 | ForEach-Object {
                    $c = [pscustomobject]@{ claim_id = ('c{0:D2}' -f $_); proposition = $B[$_]; status = 'accepted'; evidence = @() }
                    if ($_ -in 2, 5) { $c.status = 'rejected' }
                    $c })
            $run = [pscustomobject]@{ DocId = 'doc-j'; RunId = 'r1'; RunDir = $RunDir }
            Save-ClaimJudgedRun -Run $run -Claims $claims -Audit $null -WarningVariable w -WarningAction SilentlyContinue
            @{ Warns = @($w | ForEach-Object { "$_" }); Ids = @([System.IO.File]::ReadAllLines((Join-Path $RunDir 'claims.jsonl')) | Where-Object { $_ } | ForEach-Object { ($_ | ConvertFrom-Json).claim_id }); Manifest = ([System.IO.File]::ReadAllText((Join-Path $RunDir 'manifest.json')) | ConvertFrom-Json) }
        }
        @($out.Warns | Where-Object { $_ -match 'over the' }).Count | Should -Be 1
        $out.Ids.Count | Should -Be 5
        $out.Ids | Should -Not -Contain 'c02'
        $out.Ids | Should -Not -Contain 'c05'
        $out.Manifest.claims | Should -Be 5
    }
}

Describe 'the cap is never skipped: a writer without canonical text refuses (t/2718, TL review of #8193)' -Tag 'unit' {
    It 'Save-ClaimJudgedRun with no canonical text anywhere throws an ActionableError and leaves claims.jsonl and manifest.json byte for byte as they were' {
        $runDir = Join-Path $script:Root 'nocanon/doc-n/runs/r1'; New-Item -ItemType Directory -Path $runDir -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $runDir 'claims.jsonl'), '{"claim_id":"c00","proposition":"old"}' + "`n")
        [System.IO.File]::WriteAllText((Join-Path $runDir 'manifest.json'), '{"run_id":"r1","claims":1}')
        $before = @{ C = [System.IO.File]::ReadAllText((Join-Path $runDir 'claims.jsonl')); M = [System.IO.File]::ReadAllText((Join-Path $runDir 'manifest.json')) }
        $err = InModuleScope AITriad -Parameters @{ RunDir = $runDir; B = $script:Blk } {
            param($RunDir, $B)
            $claims = @([pscustomobject]@{ claim_id = 'c00'; proposition = $B[0]; status = 'accepted' })
            $run = [pscustomobject]@{ DocId = 'doc-n'; RunId = 'r1'; RunDir = $RunDir }
            try { Save-ClaimJudgedRun -Run $run -Claims $claims -Audit $null -WarningAction SilentlyContinue; $null } catch { $_.Exception.Message + ' | ' + "$($_.TargetObject)" }
        }
        $err | Should -Not -BeNullOrEmpty -Because 'a judge import must not write uncapped claims when the canonical text is missing'
        [System.IO.File]::ReadAllText((Join-Path $runDir 'claims.jsonl')) | Should -BeExactly $before.C
        [System.IO.File]::ReadAllText((Join-Path $runDir 'manifest.json')) | Should -BeExactly $before.M
    }
    It 'Write-ClaimRun with claims but an empty canonical text throws and creates no run directory' {
        $store = Join-Path $script:Root 'store-empty'; New-Item -ItemType Directory -Path $store -Force | Out-Null
        $err = InModuleScope AITriad -Parameters @{ Store = $store; B = $script:Blk; Arch = (Join-Path $script:Root 'arch-empty') } {
            param($Store, $B, $Arch)
            $claims = @([ordered]@{ claim_id = 'c00'; proposition = $B[0]; status = 'accepted'; evidence = @() })
            try { $null = Write-ClaimRun -StoreRoot $Store -DocId 'doc-e' -RunId 'r1' -CanonicalText '' -CanonicalSha256 (Get-ClaimSha256Hex -Text '') -JudgeRate 1.0 -Claims $claims -ArchiveRoot $Arch -SourcesRoot $null -WarningAction SilentlyContinue; $null } catch { $_.Exception.Message }
        }
        $err | Should -Match 'canonical text is empty'
        Test-Path -LiteralPath (Join-Path $store 'doc-e/runs/r1') | Should -BeFalse
    }
}
