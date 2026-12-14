# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# The facts of every context New-RSTopicContext built, keyed by the context OBJECT. A command reads validity and the manifest from here,
# never from the object's properties, so a hand-made object with the right type name, or an Add-Member -Force over IsValid, is not a context
# (PA t/1948#14). A context from a previous load of this module is not in the table either: rebuild it.
$script:TopicContextFacts = [System.Runtime.CompilerServices.ConditionalWeakTable[object, object]]::new()

function Get-RSTopicContextFact {
    <#
    .SYNOPSIS
        The recorded facts of a context built by New-RSTopicContext; throws an ActionableError for anything else.
    #>
    [CmdletBinding()]
    param([AllowNull()][psobject]$TopicContext, [Parameter(Mandatory)][string]$Command)
    $fact = $null
    if ($null -ne $TopicContext -and $script:TopicContextFacts.TryGetValue($TopicContext, [ref]$fact)) { return $fact }
    throw (New-RSActionableError -Goal 'Use a topic context' `
        -Problem 'The value is not a topic context that New-RSTopicContext built in this session (a look-alike object, a copy, or a context from a module that was since reloaded).' `
        -Location $Command `
        -NextSteps @('Build one with New-RSTopicContext in this session, or use the context your application''s wrapper builds'))
}

function Register-RSTopicContextFact {
    [CmdletBinding()]
    param([Parameter(Mandatory)][psobject]$TopicContext, [Parameter(Mandatory)][System.Collections.IDictionary]$Fact)
    $script:TopicContextFacts.Add($TopicContext, $Fact)
}
