# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Invoke-RSProposalApply {
    <#
    .SYNOPSIS
        Applies one taxonomy proposal (NEW/RELABEL/MERGE/SPLIT/REORDER/DEPTH_EXPAND/WIDTH_EXPAND) to a camp's taxonomy document, in memory.
    .DESCRIPTION
        The seven proposal handlers, moved from AITriad's Invoke-ProposalApply (t/2541 step 2; spec t/1948#22; criteria t/2541#3 and the PA
        rulings in #17/#18). It mutates -Document in place and does NO file I/O: the caller reads the document, writes it and recounts the
        policies, using what this returns. It never calls AITriad and has no AI path; the two steps that need one are the caller's callbacks.

        Refused before any handler touches the document (ActionableError): a proposal whose camp is neither one of the context's camp keys
        nor its situations bucket; and a situations NEW with no -NewSituationNode callback. A proposal that carries pov_tags forward
        (MERGE's union, SPLIT's and DEPTH_EXPAND's inheritance) with no -ValidatePovTags callback is refused with an ActionableError too,
        after the handlers ran and before the document is marked modified. No callback defaults to a silent no-op: with no -Aphorism
        callback the aphorism step is skipped, with ONE warning per apply that names it.

        Every other refusal is data, as before: Success = $false and the handler's Error text, and the caller writes nothing. After
        Success = $false or a throw, the handlers may already have changed -Document: the caller discards it and does not write it.

        A context that is not valid for writes (IsValid = $false) is refused with an ActionableError, as for any command that writes.
    .PARAMETER TopicContext
        The topic context (New-RSTopicContext); resolved by Resolve-RSTopicContext when omitted. Its manifest gives the camps, their id
        prefixes, and whether the policy module is on.
    .PARAMETER Proposal
        The proposal object: pov (a camp key, or 'situations'), action, and the action's fields.
    .PARAMETER Document
        The camp's taxonomy document (an object with a nodes array), as the caller read it; mutated in place.
    .PARAMETER Now
        The instant of the apply. Every history entry and last_modified take their date from it; nothing here reads the clock (PA t/2541#18
        item 5), so one apply has one instant.
    .PARAMETER ValidatePovTags
        Scriptblock called once, with -Entries (the carry-forward entries, each @{ NodeId; Tags; Reason }), -Goal, -CampKey and
        -TopicContext, when the proposal carries pov_tags forward. It throws to refuse the apply; the refusal becomes Error.
    .PARAMETER Aphorism
        Scriptblock called with -Node, -CampKey, -Reason and -TopicContext for each node whose text is new or changed. Fail-open: its
        output is discarded, and a throw is a warning naming the node, after which the apply goes on.
    .PARAMETER NewSituationNode
        Scriptblock called with -Id, -Label, -Description and -TopicContext for a situations NEW; it returns the new node (exactly one
        object, whose id is -Id). A throw refuses the apply (fail-closed); the refusal becomes Error.
    .OUTPUTS
        PSCustomObject typed RosettaStone.ProposalApplyResult:
          Success, Error            $true and $null, or $false and the refusal text (then nothing else is set and the caller writes nothing);
          TagValidationEntries      the pov_tags carry-forward entries, @{ NodeId; Tags; Reason } each (@() when none);
          PolicyRecountNodeIds      the node ids whose policies the caller recounts after writing (@() when none, or when the policy module is off);
          PolicyPriorIds            the policy ids the merged-away nodes held (same rule);
          Changes                   { Added; Removed; Renamed }: node ids added, removed, and kept with a new label;
          TopicId                   the context's topic id.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter()]
        [psobject]$TopicContext,

        [Parameter(Mandatory)]
        [PSObject]$Proposal,

        [Parameter(Mandatory)]
        [PSObject]$Document,

        [Parameter(Mandatory)]
        [datetime]$Now,

        [scriptblock]$ValidatePovTags,

        [scriptblock]$Aphorism,

        [scriptblock]$NewSituationNode
    )

    Set-StrictMode -Version Latest

    $TopicContext = Resolve-RSTopicContext -TopicContext $TopicContext
    # The result exists to be written, so an invalid context is refused here, as the original refuses an invalid topic.json (PA t/2619#6 item 2).
    Assert-RSTopicContextValid -TopicContext $TopicContext -Command 'Invoke-RSProposalApply'
    $Manifest = (Get-RSTopicContextFact -TopicContext $TopicContext -Command 'Invoke-RSProposalApply').Manifest
    $TopicId = $TopicContext.TopicId

    Assert-RSProposalApplyInputs -Manifest $Manifest -Proposal $Proposal -TopicId $TopicId -NewSituationNode $NewSituationNode

    $IsCrossCutting = $Proposal.pov -eq 'situations'

    # t/3971 (CL t/3955#5): pov_tags carry-forward rule for MERGE/SPLIT/DEPTH_EXPAND, validated
    # as one batch against the registry before anything is written. Situations never carry
    # pov_tags (validatePovTags rejects it on sit-*/cc-* nodes), so no branch touches it
    # when $IsCrossCutting. Accumulated by the action handlers, validated once below.
    $TagValidationEntries = [System.Collections.Generic.List[hashtable]]::new()

    # One handler per action. Each mutates $Raw in place (it is a reference), appends any
    # pov_tags carry-forward to $TagValidationEntries, and returns { Error; PolicyRecountNodeIds;
    # PolicyPriorIds }. A non-null Error means nothing downstream should run — refuse the apply.
    $Handlers = @{
        'NEW'          = 'Invoke-RSProposalApplyNew'
        'RELABEL'      = 'Invoke-RSProposalApplyRelabel'
        'MERGE'        = 'Invoke-RSProposalApplyMerge'
        'SPLIT'        = 'Invoke-RSProposalApplySplit'
        'REORDER'      = 'Invoke-RSProposalApplyReorder'
        'DEPTH_EXPAND' = 'Invoke-RSProposalApplyDepthExpand'
        'WIDTH_EXPAND' = 'Invoke-RSProposalApplyWidthExpand'
    }

    $HandlerName = $Handlers[$Proposal.action]
    if (-not $HandlerName) {
        return (New-RSProposalApplyRefusal -TopicId $TopicId -Message "Unknown action: $($Proposal.action)")
    }

    $Raw = $Document
    $Before = Get-RSNodeLabelMap -Raw $Raw

    # What the handlers share for one apply: the context, the instant, the callbacks, and whether the aphorism skip has warned yet.
    $Run = @{
        TopicContext       = $TopicContext
        Now                = $Now
        CampKey            = [string]$Proposal.pov
        Aphorism           = $Aphorism
        NewSituationNode   = $NewSituationNode
        AphorismSkipWarned = $false
    }

    $ActionResult = & $HandlerName -Proposal $Proposal -Raw $Raw -IsCrossCutting $IsCrossCutting -TagValidationEntries $TagValidationEntries -Run $Run
    if ($ActionResult.Error) {
        return (New-RSProposalApplyRefusal -TopicId $TopicId -Message $ActionResult.Error)
    }

    $TagRefusal = Invoke-RSPovTagsValidationStep -TagValidationEntries $TagValidationEntries -Proposal $Proposal -ValidatePovTags $ValidatePovTags -Run $Run
    if ($null -ne $TagRefusal) {
        return (New-RSProposalApplyRefusal -TopicId $TopicId -Message $TagRefusal)
    }

    $Raw.last_modified = $Now.ToString('yyyy-MM-dd')

    # t/4035: MERGE deletes nodes, and their graph_attributes.policy_actions with them. The MERGE
    # handler surfaces the ids to recount; every other action returns empty.
    # Criterion 4 (t/2541#3): none are returned when the context's policy module is off.
    $PolicyOn = Test-RSPolicyModuleOn -Manifest $Manifest
    $PolicyRecountNodeIds = if ($PolicyOn) { @($ActionResult.PolicyRecountNodeIds) } else { @() }
    $PolicyPriorIds       = if ($PolicyOn) { @($ActionResult.PolicyPriorIds) } else { @() }

    $Changes = Get-RSProposalChanges -Before $Before -After (Get-RSNodeLabelMap -Raw $Raw)

    $result = [pscustomobject]@{
        Success              = $true
        Error                = $null
        TagValidationEntries = @($TagValidationEntries.ToArray())
        PolicyRecountNodeIds = @($PolicyRecountNodeIds)
        PolicyPriorIds       = @($PolicyPriorIds)
        Changes              = $Changes
        TopicId              = $TopicId
    }
    $result.PSObject.TypeNames.Insert(0, 'RosettaStone.ProposalApplyResult')
    $result
}
