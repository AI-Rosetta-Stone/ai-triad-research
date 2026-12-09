# Tag: lineage (t/1665)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Repair-PovLineage writes each POV file once (t/1665), tested with the REAL data-write guard.
.DESCRIPTION
    Before: Sync-LineageDedupReference wrote every file the dedup step renamed, then Sync-LineageEnrichment wrote every
    file with enriched nodes. The BLOCK-tier guard (situations.json) saw the first write's change on the second write
    and threw, even when the tree was clean before the run. Now the dedup step changes only the in-memory data and
    returns the files it changed; Sync-LineageEnrichment writes each file once (enriched, or changed by the dedup).
    The tests use a temporary git repo as AI_TRIAD_DATA_ROOT and the unmocked Assert-DataWriteAllowed: the existing
    characterization tests mock the guard to record calls only, so they never refused a dirty file.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:OrigRoot = [Environment]::GetEnvironmentVariable('AI_TRIAD_DATA_ROOT')
    $script:OrigGuard = [Environment]::GetEnvironmentVariable('AI_TRIAD_DATA_WRITE_GUARD')

    function script:New-LineageRepo {
        # A committed-clean data repo with taxonomy/Origin/{situations,accelerationist}.json; every node's lineage is
        # bare strings, two of which the dedup map merges.
        param([string]$Root)
        $dir = Join-Path $Root 'taxonomy' 'Origin'
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        foreach ($pov in 'situations', 'accelerationist') {
            $doc = [ordered]@{ _doc = "$pov fixture"; nodes = @(
                    [ordered]@{ id = "$pov-001"; label = 'Node one'; graph_attributes = [ordered]@{ intellectual_lineage = @('Techno Optimism', 'Utilitarianism') } }
                    [ordered]@{ id = "$pov-002"; label = 'Node two'; graph_attributes = [ordered]@{ intellectual_lineage = @('Stoicism') } }
                ) }
            [System.IO.File]::WriteAllText((Join-Path $dir "$pov.json"), ((ConvertTo-Json -InputObject $doc -Depth 10) -replace "`r`n", "`n") + "`n", [System.Text.UTF8Encoding]::new($false))
        }
        & git -C $Root init --quiet
        & git -C $Root config user.email 'fixture@example.com'
        & git -C $Root config user.name 'Fixture'
        & git -C $Root config commit.gpgsign false
        & git -C $Root add -A
        & git -C $Root commit --quiet -m 'seed clean taxonomy'
        $dir
    }
    function script:Read-Pov([string]$Dir, [string]$Pov) { Get-Content -Raw (Join-Path $Dir "$Pov.json") | ConvertFrom-Json }
    function script:Get-Dirty([string]$Root) { @(& git -C $Root status --porcelain -- taxonomy | ForEach-Object { $_.Substring(3) }) }
}

AfterAll {
    [Environment]::SetEnvironmentVariable('AI_TRIAD_DATA_ROOT', $script:OrigRoot)
    [Environment]::SetEnvironmentVariable('AI_TRIAD_DATA_WRITE_GUARD', $script:OrigGuard)
}

Describe 'Repair-PovLineage writes each file once, under the real data-write guard (t/1665)' -Tag 'lineage' {
    BeforeEach {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $script:Root -Force | Out-Null
        $script:Dir = script:New-LineageRepo -Root $script:Root
        [Environment]::SetEnvironmentVariable('AI_TRIAD_DATA_ROOT', $script:Root)
        [Environment]::SetEnvironmentVariable('AI_TRIAD_DATA_WRITE_GUARD', $null)   # the real tiers: situations.json is BLOCK
    }

    It 'a dedup rename plus an enrichment in situations.json completes without a throw, in one write, from a clean tree' {
        InModuleScope AITriad -Parameters @{ Dir = $script:Dir; Root = $script:Root } {
            $tax = @{}
            foreach ($pov in 'accelerationist', 'situations') { $tax[$pov] = Get-Content -Raw (Join-Path $Dir "$pov.json") | ConvertFrom-Json }
            $dedup = @{ 'Techno Optimism' = 'Techno-Optimism' }
            $cache = [ordered]@{ 'Techno-Optimism' = @{ description = 'A view.'; url = 'https://example.org/t'; category = 'movement' } }
            $cmdlet = [pscustomobject]@{} | Add-Member -MemberType ScriptMethod -Name ShouldProcess -Value { param($a, $b) $true } -PassThru

            $dirtyPovs = @(Sync-LineageDedupReference -TaxData $tax -DedupMap $dedup)
            ($dirtyPovs | Sort-Object) -join ',' | Should -Be 'accelerationist,situations'
            # the dedup step wrote nothing: the tree is still clean
            @(& git -C $Root status --porcelain -- taxonomy).Count | Should -Be 0

            { Sync-LineageEnrichment -TaxData $tax -Cache $cache -TaxDir $Dir -Cmdlet $cmdlet -DirtyPovs $dirtyPovs } | Should -Not -Throw

            $sit = Get-Content -Raw (Join-Path $Dir 'situations.json') | ConvertFrom-Json
            $first = @($sit.nodes[0].graph_attributes.intellectual_lineage)[0]
            $first.name | Should -Be 'Techno-Optimism'          # renamed by the dedup, then enriched
            $first.description | Should -Be 'A view.'
            @(& git -C $Root status --porcelain -- taxonomy | ForEach-Object { $_.Substring(3) } | Sort-Object) -join ',' | Should -Be 'taxonomy/Origin/accelerationist.json,taxonomy/Origin/situations.json'
        }
    }

    It 'a file the dedup renamed but that has no enrichment is still written once (no throw)' {
        InModuleScope AITriad -Parameters @{ Dir = $script:Dir; Root = $script:Root } {
            $tax = @{}
            foreach ($pov in 'accelerationist', 'situations') { $tax[$pov] = Get-Content -Raw (Join-Path $Dir "$pov.json") | ConvertFrom-Json }
            $cmdlet = [pscustomobject]@{} | Add-Member -MemberType ScriptMethod -Name ShouldProcess -Value { param($a, $b) $true } -PassThru
            $dirtyPovs = @(Sync-LineageDedupReference -TaxData $tax -DedupMap @{ 'Techno Optimism' = 'Techno-Optimism' })
            { Sync-LineageEnrichment -TaxData $tax -Cache ([ordered]@{}) -TaxDir $Dir -Cmdlet $cmdlet -DirtyPovs $dirtyPovs } | Should -Not -Throw
            $sit = Get-Content -Raw (Join-Path $Dir 'situations.json') | ConvertFrom-Json
            @($sit.nodes[0].graph_attributes.intellectual_lineage)[0] | Should -Be 'Techno-Optimism'
            @(& git -C $Root status --porcelain -- taxonomy).Count | Should -Be 2
        }
    }

    It 'a file changed by neither step is not written' {
        InModuleScope AITriad -Parameters @{ Dir = $script:Dir; Root = $script:Root } {
            $tax = @{}
            foreach ($pov in 'accelerationist', 'situations') { $tax[$pov] = Get-Content -Raw (Join-Path $Dir "$pov.json") | ConvertFrom-Json }
            $cmdlet = [pscustomobject]@{} | Add-Member -MemberType ScriptMethod -Name ShouldProcess -Value { param($a, $b) $true } -PassThru
            $dirtyPovs = @(Sync-LineageDedupReference -TaxData $tax -DedupMap @{ 'No Such Value' = 'x' })
            $dirtyPovs.Count | Should -Be 0
            $old = [datetime]::new(2020, 1, 1, 0, 0, 0, [System.DateTimeKind]::Utc)
            foreach ($pov in 'accelerationist', 'situations') { (Get-Item (Join-Path $Dir "$pov.json")).LastWriteTimeUtc = $old }
            $null = Sync-LineageEnrichment -TaxData $tax -Cache ([ordered]@{}) -TaxDir $Dir -Cmdlet $cmdlet -DirtyPovs $dirtyPovs
            @(& git -C $Root status --porcelain -- taxonomy).Count | Should -Be 0
            # not even a byte-identical rewrite: the files were never touched
            foreach ($pov in 'accelerationist', 'situations') { (Get-Item (Join-Path $Dir "$pov.json")).LastWriteTimeUtc.Ticks | Should -Be $old.Ticks }
        }
    }

    It 'a BLOCK-tier file that was dirty BEFORE the run is still refused (the guard keeps its job)' {
        InModuleScope AITriad -Parameters @{ Dir = $script:Dir; Root = $script:Root } {
            # an edit that existed before the run: the guard must refuse to sweep it into the run's write
            $p = Join-Path $Dir 'situations.json'
            [System.IO.File]::WriteAllText($p, ([System.IO.File]::ReadAllText($p)).Replace('Node two', 'Node two (hand edit)'))
            $tax = @{}
            foreach ($pov in 'accelerationist', 'situations') { $tax[$pov] = Get-Content -Raw (Join-Path $Dir "$pov.json") | ConvertFrom-Json }
            $cmdlet = [pscustomobject]@{} | Add-Member -MemberType ScriptMethod -Name ShouldProcess -Value { param($a, $b) $true } -PassThru
            $dirtyPovs = @(Sync-LineageDedupReference -TaxData $tax -DedupMap @{ 'Techno Optimism' = 'Techno-Optimism' })
            { Sync-LineageEnrichment -TaxData $tax -Cache ([ordered]@{}) -TaxDir $Dir -Cmdlet $cmdlet -DirtyPovs $dirtyPovs } | Should -Throw '*uncommitted changes*'
        }
    }

    It 'the old shape is what failed: two Write-PovTaxonomyFile calls in a row on situations.json throw on the second' {
        InModuleScope AITriad -Parameters @{ Dir = $script:Dir } {
            $d = Get-Content -Raw (Join-Path $Dir 'situations.json') | ConvertFrom-Json
            $d.nodes[1].label = 'changed'
            Write-PovTaxonomyFile -Path (Join-Path $Dir 'situations.json') -Data $d
            $d.nodes[1].label = 'changed again'
            { Write-PovTaxonomyFile -Path (Join-Path $Dir 'situations.json') -Data $d } | Should -Throw '*uncommitted changes*'
        }
    }
}
