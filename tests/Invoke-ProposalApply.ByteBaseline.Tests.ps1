# Tag: taxonomy (t/2075 step 1: byte baseline before Approve-TaxonomyProposal moves; PA t/1948#22 amendment 4)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The BYTES of a camp file after Invoke-ProposalApply, for each of the seven proposal kinds, on a fixture pack.
.DESCRIPTION
    The move of Approve-TaxonomyProposal's apply core into RosettaStone (t/2075) must not change what lands on disk. This pins it: the real module, the real canonical writer
    (Write-PovTaxonomyFile, Node), a fixed clock, and the collaborators that call out (the aphorism LLM, the tag registry, policy registration) replaced by no-ops, so every
    run produces the same bytes. Expected files are in tests/fixtures/proposal-apply-bytes/<KIND>.json. After a deliberate change, regenerate them with
    AITRIAD_UPDATE_SNAPSHOTS=1 and review the diff.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    $script:FixtureDir = Join-Path $PSScriptRoot 'fixtures' 'proposal-apply-bytes'
    $script:TaxDir = Join-Path $script:IsoRoot 'taxonomy' 'Origin'   # where the topic context puts it (t/2075 step 4: one path for read and write)
    New-Item -ItemType Directory -Path $script:TaxDir -Force | Out-Null

    # The starting document, written through the canonical writer so its bytes are canonical too.
    $script:StartJson = @'
{
  "_schema_version": "1.0.0",
  "last_modified": "2026-01-01",
  "nodes": [
    { "id": "acc-beliefs-001", "category": "Beliefs", "label": "Root belief", "description": "The root.", "parent_id": null, "children": ["acc-beliefs-002", "acc-beliefs-003", "acc-beliefs-004"], "situation_refs": [] },
    { "id": "acc-beliefs-002", "category": "Beliefs", "label": "Second", "description": "Second belief.", "parent_id": "acc-beliefs-001", "children": [], "situation_refs": ["sit-001"], "pov_tags": ["critical"] },
    { "id": "acc-beliefs-003", "category": "Beliefs", "label": "Third", "description": "Third belief.", "parent_id": "acc-beliefs-001", "children": [], "situation_refs": ["sit-001", "sit-002"], "pov_tags": ["ethics"] },
    { "id": "acc-beliefs-004", "category": "Beliefs", "label": "Fourth", "description": "Fourth belief.", "parent_id": "acc-beliefs-001", "children": [], "situation_refs": [] },
    { "id": "acc-desires-001", "category": "Desires", "label": "A desire", "description": "Desire.", "parent_id": null, "children": [], "situation_refs": [] },
    { "id": "acc-desires-002", "category": "Desires", "label": "Café naïveté — “quoted”", "description": "An em dash —, a non-breaking hyphen ‑, a section mark §, CJK 中 and an emoji 🙂.", "weight": 1.0, "parent_id": null, "children": [], "situation_refs": [] }
  ]
}
'@
    $script:Cases = [ordered]@{
        NEW          = @{ action = 'NEW'; pov = 'accelerationist'; suggested_id = 'acc-beliefs-020'; category = 'Beliefs'; label = 'A new belief'; description = 'Newly proposed.' }
        RELABEL      = @{ action = 'RELABEL'; pov = 'accelerationist'; target_node_id = 'acc-beliefs-002'; label = 'Second, renamed'; description = 'Second belief, reworded.' }
        MERGE        = @{ action = 'MERGE'; pov = 'accelerationist'; surviving_node_id = 'acc-beliefs-002'; merge_node_ids = @('acc-beliefs-002', 'acc-beliefs-003'); label = 'Merged belief'; description = 'Merged.' }
        SPLIT        = @{ action = 'SPLIT'; pov = 'accelerationist'; target_node_id = 'acc-beliefs-004'
                          children = @(@{ suggested_id = 'acc-beliefs-030'; label = 'Split one'; description = 'First half.' }, @{ suggested_id = 'acc-beliefs-031'; label = 'Split two'; description = 'Second half.' }) }
        REORDER      = @{ action = 'REORDER'; pov = 'accelerationist'; target_node_id = 'acc-beliefs-003'; new_parent_id = 'acc-desires-001' }
        DEPTH_EXPAND = @{ action = 'DEPTH_EXPAND'; pov = 'accelerationist'; target_node_id = 'acc-beliefs-001'
                          children = @(@{ suggested_id = 'acc-beliefs-040'; label = 'Group'; description = 'A group.'; assigned_children = @('acc-beliefs-002', 'acc-beliefs-003') }) }
        WIDTH_EXPAND = @{ action = 'WIDTH_EXPAND'; pov = 'accelerationist'; suggested_id = 'acc-beliefs-050'; category = 'Beliefs'; label = 'Wider'; description = 'A sibling.' }
    }
    $script:Update = $env:AITRIAD_UPDATE_SNAPSHOTS -eq '1'
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'Invoke-ProposalApply writes these exact bytes (t/2075 step 1)' -Tag 'taxonomy' {
    BeforeAll {
        $script:TaxDirForMock = $script:TaxDir
        Mock Get-TaxonomyDir { $script:TaxDirForMock } -ModuleName AITriad
        Mock Get-Date { [datetime]::new(2026, 12, 16, 12, 0, 0, [System.DateTimeKind]::Utc) } -ModuleName AITriad
        Mock Set-NodeAphorism { } -ModuleName AITriad
        Mock Invoke-PovTagsValidation { } -ModuleName AITriad
        Mock Invoke-NodePolicyRegistration { } -ModuleName AITriad
    }

    It 'the fixture pack is canonical: <Kind>' -ForEach @(@{ Kind = 'start' }) {
        $path = Join-Path $script:TaxDir 'accelerationist.json'
        InModuleScope AITriad -Parameters @{ P = $path; J = $script:StartJson } { param($P, $J) Write-PovTaxonomyFile -Path $P -Data (ConvertFrom-JsonPreserveShape -Json $J) }
        $bytes = [System.IO.File]::ReadAllBytes($path)
        $bytes[-1] | Should -Be 10
        @($bytes | Where-Object { $_ -eq 13 }).Count | Should -Be 0
    }

    It '<Kind>: the camp file after the apply is byte-for-byte the expected file' -ForEach @(
        @{ Kind = 'NEW' }, @{ Kind = 'RELABEL' }, @{ Kind = 'MERGE' }, @{ Kind = 'SPLIT' }, @{ Kind = 'REORDER' }, @{ Kind = 'DEPTH_EXPAND' }, @{ Kind = 'WIDTH_EXPAND' }
    ) {
        $path = Join-Path $script:TaxDir 'accelerationist.json'
        foreach ($f in 'safetyist', 'skeptic', 'situations') { '{"nodes":[]}' | Set-Content -LiteralPath (Join-Path $script:TaxDir "$f.json") }
        InModuleScope AITriad -Parameters @{ P = $path; J = $script:StartJson } { param($P, $J) Write-PovTaxonomyFile -Path $P -Data (ConvertFrom-JsonPreserveShape -Json $J) }
        $proposal = [PSCustomObject]$script:Cases[$Kind]
        $result = InModuleScope AITriad -Parameters @{ Pr = $proposal } { param($Pr) Invoke-ProposalApply -Proposal $Pr -WarningAction SilentlyContinue }
        $result.Success | Should -BeTrue -Because "the $Kind apply must succeed on the fixture: $($result.Error)"
        $actual = [System.IO.File]::ReadAllBytes($path)
        $expectedPath = Join-Path $script:FixtureDir "$Kind.json"
        if ($script:Update) { [System.IO.File]::WriteAllBytes($expectedPath, $actual) }
        $expectedPath | Should -Exist -Because 'regenerate with AITRIAD_UPDATE_SNAPSHOTS=1'
        $expected = [System.IO.File]::ReadAllBytes($expectedPath)
        [System.BitConverter]::ToString($actual) | Should -BeExactly ([System.BitConverter]::ToString($expected)) -Because "$Kind changed the bytes of the camp file"
    }
}
