# Tag: ingestion (t/1246)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/1246 (CL, R5): the shared numeric-token guard, and the under-extraction status every summary writer now applies.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("scg-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $script:Tmp | Out-Null
    function script:Snap([string]$Name, [int]$KB) { $p = Join-Path $script:Tmp $Name; [System.IO.File]::WriteAllText($p, ('x' * (1024 * $KB))); $p }
}
AfterAll { Remove-Item -Recurse -Force $script:Tmp -ErrorAction SilentlyContinue }

Describe 'Test-ClaimNumericAgreement' -Tag 'ingestion' {
    It '<Name>' -ForEach @(
        @{ Name = 'no numbers on either side agree';                 A = 'no numbers here';        B = 'none either';                Want = $true }
        @{ Name = 'identical numbers agree';                         A = '57% of 12';              B = 'about 57% of 12';            Want = $true }
        @{ Name = 'one side a superset agrees (either direction)';   A = '57%';                    B = '57% of 2,000 in 2025';       Want = $true }
        @{ Name = 'a number on one side and none on the other agree'; A = '57% say yes';           B = 'most say yes';               Want = $true }
        @{ Name = 'different numbers disagree';                      A = '57% say yes';            B = '36% say yes';                Want = $false }
        @{ Name = 'overlapping but neither containing the other disagrees'; A = '57% and 12';      B = '57% and 13';                 Want = $false }
    ) {
        InModuleScope AITriad -Parameters @{ A = $A; B = $B; Want = $Want } {
            Test-ClaimNumericAgreement -Tokens @(Get-CmNumericTokens $A) -OtherTokens @(Get-CmNumericTokens $B) | Should -Be $Want
            Test-ClaimNumericAgreement -Tokens @(Get-CmNumericTokens $B) -OtherTokens @(Get-CmNumericTokens $A) | Should -Be $Want
        }
    }
}

Describe 'Get-SummaryStatusForClaimCount (the batch writers flag under-extraction like Invoke-POVSummary)' -Tag 'ingestion' {
    It 'flags fewer than 3 claims from a snapshot over 30 KB; passes at 3 claims or at 30 KB or below' {
        $big = script:Snap 'big.md' 31; $small = script:Snap 'small.md' 29
        InModuleScope AITriad -Parameters @{ Big = $big; Small = $small } {
            (Get-SummaryStatusForClaimCount -SnapshotFile $Big -FactualClaimCount 2).Status | Should -Be 'needs_reextraction'
            (Get-SummaryStatusForClaimCount -SnapshotFile $Big -FactualClaimCount 0).Flagged | Should -BeTrue
            (Get-SummaryStatusForClaimCount -SnapshotFile $Big -FactualClaimCount 3).Status | Should -Be 'current'
            (Get-SummaryStatusForClaimCount -SnapshotFile $Small -FactualClaimCount 0).Status | Should -Be 'current'
        }
    }
    It 'a missing snapshot or an unknown count stays current and WARNs (never silent)' {
        InModuleScope AITriad -Parameters @{ Tmp = $script:Tmp } {
            $w = $null
            (Get-SummaryStatusForClaimCount -SnapshotFile (Join-Path $Tmp 'nope.md') -FactualClaimCount 1 -DocId d1 -WarningVariable w -WarningAction SilentlyContinue).Status | Should -Be 'current'
            "$w" | Should -Match 'no snapshot'
            $w = $null
            (Get-SummaryStatusForClaimCount -SnapshotFile (Join-Path $Tmp 'big.md') -FactualClaimCount $null -DocId d1 -WarningVariable w -WarningAction SilentlyContinue).Status | Should -Be 'current'
            "$w" | Should -Match 'no factual-claim count'
        }
    }
}

Describe 'Set-BatchDocCurrent and Update-SummaryMetadata apply the check (t/1246)' -Tag 'ingestion' {
    BeforeAll {
        function script:Meta([string]$Name, $Claims) {
            $p = Join-Path $script:Tmp "$Name.json"
            $o = [ordered]@{ id = $Name; summary_status = 'pending' }
            if ($null -ne $Claims) { $o['total_claims'] = $Claims }
            [System.IO.File]::WriteAllText($p, ($o | ConvertTo-Json)); $p
        }
        function script:Status($p) { (Get-Content -Raw -LiteralPath $p | ConvertFrom-Json).summary_status }
    }
    It 'Set-BatchDocCurrent: a flagged stored count becomes needs_reextraction; an ordinary one current; an absent count current' {
        $big = Join-Path $script:Tmp 'big.md'
        $mFlag = script:Meta 'flag' 2; $mOk = script:Meta 'ok' 5; $mUnk = script:Meta 'unk' $null
        InModuleScope AITriad -Parameters @{ Big = $big; F = $mFlag; O = $mOk; U = $mUnk } {
            $docs = [System.Collections.Generic.List[hashtable]]::new()
            foreach ($x in @(@('flag', $F), @('ok', $O), @('unk', $U))) { $docs.Add(@{ DocId = $x[0]; MetaFile = $x[1]; SnapshotFile = $Big }) }
            Set-BatchDocCurrent -Doc $docs -TaxonomyVersion '3.4.0' -Now '2026-12-05T00:00:00Z' -WarningAction SilentlyContinue 6>$null
        }
        script:Status $mFlag | Should -Be 'needs_reextraction'
        script:Status $mOk | Should -Be 'current'
        script:Status $mUnk | Should -Be 'current'
    }
    It 'Update-SummaryMetadata (Finalize-Summary): 2 claims from a 31 KB snapshot is needs_reextraction; 4 claims is current' {
        $big = Join-Path $script:Tmp 'big.md'
        $m1 = script:Meta 'f1' $null; $m2 = script:Meta 'f2' $null
        InModuleScope AITriad -Parameters @{ Big = $big; M1 = $m1; M2 = $m2 } {
            foreach ($c in @(@('f1', $M1, 2), @('f2', $M2, 4))) {
                Update-SummaryMetadata -Doc @{ DocId = $c[0]; MetaFile = $c[1]; SnapshotFile = $Big } -TaxonomyVersion '3.4.0' -Now '2026-12-05T00:00:00Z' `
                    -FactualClaims @() -FactualCount $c[2] -TotalPoints 5 -UnmappedCount 0 -ContextRot $null -ContextRotStages @() -WarningAction SilentlyContinue
            }
        }
        script:Status $m1 | Should -Be 'needs_reextraction'
        script:Status $m2 | Should -Be 'current'
    }
}
