# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# A reviewer's decision on one taxonomy proposal, and the rewrite of the proposal file (t/2075 step 5; PA t/2075#38). No prompts and no output text:
# those stay in the caller. This module never calls AITriad: the apply is the caller's callback, and the caller asserts its data-tree guard before the save.

# The topic of a proposal file that names none: the AI topic, the rule saved debates follow (t/2855).
$script:RSUnnamedProposalTopicId = 'ai-policy'

function Set-RSProposalDecision {
    <#
    .SYNOPSIS
        Records a reviewer's decision on one proposal of a loaded proposal document, in memory.
    .DESCRIPTION
        Approve runs -Apply with the proposal and marks it 'approved', or 'failed' when the apply reports Success = $false. Reject marks it
        'rejected'. With -DryRun nothing runs and nothing is recorded. A document of another topic (its topic_id; none means the AI topic) is refused.
    .PARAMETER TopicContext
        The topic context (New-RSTopicContext); resolved by Resolve-RSTopicContext when omitted. It must be valid for writes.
    .PARAMETER Document
        The proposal document (an object with a proposals array); mutated in place.
    .PARAMETER Index
        The zero-based index of the proposal.
    .PARAMETER Decision
        Approve or Reject.
    .PARAMETER Apply
        Scriptblock called with the proposal for an approval; returns an object with Success and Error. Required for Approve.
    .PARAMETER DryRun
        Return what would be recorded and leave the document as it was.
    .OUTPUTS
        PSCustomObject typed RosettaStone.ProposalDecision: Success, Error, Status (the status recorded; $null for a dry run).
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter()][psobject]$TopicContext,
        [Parameter(Mandatory)][psobject]$Document,
        [Parameter(Mandatory)][ValidateRange(0, [int]::MaxValue)][int]$Index,
        [Parameter(Mandatory)][ValidateSet('Approve', 'Reject')][string]$Decision,
        [scriptblock]$Apply,
        [switch]$DryRun
    )
    Set-StrictMode -Version Latest
    $Context = Resolve-RSTopicContext -TopicContext $TopicContext
    Assert-RSTopicContextValid -TopicContext $Context -Command 'Set-RSProposalDecision'

    $Named = $Document.PSObject.Properties['topic_id']
    $DocumentTopic = if ($Named -and $Named.Value) { [string]$Named.Value } else { $script:RSUnnamedProposalTopicId }
    if ($DocumentTopic -cne $Context.TopicId) {
        throw (New-RSActionableError -Goal 'Record a proposal decision' `
                -Problem "The proposal file belongs to the topic '$DocumentTopic' and the active topic is '$($Context.TopicId)'. Nothing was applied or recorded." `
                -Location 'Set-RSProposalDecision' -NextSteps @("Point the data root at the '$DocumentTopic' topic and run the command again"))
    }
    $Count = @($Document.proposals).Count
    if ($Index -ge $Count) {
        throw (New-RSActionableError -Goal 'Record a proposal decision' -Problem "Index $Index is out of range: the file has $Count proposal(s)." `
                -Location 'Set-RSProposalDecision' -NextSteps @('Pass the zero-based index of a proposal in the file'))
    }
    if ($Decision -eq 'Approve' -and -not $Apply) {
        throw (New-RSActionableError -Goal 'Record a proposal decision' -Problem 'An approval needs -Apply.' `
                -Location 'Set-RSProposalDecision' -NextSteps @('Pass the scriptblock that applies the proposal'))
    }
    $Result = [pscustomobject]@{ PSTypeName = 'RosettaStone.ProposalDecision'; Success = $true; Error = $null; Status = $null }
    if ($DryRun) { return $Result }

    $Proposal = @($Document.proposals)[$Index]
    $Status = 'rejected'
    if ($Decision -eq 'Approve') {
        $Applied = & $Apply $Proposal
        $Result.Success = [bool]$Applied.Success
        $Result.Error = $Applied.Error
        $Status = if ($Result.Success) { 'approved' } else { 'failed' }
    }
    $Proposal | Add-Member -NotePropertyName 'status' -NotePropertyValue $Status -Force
    $Result.Status = $Status
    $Result
}

function Save-RSProposalFile {
    <#
    .SYNOPSIS
        Rewrites the proposal file a document was read from; returns the path written.
    .DESCRIPTION
        Only an existing file is rewritten, through a temporary file and a rename (UTF-8 without BOM, LF, a trailing newline). Inside the
        context's pack root the write goes through Write-RSPackTextFile, so a path with a link on it is refused as for any pack file. This
        module never calls AITriad: the wrapper asserts its data-tree guard first.
    .PARAMETER TopicContext
        The topic context (New-RSTopicContext); resolved by Resolve-RSTopicContext when omitted. It must be valid for writes.
    .PARAMETER Path
        The full path the document was read from.
    .PARAMETER Document
        The whole proposal document.
    .PARAMETER CheckOnly
        Refuse what the rewrite would refuse (a path that is no existing file, or has a link on it) and write nothing. A caller runs it
        before its first decision, so an apply is never followed by a save that cannot happen (t/2075).
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter()][psobject]$TopicContext,
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][object]$Document,
        [switch]$CheckOnly
    )
    Set-StrictMode -Version Latest
    $Context = Resolve-RSTopicContext -TopicContext $TopicContext
    Assert-RSTopicContextValid -TopicContext $Context -Command 'Save-RSProposalFile'
    if (-not [System.IO.Path]::IsPathFullyQualified($Path) -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw (New-RSActionableError -Goal 'Rewrite a proposal file' -Problem "'$Path' is not the full path of an existing file; a decision never creates a proposal file." `
                -Location 'Save-RSProposalFile' -NextSteps @('Pass the full path the proposal file was read from', 'Nothing was written'))
    }
    $Full = [System.IO.Path]::GetFullPath($Path)
    $Text = (($Document | ConvertTo-Json -Depth 20) -replace "`r`n", "`n") + "`n"

    $PackRoot = (Get-RSTopicContextFact -TopicContext $Context -Command 'Save-RSProposalFile').PackRoot
    if ($PackRoot) {
        $Relative = [System.IO.Path]::GetRelativePath([System.IO.Path]::GetFullPath($PackRoot), $Full).Replace('\', '/')
        if (-not [System.IO.Path]::IsPathRooted($Relative) -and $Relative -ne '..' -and -not $Relative.StartsWith('../')) {
            if ($CheckOnly) { return Resolve-RSPackPath -PackRoot $PackRoot -RelativePath $Relative -Intent Write -Label 'proposal file' -Location 'Save-RSProposalFile' }
            return Write-RSPackTextFile -PackRoot $PackRoot -RelativePath $Relative -Text $Text -Label 'proposal file' -Location 'Save-RSProposalFile'
        }
    }
    if ($CheckOnly) { return $Full }
    $Temp = Join-Path ([System.IO.Path]::GetDirectoryName($Full)) ('.' + [System.IO.Path]::GetFileName($Full) + '.' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [System.IO.File]::WriteAllText($Temp, $Text, [System.Text.UTF8Encoding]::new($false))  # sink-guard-allow: the operator's own proposal file (PA t/2075#38); the AITriad wrapper asserts Assert-DataWriteAllowed first
        [System.IO.File]::Move($Temp, $Full, $true)  # sink-guard-allow: the operator's own proposal file (PA t/2075#38); the AITriad wrapper asserts Assert-DataWriteAllowed first
    } finally {
        if (Test-Path -LiteralPath $Temp) { Remove-Item -LiteralPath $Temp -Force -ErrorAction SilentlyContinue }
    }
    $Full
}
