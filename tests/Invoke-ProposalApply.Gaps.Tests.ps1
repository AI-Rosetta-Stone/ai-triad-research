# Tag: taxonomy (t/2541)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization pins (t/2541, before the handler move into RosettaStone) for the behaviours of Invoke-ProposalApply that
    the existing suites did not read, found by a mutation gate on main's code: a situations proposal is cross-cutting (it builds
    a situation node, not a camp node); the MERGE aphorism reason; the SPLIT warning text; a REORDER whose old parent has no
    children list; and the DEPTH_EXPAND limit at exactly 3 sub-groups. Same stub harness as Invoke-ProposalApply.Tests.ps1,
    plus a recorder for Set-NodeAphorism.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: never the real data root
    $null = Enter-IsolatedDataRoot
    $script:Target = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'Invoke-ProposalApply.ps1'

    $script:TaxDir = Join-Path ([System.IO.Path]::GetTempPath()) "proposalapply-gaps-$(New-Guid)"
    New-Item -ItemType Directory -Path $script:TaxDir -Force | Out-Null
    foreach ($f in @('accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json')) {
        Set-Content -Path (Join-Path $script:TaxDir $f) -Value '{}'
    }
    $script:RepoRoot = 'unused'

    function Get-TaxonomyDir { $script:TaxDir }
    function Get-TopicPovFileMap { [ordered]@{ accelerationist = 'accelerationist.json'; safetyist = 'safetyist.json'; skeptic = 'skeptic.json'; situations = 'situations.json' } }
    function Read-PovTaxonomyFile { param($Path) $script:RawData }
    # t/2075 step 4: the wrapper asks the platform for the one path and writes through it.
    function Get-RSCampDocumentPath { param($TopicContext, $Bucket, $ExpectedPath) $ExpectedPath }
    function Save-RSCampDocument { param($TopicContext, $Bucket, $Document) $script:WrittenData = $Document }
    function Assert-DataWriteAllowed { param($Path) }
    function Set-NodeAphorism { param($Node, $Pov, $Reason) $script:AphCalls += , @{ NodeId = $Node.id; Pov = $Pov; Reason = $Reason } }
    function New-SituationNode {
        param($Id, $Label, $Description)
        $script:SituationCalls += , $Id
        [PSCustomObject]@{ id = $Id; label = $Label; description = $Description; interpretations = @() }
    }
    function Invoke-PovTagsValidation { param($Entries, $Goal) }
    function Invoke-NodePolicyRegistration { param($NodeId, $PriorPolicyIds, $Caller) }

    . $script:Target

    # t/2620 (t/2541 step 3): the handlers run in RosettaStone, as in Invoke-ProposalApply.Tests.ps1; the handler collaborators that moved
    # with them are stubbed there exactly as their AITriad originals were stubbed here.
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force
    $script:AiContext = New-RSTopicContext -Manifest (Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50) -DataRoot $script:TaxDir
    function Get-AITriadTopicContext { $script:AiContext }
    Mock -ModuleName RosettaStone Test-RSNodeId { return $true }
    Mock -ModuleName RosettaStone Add-RSChangeHistoryEntry { }
    Mock -ModuleName RosettaStone Add-RSTextHistoryEntry { }
    Mock -ModuleName RosettaStone Get-RSGraphAttributePolicyIds { @() }

    function New-Node([hashtable]$Props) { [PSCustomObject]$Props }
    function New-Raw([object[]]$Nodes) { [PSCustomObject]@{ last_modified = '2026-01-01'; nodes = @($Nodes) } }
    function New-Proposal([hashtable]$Props) { [PSCustomObject]$Props }
    function Apply($Proposal) { Invoke-ProposalApply -Proposal $Proposal -WarningAction SilentlyContinue }
}

AfterAll {
    Exit-IsolatedDataRoot
    Remove-Item -LiteralPath $script:TaxDir -Recurse -Force -ErrorAction SilentlyContinue
}

Describe 'Invoke-ProposalApply: behaviours the other suites do not read (t/2541)' -Tag 'taxonomy' {

    BeforeEach {
        $script:WrittenData = $null
        $script:AphCalls = @()
        $script:SituationCalls = @()
    }

    It 'a situations NEW is cross-cutting: the node comes from New-SituationNode, with no camp fields' {
        $script:RawData = New-Raw @()
        $r = Apply (New-Proposal @{ pov = 'situations'; action = 'NEW'; suggested_id = 'sit-001'; category = 'Foo'; label = 'L'; description = 'D' })
        $r.Success | Should -BeTrue -Because $r.Error
        $script:SituationCalls | Should -Be @('sit-001')
        $node = $script:WrittenData.nodes[0]
        $node.PSObject.Properties['interpretations'] | Should -Not -BeNullOrEmpty
        $node.PSObject.Properties['parent_id'] | Should -BeNullOrEmpty
        $node.PSObject.Properties['category'] | Should -BeNullOrEmpty
    }

    It 'a camp NEW is not cross-cutting: a camp node with a parent and a category, and no New-SituationNode' {
        $script:RawData = New-Raw @()
        $r = Apply (New-Proposal @{ pov = 'skeptic'; action = 'NEW'; suggested_id = 'skp-beliefs-030'; category = 'Beliefs'; label = 'L'; description = 'D' })
        $r.Success | Should -BeTrue -Because $r.Error
        $script:SituationCalls.Count | Should -Be 0
        $script:WrittenData.nodes[0].category | Should -Be 'Beliefs'
        $script:WrittenData.nodes[0].PSObject.Properties['parent_id'] | Should -Not -BeNullOrEmpty
    }

    It 'MERGE with a new label regenerates the survivor aphorism with the reason proposal-MERGE' {
        $script:RawData = New-Raw @(
            New-Node @{ id = 'skp-beliefs-001'; label = 'Survivor'; description = 'S' }
            New-Node @{ id = 'skp-beliefs-002'; label = 'Merged'; description = 'M' }
        )
        $r = Apply (New-Proposal @{
            pov = 'skeptic'; action = 'MERGE'; surviving_node_id = 'skp-beliefs-001'
            merge_node_ids = @('skp-beliefs-001', 'skp-beliefs-002'); label = 'Merged label'; description = $null
        })
        $r.Success | Should -BeTrue -Because $r.Error
        $script:AphCalls.Count | Should -Be 1
        $script:AphCalls[0].NodeId | Should -Be 'skp-beliefs-001'
        $script:AphCalls[0].Pov | Should -Be 'skeptic'
        $script:AphCalls[0].Reason | Should -BeExactly 'proposal-MERGE'
    }

    It 'SPLIT warns, word for word, that summaries referencing the target may need re-processing' {
        $script:RawData = New-Raw @(New-Node @{ id = 'skp-beliefs-001'; category = 'Beliefs'; children = @() })
        $p = New-Proposal @{
            pov = 'skeptic'; action = 'SPLIT'; target_node_id = 'skp-beliefs-001'
            children = @(
                (New-Proposal @{ suggested_id = 'skp-beliefs-010'; label = 'A'; description = 'da' })
                (New-Proposal @{ suggested_id = 'skp-beliefs-011'; label = 'B'; description = 'db' })
            )
        }
        $r = Invoke-ProposalApply -Proposal $p -WarningVariable w -WarningAction SilentlyContinue
        $r.Success | Should -BeTrue -Because $r.Error
        @($w | ForEach-Object { $_.Message }) | Should -Contain "Split 'skp-beliefs-001' into 2 children. Summaries referencing 'skp-beliefs-001' may need re-processing."
    }

    It 'REORDER from an old parent that has no children list moves the node and leaves the old parent without one' {
        $script:RawData = New-Raw @(
            New-Node @{ id = 'skp-beliefs-001'; parent_id = 'skp-beliefs-009'; children = @() }
            New-Node @{ id = 'skp-beliefs-009'; label = 'Old parent, no children list' }
            New-Node @{ id = 'skp-beliefs-002'; children = @() }
        )
        $r = Apply (New-Proposal @{ pov = 'skeptic'; action = 'REORDER'; target_node_id = 'skp-beliefs-001'; new_parent_id = 'skp-beliefs-002' })
        $r.Success | Should -BeTrue -Because $r.Error
        ($script:WrittenData.nodes | Where-Object { $_.id -eq 'skp-beliefs-001' }).parent_id | Should -Be 'skp-beliefs-002'
        ($script:WrittenData.nodes | Where-Object { $_.id -eq 'skp-beliefs-002' }).children -join ',' | Should -Be 'skp-beliefs-001'
        ($script:WrittenData.nodes | Where-Object { $_.id -eq 'skp-beliefs-009' }).PSObject.Properties['children'] | Should -BeNullOrEmpty
    }

    It 'DEPTH_EXPAND with exactly 3 sub-groups is allowed (the limit is more than 3)' {
        $script:RawData = New-Raw @(New-Node @{ id = 'skp-beliefs-001'; category = 'Beliefs'; children = @() })
        $r = Apply (New-Proposal @{
            pov = 'skeptic'; action = 'DEPTH_EXPAND'; target_node_id = 'skp-beliefs-001'
            children = @(
                (New-Proposal @{ suggested_id = 'skp-beliefs-020'; label = 'a'; description = 'a' })
                (New-Proposal @{ suggested_id = 'skp-beliefs-021'; label = 'b'; description = 'b' })
                (New-Proposal @{ suggested_id = 'skp-beliefs-022'; label = 'c'; description = 'c' })
            )
        })
        $r.Success | Should -BeTrue -Because $r.Error
        @($script:WrittenData.nodes).Count | Should -Be 4
    }
}
