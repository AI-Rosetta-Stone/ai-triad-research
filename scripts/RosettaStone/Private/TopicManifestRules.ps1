# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# The cross-field rules of a topic manifest (t/2130 slice a): moved here from AITriad's TopicManifest.ps1 so the platform module validates a
# manifest on its own. Reference for the rules: lib/topic/schema.ts crossFieldIssues, pinned by lib/topic/__fixtures__/topic-manifest-cases.json.

$script:RSTopicReservedPrefixes = @('sit', 'pol', 'ent', 'org', 'cc', 'term')
# Mirrors RESERVED_CAMP_KEYS in lib/topic/schema.ts (t/2206): situations, user and the ids of the tool tabs (TOOL_TAB_IDS).
$script:RSTopicReservedCampKeys = @('situations', 'user', 'debate', 'chat', 'opeds', 'inquiry', 'taxonomy', 'conflicts', 'cruxes', 'summaries', 'validation', 'organizations', 'edge_browser', 'policy_dashboard', 'vocabulary', 'lineage')

# Mirrors RESERVED_TAXONOMY_FILES in lib/topic/schema.ts (t/2222): the fixed names of the platform's own files in a taxonomy directory ('synthetic' is a directory). Compared without case.
$script:RSTopicReservedTaxonomyFiles = @(
    'edges.json',
    '_archived_edges.json',
    'edge_discovery_log.json',
    'embeddings.json',
    'interpretation_embeddings.json',
    'entity_embeddings.json',
    'synthetic',
    'lineage_categories.json',
    'entities.json',
    'entity_mentions.json',
    'entity_extraction_log.json',
    'organizations.json',
    'organization_edges.json',
    'organization_stance_claims.json',
    'source_evidence_index.json',
    'source_index.json',
    'sources-index.json',
    'similarity-cache.json',
    'pov-tag-proposals.json',
    'aggregated-cruxes.json',
    'cc-to-sit-mapping.json'
)

function ConvertTo-RSTopicIssue {
    [CmdletBinding()]
    param([string]$Code, [string]$Path, [string]$Message)
    [pscustomobject]@{ Code = $Code; Path = $Path; Message = $Message }
}

function Get-RSTopicDuplicateIndex {
    # Indexes of items whose key was already seen earlier (the first holder is not reported).
    [CmdletBinding()]
    param([object[]]$Keys)
    $Seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    for ($i = 0; $i -lt $Keys.Count; $i++) {
        if (-not $Seen.Add([string]$Keys[$i])) { $i }
    }
}

function Test-RSTopicReservedDeviceName {
    # True when any '/'-separated segment has a Windows device name as its stem (the part before the first '.', any case). Mirrors hasReservedDeviceName in lib/topic/schema.ts.
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$PackPath)
    foreach ($Segment in $PackPath.Split('/')) {
        if (($Segment.Split('.')[0]) -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])\z') { return $true }
    }
    return $false
}

function Test-RSTopicManifestCrossField {
    # The cross-field rules of a structurally valid manifest (a hashtable), as {Code, Path, Message} issues in the order their codes are reported.
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([Parameter(Mandatory)][hashtable]$Manifest)
    Set-StrictMode -Version Latest

    $Out = [System.Collections.Generic.List[object]]::new()
    $Camps = @($Manifest['camps'])
    for ($i = 0; $i -lt $Camps.Count; $i++) {
        $C = $Camps[$i]
        if ($script:RSTopicReservedCampKeys -contains $C['key']) {
            $Out.Add((ConvertTo-RSTopicIssue 'camp_key_reserved' "camps[$i].key" "camp key '$($C['key'])' is reserved by the platform"))
        }
        if ($script:RSTopicReservedPrefixes -contains $C['prefix']) {
            $Out.Add((ConvertTo-RSTopicIssue 'camp_prefix_reserved' "camps[$i].prefix" "camp prefix '$($C['prefix'])' is reserved by the platform"))
        }
    }
    foreach ($i in @(Get-RSTopicDuplicateIndex @($Camps | ForEach-Object { $_['key'] }))) {
        $Out.Add((ConvertTo-RSTopicIssue 'camp_key_duplicate' "camps[$i].key" 'two camps share a key'))
    }
    foreach ($i in @(Get-RSTopicDuplicateIndex @($Camps | ForEach-Object { $_['prefix'] }))) {
        $Out.Add((ConvertTo-RSTopicIssue 'camp_prefix_duplicate' "camps[$i].prefix" 'two camps share a prefix'))
    }
    foreach ($i in @(Get-RSTopicDuplicateIndex @($Camps | ForEach-Object { ([string]$_['label']).ToLowerInvariant() }))) {
        $Out.Add((ConvertTo-RSTopicIssue 'camp_label_duplicate' "camps[$i].label" 'two camps share a label'))
    }

    # t/2740#7 (palette slot): a camp may declare a `slot` (orange, blue, purple, olive, rose; its allowed values are the schema's). Two camps of one topic
    # may not share a slot, and either every camp declares one or none does, so a position-derived slot can never collide with a declared one.
    $SlotOf = { param($Camp) if ($Camp.ContainsKey('slot') -and $null -ne $Camp['slot'] -and "$($Camp['slot'])" -ne '') { "$($Camp['slot'])" } else { $null } }
    $Declared = @($Camps | Where-Object { $null -ne (& $SlotOf $_) })
    if ($Declared.Count -gt 0 -and $Declared.Count -lt $Camps.Count) {
        $First = 0; for ($i = 0; $i -lt $Camps.Count; $i++) { if ($null -eq (& $SlotOf $Camps[$i])) { $First = $i; break } }
        $Out.Add((ConvertTo-RSTopicIssue 'camp_slot_partial' "camps[$First].slot" 'some camps declare a palette slot and others do not'))
    }
    $SeenSlot = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    for ($i = 0; $i -lt $Camps.Count; $i++) {
        $Slot = & $SlotOf $Camps[$i]
        if ($null -ne $Slot -and -not $SeenSlot.Add($Slot)) {
            $Out.Add((ConvertTo-RSTopicIssue 'camp_slot_duplicate' "camps[$i].slot" 'two camps share a palette slot'))
        }
    }

    # File names live in one taxonomy directory: camp files, the situations files and the policy-action file must differ.
    $Files = [System.Collections.Generic.List[object]]::new()
    for ($i = 0; $i -lt $Camps.Count; $i++) { $Files.Add(@{ Name = $Camps[$i]['taxonomyFile']; Path = "camps[$i].taxonomyFile" }) }
    $Sit = $Manifest['situations']
    $Files.Add(@{ Name = $Sit['file']; Path = 'situations.file' })
    if ($Sit.ContainsKey('fallbackFile')) { $Files.Add(@{ Name = $Sit['fallbackFile']; Path = 'situations.fallbackFile' }) }
    $Pol = if ($Manifest.ContainsKey('modules') -and $Manifest['modules'].ContainsKey('policyActions')) { $Manifest['modules']['policyActions'] } else { $null }
    if ($Pol -and $Pol['enabled'] -eq $true) { $Files.Add(@{ Name = $Pol['file']; Path = 'modules.policyActions.file' }) }
    foreach ($i in @(Get-RSTopicDuplicateIndex @($Files | ForEach-Object { ([string]$_.Name).ToLowerInvariant() }))) {
        $Out.Add((ConvertTo-RSTopicIssue 'camp_file_duplicate' $Files[$i].Path "file name '$($Files[$i].Name)' is used twice in the taxonomy directory"))
    }

    # The platform's own fixed file names are not available to a camp, the situations files or the policy file (t/2222).
    foreach ($F in $Files) {
        if ($script:RSTopicReservedTaxonomyFiles -contains ([string]$F.Name).ToLowerInvariant()) {
            $Out.Add((ConvertTo-RSTopicIssue 'taxonomy_file_reserved' $F.Path "file name '$($F.Name)' is a fixed platform file in the taxonomy directory (edges.json, embeddings.json, entities.json, ...)"))
        }
    }

    # Pack paths (personas, variant personas, the examples file) must all differ.
    $Paths = [System.Collections.Generic.List[object]]::new()
    for ($i = 0; $i -lt $Camps.Count; $i++) {
        $Paths.Add(@{ P = $Camps[$i]['persona']; Path = "camps[$i].persona" })
        $Vars = @(if ($Camps[$i].ContainsKey('variants')) { $Camps[$i]['variants'] })
        for ($j = 0; $j -lt $Vars.Count; $j++) { $Paths.Add(@{ P = $Vars[$j]['persona']; Path = "camps[$i].variants[$j].persona" }) }
    }
    $Framing = $Manifest['topic']['framing']
    if ($Framing.ContainsKey('examples')) { $Paths.Add(@{ P = $Framing['examples']; Path = 'topic.framing.examples' }) }
    foreach ($i in @(Get-RSTopicDuplicateIndex @($Paths | ForEach-Object { ([string]$_.P).ToLowerInvariant() }))) {
        $Out.Add((ConvertTo-RSTopicIssue 'path_duplicate' $Paths[$i].Path "pack path '$($Paths[$i].P)' is used twice"))
    }
    # Windows device names (t/2144): a segment whose stem (before the first '.', any case) is con, prn, aux, nul, com1-9 or lpt1-9 does not name a file.
    $Named = [System.Collections.Generic.List[object]]::new()
    foreach ($F in $Files) { $Named.Add(@{ P = $F.Name; Path = $F.Path }) }
    foreach ($X in $Paths) { $Named.Add(@{ P = $X.P; Path = $X.Path }) }
    if ($Manifest['topic'].ContainsKey('taxonomyDir')) { $Named.Add(@{ P = $Manifest['topic']['taxonomyDir']; Path = 'topic.taxonomyDir' }) }
    foreach ($X in $Named) {
        if (Test-RSTopicReservedDeviceName ([string]$X.P)) {
            $Out.Add((ConvertTo-RSTopicIssue 'path_reserved_name' $X.Path "'$($X.P)' has a Windows device name (con, prn, aux, nul, com1-9, lpt1-9) as a path segment"))
        }
    }
    for ($i = 0; $i -lt $Camps.Count; $i++) {
        if (-not $Camps[$i].ContainsKey('variants')) { continue }
        $Vars = @($Camps[$i]['variants'])
        foreach ($j in @(Get-RSTopicDuplicateIndex @($Vars | ForEach-Object { $_['id'] }))) {
            $Out.Add((ConvertTo-RSTopicIssue 'variant_id_duplicate' "camps[$i].variants[$j].id" 'two variants of a camp share an id'))
        }
    }
    return $Out.ToArray()
}
