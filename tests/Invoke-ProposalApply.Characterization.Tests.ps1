# Tag: taxonomy (t/587)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization tests (t/587) for New-DepthExpandIntermediateNode (Invoke-ProposalApply.ps1), written against the
    pre-refactor behaviour so a CC <= 10 split can show it changed nothing. The helper is called directly with every
    collaborator stubbed and recorded; Invoke-ProposalApply.Tests.ps1 and .PovTags.Tests.ps1 cover the entry point.

    t/2620 (t/2541 step 3): the helper moved to RosettaStone as New-RSDepthExpandIntermediateNode, so the harness calls that one, and
    records the same three collaborators in their RosettaStone form: the id check (Test-RSNodeId), the history entry
    (Add-RSTextHistoryEntry) and the aphorism (the -Aphorism callback, whose camp key is the proposal's pov). The assertions are unchanged.
#>

BeforeAll {
    $script:Target = Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'Private' 'RSProposalHandlers.ps1'

    function Test-RSNodeId {
        param($TopicContext, $Id, $Category)
        $script:IdCalls += , @{ Id = $Id; Category = $Category }
        if ($script:FailNodeId) { throw $script:FailNodeId }
        return $true
    }
    function Add-RSTextHistoryEntry { param($Node, $Field, $Value, $Source, $Previous, $Reason, $Now) $script:TextCalls += , @{ Node = $Node; Field = $Field; Value = $Value; Source = $Source } }
    $script:AphorismCallback = { param($Node, $CampKey, $Reason, $TopicContext) $script:AphCalls += , @{ Node = $Node; Pov = $CampKey; Reason = $Reason } }

    . $script:Target

    function script:Reset { $script:IdCalls = @(); $script:TextCalls = @(); $script:AphCalls = @(); $script:FailNodeId = $null }
    function script:Sub([hashtable]$Props) { [PSCustomObject]$Props }
    function script:Tgt([hashtable]$Props) { [PSCustomObject]$Props }
    function script:Raw([object[]]$Nodes) { [PSCustomObject]@{ nodes = @($Nodes) } }

    # Runs the helper and returns @{ Result; Raw; Tags } (Tags = the validation entries it appended).
    function script:Run {
        param($SubGroup, $Target, $Raw, [bool]$Cross = $false, [string]$TargetId = 'skp-beliefs-001', $Proposal = $null)
        if ($null -eq $Proposal) { $Proposal = [PSCustomObject]@{ pov = 'skeptic' } }
        $tags = [System.Collections.Generic.List[object]]::new()
        $run = @{ TopicContext = $null; Now = [datetime]::new(2026, 1, 2); CampKey = [string]$Proposal.pov; Aphorism = $script:AphorismCallback; NewSituationNode = $null; AphorismSkipWarned = $false }
        $res = New-RSDepthExpandIntermediateNode -SubGroup $SubGroup -Target $Target -TargetId $TargetId -IsCrossCutting $Cross -Proposal $Proposal -Raw $Raw -TagValidationEntries $tags -Run $run
        @{ Result = $res; Raw = $Raw; Tags = $tags }
    }
}

Describe 'New-RSDepthExpandIntermediateNode (was New-DepthExpandIntermediateNode)' {
    BeforeEach { script:Reset }

    It 'returns an Error naming the action when the suggested id is refused, and adds nothing' {
        $script:FailNodeId = 'invalid node id'
        $raw = script:Raw @()
        $r = script:Run (script:Sub @{ suggested_id = 'bad'; label = 'L'; description = 'D' }) (script:Tgt @{ category = 'Beliefs'; children = @() }) $raw
        $r.Result.Error | Should -BeExactly 'DEPTH_EXPAND: invalid node id'
        @($r.Raw.nodes).Count | Should -Be 0
        $script:TextCalls.Count | Should -Be 0
        $script:AphCalls.Count | Should -Be 0
    }

    It 'validates the id against the target category when the sub group has none' {
        $null = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = 'D' }) (script:Tgt @{ category = 'Beliefs'; children = @() }) (script:Raw @())
        $script:IdCalls.Count | Should -Be 1
        $script:IdCalls[0].Id | Should -Be 'skp-beliefs-020'
        $script:IdCalls[0].Category | Should -Be 'Beliefs'
    }

    It 'prefers the sub group category over the target category' {
        $r = script:Run (script:Sub @{ suggested_id = 'skp-desires-020'; category = 'Desires'; label = 'L'; description = 'D' }) (script:Tgt @{ category = 'Beliefs'; children = @() }) (script:Raw @())
        $script:IdCalls[0].Category | Should -Be 'Desires'
        $r.Raw.nodes[0].category | Should -Be 'Desires'
    }

    It 'appends the intermediate node, last, with its id, label, description, parent and empty lists' {
        $existing = [PSCustomObject]@{ id = 'skp-beliefs-009'; parent_id = $null }
        $r = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'Group'; description = 'About the group' }) (script:Tgt @{ category = 'Beliefs'; children = @() }) (script:Raw @($existing))
        @($r.Raw.nodes).Count | Should -Be 2
        $n = $r.Raw.nodes[1]
        $n.id | Should -Be 'skp-beliefs-020'
        $n.category | Should -Be 'Beliefs'
        $n.label | Should -Be 'Group'
        $n.description | Should -Be 'About the group'
        $n.parent_id | Should -Be 'skp-beliefs-001'
        @($n.children).Count | Should -Be 0
        @($n.situation_refs).Count | Should -Be 0
        ($n.PSObject.Properties.Name -join ',') | Should -Be 'id,category,label,description,parent_id,children,situation_refs'
    }

    It 'returns a null Error on success' {
        $r = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = 'D' }) (script:Tgt @{ category = 'Beliefs'; children = @() }) (script:Raw @())
        $r.Result.Error | Should -BeNullOrEmpty
    }

    It 'inherits the target pov_tags as-is and queues them for validation' {
        $r = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = 'D' }) (script:Tgt @{ category = 'Beliefs'; children = @(); pov_tags = @('critical', 'ethics') }) (script:Raw @())
        $r.Raw.nodes[0].pov_tags | Should -Be @('critical', 'ethics')
        $r.Tags.Count | Should -Be 1
        $r.Tags[0].NodeId | Should -Be 'skp-beliefs-020'
        $r.Tags[0].Tags | Should -Be @('critical', 'ethics')
        $r.Tags[0].Reason | Should -Be 'depth-inherit'
    }

    It 'does not inherit pov_tags for a cross-cutting proposal' {
        $r = script:Run (script:Sub @{ suggested_id = 'cc-020'; label = 'L'; description = 'D' }) (script:Tgt @{ category = 'Beliefs'; children = @(); pov_tags = @('critical') }) (script:Raw @()) -Cross $true
        $r.Raw.nodes[0].PSObject.Properties['pov_tags'] | Should -BeNullOrEmpty
        $r.Tags.Count | Should -Be 0
    }

    It 'does not inherit when the target has no pov_tags or an empty list' {
        $r1 = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = 'D' }) (script:Tgt @{ category = 'Beliefs'; children = @() }) (script:Raw @())
        $r1.Raw.nodes[0].PSObject.Properties['pov_tags'] | Should -BeNullOrEmpty
        $r1.Tags.Count | Should -Be 0
        $r2 = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-021'; label = 'L'; description = 'D' }) (script:Tgt @{ category = 'Beliefs'; children = @(); pov_tags = @() }) (script:Raw @())
        $r2.Raw.nodes[0].PSObject.Properties['pov_tags'] | Should -BeNullOrEmpty
        $r2.Tags.Count | Should -Be 0
    }

    It 'records the label and the description as initial history entries' {
        $r = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'The label'; description = 'The description' }) (script:Tgt @{ category = 'Beliefs'; children = @() }) (script:Raw @())
        $script:TextCalls.Count | Should -Be 2
        $script:TextCalls[0].Field | Should -Be 'label'
        $script:TextCalls[0].Value | Should -Be 'The label'
        $script:TextCalls[0].Source | Should -Be 'initial'
        $script:TextCalls[1].Field | Should -Be 'description'
        $script:TextCalls[1].Value | Should -Be 'The description'
        $script:TextCalls[1].Source | Should -Be 'initial'
        $script:TextCalls[0].Node | Should -Be $r.Raw.nodes[0]
    }

    It 'records no description history for an empty description' {
        $null = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = '' }) (script:Tgt @{ category = 'Beliefs'; children = @() }) (script:Raw @())
        $script:TextCalls.Count | Should -Be 1
        $script:TextCalls[0].Field | Should -Be 'label'
    }

    It 'asks for an aphorism for the proposal POV with the DEPTH_EXPAND reason' {
        $r = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = 'D' }) (script:Tgt @{ category = 'Beliefs'; children = @() }) (script:Raw @()) -Proposal ([PSCustomObject]@{ pov = 'safetyist' })
        $script:AphCalls.Count | Should -Be 1
        $script:AphCalls[0].Pov | Should -Be 'safetyist'
        $script:AphCalls[0].Reason | Should -Be 'proposal-DEPTH_EXPAND'
        $script:AphCalls[0].Node | Should -Be $r.Raw.nodes[0]
    }

    It 'moves the assigned children under the new node and out of the target children' {
        $c1 = [PSCustomObject]@{ id = 'skp-beliefs-050'; parent_id = 'skp-beliefs-001' }
        $c2 = [PSCustomObject]@{ id = 'skp-beliefs-051'; parent_id = 'skp-beliefs-001' }
        $c3 = [PSCustomObject]@{ id = 'skp-beliefs-052'; parent_id = 'skp-beliefs-001' }
        $tgt = script:Tgt @{ category = 'Beliefs'; children = @('skp-beliefs-050', 'skp-beliefs-051', 'skp-beliefs-052') }
        $r = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = 'D'; assigned_children = @('skp-beliefs-050', 'skp-beliefs-052') }) $tgt (script:Raw @($c1, $c2, $c3))
        $c1.parent_id | Should -Be 'skp-beliefs-020'
        $c2.parent_id | Should -Be 'skp-beliefs-001'
        $c3.parent_id | Should -Be 'skp-beliefs-020'
        $r.Raw.nodes[-1].children | Should -Be @('skp-beliefs-050', 'skp-beliefs-052')
        @($tgt.children) | Should -Be @('skp-beliefs-051')
    }

    It 'ignores an assigned child that is not in the taxonomy but still drops it from the target children' {
        $tgt = script:Tgt @{ category = 'Beliefs'; children = @('ghost', 'skp-beliefs-051') }
        $r = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = 'D'; assigned_children = @('ghost') }) $tgt (script:Raw @())
        @($r.Raw.nodes[-1].children).Count | Should -Be 0
        @($tgt.children) | Should -Be @('skp-beliefs-051')
    }

    It 'leaves the target children alone when the sub group assigns none' {
        $tgt = script:Tgt @{ category = 'Beliefs'; children = @('skp-beliefs-050') }
        $null = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = 'D' }) $tgt (script:Raw @())
        @($tgt.children) | Should -Be @('skp-beliefs-050')
        $null = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-021'; label = 'L'; description = 'D'; assigned_children = @() }) $tgt (script:Raw @())
        @($tgt.children) | Should -Be @('skp-beliefs-050')
    }

    It 'does not add a children property to a target that has none' {
        $c1 = [PSCustomObject]@{ id = 'skp-beliefs-050'; parent_id = 'skp-beliefs-001' }
        $tgt = script:Tgt @{ category = 'Beliefs' }
        $r = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = 'D'; assigned_children = @('skp-beliefs-050') }) $tgt (script:Raw @($c1))
        $tgt.PSObject.Properties['children'] | Should -BeNullOrEmpty
        $c1.parent_id | Should -Be 'skp-beliefs-020'
        $r.Raw.nodes[-1].children | Should -Be @('skp-beliefs-050')
    }

    It 'takes a single assigned child given as a string' {
        $c1 = [PSCustomObject]@{ id = 'skp-beliefs-050'; parent_id = 'skp-beliefs-001' }
        $tgt = script:Tgt @{ category = 'Beliefs'; children = @('skp-beliefs-050') }
        $r = script:Run (script:Sub @{ suggested_id = 'skp-beliefs-020'; label = 'L'; description = 'D'; assigned_children = 'skp-beliefs-050' }) $tgt (script:Raw @($c1))
        $c1.parent_id | Should -Be 'skp-beliefs-020'
        @($tgt.children).Count | Should -Be 0
    }
}
