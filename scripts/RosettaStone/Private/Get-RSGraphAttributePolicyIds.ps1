# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-RSGraphAttributePolicyIds {
    # The policy ids on one node's graph_attributes (prior-ids capture for -PriorPolicyIds), @() when none.
    # RosettaStone's copy of the read-only scan in AITriad's PolicyRegistryCore.ps1 (t/2541 step 2, PA ruling t/2541#17 item 4), held to it
    # by a parity test; the original is deleted when its last caller moves (t/2621).
    param($GraphAttributes)
    if ($null -eq $GraphAttributes -or -not $GraphAttributes.PSObject.Properties['policy_actions']) { return @() }
    return @(@($GraphAttributes.policy_actions) | Where-Object { $null -ne $_ -and $_.PSObject.Properties['policy_id'] -and $_.policy_id } |
        ForEach-Object { [string]$_.policy_id })
}
