# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Assert-RSTopicContextValid {
    <#
    .SYNOPSIS
        A command that WRITES topic data calls this: it refuses a context whose manifest was invalid (TL t/1973#3, PA t/1948#7 point 5).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][psobject]$TopicContext, [Parameter(Mandatory)][string]$Command)
    Set-StrictMode -Version Latest
    $fact = Get-RSTopicContextFact -TopicContext $TopicContext -Command $Command
    if (-not $fact.IsValid) {
        throw (New-RSActionableError -Goal "Write topic data with $Command" `
            -Problem "The topic '$($fact.TopicId)' has an invalid manifest, so a write is refused: $($fact.ValidityProblem)" `
            -Location $Command `
            -NextSteps @('Fix topic.json in the data root', 'Run the command again'))
    }
}
