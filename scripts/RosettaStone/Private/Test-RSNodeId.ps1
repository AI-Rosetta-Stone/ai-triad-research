# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Validates a node ID format and, for a camp node, its category consistency, against the context's camps.
.DESCRIPTION
    RosettaStone's form of AITriad's Test-PovNodeId (t/2541 step 2, PA ruling t/2541#17 item 2), the way lib/debate/validateNodeId.ts's
    validateNodeIdIn does it: ONE shape pattern that names no camp, then the prefix is looked up among the context's camp prefixes. No regex
    is built from manifest text. The situation, cross-cutting and policy forms (sit-, cc-, pol-) stay literal. For the AI pack every message
    is the original's, byte for byte (a parity test holds it). Test-PovNodeId is deleted in step 3 (it has no other caller).
.PARAMETER TopicContext
    The topic context (New-RSTopicContext); its manifest's camps give the prefixes.
.PARAMETER Id
    The node ID to validate.
.PARAMETER Category
    The node's BDI category (Beliefs, Desires, Intentions). If provided,
    checks that the ID's category segment matches.
.OUTPUTS
    Returns $true if valid, throws ActionableError if invalid.
#>
function Test-RSNodeId {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [psobject]$TopicContext,

        [Parameter(Mandatory)]
        [string]$Id,

        [string]$Category
    )

    $Prefixes = @(@((Get-RSTopicContextFact -TopicContext $TopicContext -Command 'Test-RSNodeId').Manifest['camps']) | ForEach-Object { [string]$_['prefix'] })

    # Valid patterns. The camp form's shape names no camp: its prefix is checked against the context's camps below.
    $CampShapePattern = '^([a-z]+)-(beliefs|desires|intentions)-(\d{3,})$'
    $SitPattern  = '^sit-(\d{3,})$'
    $CcPattern   = '^cc-(\d{3,})$'
    $PolPattern  = '^pol-(\d{3,})$'

    $CategoryMap = @{
        beliefs    = 'Beliefs'
        desires    = 'Desires'
        intentions = 'Intentions'
    }

    if ($Id -match $CampShapePattern -and $Matches[1] -in $Prefixes) {
        $IdCategory = $CategoryMap[$Matches[2]]
        if ($Category -and $IdCategory -ne $Category) {
            $ExpectedSegment = ($CategoryMap.GetEnumerator() | Where-Object { $_.Value -eq $Category }).Key
            throw (New-RSActionableError `
                -Goal "Create taxonomy node with valid BDI ID" `
                -Problem "Category mismatch: node ID '$Id' has category '$IdCategory' but node.category is '$Category'. Expected ID to contain '-${ExpectedSegment}-'" `
                -Location 'Test-PovNodeId' `
                -NextSteps @("Fix the suggested_id to use '-${ExpectedSegment}-' instead of '-$($Matches[2])-'"))
        }
        return $true
    }

    if ($Id -match $SitPattern -or $Id -match $CcPattern -or $Id -match $PolPattern) {
        return $true
    }

    # The prefix list as prose: 'a', 'a or b', 'a, b, or c'.
    $PrefixProse = switch ($Prefixes.Count) {
        1       { $Prefixes[0] }
        2       { "$($Prefixes[0]) or $($Prefixes[1])" }
        default { "$(($Prefixes[0..($Prefixes.Count - 2)]) -join ', '), or $($Prefixes[-1])" }
    }
    throw (New-RSActionableError `
        -Goal "Create taxonomy node with valid ID" `
        -Problem "Invalid node ID '$Id'. Expected format: {$($Prefixes -join '|')}-{beliefs|desires|intentions}-{NNN}, sit-{NNN}, cc-{NNN}, or pol-{NNN}" `
        -Location 'Test-PovNodeId' `
        -NextSteps @(
            "Check that the POV prefix is $PrefixProse"
            'Check that the category is beliefs, desires, or intentions'
            'Check that the number is 3+ digits, zero-padded'
        ))
}
