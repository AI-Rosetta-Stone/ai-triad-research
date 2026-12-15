# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-RSEmbeddingFileArgument {
    <#
    .SYNOPSIS
        The embedding loader's file options for a topic manifest (t/2223): each camp's file as --camp-file KEY=FILE, the situations file, and the policy file or --no-policy.
    .DESCRIPTION
        The loader (embed_taxonomy.py) reads exactly these files and records a camp's nodes under its KEY and the situations file's under 'situations'. The policy file is passed only
        when the policy module is on; otherwise --no-policy, so a pack whose policy file is named something else is never read as a camp.
    #>
    [CmdletBinding()]
    [OutputType([string[]])]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Manifest)
    Set-StrictMode -Version Latest
    $Out = [System.Collections.Generic.List[string]]::new()
    foreach ($Camp in @($Manifest['camps'])) { $Out.Add('--camp-file'); $Out.Add("$($Camp['key'])=$($Camp['taxonomyFile'])") }
    $Out.Add('--situations-file'); $Out.Add([string]$Manifest['situations']['file'])
    $Pol = if ($Manifest.Contains('modules') -and $Manifest['modules'].Contains('policyActions')) { $Manifest['modules']['policyActions'] } else { $null }
    if ($Pol -and $Pol['enabled'] -eq $true) { $Out.Add('--policy-file'); $Out.Add([string]$Pol['file']) } else { $Out.Add('--no-policy') }
    $Out.ToArray()
}
