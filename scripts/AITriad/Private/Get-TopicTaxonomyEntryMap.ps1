# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-TopicTaxonomyEntryMap {
    <#
    .SYNOPSIS
        The loaded taxonomy of the active topic, by bucket: each camp's key, then 'situations', to its entry in $script:TaxonomyData (t/2798).
    .DESCRIPTION
        $script:TaxonomyData is keyed by lower-cased FILE name, which is the camp key in the built-in AI pack but need not be in another (a 'steward' camp whose
        taxonomyFile is steward-camp.json). A loop over the camps must therefore go camp key -> taxonomyFile -> entry, or it silently finds nothing.
        Returns an ordered map in manifest order. A bucket whose file is not loaded is left out, as the loops this replaces skipped it. When taxonomy is loaded
        but none of it is the topic's, the map is empty and one WARN says so.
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
    foreach ($Bucket in $Files.Keys) {
        $Entry = $script:TaxonomyData[[System.IO.Path]::GetFileNameWithoutExtension($Files[$Bucket]).ToLowerInvariant()]
        if ($Entry) { $Map[$Bucket] = $Entry }
    }
    if ($Map.Count -eq 0 -and $script:TaxonomyData.Count -gt 0) {
        Write-Warning "None of the active topic's taxonomy files ($(@($Files.Values) -join ', ')) is loaded; the loaded ones are: $(@($script:TaxonomyData.Keys | Sort-Object) -join ', '). Check topic.json and the taxonomy directory, then re-import the module."
    }
    $Map
}
