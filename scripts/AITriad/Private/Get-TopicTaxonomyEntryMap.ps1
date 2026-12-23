# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-TopicTaxonomyEntryMap {
    <#
    .SYNOPSIS
        The loaded taxonomy of the active topic, by bucket: each camp's key, then 'situations', to its entry in $script:TaxonomyData (t/2798).
    .DESCRIPTION
        $script:TaxonomyData is keyed by lower-cased FILE name, which is the camp key in the built-in AI pack but need not be in another (a 'steward' camp whose
        taxonomyFile is steward-camp.json). A loop over the camps must therefore go camp key -> taxonomyFile -> entry, or it silently finds nothing.
        Returns an ordered map in manifest order. A bucket whose file is not loaded is left out, as the loops this replaces skipped it, and is
        named in one WARN per process and data root. An empty cache (nothing loaded at all) is not warned about here: the import already says so.
        A read path: an absent or invalid topic.json serves the built-in AI pack (Get-TopicPovFileMapForRead). A command that writes taxonomy data must not use this.
    .PARAMETER CampsOnly
        Leave out the situations bucket.
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param([switch]$CampsOnly)

    Set-StrictMode -Version Latest

    $Files = Get-TopicPovFileMapForRead -CampsOnly:$CampsOnly
    $Map = [ordered]@{}
    $Missing = [System.Collections.Generic.List[string]]::new()
    foreach ($Bucket in $Files.Keys) {
        $Entry = $script:TaxonomyData[[System.IO.Path]::GetFileNameWithoutExtension($Files[$Bucket]).ToLowerInvariant()]
        if ($Entry) { $Map[$Bucket] = $Entry } else { $Missing.Add("$Bucket ($($Files[$Bucket]))") }
    }
    if ($Missing.Count -gt 0 -and $script:TaxonomyData.Count -gt 0) {
        $Names = $Missing -join ', '
        Write-TopicReadWarning -Key "$(Get-DataRoot)|unloaded|$Names" -Message "The active topic's taxonomy is not loaded for: $Names. Results leave it out. Loaded: $(@($script:TaxonomyData.Keys | Sort-Object) -join ', '). Check topic.json and the taxonomy directory, then re-import the module."
    }
    $Map
}
