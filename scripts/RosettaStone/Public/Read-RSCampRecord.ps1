# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# PowerShell's twin of lib/topic/campRecords.ts (ADR-0005 section 7; t/2773): one reader and one writer for a per-camp stored record in either of its forms.
# Layout per record id (the same as the TypeScript LAYOUT):
#   summary.unmapped_concept             entry.interpretations: { <campKey>: text }   (camp map under 'interpretations')
#   node.steelman_vulnerability          the object itself: { <campKey>: text }       (camp map is the record)
#   organization.pov_alignment_derived   { camps: { <campKey>: ... }, provenance: ... } (camp map under 'camps')

$script:RSCampRecordMapKey = @{
    'summary.unmapped_concept'           = 'interpretations'
    'node.steelman_vulnerability'        = ''
    'organization.pov_alignment_derived' = 'camps'
}
# One WARN per process and data root for the built-in compat fallback (t/2823 rule: the same as the TypeScript loader).
$script:RSCompatFallbackWarned = [System.Collections.Generic.HashSet[string]]::new()

function Get-RSBuiltInManifestForCompat {
    # The built-in AI manifest (lib/topic/builtin-ai-manifest.json): a code checkout keeps it beside scripts/, a package at its module root.
    [CmdletBinding()]
    param()
    foreach ($Root in @($script:SchemaSearchRoot, [System.IO.Path]::Combine($script:SchemaSearchRoot, '..'))) {
        $Path = [System.IO.Path]::Combine($Root, 'lib', 'topic', 'builtin-ai-manifest.json')
        if (Test-Path -LiteralPath $Path -PathType Leaf) {
            return (Get-Content -Raw -LiteralPath $Path -Encoding UTF8 | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50)
        }
    }
    $null
}

function Get-RSCompatNames {
    # The names a pack stores a record's per-camp values under, or $null when the record has no entry (the camp map is used then). An unlisted record id is
    # simply "no entry": the reader never errors on it (t/2773#4). The built-in AI topic gets lib/topic/builtin-ai-manifest.json's entry when its own manifest has
    # no compat.campFields and has the same topic id and the same camp keys (applyCompatFallback in lib/topic/compatRead.ts), with one WARN per process and data root.
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest,
        [Parameter(Mandatory)][string]$RecordId,
        [string]$DataRoot = '',
        [System.Collections.IDictionary]$FallbackManifest
    )
    $Entry = { param($M) if ($M.Contains('compat') -and $M['compat'] -is [System.Collections.IDictionary] -and $M['compat'].Contains('campFields') -and $M['compat']['campFields'] -is [System.Collections.IDictionary]) { $M['compat']['campFields'] } else { $null } }
    $Own = & $Entry $Manifest
    $Source = $Manifest
    if ($null -eq $Own) {
        $Fallback = if ($PSBoundParameters.ContainsKey('FallbackManifest')) { $FallbackManifest } else { Get-RSBuiltInManifestForCompat }
        $FallbackEntry = if ($Fallback) { & $Entry $Fallback } else { $null }
        if ($FallbackEntry) {
            $Keys = { param($M) (@($M['camps']) | ForEach-Object { [string]$_['key'] }) -join '|' }
            if ([string]$Manifest['topic']['id'] -ceq [string]$Fallback['topic']['id'] -and (& $Keys $Manifest) -ceq (& $Keys $Fallback)) {
                $Own = $FallbackEntry; $Source = $Fallback
                $Id = [string]$Manifest['topic']['id']
                if ($script:RSCompatFallbackWarned.Add("$DataRoot|$Id")) {
                    Write-Warning "PACK_CONTENT_FALLBACK kind=compat topic=$Id (the pack's manifest has no compat.campFields entry; using the built-in AI topic's)"
                }
            }
        }
    }
    if ($null -eq $Own -or -not $Own.Contains($RecordId) -or $Own[$RecordId] -isnot [System.Collections.IDictionary]) { return $null }
    $Own[$RecordId]
}

function Read-RSCampRecord {
    <#
    .SYNOPSIS
        Reads a per-camp stored record in either form: the pack's listed names, else the camp map.
    .DESCRIPTION
        With a compat entry for the record: reads the listed names, and the camp map when none of them is present. Without: the camp map only. A record that holds
        both forms is read from the listed names and reported (BothForms). A camp-map key the manifest does not declare is ignored and reported (IgnoredKeys).
        The record is an IDictionary (a hashtable from ConvertFrom-Json -AsHashtable); it is never mutated.
    .PARAMETER Manifest
        The topic manifest (a hashtable), e.g. (Resolve-RSTopicContext).Manifest.
    .PARAMETER RecordId
        summary.unmapped_concept, node.steelman_vulnerability or organization.pov_alignment_derived.
    .PARAMETER DataRoot
        Only keys the once-per-data-root fallback WARN.
    .OUTPUTS
        @{ Values = ordered camp key to value; Form = 'listed'|'camp-map'|'none'; BothForms; IgnoredKeys }.
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest,
        [Parameter(Mandatory)][ValidateSet('summary.unmapped_concept', 'node.steelman_vulnerability', 'organization.pov_alignment_derived')][string]$RecordId,
        [AllowNull()]$Record,
        [string]$DataRoot = '',
        [System.Collections.IDictionary]$FallbackManifest
    )
    Set-StrictMode -Version Latest
    $None = [ordered]@{ Values = [ordered]@{}; Form = 'none'; BothForms = $false; IgnoredKeys = @() }
    if ($Record -isnot [System.Collections.IDictionary]) { return $None }
    $CampKeys = @(@($Manifest['camps']) | ForEach-Object { [string]$_['key'] })
    $NameArgs = @{ Manifest = $Manifest; RecordId = $RecordId; DataRoot = $DataRoot }
    if ($PSBoundParameters.ContainsKey('FallbackManifest')) { $NameArgs['FallbackManifest'] = $FallbackManifest }
    $Names = Get-RSCompatNames @NameArgs
    $MapKey = $script:RSCampRecordMapKey[$RecordId]
    $Map = if ($MapKey -eq '') { $Record } elseif ($Record.Contains($MapKey) -and $Record[$MapKey] -is [System.Collections.IDictionary]) { $Record[$MapKey] } else { $null }
    $MapValues = [ordered]@{}
    if ($Map) { foreach ($K in $CampKeys) { if ($Map.Contains($K)) { $MapValues[$K] = $Map[$K] } } }
    $Strange = if ($Map) { @($Map.Keys | Where-Object { $CampKeys -cnotcontains [string]$_ } | ForEach-Object { [string]$_ }) } else { @() }
    if ($null -eq $Names) {
        return [ordered]@{ Values = $MapValues; Form = $(if ($MapValues.Count -gt 0) { 'camp-map' } else { 'none' }); BothForms = $false; IgnoredKeys = $Strange }
    }
    $Listed = [ordered]@{}
    foreach ($K in $CampKeys) { if ($Names.Contains($K) -and $Record.Contains([string]$Names[$K])) { $Listed[$K] = $Record[[string]$Names[$K]] } }
    if ($Listed.Count -gt 0) { return [ordered]@{ Values = $Listed; Form = 'listed'; BothForms = ($MapValues.Count -gt 0); IgnoredKeys = @() } }
    [ordered]@{ Values = $MapValues; Form = $(if ($MapValues.Count -gt 0) { 'camp-map' } else { 'none' }); BothForms = $false; IgnoredKeys = @() }
}

function Write-RSCampRecord {
    <#
    .SYNOPSIS
        Returns a copy of a per-camp stored record with the camps' values written: under the listed names when the pack has an entry for the record, in the camp map otherwise.
    .DESCRIPTION
        Camps not in -Values keep what the record has. Fields that are not per-camp (provenance, ids) are kept untouched. The record is never mutated (a shallow copy is
        returned, with the camp map copied too). Named Write- for the twin of writeCampRecord; it writes nothing to disk.
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest,
        [Parameter(Mandatory)][ValidateSet('summary.unmapped_concept', 'node.steelman_vulnerability', 'organization.pov_alignment_derived')][string]$RecordId,
        [AllowNull()]$Record,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Values,
        [string]$DataRoot = '',
        [System.Collections.IDictionary]$FallbackManifest
    )
    Set-StrictMode -Version Latest
    $Out = [ordered]@{}
    if ($Record -is [System.Collections.IDictionary]) { foreach ($K in $Record.Keys) { $Out[$K] = $Record[$K] } }
    $CampKeys = @(@($Manifest['camps']) | ForEach-Object { [string]$_['key'] })
    $NameArgs = @{ Manifest = $Manifest; RecordId = $RecordId; DataRoot = $DataRoot }
    if ($PSBoundParameters.ContainsKey('FallbackManifest')) { $NameArgs['FallbackManifest'] = $FallbackManifest }
    $Names = Get-RSCompatNames @NameArgs
    if ($null -ne $Names) {
        foreach ($K in $CampKeys) { if ($Values.Contains($K)) { $Out[[string]$Names[$K]] = $Values[$K] } }
        return $Out
    }
    $MapKey = $script:RSCampRecordMapKey[$RecordId]
    $Target = [ordered]@{}
    $Src = if ($MapKey -eq '') { $Out } elseif ($Out.Contains($MapKey) -and $Out[$MapKey] -is [System.Collections.IDictionary]) { $Out[$MapKey] } else { $null }
    if ($Src) { foreach ($K in $Src.Keys) { $Target[$K] = $Src[$K] } }
    foreach ($K in $CampKeys) { if ($Values.Contains($K)) { $Target[$K] = $Values[$K] } }
    if ($MapKey -eq '') { return $Target }
    $Out[$MapKey] = $Target
    $Out
}
