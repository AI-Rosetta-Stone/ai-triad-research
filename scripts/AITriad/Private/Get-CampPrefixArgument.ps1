# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-CampPrefixArgument {
    # t/2766: a Python script names no camp; these are its --camp-prefix and --situations-prefix options, from the topic manifest.
    [CmdletBinding()]
    [OutputType([string[]])]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Manifest)
    $Out = [System.Collections.Generic.List[string]]::new()
    foreach ($Camp in @($Manifest['camps'])) { $Out.Add('--camp-prefix'); $Out.Add("$($Camp['key'])=$($Camp['prefix'])") }
    $Out.Add('--situations-prefix'); $Out.Add([string]$Manifest['situations']['prefix'])
    $Out.ToArray()
}
