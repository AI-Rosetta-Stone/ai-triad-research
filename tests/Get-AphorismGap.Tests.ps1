# Tag: enrichment (t/1484)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Covers Get-AphorismGap (the gap check) and the aphorism call on New-TaxonomyParentNode (t/1484).
.DESCRIPTION
    A node created through the hierarchy path gets an aphorism (AI mocked); a failed generation
    WARNs and leaves the node intact; the gap check lists exactly the eligible nodes with no
    aphorism and applies the same eligibility rules as New-NodeAphorism.
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:Dir = Join-Path ([System.IO.Path]::GetTempPath()) "aphgap-t1484-$(Get-Random)"
    $null = New-Item -ItemType Directory -Path $script:Dir -Force
    $Long = 'A description that is comfortably longer than twenty characters.'
    $mk = { param($id, $label, $desc, $aph)
        $n = [ordered]@{ id = $id; category = 'Beliefs'; label = $label; description = $desc }
        if ($null -ne $aph) { $n.graph_attributes = [ordered]@{ aphorism = $aph } }
        [PSCustomObject]$n }
    $acc = @{ nodes = @(
        (& $mk 'acc-beliefs-001' 'Has one' $Long 'Already here.')
        (& $mk 'acc-beliefs-002' 'Missing' $Long $null)
        (& $mk 'acc-beliefs-003' 'Blank' $Long '   ')
        (& $mk 'acc-beliefs-004' 'Pillar' 'A thematic pillar grouping many things.' $null)
        (& $mk 'acc-beliefs-005' '[DEPRECATED] Old' $Long $null)
        (& $mk 'acc-beliefs-006' 'Dep in desc' "[DEPRECATED] $Long" $null)
        (& $mk 'acc-beliefs-007' 'Short' 'too short' $null)
        ([PSCustomObject]@{ id = 'acc-beliefs-008'; category = 'Beliefs'; label = 'Superseded'; description = $Long; superseded_by = 'acc-beliefs-001' })
    ) }
    $saf = @{ nodes = @( (& $mk 'saf-beliefs-001' 'Missing too' $Long $null) ) }
    $skp = @{ nodes = @( (& $mk 'skp-beliefs-001' 'Skeptic missing' $Long $null) ) }
    $skp | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $script:Dir 'skeptic.json') -Encoding UTF8
    $acc | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $script:Dir 'accelerationist.json') -Encoding UTF8
    $saf | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $script:Dir 'safetyist.json') -Encoding UTF8
}

AfterAll { Remove-Item -LiteralPath $script:Dir -Recurse -Force -ErrorAction SilentlyContinue }

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'Get-AphorismGap' {
    It 'lists exactly the eligible nodes with a missing or blank aphorism, across all three POV files; a superseded node is not listed' {
        $r = InModuleScope AITriad -Parameters @{ D = $script:Dir } { param($D) Get-AphorismGap -TaxonomyPath $D }
        @($r | ForEach-Object Id) | Should -Be @('acc-beliefs-002', 'acc-beliefs-003', 'saf-beliefs-001', 'skp-beliefs-001')
        @($r | Where-Object Id -eq 'saf-beliefs-001').Pov | Should -Be 'safetyist'
        @($r | Where-Object Id -eq 'skp-beliefs-001').Pov | Should -Be 'skeptic'
    }
    It 'tolerates missing POV files (an empty directory has no gap, one file is enough)' {
        $empty = Join-Path $script:Dir 'empty'; $null = New-Item -ItemType Directory -Path $empty -Force
        @(InModuleScope AITriad -Parameters @{ D = $empty } { param($D) Get-AphorismGap -TaxonomyPath $D -ErrorAction Stop }).Count | Should -Be 0
        $one = Join-Path $script:Dir 'one'; $null = New-Item -ItemType Directory -Path $one -Force
        Copy-Item (Join-Path $script:Dir 'safetyist.json') $one
        @(InModuleScope AITriad -Parameters @{ D = $one } { param($D) Get-AphorismGap -TaxonomyPath $D }).Count | Should -Be 1
    }
}

Describe 'New-TaxonomyParentNode aphorism (t/1484)' {
    It 'a POV parent gets an aphorism when -Pov is given' {
        $n = InModuleScope AITriad {
            Mock Get-Prompt { 'rendered' }
            Mock Invoke-AIByUsage { [pscustomobject]@{ Text = ' "Hold the line." ' } }
            New-TaxonomyParentNode -IsCrossCutting $false -Id 'acc-beliefs-900' -Label 'P' -Description 'A parent description long enough to qualify.' -Category 'Beliefs' -Pov 'accelerationist'
        }
        $n.graph_attributes.aphorism | Should -Be 'Hold the line.'
    }
    It 'a failed generation WARNs and still returns the node without an aphorism' {
        $r = InModuleScope AITriad {
            Mock Get-Prompt { 'rendered' }
            Mock Invoke-AIByUsage { throw 'boom' }
            $w = $null
            $n = New-TaxonomyParentNode -IsCrossCutting $false -Id 'acc-beliefs-901' -Label 'P' -Description 'A parent description long enough to qualify.' -Category 'Beliefs' -Pov 'accelerationist' -WarningVariable w -WarningAction SilentlyContinue
            [pscustomobject]@{ Node = $n; Warn = "$w" }
        }
        $r.Node.id | Should -Be 'acc-beliefs-901'
        $r.Node.PSObject.Properties['graph_attributes'] | Should -BeNullOrEmpty
        $r.Warn | Should -Match 'New-NodeAphorism failed for acc-beliefs-901'
    }
    It 'passes the Pov and the hierarchy-new-parent reason to Set-NodeAphorism' {
        InModuleScope AITriad {
            Mock Set-NodeAphorism { }
            $null = New-TaxonomyParentNode -IsCrossCutting $false -Id 'saf-beliefs-904' -Label 'P' -Description 'A parent description long enough to qualify.' -Category 'Beliefs' -Pov 'safetyist'
            Should -Invoke Set-NodeAphorism -Times 1 -ParameterFilter { $Pov -eq 'safetyist' -and $Reason -eq 'hierarchy-new-parent' -and $Node.id -eq 'saf-beliefs-904' }
        }
    }
    It 'makes no AI call without -Pov' {
        InModuleScope AITriad {
            Mock Invoke-AIByUsage { [pscustomobject]@{ Text = 'x' } }
            $null = New-TaxonomyParentNode -IsCrossCutting $false -Id 'acc-beliefs-902' -Label 'P' -Description 'A parent description long enough to qualify.' -Category 'Beliefs'
            Should -Invoke Invoke-AIByUsage -Times 0
        }
    }
    It 'a pillar-shaped parent is skipped (no aphorism, no AI call)' {
        InModuleScope AITriad {
            Mock Invoke-AIByUsage { [pscustomobject]@{ Text = 'x' } }
            $n = New-TaxonomyParentNode -IsCrossCutting $false -Id 'acc-beliefs-903' -Label 'P' -Description 'A thematic pillar grouping children.' -Category 'Beliefs' -Pov 'accelerationist'
            $n.PSObject.Properties['graph_attributes'] | Should -BeNullOrEmpty
            Should -Invoke Invoke-AIByUsage -Times 0
        }
    }
}

Describe 'Callers of the aphorism path (t/1484)' {
    It 'Set-TaxonomyHierarchy passes the bucket POV to New-TaxonomyParentNode' {
        $tax = Join-Path $script:Dir 'hier'; $null = New-Item -ItemType Directory -Path $tax -Force
        $n = [ordered]@{ id = 'skp-beliefs-001'; category = 'Beliefs'; label = 'Child'; description = 'A child description that is long enough to qualify.'; parent_id = $null; children = @(); situation_refs = @() }
        @{ nodes = @([PSCustomObject]$n) } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $tax 'skeptic.json') -Encoding UTF8
        $prop = Join-Path $script:Dir 'proposal.json'
        @{ buckets = @(@{ pov = 'skeptic'; category = 'Beliefs'; parents = @(@{ promoted_from = ''; label = 'New parent'; description = 'A parent description long enough to qualify.'; children = @(@{ node_id = 'skp-beliefs-001' }) }) }) } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $prop -Encoding UTF8
        InModuleScope AITriad -Parameters @{ T = $tax; P = $prop } {
            param($T, $P)
            Mock Get-TaxonomyDir { $T }
            Mock New-TaxonomyParentNode { [PSCustomObject]@{ id = $Id; category = $Category; label = $Label; description = $Description; parent_id = $null; children = @(); situation_refs = @() } }
            try { Set-TaxonomyHierarchy -ProposalFile $P -DryRun 6>$null | Out-Null } catch { }
            Should -Invoke New-TaxonomyParentNode -Times 1 -ParameterFilter { $Pov -eq 'skeptic' -and $IsCrossCutting -eq $false }
        }
    }
    It 'Get-TaxonomyHealth runs the gap check and WARNs with the count and the first ids' {
        $r = InModuleScope AITriad {
            Mock Get-TaxonomyHealthData {
                [PSCustomObject]@{
                    SummaryCount = 0; TaxonomyVersion = '1'; CoverageBalance = @{ accelerationist = @{ Beliefs = 1; Desires = 1; Intentions = 1 }; safetyist = @{ Beliefs = 1; Desires = 1; Intentions = 1 }; skeptic = @{ Beliefs = 1; Desires = 1; Intentions = 1 } }; MostCited = @(); OrphanNodes = @([PSCustomObject]@{ POV = 'skeptic'; Id = 'skp-beliefs-009'; Label = 'o' }, [PSCustomObject]@{ POV = 'skeptic'; Id = 'skp-beliefs-010'; Label = 'o' })
                    SummaryStats = [PSCustomObject]@{ AvgKeyPoints = 0; MaxKeyPointsDoc = ''; MinKeyPointsDoc = ''; TotalClaims = 0; TotalKeyPoints = 0; TotalUnmapped = 0 }
                }
            }
            Mock Get-AphorismGap { @([PSCustomObject]@{ Pov = 'skeptic'; Id = 'skp-beliefs-001' }, [PSCustomObject]@{ Pov = 'safetyist'; Id = 'saf-beliefs-001' }) }
            $script:ApWarns = [System.Collections.Generic.List[string]]::new()
            Mock Write-Warn { param([string]$M) $script:ApWarns.Add($M) }
            try { Get-TaxonomyHealth 6>$null | Out-Null } catch { }
            Should -Invoke Get-AphorismGap -Times 1
            $script:ApWarns
        }
        @($r | Where-Object { $_ -like '2 eligible POV node(s) have no aphorism*skp-beliefs-001, saf-beliefs-001*' }).Count | Should -Be 1
    }
    It 'Get-TaxonomyHealth does not throw under strict mode with 0 or 1 POV orphan (t/1520)' -ForEach @(0, 1) {
        $n = $_
        $r = InModuleScope AITriad -Parameters @{ N = $n } {
            param($N)
            $orph = @(for ($i = 0; $i -lt $N; $i++) { [PSCustomObject]@{ POV = 'skeptic'; Id = "skp-beliefs-90$i"; Label = 'o' } })
            Mock Get-TaxonomyHealthData {
                [PSCustomObject]@{
                    SummaryCount = 0; TaxonomyVersion = '1'; MostCited = @(); OrphanNodes = $orph
                    CoverageBalance = @{ accelerationist = @{ Beliefs = 1; Desires = 1; Intentions = 1 }; safetyist = @{ Beliefs = 1; Desires = 1; Intentions = 1 }; skeptic = @{ Beliefs = 1; Desires = 1; Intentions = 1 } }
                    SummaryStats = [PSCustomObject]@{ AvgKeyPoints = 0; MaxKeyPointsDoc = ''; MinKeyPointsDoc = ''; TotalClaims = 0; TotalKeyPoints = 0; TotalUnmapped = 0 }
                }
            }
            Mock Get-AphorismGap { @() }
            $script:OrphanOk = $true
            Mock Write-Warn { param([string]$M) if ($M -like '*zero citations*') { $script:OrphanWarn = $M } }
            $script:OrphanWarn = ''
            $err = ''
            try { Get-TaxonomyHealth 6>$null | Out-Null } catch { $err = $_.Exception.Message }
            [pscustomobject]@{ Err = $err; Warn = $script:OrphanWarn }
        }
        $r.Err | Should -Not -BeLike "*property 'Count'*"   # the minimal mock later fails on another missing health field; only the Count throw is this ticket
        if ($n -eq 1) { $r.Warn | Should -BeLike '1 POV node(s) have zero citations' }
    }
}
