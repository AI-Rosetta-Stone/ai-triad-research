# Tag: unit (t/1776)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1776 (TL ruling t/1775): the 'rejected' entity status in the PowerShell writer. Get-EntityStatusIssue runs the SHARED vectors of lib/entities/entityStatus.ts
    (lib/entities/__fixtures__/entity-status-cases.json), Import-Entity applies the same rules to what it writes, a rejected record is never indexed (the -Status scope
    lists do not offer it) and the extraction dedupe still sees its name.
#>

$script:Vectors = @((Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'entities' '__fixtures__' 'entity-status-cases.json') | ConvertFrom-Json).cases | ForEach-Object { @{ Name = $_.name; Case = $_ } })

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:Issues($e) { InModuleScope AITriad -Parameters @{ E = $e } { param($E) , @(Get-EntityStatusIssue -Entity $E) } }
    function script:Prop([hashtable]$Extra = @{}) {
        $p = @{ name = 'Some Thing'; entity_type = 'artifact'; dolce_category = 'non-agentive-functional-artifact'; description = 'A thing.' }
        foreach ($k in $Extra.Keys) { $p[$k] = $Extra[$k] }
        $p
    }
    function script:Stored([string]$Path) { Get-Content -Raw $Path | ConvertFrom-Json }
}

Describe 'Get-EntityStatusIssue: the shared vectors (t/1776)' -Tag 'unit' {
    It 'vector: <Name>' -ForEach $script:Vectors {
        $got = @(InModuleScope AITriad -Parameters @{ C = $Case } { param($C) Get-EntityStatusIssue -Entity $C.entity })
        (@($got) -join ',') | Should -Be (@($Case.expectedCodes) -join ',')
    }
    It 'the vector file holds the 30 cases the TypeScript validator is tested with' {
        @((Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'entities' '__fixtures__' 'entity-status-cases.json') | ConvertFrom-Json).cases).Count | Should -Be 30
    }
}

Describe 'Import-Entity: rejected (t/1776)' -Tag 'unit' {
    It 'writes a rejected entity with its reason and day, and no vector' {
        $tmp = Join-Path $TestDrive "rej-$(New-Guid).json"
        $r = Import-Entity -Proposal @((script:Prop @{ status = 'rejected'; rejected_reason = 'A generic term, not a named entity.'; rejected_at = '2026-12-10' })) -Path $tmp -SkipEmbedding
        $r.Status | Should -Be 'rejected'
        $rec = @((script:Stored $tmp).entities)[0]
        $rec.status | Should -Be 'rejected'
        $rec.rejected_reason | Should -Be 'A generic term, not a named entity.'
        $rec.rejected_at | Should -Be '2026-12-10'
        $rec.PSObject.Properties['merged_into'] | Should -BeNullOrEmpty
    }

    It 'refuses a rejected proposal with <Why>' -ForEach @(
        @{ Why = 'no reason'; Extra = @{ status = 'rejected'; rejected_at = '2026-12-10' }; Msg = '*rejected_reason_missing*' }
        @{ Why = 'a blank reason'; Extra = @{ status = 'rejected'; rejected_reason = '   '; rejected_at = '2026-12-10' }; Msg = '*rejected_reason_missing*' }
        @{ Why = 'a reason over 500 characters'; Extra = @{ status = 'rejected'; rejected_reason = ('x' * 501); rejected_at = '2026-12-10' }; Msg = '*rejected_reason_too_long*' }
        @{ Why = 'no day'; Extra = @{ status = 'rejected'; rejected_reason = 'r' }; Msg = '*rejected_at_invalid*' }
        @{ Why = 'a day that does not exist'; Extra = @{ status = 'rejected'; rejected_reason = 'r'; rejected_at = '2026-02-30' }; Msg = '*rejected_at_invalid*' }
        @{ Why = 'a merged_into'; Extra = @{ status = 'rejected'; rejected_reason = 'r'; rejected_at = '2026-12-10'; merged_into = 'ent-001' }; Msg = '*' }
    ) {
        $tmp = Join-Path $TestDrive "rej-bad-$(New-Guid).json"
        { Import-Entity -Proposal @((script:Prop $Extra)) -Path $tmp -SkipEmbedding } | Should -Throw -ExpectedMessage $Msg
        if (Test-Path $tmp) { @((script:Stored $tmp).entities).Count | Should -Be 0 }
    }

    It 'refuses rejected_reason or rejected_at on any other status, even a null' -ForEach @(
        @{ Status = 'proposed'; Extra = @{ rejected_reason = 'r' } }
        @{ Status = 'approved'; Extra = @{ rejected_at = '2026-12-10' } }
        @{ Status = 'proposed'; Extra = @{ rejected_reason = $null } }
    ) {
        $tmp = Join-Path $TestDrive "rej-other-$(New-Guid).json"
        $e = $Extra.Clone(); $e['status'] = $Status
        { Import-Entity -Proposal @((script:Prop $e)) -Path $tmp -SkipEmbedding } | Should -Throw -ExpectedMessage '*rejected_fields_on_other_status*'
    }

    It 'rejects an existing proposed entity, then un-rejects it: the two fields leave with the status' {
        $tmp = Join-Path $TestDrive "rej-cycle-$(New-Guid).json"
        $id = (Import-Entity -Proposal @((script:Prop)) -Path $tmp -SkipEmbedding).Id
        $null = Import-Entity -Proposal @((script:Prop @{ id = $id; status = 'rejected'; rejected_reason = 'Too generic.'; rejected_at = '2026-12-10' })) -Path $tmp -SkipEmbedding
        $rej = @((script:Stored $tmp).entities)[0]
        $rej.status | Should -Be 'rejected'; $rej.rejected_reason | Should -Be 'Too generic.'
        # an update of the rejected record that does not restate the fields keeps them
        $null = Import-Entity -Proposal @((script:Prop @{ id = $id; status = 'rejected'; description = 'Edited.' })) -Path $tmp -SkipEmbedding
        @((script:Stored $tmp).entities)[0].rejected_reason | Should -Be 'Too generic.'
        $null = Import-Entity -Proposal @((script:Prop @{ id = $id; status = 'proposed' })) -Path $tmp -SkipEmbedding
        $back = @((script:Stored $tmp).entities)[0]
        $back.status | Should -Be 'proposed'
        $back.PSObject.Properties['rejected_reason'] | Should -BeNullOrEmpty
        $back.PSObject.Properties['rejected_at'] | Should -BeNullOrEmpty
    }

    It 'an update that names no status keeps the stored one: a rejected entity stays rejected with its reason and day (TL #6540 blocker)' {
        $tmp = Join-Path $TestDrive "rej-keep-$(New-Guid).json"
        $id = (Import-Entity -Proposal @((script:Prop)) -Path $tmp -SkipEmbedding).Id
        $null = Import-Entity -Proposal @((script:Prop @{ id = $id; status = 'rejected'; rejected_reason = 'Too generic.'; rejected_at = '2026-12-10' })) -Path $tmp -SkipEmbedding
        $null = Import-Entity -Proposal @((script:Prop @{ id = $id; description = 'Edited, no status given.' })) -Path $tmp -SkipEmbedding
        $e = @((script:Stored $tmp).entities)[0]
        $e.status | Should -Be 'rejected'
        $e.rejected_reason | Should -Be 'Too generic.'
        $e.rejected_at | Should -Be '2026-12-10'
        $e.description | Should -Be 'Edited, no status given.'
    }

    It 'an update that names no status keeps an approved entity approved, and a new record with no status is still proposed' {
        $tmp = Join-Path $TestDrive "app-keep-$(New-Guid).json"
        $id = (Import-Entity -Proposal @((script:Prop @{ status = 'approved' })) -Path $tmp -SkipEmbedding).Id
        $null = Import-Entity -Proposal @((script:Prop @{ id = $id; description = 'Edited.' })) -Path $tmp -SkipEmbedding
        @((script:Stored $tmp).entities)[0].status | Should -Be 'approved'
        $tmp2 = Join-Path $TestDrive "new-default-$(New-Guid).json"
        $null = Import-Entity -Proposal @((script:Prop)) -Path $tmp2 -SkipEmbedding
        @((script:Stored $tmp2).entities)[0].status | Should -Be 'proposed'
    }

    It 'merging an APPROVED entity with no status ends deprecated, not approved (the keep-status rule yields to the tombstone rule, t/4450)' {
        $tmp = Join-Path $TestDrive "merge-keep-$(New-Guid).json"
        $canon = (Import-Entity -Proposal @((script:Prop @{ name = 'Canonical Thing'; status = 'approved' })) -Path $tmp -SkipEmbedding).Id
        $dup = (Import-Entity -Proposal @((script:Prop @{ name = 'Duplicate Thing'; status = 'approved' })) -Path $tmp -SkipEmbedding).Id
        $null = Import-Entity -Proposal @((script:Prop @{ id = $dup; name = 'Duplicate Thing'; merged_into = $canon })) -Path $tmp -SkipEmbedding -WarningAction SilentlyContinue
        $d = @((script:Stored $tmp).entities | Where-Object { $_.id -eq $dup })[0]
        $d.status | Should -Be 'deprecated'
        $d.merged_into | Should -Be $canon
        @((script:Stored $tmp).entities | Where-Object { $_.id -eq $canon })[0].status | Should -Be 'approved'
    }

    It 'a stored blank status with no status in the update gets the default, proposed (documented edge)' {
        $tmp = Join-Path $TestDrive "blank-status-$(New-Guid).json"
        $id = (Import-Entity -Proposal @((script:Prop)) -Path $tmp -SkipEmbedding).Id
        $doc = Get-Content -Raw $tmp | ConvertFrom-Json
        $doc.entities[0].status = ''
        ($doc | ConvertTo-Json -Depth 20) | Set-Content -Path $tmp -Encoding utf8
        $null = Import-Entity -Proposal @((script:Prop @{ id = $id; description = 'Edited.' })) -Path $tmp -SkipEmbedding
        @((script:Stored $tmp).entities)[0].status | Should -Be 'proposed'
    }

    It 'an explicit status on an update still wins (the way a rejected record is un-rejected)' {
        $tmp = Join-Path $TestDrive "explicit-$(New-Guid).json"
        $id = (Import-Entity -Proposal @((script:Prop @{ status = 'approved' })) -Path $tmp -SkipEmbedding).Id
        $null = Import-Entity -Proposal @((script:Prop @{ id = $id; status = 'proposed' })) -Path $tmp -SkipEmbedding
        @((script:Stored $tmp).entities)[0].status | Should -Be 'proposed'
    }

    It 'rejecting an approved entity drops its vector and fingerprint from the embeddings store' {
        $tmp = Join-Path $TestDrive "rej-vec-$(New-Guid).json"; $emb = Join-Path $TestDrive "rej-vec-emb-$(New-Guid).json"
        $id = (Import-Entity -Proposal @((script:Prop @{ status = 'proposed' })) -Path $tmp -SkipEmbedding).Id
        @{ _schema_version = '2.0.0'; vectors = @{ $id = @{ name_vector = @(0.1, 0.2) } }; _src_hashes = @{ $id = 'abc' } } | ConvertTo-Json -Depth 6 | Set-Content $emb -Encoding utf8
        $null = Import-Entity -Proposal @((script:Prop @{ id = $id; status = 'rejected'; rejected_reason = 'r'; rejected_at = '2026-12-10' })) -Path $tmp -EmbeddingsPath $emb
        $e = script:Stored $emb
        $e.vectors.PSObject.Properties[$id] | Should -BeNullOrEmpty
        $e._src_hashes.PSObject.Properties[$id] | Should -BeNullOrEmpty
    }

    It 'a merge tombstone still has to be deprecated: rejected with merged_into is refused by the tombstone rule' {
        $tmp = Join-Path $TestDrive "rej-tomb-$(New-Guid).json"
        $a = (Import-Entity -Proposal @((script:Prop @{ name = 'Canonical' })) -Path $tmp -SkipEmbedding).Id
        $b = (Import-Entity -Proposal @((script:Prop @{ name = 'Duplicate' })) -Path $tmp -SkipEmbedding).Id
        { Import-Entity -Proposal @((script:Prop @{ id = $b; name = 'Duplicate'; status = 'rejected'; rejected_reason = 'r'; rejected_at = '2026-12-10'; merged_into = $a })) -Path $tmp -SkipEmbedding } | Should -Throw
    }
}

Describe 'a rejected entity is never indexed, and the extraction dedupe still sees it (t/1776)' -Tag 'unit' {
    It "the -Status scope lists of Update-ClaimEntityRef and Update-EntityMentionIndex do not offer 'rejected'" {
        foreach ($cmd in 'Update-ClaimEntityRef', 'Update-EntityMentionIndex') {
            $set = (Get-Command $cmd).Parameters['Status'].Attributes | Where-Object { $_ -is [System.Management.Automation.ValidateSetAttribute] }
            @($set.ValidValues) | Should -Not -Contain 'rejected' -Because "$cmd must never index a rejected entity"
            @($set.ValidValues) | Should -Contain 'approved'
        }
    }
    It "the extraction match index keeps a rejected entity's name and aliases, so the same name is linked and not minted again" {
        $hit = InModuleScope AITriad {
            $idx = @{}
            Add-EntityStoreMatch -Index $idx -Entities @(
                [pscustomobject]@{ id = 'ent-900'; name = 'Generic Thing'; aliases = @('The Thing'); status = 'rejected'; rejected_reason = 'r'; rejected_at = '2026-12-10' },
                [pscustomobject]@{ id = 'ent-901'; name = 'Real One'; aliases = @(); status = 'approved' })
            [pscustomobject]@{
                ByName  = (Find-EntityExactMatch -MatchIndex $idx -NormName (ConvertTo-EntityMatchKey 'generic thing') -NormAliases @())
                ByAlias = (Find-EntityExactMatch -MatchIndex $idx -NormName (ConvertTo-EntityMatchKey 'Unrelated') -NormAliases @((ConvertTo-EntityMatchKey 'the thing')))
                Other   = (Find-EntityExactMatch -MatchIndex $idx -NormName (ConvertTo-EntityMatchKey 'Something Else') -NormAliases @())
            }
        }
        $hit.ByName.Id | Should -Be 'ent-900'
        $hit.ByAlias.Id | Should -Be 'ent-900'
        $hit.Other | Should -BeNullOrEmpty
    }
}
