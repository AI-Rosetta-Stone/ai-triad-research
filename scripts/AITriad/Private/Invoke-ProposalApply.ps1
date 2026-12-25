# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3178: the files Approve-TaxonomyProposal has written in this run, in a topic being set up; $null everywhere else.
$script:ProposalWritten = $null

function Invoke-ProposalApply {
    <#
    .SYNOPSIS
        Applies a single taxonomy proposal (NEW/SPLIT/MERGE/RELABEL) to the taxonomy files.
    .DESCRIPTION
        Internal helper called by Approve-TaxonomyProposal. Mutates the taxonomy
        JSON file on disk and returns a result object.

        The seven handlers run in RosettaStone's Invoke-RSProposalApply (t/2541 step 3, t/2620; PA criteria 8-11, t/2541#3). This wrapper
        reads the camp file, supplies the three AITriad callbacks (pov_tags validation, the aphorism, the situation node), writes the file and
        recounts the policies. The read, Assert-DataWriteAllowed and the write use one path, the platform's (Get-RSCampDocumentPath, t/2075
        step 4); it refuses when AITriad's own resolution names a different file.
    .OUTPUTS
        [PSCustomObject] { Success; Error; PovTagReview } on success — Error is $null,
        PovTagReview is @() when the proposal carried no pov_tags change, otherwise one
        { NodeId; Tags; Reason } entry per node whose tags were set by this apply (t/3971):
        Reason is 'merge-union', 'split-inherit', or 'depth-inherit'. A Write-Warning is
        also emitted for console visibility, but PovTagReview is the data a batch/headless
        caller can act on. { Success = $false; Error = <message> } on failure (no PovTagReview;
        nothing was written).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [PSObject]$Proposal,

        [string]$RepoRoot = $script:RepoRoot
    )

    Set-StrictMode -Version Latest

    $TaxDir = Get-TaxonomyDir

    # The POV buckets and their files come from the topic manifest, read STRICTLY: this command writes, so an invalid topic.json stops it (t/1973 slice 3).
    $PovFileMap = Get-TopicPovFileMap

    $FileName = $PovFileMap[$Proposal.pov]
    if (-not $FileName) {
        return [PSCustomObject]@{ Success = $false; Error = "Unknown POV: $($Proposal.pov)" }
    }

    # One path for the read, the guard and the write (PA t/2075#31): the platform's, refused when AITriad resolves a different file.
    $TopicContext = Get-AITriadTopicContext
    try {
        $FilePath = Get-RSCampDocumentPath -TopicContext $TopicContext -Bucket $Proposal.pov -ExpectedPath (Join-Path $TaxDir $FileName)
    } catch {
        return [PSCustomObject]@{ Success = $false; Error = "Cannot write $FileName — $($_.Exception.Message)" }
    }
    if (-not (Test-Path $FilePath)) {
        return [PSCustomObject]@{ Success = $false; Error = "Taxonomy file not found: $FileName" }
    }

    try {
        $Raw = Read-PovTaxonomyFile -Path $FilePath   # shape-preserving read for the canonical write (t/4356)
    } catch {
        return [PSCustomObject]@{ Success = $false; Error = "Failed to parse $FileName`: $_" }
    }

    # The three steps that need AITriad, as callbacks. Created here, so each runs in AITriad's scope and reaches what it calls (and the tests' mocks of it).
    $ValidatePovTags  = { param($Entries, $Goal, $CampKey, $TopicContext) Invoke-PovTagsValidation -Entries $Entries -Goal $Goal }
    $Aphorism         = { param($Node, $CampKey, $Reason, $TopicContext) Set-NodeAphorism -Node $Node -Pov $CampKey -Reason $Reason }
    $NewSituationNode = { param($Id, $Label, $Description, $TopicContext) New-SituationNode -Id $Id -Label $Label -Description $Description }

    # What the call below does, in the words of the code that moved into it (t/2620; the same lines are in RosettaStone's copy):
    # t/3971 (CL t/3955#5): pov_tags carry-forward rule for MERGE/SPLIT/DEPTH_EXPAND, validated
    # as one batch against the registry before anything is written. Situations never carry
    # pov_tags (validatePovTags rejects it on sit-*/cc-* nodes), so no branch touches it
    # when $IsCrossCutting. Accumulated by the action handlers, validated once below.
    # One handler per action. Each mutates $Raw in place (it is a reference), appends any
    # pov_tags carry-forward to $TagValidationEntries, and returns { Error; PolicyRecountNodeIds;
    # PolicyPriorIds }. A non-null Error means nothing downstream should run — refuse the apply.
    # t/4035: MERGE deletes nodes, and their graph_attributes.policy_actions with them. The MERGE
    # handler surfaces the ids to recount; every other action returns empty.
    # t/3971: validate every pov_tags change this apply is about to make (MERGE's union,
    # SPLIT/DEPTH_EXPAND's inheritance) in ONE call to the registry gate, BEFORE the write
    # below. An invalid carry-forward refuses the whole apply — nothing is written.

    # The platform's warnings are merged into the pipeline and renamed in place, so they keep their order and survive a throw (PA t/2075#8).
    $ActionResult = $null
    try {
        RosettaStone\Invoke-RSProposalApply -TopicContext $TopicContext -Proposal $Proposal -Document $Raw -Now (Get-Date) `
            -ValidatePovTags $ValidatePovTags -Aphorism $Aphorism -NewSituationNode $NewSituationNode 3>&1 | ForEach-Object {
                if ($_ -is [System.Management.Automation.WarningRecord]) { Write-Warning ($_.Message -replace '^Invoke-RSProposalApply:', 'Invoke-ProposalApply:') }
                else { $ActionResult = $_ }
            }
    } catch {
        $PSCmdlet.ThrowTerminatingError($_)
    }
    if ($null -eq $ActionResult) {
        return [PSCustomObject]@{ Success = $false; Error = 'Invoke-RSProposalApply returned no result, so nothing was written. Re-run the apply, and report it if it repeats.' }
    }
    if (-not $ActionResult.Success) {
        return [PSCustomObject]@{ Success = $false; Error = $ActionResult.Error }
    }

    try {
        # t/3178: approving seed ideas, a file this run already wrote is dirty with its own decisions, which are committed together.
        $Again = $null -ne $script:ProposalWritten -and $script:ProposalWritten.Contains($FilePath)
        Assert-DataWriteAllowed -Path $FilePath -AllowDirty:$Again   # t/2902
        $null = Save-RSCampDocument -TopicContext $TopicContext -Bucket $Proposal.pov -Document $Raw   # canonical TS format (t/4356)
        if ($null -ne $script:ProposalWritten) { $null = $script:ProposalWritten.Add($FilePath) }
        $script:TaxonomyCacheLastCheck = $null   # t/3006: the next command re-checks the files
    }
    catch {
        return [PSCustomObject]@{ Success = $false; Error = "Failed to write $FileName — $($_.Exception.Message)" }
    }

    # t/4035: recount exactly the ids the merged-away nodes held (plus the survivor's) — the same hook the
    # other policy_actions writers use (t/4004). Only when they held any, so a policy-less MERGE never
    # touches the BLOCK-tier registry. A registration failure WARNs with the remedy; it never undoes the
    # taxonomy write above.
    if (@($ActionResult.PolicyPriorIds).Count -gt 0) {
        Invoke-NodePolicyRegistration -NodeId $ActionResult.PolicyRecountNodeIds -PriorPolicyIds $ActionResult.PolicyPriorIds -Caller 'Invoke-ProposalApply'
    }

    # t/3971 (TL review of #2855): the flag must be DATA, not just console output — Write-Warning
    # disappears in batch/headless runs, so nobody could later list which nodes need review.
    # Built here, not stripped from the platform's object: today's object has exactly these three properties and PSCustomObject's type names (PA t/2075#10).
    $PovTagReview = @($ActionResult.TagValidationEntries | ForEach-Object {
        [PSCustomObject]@{ NodeId = $_.NodeId; Tags = $_.Tags; Reason = $_.Reason }
    })
    return [PSCustomObject]@{ Success = $true; Error = $null; PovTagReview = $PovTagReview }
}
