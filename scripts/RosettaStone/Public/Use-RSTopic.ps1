# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Use-RSTopic {
    <#
    .SYNOPSIS
        Sets (or clears) the session default topic context, like Set-Location does for the current folder.
    .DESCRIPTION
        The session default is the interactive reading of "the topic is passed in" (ADR-0004 rule 1): one pointer, written only here and
        read only by Resolve-RSTopicContext. AITriad never calls this command, so loading AITriad cannot make the AI pack the default.
    .PARAMETER TopicContext
        A context from New-RSTopicContext.
    .PARAMETER Clear
        Forget the session default.
    .PARAMETER PassThru
        Return the context that is now the default.
    #>
    [CmdletBinding(SupportsShouldProcess, DefaultParameterSetName = 'Set')]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory, Position = 0, ParameterSetName = 'Set')][psobject]$TopicContext,
        [Parameter(Mandatory, ParameterSetName = 'Clear')][switch]$Clear,
        [Parameter(ParameterSetName = 'Set')][switch]$PassThru
    )
    Set-StrictMode -Version Latest
    if ($PSCmdlet.ParameterSetName -eq 'Clear') {
        if ($PSCmdlet.ShouldProcess('the session topic', 'clear')) { $script:ActiveTopicContext = $null }
        return
    }
    if ('RosettaStone.TopicContext' -notin @($TopicContext.PSObject.TypeNames)) {
        throw (New-RSActionableError -Goal 'Set the session topic' `
            -Problem 'The value is not a RosettaStone.TopicContext.' -Location 'Use-RSTopic' `
            -NextSteps @('Build one with New-RSTopicContext (or the AITriad wrapper''s Get-AITriadTopicContext)'))
    }
    if ($PSCmdlet.ShouldProcess("topic $($TopicContext.TopicId)", 'use as the session default')) { $script:ActiveTopicContext = $TopicContext }
    if ($PassThru) { $TopicContext }
}
