# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# The manifest's taxonomy folder, relative to the pack root. One definition, for the context's TaxonomyDir and for a camp document's path (PA t/2075#33).
function Get-RSTaxonomyRelativeDir {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Manifest)
    Set-StrictMode -Version Latest
    $Topic = $Manifest['topic']
    # The schema's default, and lib/topic's packDir.default (t/2220).
    if ($Topic.Contains('taxonomyDir')) { [string]$Topic['taxonomyDir'] } else { 'taxonomy' }
}
