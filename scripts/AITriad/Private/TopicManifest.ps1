# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Topic manifest reader (t/1961, platform separation phase 1). The PowerShell twin of lib/topic.
# NOTHING calls these yet (no command's behaviour changes). One schema, two readers:
#   taxonomy/schemas/topic.schema.json   structure and the plain-text patterns (Test-Json, draft 2020-12)
#   this file                            the version policy and the cross-field rules, pinned by the shared
#                                        vectors lib/topic/__fixtures__/topic-manifest-cases.json
# Reference for the rules: lib/topic/schema.ts crossFieldIssues, lib/topic/parse.ts.


function Get-TopicSchemaPath {
    [CmdletBinding()]
    [OutputType([string])]
    param()
    Join-Path (Join-Path (Join-Path $script:RepoRoot 'taxonomy') 'schemas') 'topic.schema.json'
}

function Test-TopicManifest {
    <#
    .SYNOPSIS
        Validates a parsed topic manifest: version policy, then the shared JSON Schema, then the cross-field rules.
    .DESCRIPTION
        A thin wrapper over RosettaStone's Test-RSTopicManifest (t/2130: the validator lives in the platform module, which validates a
        manifest on its own). Returns the list of issues ({Code, Path, Message}); an empty list means valid. The first issue's Code is the
        one that is asserted against the shared vectors. A schema this installation cannot use is refused with an ActionableError whose
        Exception.Data['TopicCode'] is 'install_file_missing' or 'schema_unloadable' (never a pass).
        Codes: manifest_not_object, pack_format_missing, pack_format_invalid, pack_format_newer, schema_invalid,
        camp_key_duplicate, camp_prefix_duplicate, camp_label_duplicate, camp_file_duplicate, camp_key_reserved,
        camp_prefix_reserved, taxonomy_file_reserved, path_duplicate, path_reserved_name, variant_id_duplicate, camp_slot_duplicate, camp_slot_partial (t/2740#7).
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
    return @((Test-RSTopicManifest -Manifest $Manifest -SchemaPath $SchemaPath).Issues)
}

function Get-TopicSchemaListNote {
    # Test-Json reports every schema record from PowerShell 7.6 on; 7.4 and 7.5 may stop at the first, so a one-problem list there is not "only one problem" (TL t/2212, p/37#1333).
    [CmdletBinding()]
    [OutputType([string])]
    param([version]$Version = $PSVersionTable.PSVersion)
    if ($Version -lt [version]'7.6') { return ' (PowerShell 7.4 and 7.5 may report only the first schema problem; 7.6 and later list them all)' }
    ''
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
            -Problem "$($Issues.Count) problem(s) [$($Issues[0].Code)]: $Shown$(if ($Issues.Count -gt 1 -and $Issues[0].Code -eq 'schema_invalid') { ' (some schema lines can come from alternatives of the schema, not from separate defects)' })$(if ($Issues[0].Code -eq 'schema_invalid') { Get-TopicSchemaListNote })" -Location $Path -NextSteps @($Step)
        $Rec.Exception.Data['TopicCode'] = $Issues[0].Code
        throw $Rec
    }
    return $Parsed
}

function Get-AITriadDefaultTopicManifest {
    # Today's AI pack: lib/topic/builtin-ai-manifest.json, generated from BUILTIN_AI_MANIFEST (Shared Lib, with a drift
    # test), so the TypeScript and PowerShell fallbacks cannot differ. Used only by Get-AITriadTopicManifest.
    [CmdletBinding()]
    [OutputType([hashtable])]
    param()
    $Path = Join-Path (Join-Path (Join-Path $script:RepoRoot 'lib') 'topic') 'builtin-ai-manifest.json'
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Load the built-in AI topic manifest' `
            -Problem "lib/topic/builtin-ai-manifest.json not found at $Path" -Location 'Get-AITriadDefaultTopicManifest' `
            -NextSteps @('Run from a full code checkout (the file ships in lib/topic), or rebuild the package with scripts/Build-Module.ps1 (it bundles lib/topic/builtin-ai-manifest.json)', 'Or write topic.json into the data root so no fallback is needed') `
            -ErrorType 'install_file_missing')
    }
    ConvertFrom-Json -InputObject (Get-Content -LiteralPath $Path -Raw -Encoding UTF8) -AsHashtable -NoEnumerate -Depth 50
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

$script:TopicManifestReadCache = @{}
$script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new()
# A camp-parameter generator (AITriadCampValues.cs) reads the manifest while PowerShell is BINDING a parameter, where a warning goes nowhere the person sees and would also spend the
# once-per-process WARN. It sets TopicReadQuiet: the WARN is parked in TopicReadPending and written by the next ordinary read (t/1973 slice 7: Read-PovTaxonomyNodes binds one inside Finalize-Summary).
# A WARN parked with no later read in the session is not written until the next read of the manifest (in a later command of the same session); it is never dropped.
$script:TopicReadQuiet = $false
$script:TopicReadPending = [System.Collections.Generic.List[object]]::new()

function Write-TopicReadWarning {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Key, [Parameter(Mandatory)][string]$Message)
    if ($script:TopicManifestReadWarned.Contains($Key)) { return }
    if ($script:TopicReadQuiet) {
        if (-not @($script:TopicReadPending | Where-Object { $_.Key -eq $Key })) { $script:TopicReadPending.Add(@{ Key = $Key; Message = $Message }) }
        return
    }
    [void]$script:TopicManifestReadWarned.Add($Key)
    Write-Warning $Message
}

function Send-TopicPendingWarning {
    # Writes the warnings a quiet read parked, once, at the first ordinary read.
    [CmdletBinding()]
    param()
    if ($script:TopicReadQuiet) { return }
    $Parked = @($script:TopicReadPending)
    $script:TopicReadPending.Clear()
    foreach ($P in $Parked) { if ($script:TopicManifestReadWarned.Add($P.Key)) { Write-Warning $P.Message } }
}

function ConvertTo-TopicManifestCopy {
    # A deep copy (JSON round trip) so a caller that edits what it got cannot change what a later read returns.
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([Parameter(Mandatory)][hashtable]$Manifest)
    ConvertFrom-Json -InputObject (ConvertTo-Json -InputObject $Manifest -Depth 50) -AsHashtable -NoEnumerate -Depth 50
}

function Get-TopicPovFileMap {
    <#
    .SYNOPSIS
        For a command that WRITES taxonomy data: the active topic's POV buckets and their taxonomy files, from a STRICTLY read manifest (t/1973 slice 3).
    .DESCRIPTION
        Returns an ordered map: each camp's key -> its taxonomyFile, in manifest order, then 'situations' -> the situations file.
        Unlike Get-AITriadTopicManifestForRead it THROWS (ActionableError naming the file and the first problem) when topic.json is present but
        invalid, because a write must not proceed on the built-in manifest in place of a broken one (TL t/1973#3); an absent topic.json is
        the built-in AI pack with one WARN per process and data root. No write command may call the ForRead function (a test pins it).
    .PARAMETER DataRoot
        The data root (default: Get-DataRoot).
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param([string]$DataRoot)
    if (-not $DataRoot) { $DataRoot = Get-DataRoot }
    $Warn = $null
    $Manifest = Get-AITriadTopicManifest -DataRoot $DataRoot -WarningVariable Warn -WarningAction SilentlyContinue
    $Path = Join-Path $DataRoot 'topic.json'
    foreach ($w in @($Warn)) { if ($script:TopicManifestReadWarned.Add("$Path|write|$w")) { Write-Warning ([string]$w) } }
    $Map = [ordered]@{}
    foreach ($Camp in @($Manifest['camps'])) {
        if ($Camp['key'] -and $Camp['taxonomyFile']) { $Map[[string]$Camp['key']] = [string]$Camp['taxonomyFile'] }
    }
    $Sit = $Manifest['situations']
    if ($Sit -and $Sit['file']) { $Map['situations'] = [string]$Sit['file'] }
    $Map
}

function Get-TopicManifestFileStamp {
    # The cache stamp of a topic.json path: full path, size, write time and SHA-256 of the bytes, or 'absent'. The hash is what makes a rewrite that keeps the
    # length AND the write time still change the stamp (PA t/2205#2). Every cache keyed on a manifest (the reader's, the prefix map's, the topic context's)
    # uses this one stamp. A file that cannot be read (held open by another process) gives 'unreadable|path|size|time': the readers keep their normal fallback (the built-in manifest, one
    # ERROR line), and the context cache neither stores nor serves a context for it.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Path)
    # .NET calls, not cmdlets: this runs on every wrapped call, and Test-Path / Get-Item / Get-FileHash cost about a millisecond between them.
    $Item = [System.IO.FileInfo]::new($Path)
    if (-not $Item.Exists) { return 'absent' }
    try { $Hash = [System.Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([System.IO.File]::ReadAllBytes($Path))) }
    catch { return "unreadable|$($Item.FullName)|$($Item.Length)|$($Item.LastWriteTimeUtc.Ticks)" }
    "$($Item.FullName)|$($Item.Length)|$($Item.LastWriteTimeUtc.Ticks)|$Hash"
}

$script:TopicNodePrefixCache = @{}

function Get-TopicDomainPhrase {
    <#
    .SYNOPSIS
        The active topic's domain phrase ('AI policy' on the AI topic), for the instructions a command writes itself (t/3361).
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param()
    [string](Get-AITriadTopicManifestForRead -DataRoot ([string](Get-DataRoot)))['topic']['framing']['domainPhrase']
}

function Get-TopicNodePrefixMap {
    <#
    .SYNOPSIS
        The id-prefix maps of the active topic, from its manifest (t/1973 slice 2): the camps in manifest order, then the situations.
    .DESCRIPTION
        Returns @{ TopicId; PovByGlob; PrefixByPov; CampKeys; CampPrefixes; Camps }. TopicId is the manifest's topic id (t/2798). CampKeys is the camp keys in manifest order (t/1973 slice 4, the ValidateSet generator); CampPrefixes is their id prefixes in the same order, without the '-' (slice 8, New-OpEd's short ids). PovByGlob is an ordered map '<prefix>-*' -> bucket name (a camp's key, or 'situations'
        for the situations prefix), the form Get-ClaimNodePov and Get-POVSummaryNodePov match with -like. PrefixByPov maps a camp key
        to '<prefix>-' (camps only; the situations bucket is not a POV scope), case-insensitive like the literal hashtable it replaces.
        Built from Get-AITriadTopicManifestForRead (so an absent or invalid topic.json is the built-in AI pack) and cached per
        topic.json path and file state, because the callers run once per node id. The result is shared: callers must not edit it.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$DataRoot)
    Send-TopicPendingWarning
    if (-not $DataRoot) { $DataRoot = Get-DataRoot }
    $Path = Join-Path $DataRoot 'topic.json'
    $Stamp = Get-TopicManifestFileStamp -Path $Path
    $Hit = $script:TopicNodePrefixCache[$Path]
    if ($Hit -and $Hit.Stamp -eq $Stamp) { return $Hit.Maps }
    $Manifest = Get-AITriadTopicManifestForRead -DataRoot $DataRoot
    $PovByGlob = [ordered]@{}
    $PrefixByPov = @{}
    $CampKeys = [System.Collections.Generic.List[string]]::new()
    $CampPrefixes = [System.Collections.Generic.List[string]]::new()
    $CampFacts = [System.Collections.Generic.List[object]]::new()
    foreach ($Camp in @($Manifest['camps'])) {
        if (-not $Camp['prefix'] -or -not $Camp['key']) { continue }
        # t/1973 slice 26 (PA t/1973#47 item 1): the camp's display facts, as the manifest has them (color is required by the schema; the rest may be absent).
        $CampFacts.Add([pscustomobject]@{ Key = [string]$Camp['key']; Prefix = [string]$Camp['prefix']; Label = [string]$Camp['label']; ShortLabel = [string]$Camp['shortLabel']; Color = [string]$Camp['color']; Glyph = [string]$Camp['glyph']; PersonaPath = [string]$Camp['persona']; TaxonomyFile = [string]$Camp['taxonomyFile'] })
        $CampKeys.Add([string]$Camp['key'])
        $CampPrefixes.Add([string]$Camp['prefix'])
        $PovByGlob["$($Camp['prefix'])-*"] = [string]$Camp['key']
        $PrefixByPov[[string]$Camp['key']] = "$($Camp['prefix'])-"
    }
    $Sit = $Manifest['situations']
    if ($Sit -and $Sit['prefix']) { $PovByGlob["$($Sit['prefix'])-*"] = 'situations' }
    $TopicId = if ($Manifest['topic']) { [string]$Manifest['topic']['id'] } else { '' }
    $Maps = @{ TopicId = $TopicId; PovByGlob = $PovByGlob; PrefixByPov = $PrefixByPov; CampKeys = @($CampKeys); CampPrefixes = @($CampPrefixes); Camps = @($CampFacts) }
    $script:TopicNodePrefixCache[$Path] = @{ Stamp = $Stamp; Maps = $Maps }
    $Maps
}

function Assert-AITopicOnly {
    <#
    .SYNOPSIS
        Stops a command that only suits the built-in AI topic when another topic is open (t/3359).
    .DESCRIPTION
        The strict read, as in Invoke-AITDebate: a broken topic.json refuses too, instead of passing as the built-in topic.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Command,
        [Parameter(Mandatory)][string]$Goal,
        [Parameter(Mandatory)][string]$Reason
    )
    $TopicId = [string](Get-AITriadTopicManifest -DataRoot (Get-DataRoot))['topic']['id']
    if ($TopicId -ceq 'ai-policy') { return }
    New-ActionableError -Goal $Goal `
        -Problem "$Command runs on the built-in AI topic only, and the active topic is '$TopicId'. $Reason" `
        -Location $Command `
        -NextSteps @('Run it with a data root whose topic.json is the AI topic (or that has none).') -Throw
}

function Get-TopicCampPrefixPattern {
    <#
    .SYNOPSIS
        The active topic's camp prefixes as a regex alternation ('acc|saf|skp' on the AI topic), for matching node ids (t/3359).
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param()
    (@((Get-TopicNodePrefixMap).CampPrefixes) | ForEach-Object { [regex]::Escape($_) }) -join '|'
}

function Get-TopicCampFact {
    <#
    .SYNOPSIS
        The active topic's display facts for one camp key (Key, Prefix, Label, ShortLabel, Color, Glyph, PersonaPath, TaxonomyFile), or $null for a key that is not a camp (t/1973 slice 26).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Key)
    $Match = @((Get-TopicNodePrefixMap).Camps | Where-Object { $_.Key -ceq $Key })
    if ($Match.Count -gt 0) { return $Match[0] }
    return $null
}

function Get-CypherLabelSuffix {
    <#
    .SYNOPSIS
        The Cypher node-label suffix for one graph label: a colon, then the label in backticks with any backtick inside it doubled (t/1973 slice 26).
    .DESCRIPTION
        A manifest label is free text (it may hold a space, a brace or a backtick), so it is always quoted; the AI pack's labels (Accelerationist, ...) give the same graph label as unquoted.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Label)
    return ":``$($Label -replace '`', '``')``"
}

function Get-TopicCampAnsi {
    <#
    .SYNOPSIS
        The ANSI foreground escape for a camp's manifest colour (#rrggbb through $PSStyle.Foreground.FromRgb), for console output (t/1973 slice 26, PA t/1973#47 item 1).
    .DESCRIPTION
        The reserved bucket 'situations' is the platform's own word and has no manifest colour: magenta, as before. A key that is no camp, or a camp whose colour is not a
        #rrggbb value, gets grey. A host that does not render ANSI shows plain text ($PSStyle.OutputRendering), so nothing breaks there. Pair with $PSStyle.Reset.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Key)
    if ($Key -ceq 'situations') { return $PSStyle.Foreground.Magenta }
    $Camp = Get-TopicCampFact -Key $Key
    if ($Camp -and $Camp.Color -match '^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$') {
        return $PSStyle.Foreground.FromRgb([Convert]::ToInt32($Matches[1], 16), [Convert]::ToInt32($Matches[2], 16), [Convert]::ToInt32($Matches[3], 16))
    }
    return $PSStyle.Foreground.BrightBlack
}

function Format-TopicCampText {
    <#
    .SYNOPSIS
        Text in a camp's manifest colour, ending in the ANSI reset (t/2424). A key that is no camp gets dark grey ($PSStyle.Foreground.BrightBlack), also reset at the end.
    .DESCRIPTION
        For console lines that name a speaker or a camp by key (a debate speaker, a Resume-AITDebate progress line). Get-TopicCampAnsi alone answers grey for an unknown key
        as well; this adds the known-camp test so a non-camp speaker (a moderator, say) is dimmed the same way whatever the manifest holds.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Key, [Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    $Ansi = if (Get-TopicCampFact -Key $Key) { Get-TopicCampAnsi -Key $Key } else { $PSStyle.Foreground.BrightBlack }
    return "$Ansi$Text$($PSStyle.Reset)"
}
function Get-AITriadTopicManifestForRead {
    <#
    .SYNOPSIS
        The topic manifest for a READ command: never throws on a bad manifest (TL ruling t/1973#3).
    .DESCRIPTION
        Absent topic.json: the built-in AI pack, with ONE WARN per process and data root (it names the topic.json path under the data root and says the built-in manifest was used; t/2100 ended the verbose-only exception of t/1973 slice 1). Present but invalid: the built-in
        AI pack with an ERROR line that names the file and the first problem, so a read keeps working but never silently.
        A command that WRITES pack data must not use this: it calls Get-AITriadTopicManifest and lets the ActionableError stop it.
        The result is cached per topic.json (path, size, write time) so a per-id caller does not re-read the file, and each
        warning is given once per process and file state.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    # -DataRoot (and -Manifest on Get-TopicTaxonomyFileList) are an INTERIM, optional form: they become a required -TopicContext in phase 7 step 1 (PA t/1973#10).
    param([string]$DataRoot)
    Send-TopicPendingWarning
    if (-not $DataRoot) { $DataRoot = Get-DataRoot }
    $Path = Join-Path $DataRoot 'topic.json'
    $Stamp = Get-TopicManifestFileStamp -Path $Path
    $Key = "$Path|$Stamp"
    # One cache entry per path (a rewrite of topic.json replaces its entry, so entries do not accumulate). The stamp is size and write
    # time: a same-size rewrite within one filesystem tick is not seen, which is accepted for reads (PA t/1973#10); no write command may use this.
    $Hit = $script:TopicManifestReadCache[$Path]
    if ($Hit -and $Hit.Stamp -eq $Stamp) { return ConvertTo-TopicManifestCopy $Hit.Manifest }
    $Manifest = $null
    try {
        $Warn = $null
        $Manifest = Get-AITriadTopicManifest -DataRoot $DataRoot -WarningVariable Warn -WarningAction SilentlyContinue
        # An ABSENT manifest falls back to the built-in AI pack: log it as a WARN, once per process and path (every fallback is logged, docs/error-handling.md).
        foreach ($w in @($Warn)) { Write-TopicReadWarning -Key "$Key|$w" -Message ([string]$w) }
    }
    catch {
        $Msg = $_.Exception.Message
        $Code = if ($_.Exception.Data.Contains('TopicCode')) { [string]$_.Exception.Data['TopicCode'] } else { 'unreadable' }
        # A file this INSTALLATION should carry is missing (the topic schema, the built-in manifest): that is not the pack's fault, so it is not softened into "topic.json is invalid" (t/2124).
        # An unusable SCHEMA is the same kind of defect (t/2130, PA p/474#69): never softened into "topic.json is invalid".
        if ($Code -in @('install_file_missing', 'schema_unloadable') -or ($_.TargetObject -is [System.Collections.IDictionary] -and "$($_.TargetObject['ErrorType'])" -eq 'install_file_missing')) { throw }
        Write-TopicReadWarning -Key "$Key|invalid" -Message "ERROR: topic.json at '$Path' is invalid [$Code]; this read uses the built-in AI topic manifest. $(($Msg -split "`n" | Where-Object { $_ -match 'Error:|Problem' } | Select-Object -First 1))".TrimEnd()
        $Manifest = Get-AITriadDefaultTopicManifest
    }
    $script:TopicManifestReadCache[$Path] = @{ Stamp = $Stamp; Manifest = $Manifest }
    return (ConvertTo-TopicManifestCopy $Manifest)
}

function Get-TopicTaxonomyFileList {
    <#
    .SYNOPSIS
        The taxonomy file names of the active topic, in manifest order: each camp's taxonomyFile, then the situations file.
    #>
    [CmdletBinding()]
    [OutputType([string[]])]
    param([hashtable]$Manifest)
    if (-not $Manifest) { $Manifest = Get-AITriadTopicManifestForRead }
    $files = [System.Collections.Generic.List[string]]::new()
    foreach ($c in @($Manifest['camps'])) { if ($c['taxonomyFile']) { $files.Add([string]$c['taxonomyFile']) } }
    $sit = $Manifest['situations']
    if ($sit -and $sit['file']) { $files.Add([string]$sit['file']) }
    $files.ToArray()
}

function Get-TopicFileByPrefix {
    <#
    .SYNOPSIS
        For a command that WRITES taxonomy data and routes a node to its file by the node id's prefix: the active topic's prefix -> taxonomy file map (t/1973 slice 12).
    .DESCRIPTION
        Returns an ordered map: each camp's id prefix ('acc') -> its taxonomy file, in manifest order, then (unless -CampsOnly) the situations prefix -> the situations file.
        Strict like Get-TopicPovFileMap, which it builds on: an invalid topic.json refuses (TL t/1973#3), an absent one is the built-in AI pack with one WARN.
    .PARAMETER CampsOnly
        Leave out the situations bucket (the commands that tag POV nodes only).
    .PARAMETER DataRoot
        The data root (default: Get-DataRoot).
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param([switch]$CampsOnly, [string]$DataRoot)
    if (-not $DataRoot) { $DataRoot = Get-DataRoot }
    $Files = Get-TopicPovFileMap -DataRoot $DataRoot
    $Maps = Get-TopicNodePrefixMap -DataRoot $DataRoot
    $Out = [ordered]@{}
    foreach ($Glob in $Maps.PovByGlob.Keys) {
        $Bucket = $Maps.PovByGlob[$Glob]
        if ($CampsOnly -and $Bucket -eq 'situations') { continue }
        if ($Files.Contains($Bucket)) { $Out[$Glob.Substring(0, $Glob.Length - 2)] = $Files[$Bucket] }
    }
    $Out
}

function Get-TopicPovFileMapForRead {
    <#
    .SYNOPSIS
        For a command that only READS taxonomy data: the active topic's camp key -> taxonomy file map, from the lenient manifest read (t/1973 slice 13).
    .DESCRIPTION
        The read-path twin of Get-TopicPovFileMap: the same ordered map (camp keys in manifest order, then 'situations' unless -CampsOnly), but built from
        Get-AITriadTopicManifestForRead, so an absent or invalid topic.json serves the built-in AI pack (with the once-per-process ERROR/WARN record) instead of
        refusing (TL t/1973#3: READ commands continue on the built-in). A command that WRITES must use Get-TopicPovFileMap, never this one.
    .PARAMETER CampsOnly
        Leave out the situations bucket.
    .PARAMETER Manifest
        A manifest already read (default: Get-AITriadTopicManifestForRead).
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param([switch]$CampsOnly, [hashtable]$Manifest)
    if (-not $Manifest) { $Manifest = Get-AITriadTopicManifestForRead }
    $Map = [ordered]@{}
    foreach ($Camp in @($Manifest['camps'])) {
        if ($Camp['key'] -and $Camp['taxonomyFile']) { $Map[[string]$Camp['key']] = [string]$Camp['taxonomyFile'] }
    }
    $Sit = $Manifest['situations']
    if (-not $CampsOnly -and $Sit -and $Sit['file']) { $Map['situations'] = [string]$Sit['file'] }
    $Map
}

function Test-TaxonomyDataPresent {
    <#
    .SYNOPSIS
        For the launchers' "is the data repo there?" check (t/1973 slice 17): true when the active topic's FIRST camp taxonomy file exists in a taxonomy directory.
    .DESCRIPTION
        Replaces the literal 'accelerationist.json' test. The file name comes from the lenient manifest read (Get-TopicPovFileMapForRead -CampsOnly), so an absent or
        invalid topic.json serves the built-in AI pack (file accelerationist.json) and another topic checks its own first camp file. A topic with no camps is "no data".
    .PARAMETER TaxonomyDir
        The taxonomy directory to look in (a launcher may check a data root other than the active one).
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([string]$TaxonomyDir)
    if (-not $TaxonomyDir) { return $false }
    $Files = @((Get-TopicPovFileMapForRead -CampsOnly).Values)
    if ($Files.Count -eq 0 -or -not $Files[0]) { return $false }
    $First = $Files[0]
    return [bool](Test-Path -LiteralPath (Join-Path $TaxonomyDir $First) -ErrorAction SilentlyContinue)
}

function Get-TopicTaxonomyFileTitleMap {
    <#
    .SYNOPSIS
        For a command that READS taxonomy files into a prompt: the active topic's taxonomy file -> section title map (t/1973 slice 15).
    .DESCRIPTION
        Returns an ordered map: each camp's taxonomy file -> the camp's label, in manifest order, then the situations file -> 'Situations' (the manifest names no
        label for the situations bucket, so that title is the platform's own word). Built from Get-AITriadTopicManifestForRead, so an absent or invalid topic.json
        serves the built-in AI pack (TL t/1973#3: reads continue on the built-in).
    .PARAMETER Manifest
        A manifest already read (default: Get-AITriadTopicManifestForRead).
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param([hashtable]$Manifest)
    if (-not $Manifest) { $Manifest = Get-AITriadTopicManifestForRead }
    $Titles = [ordered]@{}
    foreach ($Camp in @($Manifest['camps'])) {
        if ($Camp['taxonomyFile']) { $Titles[[string]$Camp['taxonomyFile']] = [string]$Camp['label'] }
    }
    $Sit = $Manifest['situations']
    if ($Sit -and $Sit['file']) { $Titles[[string]$Sit['file']] = 'Situations' }
    $Titles
}
