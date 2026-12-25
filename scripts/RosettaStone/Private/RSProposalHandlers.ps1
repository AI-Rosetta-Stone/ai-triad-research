# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# -----------------------------------------------------------------------------------------
# Private action handlers (dot-sourced into module scope alongside Invoke-ProposalApply; NOT
# exported). Each takes the same signature and returns { Error; PolicyRecountNodeIds;
# PolicyPriorIds } so Invoke-ProposalApply can dispatch to them uniformly. They mutate the
# $Raw reference in place, exactly as the original inline switch branches did.
# -----------------------------------------------------------------------------------------
# The seven proposal handlers, moved from AITriad's Invoke-ProposalApply.ps1 (t/2541 step 2, spec t/1948#22, criteria t/2541#3 and #17).
# Each takes the same signature and returns { Error; PolicyRecountNodeIds; PolicyPriorIds } so Invoke-RSProposalApply can dispatch to them
# uniformly. They mutate the $Raw reference in place, exactly as the original inline switch branches did. What differs from the originals,
# and only this: $Run carries the apply's context, instant and callbacks; the node-id check, the history entries and the policy-id scan are
# RosettaStone's own copies (Test-RSNodeId, Add-RSTextHistoryEntry, Add-RSChangeHistoryEntry, Get-RSGraphAttributePolicyIds); and the
# aphorism and the situation node come from the caller's callbacks (Invoke-RSAphorismStep, Invoke-RSNewSituationNodeStep). Every message,
# warning and comment is the original's.
# -----------------------------------------------------------------------------------------

# The aphorism step through the caller's -Aphorism callback (criteria 2 and 3): it receives the camp KEY and the context, never a Pov. With no
# callback the step is skipped, and the first skip of a run logs ONE WARN that names the step. Fail-open, as Set-NodeAphorism is: a callback
# that throws is caught here, with one WARN naming the node and the message, and the apply goes on (PA t/2619#6 item 3).
function Invoke-RSAphorismStep {
    param($Run, $Node, [string]$Reason)

    if ($Run.Aphorism) {
        try {
            $null = & $Run.Aphorism -Node $Node -CampKey $Run.CampKey -Reason $Reason -TopicContext $Run.TopicContext
        } catch {
            Write-Warning "Invoke-RSProposalApply: the -Aphorism callback failed for node '$($Node.id)' ($Reason), so it has no new aphorism: $($_.Exception.Message)"
        }
        return
    }
    if (-not $Run.AphorismSkipWarned) {
        $Run.AphorismSkipWarned = $true
        Write-Warning "Invoke-RSProposalApply: no -Aphorism callback was given, so the aphorism step ($Reason) is skipped for every node of this apply."
    }
}

# The situation node for a cross-cutting NEW, from the caller's -NewSituationNode callback (PA ruling t/2541#17 item 1). The core checks
# only that the callback returned one node with the id it asked for. Invoke-RSProposalApply refuses before any handler runs when a
# situations NEW comes with no callback, so the callback is always set here.
function Invoke-RSNewSituationNodeStep {
    param($Run, [string]$Id, [string]$Label, [string]$Description)

    $out = @(& $Run.NewSituationNode -Id $Id -Label $Label -Description $Description -TopicContext $Run.TopicContext)
    $node = if ($out.Count -eq 1) { $out[0] } else { $null }
    if ($null -eq $node -or -not $node.PSObject.Properties['id'] -or $node.id -ne $Id) {
        throw (New-RSActionableError -Goal "Create the situation node '$Id' for a NEW proposal" `
            -Problem "The -NewSituationNode callback returned $(if ($out.Count -ne 1) { "$($out.Count) objects, not one node" } elseif ($null -eq $node) { 'no node' } else { "a node whose id is not '$Id'" })." `
            -Location 'Invoke-RSProposalApply (-NewSituationNode)' `
            -NextSteps @("Return exactly one node object whose id is the -Id it was given ('$Id')"))
    }
    return $node
}

# Shared helper: apply RELABEL/MERGE text updates (label/description + history) and regenerate
# the aphorism when either changed. $ReasonText is the history Reason; $AphorismReason the
# Set-NodeAphorism Reason. Both callers use Source 'batch_audit'. t/1550 aphorism is fail-open.
function Update-RSProposalNodeText {
    param($Node, $Proposal, [string]$ReasonText, [string]$AphorismReason, $Run)

    if ($Proposal.label) {
        Add-RSTextHistoryEntry -Node $Node -Field 'label' `
            -Previous $Node.label -Value $Proposal.label -Source 'batch_audit' -Reason $ReasonText -Now $Run.Now
        $Node.label = $Proposal.label
    }
    if ($Proposal.description) {
        Add-RSTextHistoryEntry -Node $Node -Field 'description' `
            -Previous $Node.description -Value $Proposal.description -Source 'batch_audit' -Reason $ReasonText -Now $Run.Now
        $Node.description = $Proposal.description
    }
    if ($Proposal.label -or $Proposal.description) {
        Invoke-RSAphorismStep -Run $Run -Node $Node -Reason $AphorismReason
    }
}

function Invoke-RSProposalApplyNew {
    param($Proposal, $Raw, [bool]$IsCrossCutting, $TagValidationEntries, $Run)

    # t/3971: NEW (like WIDTH_EXPAND) starts untagged (CL t/3955#5) — neither node object
    # below sets pov_tags, which is the "untagged" state by omission.
    # $null = suppresses Test-PovNodeId's $true return so it doesn't pollute the output stream (t/2332).
    try { $null = Test-RSNodeId -TopicContext $Run.TopicContext -Id $Proposal.suggested_id -Category $(if ($Proposal.PSObject.Properties['category']) { $Proposal.category }) } catch {
        return [PSCustomObject]@{ Error = $_.Exception.Message }
    }

    $Existing = $Raw.nodes | Where-Object { $_.id -eq $Proposal.suggested_id }
    if ($Existing) {
        return [PSCustomObject]@{ Error = "Node ID '$($Proposal.suggested_id)' already exists" }
    }

    # t/3178: a new topic's first ideas come with their readings and are applied with no model call.
    $Origin = if ($Proposal.PSObject.Properties['origin']) { [string]$Proposal.origin } else { '' }
    $IsSeed = $Origin -ceq 'seed'

    if ($IsCrossCutting -and $IsSeed) {
        $NodeObj = [PSCustomObject][ordered]@{
            id              = $Proposal.suggested_id
            label           = $Proposal.label
            description     = $Proposal.description
            interpretations = $(if ($Proposal.PSObject.Properties['interpretations']) { $Proposal.interpretations } else { [ordered]@{} })
            linked_nodes    = @()
            conflict_ids    = @()
        }
        $HistoryFields = @('label', 'description', 'interpretations', 'linked_nodes', 'conflict_ids')
    } elseif ($IsCrossCutting) {
        # t/2332 gate + t/3887 shared creator — FAIL-CLOSED (TL t/2332#4): on persistent
        # enrichment failure, skip this single proposal (additive) rather than commit an
        # empty-interpretation node.
        try {
            $NodeObj = Invoke-RSNewSituationNodeStep -Run $Run -Id $Proposal.suggested_id -Label $Proposal.label -Description $Proposal.description
        }
        catch {
            return [PSCustomObject]@{ Error = $_.Exception.Message }
        }
        $HistoryFields = @('label', 'description', 'interpretations', 'linked_nodes', 'conflict_ids')
    } else {
        $NewNode = [ordered]@{
            id                 = $Proposal.suggested_id
            category           = $Proposal.category
            label              = $Proposal.label
            description        = $Proposal.description
            parent_id          = $null
            children           = @()
            situation_refs = @()
        }
        $NodeObj = [PSCustomObject]$NewNode
        $HistoryFields = @($NewNode.Keys | Where-Object { $_ -ne 'id' })
    }

    if ($Origin) { $NodeObj | Add-Member -NotePropertyName 'origin' -NotePropertyValue $Origin -Force }
    Add-RSChangeHistoryEntry -Node $NodeObj -Action 'created' -Fields $HistoryFields -Now $Run.Now
    Add-RSTextHistoryEntry -Node $NodeObj -Field 'label' -Value $Proposal.label -Source 'initial' -Now $Run.Now
    if ($Proposal.description) {
        Add-RSTextHistoryEntry -Node $NodeObj -Field 'description' -Value $Proposal.description -Source 'initial' -Now $Run.Now
    }
    # t/1550 — generate aphorism on create. Fail-open.
    if (-not $IsSeed) { Invoke-RSAphorismStep -Run $Run -Node $NodeObj -Reason 'proposal-NEW' }

    $Raw.nodes += $NodeObj
    return [PSCustomObject]@{ Error = $null; PolicyRecountNodeIds = @(); PolicyPriorIds = @() }
}

function Invoke-RSProposalApplyRelabel {
    param($Proposal, $Raw, [bool]$IsCrossCutting, $TagValidationEntries, $Run)

    $Target = $Raw.nodes | Where-Object { $_.id -eq $Proposal.target_node_id }
    if (-not $Target) {
        return [PSCustomObject]@{ Error = "Target node '$($Proposal.target_node_id)' not found" }
    }

    # t/1550 — regenerate aphorism after label/description modify. Fail-open.
    Update-RSProposalNodeText -Node $Target -Proposal $Proposal -ReasonText 'RELABEL proposal' -AphorismReason 'proposal-RELABEL' -Run $Run
    return [PSCustomObject]@{ Error = $null; PolicyRecountNodeIds = @(); PolicyPriorIds = @() }
}

# MERGE helper: union pov_tags from every merged-away node into the survivor, de-duplicated
# (CL t/3955#5). Computed BEFORE removal, while the merged nodes still exist in $Raw.
function Add-RSMergeSurvivorPovTags {
    param($Raw, $Survivor, [string]$SurvivorId, $RemoveIds, $TagValidationEntries)

    $MergedAwayNodes = @($Raw.nodes | Where-Object { $_.id -in $RemoveIds })
    $UnionSource = @($Survivor) + $MergedAwayNodes
    $UnionTags = @($UnionSource | ForEach-Object {
        if ($_.PSObject.Properties['pov_tags']) { $_.pov_tags } else { $null }
    } | Where-Object { $null -ne $_ } | Select-Object -Unique)
    if (@($UnionTags).Count -gt 0) {
        $Survivor | Add-Member -NotePropertyName 'pov_tags' -NotePropertyValue @($UnionTags) -Force
        $TagValidationEntries.Add(@{ NodeId = $SurvivorId; Tags = @($UnionTags); Reason = 'merge-union' })
        Write-Warning "MERGE: unioned pov_tags onto survivor '$SurvivorId': $($UnionTags -join ', ')"
    }
}

# MERGE helper: capture the policy ids on every merged-away node BEFORE removal (t/4035), plus
# the survivor's id for the recount. Returns { PriorIds; RecountIds }.
function Get-RSMergePolicyData {
    param($Raw, [string]$SurvivorId, $RemoveIds)

    $priorIds = @(@($Raw.nodes | Where-Object { $_.id -in $RemoveIds }) | ForEach-Object {
        if ($_.PSObject.Properties['graph_attributes']) { Get-RSGraphAttributePolicyIds -GraphAttributes $_.graph_attributes }
    } | Sort-Object -Unique)
    return [PSCustomObject]@{ PriorIds = $priorIds; RecountIds = @(@($SurvivorId) + @($RemoveIds)) }
}

# MERGE helper: rewrite children/situation_refs/parent_id references on the remaining nodes so
# a pointer to a merged-away node points at the survivor instead.
function Update-RSMergeNodeReferences {
    param($Raw, [string]$SurvivorId, $RemoveIds)

    foreach ($Node in $Raw.nodes) {
        if ($Node.PSObject.Properties['children'] -and $Node.children) {
            $Node.children = @($Node.children | ForEach-Object {
                if ($_ -in $RemoveIds) { $SurvivorId } else { $_ }
            } | Select-Object -Unique)
        }
        if ($Node.PSObject.Properties['situation_refs'] -and $Node.situation_refs) {
            $Node.situation_refs = @($Node.situation_refs | ForEach-Object {
                if ($_ -in $RemoveIds) { $SurvivorId } else { $_ }
            } | Select-Object -Unique)
        }
        if ($Node.PSObject.Properties['parent_id'] -and $Node.parent_id -in $RemoveIds) {
            $Node.parent_id = $SurvivorId
        }
    }
}

function Invoke-RSProposalApplyMerge {
    param($Proposal, $Raw, [bool]$IsCrossCutting, $TagValidationEntries, $Run)

    $SurvivorId = $Proposal.surviving_node_id
    $MergeIds   = @($Proposal.merge_node_ids)

    $Survivor = $Raw.nodes | Where-Object { $_.id -eq $SurvivorId }
    if (-not $Survivor) {
        return [PSCustomObject]@{ Error = "Surviving node '$SurvivorId' not found" }
    }

    # Update survivor label/description + aphorism if proposal provides them. Fail-open aphorism.
    Update-RSProposalNodeText -Node $Survivor -Proposal $Proposal -ReasonText 'MERGE proposal' -AphorismReason 'proposal-MERGE' -Run $Run

    # Remove merged nodes (except survivor)
    $RemoveIds = $MergeIds | Where-Object { $_ -ne $SurvivorId }

    if (-not $IsCrossCutting) {
        Add-RSMergeSurvivorPovTags -Raw $Raw -Survivor $Survivor -SurvivorId $SurvivorId -RemoveIds $RemoveIds -TagValidationEntries $TagValidationEntries
    }

    # Capture policy ids + recount list BEFORE removal (t/4035).
    $policy = Get-RSMergePolicyData -Raw $Raw -SurvivorId $SurvivorId -RemoveIds $RemoveIds

    $Raw.nodes = @($Raw.nodes | Where-Object { $_.id -notin $RemoveIds })

    Update-RSMergeNodeReferences -Raw $Raw -SurvivorId $SurvivorId -RemoveIds $RemoveIds

    Write-Warning "Merged nodes removed: $($RemoveIds -join ', '). Summaries and edges referencing these IDs may need updating."
    return [PSCustomObject]@{ Error = $null; PolicyRecountNodeIds = $policy.RecountIds; PolicyPriorIds = $policy.PriorIds }
}

# SPLIT helper: create one child node under $TargetId, inheriting the parent's pov_tags
# (CL t/3955#5) and flagging the carry-forward. Appends to $Raw.nodes. Returns { Error }.
function New-RSSplitChildNode {
    param($Child, $Target, [string]$TargetId, [bool]$IsCrossCutting, $Proposal, $Raw, $TagValidationEntries, $Run)

    if ($Child.PSObject.Properties['category']) { $ChildCat = $Child.category } else { $ChildCat = $Target.category }
    # $null = suppresses Test-PovNodeId's $true return (t/2332 pipeline hygiene).
    try { $null = Test-RSNodeId -TopicContext $Run.TopicContext -Id $Child.suggested_id -Category $ChildCat } catch {
        return [PSCustomObject]@{ Error = "SPLIT child: $($_.Exception.Message)" }
    }
    if ($Target.PSObject.Properties['situation_refs']) { $ChildSitRefs = $Target.situation_refs } else { $ChildSitRefs = @() }
    $ChildNode = [ordered]@{
        id                 = $Child.suggested_id
        category           = $ChildCat
        label              = $Child.label
        description        = $Child.description
        parent_id          = $TargetId
        children           = @()
        situation_refs = $ChildSitRefs
    }
    $ChildObj = [PSCustomObject]$ChildNode
    # t/3971: children inherit the parent's pov_tags as-is (CL t/3955#5). Flagged for editor review.
    if (-not $IsCrossCutting -and $Target.PSObject.Properties['pov_tags'] -and @($Target.pov_tags).Count -gt 0) {
        $InheritedTags = @($Target.pov_tags)
        $ChildObj | Add-Member -NotePropertyName 'pov_tags' -NotePropertyValue $InheritedTags -Force
        $TagValidationEntries.Add(@{ NodeId = $Child.suggested_id; Tags = $InheritedTags; Reason = 'split-inherit' })
    }
    Add-RSTextHistoryEntry -Node $ChildObj -Field 'label' -Value $Child.label -Source 'initial' -Now $Run.Now
    if ($Child.description) {
        Add-RSTextHistoryEntry -Node $ChildObj -Field 'description' -Value $Child.description -Source 'initial' -Now $Run.Now
    }
    # t/1550 — new child node from SPLIT gets an aphorism. Fail-open.
    Invoke-RSAphorismStep -Run $Run -Node $ChildObj -Reason 'proposal-SPLIT-child'
    $Raw.nodes += $ChildObj
    return [PSCustomObject]@{ Error = $null }
}

function Invoke-RSProposalApplySplit {
    param($Proposal, $Raw, [bool]$IsCrossCutting, $TagValidationEntries, $Run)

    $TargetId = $Proposal.target_node_id
    $Target = $Raw.nodes | Where-Object { $_.id -eq $TargetId }
    if (-not $Target) {
        return [PSCustomObject]@{ Error = "Target node '$TargetId' not found for SPLIT" }
    }

    $ChildProposals = @($Proposal.children)
    if ($ChildProposals.Count -eq 0) {
        return [PSCustomObject]@{ Error = "SPLIT proposal has no children" }
    }

    foreach ($Child in $ChildProposals) {
        $childResult = New-RSSplitChildNode -Child $Child -Target $Target -TargetId $TargetId `
            -IsCrossCutting $IsCrossCutting -Proposal $Proposal -Raw $Raw -TagValidationEntries $TagValidationEntries -Run $Run
        if ($childResult.Error) {
            return [PSCustomObject]@{ Error = $childResult.Error }
        }
    }

    # Update parent to reference children
    $Target.children = @($ChildProposals | ForEach-Object { $_.suggested_id })

    Write-Warning "Split '$TargetId' into $($ChildProposals.Count) children. Summaries referencing '$TargetId' may need re-processing."
    if (-not $IsCrossCutting -and $Target.PSObject.Properties['pov_tags'] -and @($Target.pov_tags).Count -gt 0) {
        Write-Warning "SPLIT: children of '$TargetId' inherited pov_tags [$($Target.pov_tags -join ', ')] — flag for editor review."
    }
    return [PSCustomObject]@{ Error = $null; PolicyRecountNodeIds = @(); PolicyPriorIds = @() }
}

function Invoke-RSProposalApplyReorder {
    param($Proposal, $Raw, [bool]$IsCrossCutting, $TagValidationEntries, $Run)

    $TargetId = $Proposal.target_node_id
    $NewParentId = $Proposal.new_parent_id

    $Target = $Raw.nodes | Where-Object { $_.id -eq $TargetId }
    if (-not $Target) {
        return [PSCustomObject]@{ Error = "Target node '$TargetId' not found for REORDER" }
    }

    $NewParent = $Raw.nodes | Where-Object { $_.id -eq $NewParentId }
    if (-not $NewParent) {
        return [PSCustomObject]@{ Error = "New parent '$NewParentId' not found — exact match required" }
    }

    # Remove from old parent's children array
    $OldParentId = $Target.parent_id
    if ($OldParentId) {
        $OldParent = $Raw.nodes | Where-Object { $_.id -eq $OldParentId }
        if ($OldParent -and $OldParent.PSObject.Properties['children']) {
            $OldParent.children = @($OldParent.children | Where-Object { $_ -ne $TargetId })
        }
    }

    # Set new parent
    $Target.parent_id = $NewParentId

    # Add to new parent's children
    if ($NewParent.PSObject.Properties['children']) {
        if ($TargetId -notin @($NewParent.children)) {
            $NewParent.children = @($NewParent.children) + @($TargetId)
        }
    }
    else {
        $NewParent | Add-Member -NotePropertyName 'children' -NotePropertyValue @($TargetId) -Force
    }
    return [PSCustomObject]@{ Error = $null; PolicyRecountNodeIds = @(); PolicyPriorIds = @() }
}

# DEPTH_EXPAND helper: create one intermediate parent node under $TargetId, inherit the parent's
# pov_tags, move its assigned children under it, and drop those from the dense parent. Appends to
# $Raw.nodes. Returns { Error }.
function New-RSDepthExpandIntermediateNode {
    param($SubGroup, $Target, [string]$TargetId, [bool]$IsCrossCutting, $Proposal, $Raw, $TagValidationEntries, $Run)

    if ($SubGroup.PSObject.Properties['category']) { $SubGrpCat = $SubGroup.category } else { $SubGrpCat = $Target.category }
    # $null = suppresses the stray Test-PovNodeId output (see SPLIT's identical fix).
    try { $null = Test-RSNodeId -TopicContext $Run.TopicContext -Id $SubGroup.suggested_id -Category $SubGrpCat } catch {
        return [PSCustomObject]@{ Error = "DEPTH_EXPAND: $($_.Exception.Message)" }
    }
    $IntNode = [ordered]@{
        id          = $SubGroup.suggested_id
        category    = $SubGrpCat
        label       = $SubGroup.label
        description = $SubGroup.description
        parent_id   = $TargetId
        children    = @()
        situation_refs = @()
    }
    $IntObj = [PSCustomObject]$IntNode
    # t/3971: the new intermediate node inherits the parent's pov_tags as-is (CL t/3955#5),
    # flagged below for editor review — same rule as SPLIT.
    if (-not $IsCrossCutting -and $Target.PSObject.Properties['pov_tags'] -and @($Target.pov_tags).Count -gt 0) {
        $InheritedTags = @($Target.pov_tags)
        $IntObj | Add-Member -NotePropertyName 'pov_tags' -NotePropertyValue $InheritedTags -Force
        $TagValidationEntries.Add(@{ NodeId = $SubGroup.suggested_id; Tags = $InheritedTags; Reason = 'depth-inherit' })
    }
    Add-RSTextHistoryEntry -Node $IntObj -Field 'label' -Value $SubGroup.label -Source 'initial' -Now $Run.Now
    if ($SubGroup.description) {
        Add-RSTextHistoryEntry -Node $IntObj -Field 'description' -Value $SubGroup.description -Source 'initial' -Now $Run.Now
    }
    # t/1550 — intermediate parent from DEPTH_EXPAND gets an aphorism. Fail-open.
    # Note: pillar-shaped descriptions ("A thematic pillar…") are skipped by the helper.
    Invoke-RSAphorismStep -Run $Run -Node $IntObj -Reason 'proposal-DEPTH_EXPAND'
    $Raw.nodes += $IntObj

    Move-RSDepthExpandChildren -SubGroup $SubGroup -Target $Target -IntObj $IntObj -Raw $Raw
    return [PSCustomObject]@{ Error = $null }
}

# DEPTH_EXPAND helper: move the sub group's assigned children under the new intermediate node and drop them from the
# dense parent. Mutates $IntObj, the moved nodes and $Target in place.
function Move-RSDepthExpandChildren {
    param($SubGroup, $Target, $IntObj, $Raw)
    # Move assigned children under the new intermediate node
    if ($SubGroup.PSObject.Properties['assigned_children']) {
        foreach ($ChildId in @($SubGroup.assigned_children)) {
            $Child = $Raw.nodes | Where-Object { $_.id -eq $ChildId }
            if ($Child) {
                $Child.parent_id = $SubGroup.suggested_id
                $IntObj.children = @($IntObj.children) + @($ChildId)
            }
        }
        # Remove moved children from original parent's children array
        if ($Target.PSObject.Properties['children']) {
            $Target.children = @($Target.children | Where-Object { $_ -notin @($SubGroup.assigned_children) })
        }
    }
}

function Invoke-RSProposalApplyDepthExpand {
    param($Proposal, $Raw, [bool]$IsCrossCutting, $TagValidationEntries, $Run)

    $TargetId = $Proposal.target_node_id
    $Target = $Raw.nodes | Where-Object { $_.id -eq $TargetId }
    if (-not $Target) {
        return [PSCustomObject]@{ Error = "Target node '$TargetId' not found for DEPTH_EXPAND" }
    }

    $SubGroups = @($Proposal.children)
    if ($SubGroups.Count -eq 0) {
        return [PSCustomObject]@{ Error = "DEPTH_EXPAND has no sub-group proposals" }
    }
    if ($SubGroups.Count -gt 3) {
        return [PSCustomObject]@{ Error = "DEPTH_EXPAND exceeds max 3 node changes per proposal" }
    }

    # Create intermediate parent nodes under the dense parent
    foreach ($SubGroup in $SubGroups) {
        $subResult = New-RSDepthExpandIntermediateNode -SubGroup $SubGroup -Target $Target -TargetId $TargetId `
            -IsCrossCutting $IsCrossCutting -Proposal $Proposal -Raw $Raw -TagValidationEntries $TagValidationEntries -Run $Run
        if ($subResult.Error) {
            return [PSCustomObject]@{ Error = $subResult.Error }
        }
    }

    # Add new intermediate nodes to parent's children
    if ($Target.PSObject.Properties['children']) {
        $Target.children = @($Target.children) + @($SubGroups | ForEach-Object { $_.suggested_id })
    }

    if (-not $IsCrossCutting -and $Target.PSObject.Properties['pov_tags'] -and @($Target.pov_tags).Count -gt 0) {
        Write-Warning "DEPTH_EXPAND: intermediate node(s) under '$TargetId' inherited pov_tags [$($Target.pov_tags -join ', ')] — flag for editor review."
    }
    return [PSCustomObject]@{ Error = $null; PolicyRecountNodeIds = @(); PolicyPriorIds = @() }
}

function Invoke-RSProposalApplyWidthExpand {
    param($Proposal, $Raw, [bool]$IsCrossCutting, $TagValidationEntries, $Run)

    # Same as NEW but motivated by density signals.
    # t/3971: WIDTH_EXPAND and NEW both start untagged (CL t/3955#5) — the new node object
    # below has no pov_tags key, which is the "untagged" state by omission.
    # $null = suppresses the stray Test-PovNodeId output (see SPLIT's identical fix).
    try { $null = Test-RSNodeId -TopicContext $Run.TopicContext -Id $Proposal.suggested_id -Category $Proposal.category } catch {
        return [PSCustomObject]@{ Error = "WIDTH_EXPAND: $($_.Exception.Message)" }
    }
    if ($Raw.nodes | Where-Object { $_.id -eq $Proposal.suggested_id }) {
        return [PSCustomObject]@{ Error = "Node ID '$($Proposal.suggested_id)' already exists" }
    }

    $NewNode = [ordered]@{
        id          = $Proposal.suggested_id
        category    = $Proposal.category
        label       = $Proposal.label
        description = $Proposal.description
        parent_id   = $null
        children    = @()
        situation_refs = @()
    }
    $NewObj = [PSCustomObject]$NewNode
    Add-RSTextHistoryEntry -Node $NewObj -Field 'label' -Value $Proposal.label -Source 'initial' -Now $Run.Now
    if ($Proposal.description) {
        Add-RSTextHistoryEntry -Node $NewObj -Field 'description' -Value $Proposal.description -Source 'initial' -Now $Run.Now
    }
    # t/1550 — WIDTH_EXPAND is functionally NEW, so it gets an aphorism too. Fail-open.
    Invoke-RSAphorismStep -Run $Run -Node $NewObj -Reason 'proposal-WIDTH_EXPAND'
    $Raw.nodes += $NewObj
    return [PSCustomObject]@{ Error = $null; PolicyRecountNodeIds = @(); PolicyPriorIds = @() }
}

function New-RSProposalApplyRefusal {
    # A refusal as data: the handler's text, and nothing for the caller to write, validate or recount.
    param([string]$Message, [string]$TopicId)
    $r = [pscustomobject]@{ Success = $false; Error = $Message; TagValidationEntries = @(); PolicyRecountNodeIds = @(); PolicyPriorIds = @(); Changes = $null; TopicId = $TopicId }
    $r.PSObject.TypeNames.Insert(0, 'RosettaStone.ProposalApplyResult')
    $r
}
