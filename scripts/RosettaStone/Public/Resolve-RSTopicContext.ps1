# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Resolve-RSTopicContext {
    <#
    .SYNOPSIS
        The ONE place a missing topic context is resolved: explicit -TopicContext, then the session default, else an ActionableError.
    .DESCRIPTION
        A command calls this once at the top. It never falls back to the AI pack and reads no environment variable or config file.
        A library function below a command never calls it: it takes -TopicContext.
    .PARAMETER TopicContext
        A context from New-RSTopicContext. When given it wins over the session default.
    .OUTPUTS
        PSCustomObject typed RosettaStone.TopicContext.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([psobject]$TopicContext)
    Set-StrictMode -Version Latest
    $ctx = if ($null -ne $TopicContext) { $TopicContext } else { $script:ActiveTopicContext }
    if ($null -eq $ctx) {
        throw (New-RSActionableError -Goal 'Resolve the topic context' `
            -Problem 'No topic was given and no session topic is set.' -Location 'Resolve-RSTopicContext' `
            -NextSteps @('Pass -TopicContext <context>', 'Or set a session default: Use-RSTopic -TopicContext <context>'))
    }
    if ('RosettaStone.TopicContext' -notin @($ctx.PSObject.TypeNames)) {
        throw (New-RSActionableError -Goal 'Resolve the topic context' `
            -Problem 'The value given is not a RosettaStone.TopicContext.' -Location 'Resolve-RSTopicContext' `
            -NextSteps @('Build one with New-RSTopicContext'))
    }
    $ctx
}
