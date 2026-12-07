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
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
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
    ) }
    $saf = @{ nodes = @( (& $mk 'saf-beliefs-001' 'Missing too' $Long $null) ) }
    $acc | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $script:Dir 'accelerationist.json') -Encoding UTF8
    $saf | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $script:Dir 'safetyist.json') -Encoding UTF8
}

AfterAll { Remove-Item -LiteralPath $script:Dir -Recurse -Force -ErrorAction SilentlyContinue }

Describe 'Get-AphorismGap' {
    It 'lists exactly the eligible nodes with a missing or blank aphorism' {
        $r = InModuleScope AITriad -Parameters @{ D = $script:Dir } { param($D) Get-AphorismGap -TaxonomyPath $D }
        @($r | ForEach-Object Id) | Should -Be @('acc-beliefs-002', 'acc-beliefs-003', 'saf-beliefs-001')
        @($r | Where-Object Id -eq 'saf-beliefs-001').Pov | Should -Be 'safetyist'
    }
    It 'tolerates a missing POV file' {
        $r = InModuleScope AITriad -Parameters @{ D = $script:Dir } { param($D) Get-AphorismGap -TaxonomyPath $D }
        @($r).Count | Should -Be 3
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
