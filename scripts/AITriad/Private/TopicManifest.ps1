# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Topic manifest reader (t/1961, platform separation phase 1). The PowerShell twin of lib/topic.
# NOTHING calls these yet (no command's behaviour changes). One schema, two readers:
#   taxonomy/schemas/topic.schema.json   structure and the plain-text patterns (Test-Json, draft 2020-12)
#   this file                            the version policy and the cross-field rules, pinned by the shared
#                                        vectors lib/topic/__fixtures__/topic-manifest-cases.json
# Reference for the rules: lib/topic/schema.ts crossFieldIssues, lib/topic/parse.ts.

$script:TopicPackFormat = 1
$script:TopicReservedPrefixes = @('sit', 'pol', 'ent', 'org', 'cc', 'term')
$script:TopicReservedCampKeys = @('situations', 'user')

function Get-TopicSchemaPath {
    [CmdletBinding()]
    [OutputType([string])]
    param()
    Join-Path (Join-Path (Join-Path $script:RepoRoot 'taxonomy') 'schemas') 'topic.schema.json'
}

function ConvertTo-TopicIssue {
    param([string]$Code, [string]$Path, [string]$Message)
    [pscustomobject]@{ Code = $Code; Path = $Path; Message = $Message }
}

function Get-TopicDuplicateIndex {
    # Indexes of items whose key was already seen earlier (the first holder is not reported).
    param([object[]]$Keys)
    $Seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    for ($i = 0; $i -lt $Keys.Count; $i++) {
        if (-not $Seen.Add([string]$Keys[$i])) { $i }
    }
}

function Test-TopicManifestCrossField {
    <#
    .SYNOPSIS
        The cross-field rules of a structurally valid topic manifest, in the order their codes are reported.
    .DESCRIPTION
        Mirrors crossFieldIssues in lib/topic/schema.ts. Input is a hashtable (ConvertFrom-Json -AsHashtable).
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([Parameter(Mandatory)][hashtable]$Manifest)
    Set-StrictMode -Version Latest

    $Out = [System.Collections.Generic.List[object]]::new()
    $Camps = @($Manifest['camps'])
    for ($i = 0; $i -lt $Camps.Count; $i++) {
        $C = $Camps[$i]
        if ($script:TopicReservedCampKeys -contains $C['key']) {
            $Out.Add((ConvertTo-TopicIssue 'camp_key_reserved' "camps[$i].key" "camp key '$($C['key'])' is reserved by the platform"))
        }
        if ($script:TopicReservedPrefixes -contains $C['prefix']) {
            $Out.Add((ConvertTo-TopicIssue 'camp_prefix_reserved' "camps[$i].prefix" "camp prefix '$($C['prefix'])' is reserved by the platform"))
        }
    }
    foreach ($i in @(Get-TopicDuplicateIndex @($Camps | ForEach-Object { $_['key'] }))) {
        $Out.Add((ConvertTo-TopicIssue 'camp_key_duplicate' "camps[$i].key" 'two camps share a key'))
    }
    foreach ($i in @(Get-TopicDuplicateIndex @($Camps | ForEach-Object { $_['prefix'] }))) {
        $Out.Add((ConvertTo-TopicIssue 'camp_prefix_duplicate' "camps[$i].prefix" 'two camps share a prefix'))
    }
    foreach ($i in @(Get-TopicDuplicateIndex @($Camps | ForEach-Object { ([string]$_['label']).ToLowerInvariant() }))) {
        $Out.Add((ConvertTo-TopicIssue 'camp_label_duplicate' "camps[$i].label" 'two camps share a label'))
    }

    # File names live in one taxonomy directory: camp files, the situations files and the policy-action file must differ.
    $Files = [System.Collections.Generic.List[object]]::new()
    for ($i = 0; $i -lt $Camps.Count; $i++) { $Files.Add(@{ Name = $Camps[$i]['taxonomyFile']; Path = "camps[$i].taxonomyFile" }) }
    $Sit = $Manifest['situations']
    $Files.Add(@{ Name = $Sit['file']; Path = 'situations.file' })
    if ($Sit.ContainsKey('fallbackFile')) { $Files.Add(@{ Name = $Sit['fallbackFile']; Path = 'situations.fallbackFile' }) }
    $Pol = if ($Manifest.ContainsKey('modules') -and $Manifest['modules'].ContainsKey('policyActions')) { $Manifest['modules']['policyActions'] } else { $null }
    if ($Pol -and $Pol['enabled'] -eq $true) { $Files.Add(@{ Name = $Pol['file']; Path = 'modules.policyActions.file' }) }
    foreach ($i in @(Get-TopicDuplicateIndex @($Files | ForEach-Object { $_.Name }))) {
        $Out.Add((ConvertTo-TopicIssue 'camp_file_duplicate' $Files[$i].Path "file name '$($Files[$i].Name)' is used twice in the taxonomy directory"))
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
    foreach ($i in @(Get-TopicDuplicateIndex @($Paths | ForEach-Object { $_.P }))) {
        $Out.Add((ConvertTo-TopicIssue 'path_duplicate' $Paths[$i].Path "pack path '$($Paths[$i].P)' is used twice"))
    }
    for ($i = 0; $i -lt $Camps.Count; $i++) {
        if (-not $Camps[$i].ContainsKey('variants')) { continue }
        $Vars = @($Camps[$i]['variants'])
        foreach ($j in @(Get-TopicDuplicateIndex @($Vars | ForEach-Object { $_['id'] }))) {
            $Out.Add((ConvertTo-TopicIssue 'variant_id_duplicate' "camps[$i].variants[$j].id" 'two variants of a camp share an id'))
        }
    }
    return $Out.ToArray()
}

function Test-TopicManifest {
    <#
    .SYNOPSIS
        Validates a parsed topic manifest: version policy, then the shared JSON Schema, then the cross-field rules.
    .DESCRIPTION
        Returns the list of issues ({Code, Path, Message}); an empty list means valid. The first issue's Code is the
        one that is asserted against the shared vectors. Cross-field rules run only when the structure is valid.
        Codes: manifest_not_object, pack_format_missing, pack_format_invalid, pack_format_newer, schema_invalid,
        camp_key_duplicate, camp_prefix_duplicate, camp_label_duplicate, camp_file_duplicate, camp_key_reserved,
        camp_prefix_reserved, path_duplicate, variant_id_duplicate.
    .PARAMETER Manifest
        The parsed manifest: a hashtable from ConvertFrom-Json -AsHashtable (or anything, to be refused).
    .PARAMETER SchemaPath
        Override the schema file (default: taxonomy/schemas/topic.schema.json in the code repository).
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param(
        [AllowNull()][Parameter(Mandatory, Position = 0)]$Manifest,
        [string]$SchemaPath = (Get-TopicSchemaPath)
    )
    Set-StrictMode -Version Latest

    if ($Manifest -isnot [System.Collections.IDictionary]) {
        return @(ConvertTo-TopicIssue 'manifest_not_object' '' 'the manifest must be a JSON object')
    }
    $Table = [hashtable]$Manifest
    if (-not $Table.ContainsKey('packFormat')) {
        return @(ConvertTo-TopicIssue 'pack_format_missing' '' 'packFormat is missing')
    }
    $Fmt = $Table['packFormat']
    $IsInt = ($Fmt -is [int] -or $Fmt -is [long] -or $Fmt -is [int16] -or $Fmt -is [byte]) -or
        (($Fmt -is [double] -or $Fmt -is [decimal]) -and $Fmt -eq [math]::Floor($Fmt))
    if (-not $IsInt -or $Fmt -lt 1) {
        return @(ConvertTo-TopicIssue 'pack_format_invalid' '' 'packFormat must be a positive integer')
    }
    if ($Fmt -gt $script:TopicPackFormat) {
        return @(ConvertTo-TopicIssue 'pack_format_newer' '' "packFormat $Fmt is newer than this build reads ($script:TopicPackFormat)")
    }
    # Older majors would be migrated here; none exist yet (TopicPackFormat is 1, the lowest valid value).

    $Json = ConvertTo-Json -InputObject $Table -Depth 50 -Compress
    $SchemaError = $null
    $Ok = Test-Json -Json $Json -SchemaFile $SchemaPath -ErrorAction SilentlyContinue -ErrorVariable SchemaError
    if (-not $Ok) {
        $Msg = if ($SchemaError) { ($SchemaError | Select-Object -First 1).Exception.Message } else { 'the manifest does not match the topic schema' }
        return @(ConvertTo-TopicIssue 'schema_invalid' '' $Msg)
    }
    return @(Test-TopicManifestCrossField -Manifest $Table)
}

function Read-TopicManifest {
    <#
    .SYNOPSIS
        Reads and validates topic.json; refuses (ActionableError) a missing, invalid or newer-major manifest.
    .DESCRIPTION
        Generic reader: a pack with no manifest is refused. The AI fallback is the caller's (Get-AITriadTopicManifest).
        The error carries the first issue's code in Exception.Data['TopicCode'].
    .PARAMETER Path
        The topic.json file.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([Parameter(Mandatory, Position = 0)][string]$Path)
    Set-StrictMode -Version Latest

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        $Rec = New-ActionableError -AsErrorRecord -Goal 'Read the topic manifest' `
            -Problem "topic.json not found: $Path" -Location 'Read-TopicManifest' `
            -NextSteps @('Create topic.json in the pack root (see docs/design/HLD-platform-topic-separation.md, The topic manifest)', 'Or point -Path at an existing manifest')
        $Rec.Exception.Data['TopicCode'] = 'manifest_missing'
        throw $Rec
    }
    $Raw = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
    $Parsed = $null
    try { $Parsed = ConvertFrom-Json -InputObject $Raw -AsHashtable -NoEnumerate -Depth 50 -ErrorAction Stop }
    catch {
        $Rec = New-ActionableError -AsErrorRecord -Goal 'Read the topic manifest' `
            -Problem "topic.json is not valid JSON: $($_.Exception.Message)" -Location $Path `
            -NextSteps @('Fix the JSON syntax')
        $Rec.Exception.Data['TopicCode'] = 'schema_invalid'
        throw $Rec
    }
    $Issues = @(Test-TopicManifest -Manifest $Parsed)
    if ($Issues.Count -gt 0) {
        $Shown = ($Issues | Select-Object -First 10 | ForEach-Object { if ($_.Path) { "$($_.Path): $($_.Message)" } else { $_.Message } }) -join '; '
        $Step = if ($Issues[0].Code -eq 'pack_format_newer') { 'Update the platform to a build that reads this pack format, or use an older pack.' } else { 'Fix the manifest (see taxonomy/schemas/topic.schema.json and the HLD section The topic manifest).' }
        $Rec = New-ActionableError -AsErrorRecord -Goal "Read the topic manifest $Path" `
            -Problem "$($Issues.Count) problem(s) [$($Issues[0].Code)]: $Shown" -Location $Path -NextSteps @($Step)
        $Rec.Exception.Data['TopicCode'] = $Issues[0].Code
        throw $Rec
    }
    return $Parsed
}

function Get-AITriadDefaultTopicManifest {
    # Today's AI pack, as the vectors' first case ("the AI pack as it stands"). Used only by Get-AITriadTopicManifest.
    [CmdletBinding()]
    [OutputType([hashtable])]
    param()
    $Json = @'
{
  "packFormat": 1,
  "topic": {
    "id": "ai-policy",
    "name": "AI Triad",
    "issue": "The rapid development and deployment of advanced AI",
    "framing": {
      "domainPhrase": "AI policy"
    },
    "subtopics": [
      "compute governance"
    ],
    "taxonomyDir": "taxonomy/Origin"
  },
  "campsVersion": 1,
  "camps": [
    {
      "key": "accelerationist",
      "prefix": "acc",
      "label": "Accelerationist",
      "shortLabel": "Acc",
      "role": "for",
      "description": "Confident, forward-looking",
      "color": "#16a34a",
      "glyph": "flame",
      "taxonomyFile": "accelerationist.json",
      "persona": "personas/accelerationist.soul.json"
    },
    {
      "key": "safetyist",
      "prefix": "saf",
      "label": "Safetyist",
      "role": "against",
      "description": "Methodical, evidence-driven",
      "color": "#dc2626",
      "glyph": "shield",
      "taxonomyFile": "safetyist.json",
      "persona": "personas/safetyist.soul.json"
    },
    {
      "key": "skeptic",
      "prefix": "skp",
      "label": "Skeptic",
      "role": "skeptic",
      "description": "Grounded, dry",
      "color": "#ca8a04",
      "glyph": "question",
      "taxonomyFile": "skeptic.json",
      "persona": "personas/skeptic.soul.json",
      "variants": [
        {
          "id": "critical",
          "label": "Critical",
          "description": "Structural remedies",
          "persona": "personas/skeptic.critical.soul.json"
        }
      ]
    }
  ],
  "situations": {
    "prefix": "sit",
    "file": "situations.json",
    "fallbackFile": "cross-cutting.json"
  },
  "modules": {
    "policyActions": {
      "enabled": true,
      "prefix": "pol",
      "file": "policy_actions.json"
    },
    "empiricalFactCheck": {
      "enabled": true
    }
  },
  "license": "unlicensed"
}
'@
    ConvertFrom-Json -InputObject $Json -AsHashtable -NoEnumerate -Depth 50
}

function Get-AITriadTopicManifest {
    <#
    .SYNOPSIS
        The active topic manifest: <data root>/topic.json when present, else the built-in AI pack with a WARN.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$DataRoot = (Get-DataRoot))
    $Path = Join-Path $DataRoot 'topic.json'
    if (Test-Path -LiteralPath $Path -PathType Leaf) { return (Read-TopicManifest -Path $Path) }
    Write-Warning "topic.json not found at '$Path'; using the built-in AI Triad topic manifest (fallback; no pack manifest has been written to the data root yet)."
    return (Get-AITriadDefaultTopicManifest)
}
