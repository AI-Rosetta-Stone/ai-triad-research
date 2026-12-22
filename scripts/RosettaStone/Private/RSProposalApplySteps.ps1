# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Invoke-RSProposalApply's own steps (t/2619), one function each so the command reads as its order of steps and stays under the
# complexity limit: the refusals before any handler runs, the pov_tags validation, whether the policy module is on, and what changed.

# The refusals decided before any handler touches the document (ActionableError): the camp, and a situations NEW with no situation callback.
function Assert-RSProposalApplyInputs {
    param($Manifest, $Proposal, [string]$TopicId, [scriptblock]$NewSituationNode)

    # Criterion 6: the proposal's camp is one of the context's camp keys, or its situations bucket, before any handler runs.
    # (Every valid manifest has a situations bucket: the topic schema requires it.)
    $CampKeys = @(@($Manifest['camps']) | ForEach-Object { [string]$_['key'] })
    $Buckets = @($CampKeys) + @('situations')
    if ($Proposal.pov -notin $Buckets) {
        throw (New-RSActionableError -Goal "Apply a $($Proposal.action) proposal to topic '$TopicId'" `
            -Problem "The proposal's camp '$($Proposal.pov)' is not one of this topic's camps ($($Buckets -join ', '))." `
            -Location 'Invoke-RSProposalApply' `
            -NextSteps @("Set the proposal's pov to one of: $($Buckets -join ', ')", 'Or apply it with the context of the topic it was made for'))
    }

    # PA t/2541#17 item 1: a situations NEW with no situation-node callback is refused before any handler touches the document.
    if ($Proposal.pov -eq 'situations' -and $Proposal.action -eq 'NEW' -and -not $NewSituationNode) {
        throw (New-RSActionableError -Goal "Apply a NEW proposal to topic '$TopicId''s situations" `
            -Problem 'A situations NEW needs its node from the -NewSituationNode callback, and none was given.' `
            -Location 'Invoke-RSProposalApply' `
            -NextSteps @('Pass -NewSituationNode: a scriptblock that takes -Id, -Label, -Description and -TopicContext and returns the new situation node'))
    }
}

# The pov_tags validation: $null when there is nothing to validate or the callback accepts; the callback's refusal text otherwise.
function Invoke-RSPovTagsValidationStep {
    param($TagValidationEntries, $Proposal, [scriptblock]$ValidatePovTags, $Run)

    # t/3971: validate every pov_tags change this apply is about to make (MERGE's union,
    # SPLIT/DEPTH_EXPAND's inheritance) in ONE call to the registry gate, BEFORE the write
    # below. An invalid carry-forward refuses the whole apply — nothing is written.
    # (The write is the caller's, after this returns; the gate is the -ValidatePovTags callback, and with none the apply is refused.)
    if ($TagValidationEntries.Count -eq 0) { return $null }
    if (-not $ValidatePovTags) {
        throw (New-RSActionableError -Goal "Apply a $($Proposal.action) proposal to '$($Proposal.pov)'" `
            -Problem "The proposal carries pov_tags forward ($($TagValidationEntries.Count) node(s)), and no -ValidatePovTags callback was given to check them." `
            -Location 'Invoke-RSProposalApply' `
            -NextSteps @('Pass -ValidatePovTags: a scriptblock that takes -Entries, -Goal, -CampKey and -TopicContext and throws when a tag is not valid'))
    }
    try {
        $null = & $ValidatePovTags -Entries $TagValidationEntries.ToArray() `
            -Goal "Validate pov_tags carried forward by $($Proposal.action) on '$($Proposal.pov)'" -CampKey $Run.CampKey -TopicContext $Run.TopicContext
    } catch {
        return $_.Exception.Message
    }
    return $null
}

# Criterion 4 (t/2541#3): true only when the manifest turns the policy module on (modules.policyActions.enabled = $true). The schema's
# default is off, so an absent module or an absent enabled is off, as the other readers here (TopicManifestRules, Get-RSEmbeddingFileArgument)
# read it (PA t/2619#6 item 1).
function Test-RSPolicyModuleOn {
    param($Manifest)
    $modules = if ($Manifest.Contains('modules')) { $Manifest['modules'] }
    $policy = if ($modules -is [System.Collections.IDictionary] -and $modules.Contains('policyActions')) { $modules['policyActions'] }
    return ($policy -is [System.Collections.IDictionary] -and $policy.Contains('enabled') -and $policy['enabled'] -eq $true)
}

# Each node's label by id, in document order ('' when a node has no label).
function Get-RSNodeLabelMap {
    param($Raw)
    $map = [ordered]@{}
    foreach ($Node in @($Raw.nodes)) { $map[[string]$Node.id] = [string]$(if ($Node.PSObject.Properties['label']) { $Node.label }) }
    return $map
}

# What changed between two label maps: node ids added, removed, and kept with a new label.
function Get-RSProposalChanges {
    param($Before, $After)
    [pscustomobject]@{
        Added   = @($After.Keys | Where-Object { -not $Before.Contains($_) })
        Removed = @($Before.Keys | Where-Object { -not $After.Contains($_) })
        Renamed = @($After.Keys | Where-Object { $Before.Contains($_) -and $Before[$_] -cne $After[$_] })
    }
}
