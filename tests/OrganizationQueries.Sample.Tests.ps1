# Tag: taxonomy
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/3845: the organization queries on a sample registry. The checks on the real registry only warn about what it holds, so the code is proved here.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRootDir = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRootDir

    function script:New-SampleOrg($Id, $Name, $Short, $Type, $Acc, $Saf, $Topics, $Policies) {
        [ordered]@{
            id = $Id; name = $Name; short_name = $Short; type = $Type
            pov_alignment = [ordered]@{ accelerationist = @{ tier = $Acc }; safetyist = @{ tier = $Saf }; skeptic = @{ tier = 'mixed_or_silent' } }
            topic_engagement = @($Topics); policy_engagement = @($Policies)
        }
    }
    $orgs = @(
        New-SampleOrg 'org-001' 'Alpha Labs' 'Alpha' 'corporate' 'champions' 'leans_toward' @{ topic_ref = 'sit-001'; stance = 'advocate' } @{ policy_ref = 'pol-001'; stance = 'supports' }
        New-SampleOrg 'org-002' 'Beta Watch' 'Beta' 'advocacy' 'opposes' 'champions' @{ topic_ref = 'sit-001'; stance = 'opponent' } @{ policy_ref = 'pol-001'; stance = 'opposes' }
        New-SampleOrg 'org-003' 'Gamma Forum' 'Gamma' 'think_tank' 'mixed_or_silent' 'opposes' @{ topic_ref = 'sit-002'; stance = 'neutral' } @{ policy_ref = 'pol-002'; stance = 'supports' }
    )
    $origin = Join-Path $script:IsoRootDir 'taxonomy' 'Origin'
    [ordered]@{ _schema_version = '1.0.0'; organizations = $orgs } | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $origin 'organizations.json') -Encoding utf8NoBOM
    [ordered]@{ _schema_version = '1.0.0'; edges = @(
            @{ source = 'org-001'; target = 'org-002'; type = 'FUNDS'; rationale = 'r'; source_refs = @(); status = 'approved' }
            @{ source = 'org-002'; target = 'org-001'; type = 'OPPOSES'; rationale = 'r'; source_refs = @(); status = 'approved' }
            @{ source = 'org-001'; target = 'org-003'; type = 'ALLIED_WITH'; rationale = 'r'; source_refs = @(); status = 'approved' }
        )
    } | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $origin 'organization_edges.json') -Encoding utf8NoBOM
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'organization queries on a sample registry' -Tag 'taxonomy' {
    It 'lists, and filters by id, type and part of a name' {
        @(Get-Organization).Id | Should -Be @('org-001', 'org-002', 'org-003')
        @(Get-Organization -Id org-002).Name | Should -Be @('Beta Watch')
        @(Get-Organization -Id org-999).Count | Should -Be 0
        @(Get-Organization -Type advocacy).Id | Should -Be @('org-002')
        @(Get-Organization -Name 'gamma').Id | Should -Be @('org-003')
    }
    It 'filters by camp score, highest first' {
        @(Find-OrganizationByPOV -Pov safetyist -MinScore 0.3).Id | Should -Be @('org-002', 'org-001')
        @(Find-OrganizationByPOV -Pov accelerationist -MaxScore -0.5).Id | Should -Be @('org-002')
    }
    It 'finds by situation, and by stance on it' {
        @(Find-OrganizationByTopic -TopicRef sit-001).Id | Should -Be @('org-001', 'org-002')
        @(Find-OrganizationByTopic -TopicRef sit-001 -Stance advocate).Id | Should -Be @('org-001')
    }
    It 'splits a policy''s organizations into supporters and opposers' {
        $r = Get-OrganizationStakeholders -PolicyId pol-001
        @($r.Supporters.Id) | Should -Be @('org-001')
        @($r.Opposers.Id) | Should -Be @('org-002')
    }
    It 'compares camp scores, one row a camp, a column a short name' {
        $rows = @(Compare-OrganizationPositions -Id org-001, org-002)
        $rows.POV | Should -Be @('accelerationist', 'safetyist', 'skeptic')
        $rows[0].Alpha, $rows[0].Beta | Should -Be @(0.775, -0.75)
        $rows[1].Alpha, $rows[1].Beta | Should -Be @(0.35, 0.775)
    }
    It 'filters edges by organization, direction and type' {
        @(Get-OrganizationEdge -OrgId org-001).Target | Sort-Object | Should -Be @('org-002', 'org-003')
        @(Get-OrganizationEdge -OrgId org-001 -Direction In).Source | Should -Be @('org-002')
        @(Get-OrganizationEdge -OrgId org-001 -Direction Either).Count | Should -Be 3
        @(Get-OrganizationEdge -Type 'funds').Target | Should -Be @('org-002')
        @(Get-OrganizationEdge -OrgId org-001 -Type ALLIED_WITH -Direction Out).Target | Should -Be @('org-003')
    }
}
