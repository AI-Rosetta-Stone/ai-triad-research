# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Resolve-CampKeyFromPrefix {
    # The camp key an id prefix names in the active topic's manifest (acc -> accelerationist in the AI pack), for the commands whose -Camp / -Pov takes
    # the short id (t/1973 slice 9). The parameter's ValidateSet normally stops a value that is not a prefix; this refuses it too.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Prefix)
    $Maps = Get-TopicNodePrefixMap
    for ($i = 0; $i -lt $Maps.CampPrefixes.Count; $i++) {
        if ($Maps.CampPrefixes[$i] -eq $Prefix) { return [string]$Maps.CampKeys[$i] }
    }
    throw (New-ActionableError -PassThru -Goal 'Name a camp by its id prefix' `
        -Problem "'$Prefix' is not an id prefix of the active topic (prefixes: $($Maps.CampPrefixes -join ', '))." `
        -Location 'Resolve-CampKeyFromPrefix' `
        -NextSteps @('Use one of the prefixes listed', 'Check the camps in topic.json (Get-AITriadTopicManifest)'))
}
