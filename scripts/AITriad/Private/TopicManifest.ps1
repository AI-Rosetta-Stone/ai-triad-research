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

function Test-TopicReservedDeviceName {
    # True when any '/'-separated segment has a Windows device name as its stem (the part before the first '.', any case). Mirrors hasReservedDeviceName in lib/topic/schema.ts.
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$PackPath)
    foreach ($Segment in $PackPath.Split('/')) {
        if (($Segment.Split('.')[0]) -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])\z') { return $true }
    }
    return $false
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
    foreach ($i in @(Get-TopicDuplicateIndex @($Files | ForEach-Object { ([string]$_.Name).ToLowerInvariant() }))) {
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
    foreach ($i in @(Get-TopicDuplicateIndex @($Paths | ForEach-Object { ([string]$_.P).ToLowerInvariant() }))) {
        $Out.Add((ConvertTo-TopicIssue 'path_duplicate' $Paths[$i].Path "pack path '$($Paths[$i].P)' is used twice"))
    }
    # Windows device names (t/2144): a segment whose stem (before the first '.', any case) is con, prn, aux, nul, com1-9 or lpt1-9 does not name a file.
    $Named = [System.Collections.Generic.List[object]]::new()
    foreach ($F in $Files) { $Named.Add(@{ P = $F.Name; Path = $F.Path }) }
    foreach ($X in $Paths) { $Named.Add(@{ P = $X.P; Path = $X.Path }) }
    if ($Manifest['topic'].ContainsKey('taxonomyDir')) { $Named.Add(@{ P = $Manifest['topic']['taxonomyDir']; Path = 'topic.taxonomyDir' }) }
    foreach ($X in $Named) {
        if (Test-TopicReservedDeviceName ([string]$X.P)) {
            $Out.Add((ConvertTo-TopicIssue 'path_reserved_name' $X.Path "'$($X.P)' has a Windows device name (con, prn, aux, nul, com1-9, lpt1-9) as a path segment"))
        }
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
        camp_prefix_reserved, path_duplicate, path_reserved_name, variant_id_duplicate.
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

    # A missing schema is an INSTALL defect, never the pack's: refuse it as one (t/2124), with a code that Get-AITriadTopicManifestForRead does not turn into "topic.json is invalid".
    if (-not (Test-Path -LiteralPath $SchemaPath -PathType Leaf)) {
        $Rec = New-ActionableError -AsErrorRecord -Goal 'Validate the topic manifest' `
            -Problem "The topic schema file is missing from this installation: $SchemaPath. This is not a problem with topic.json." -Location 'Test-TopicManifest' `
            -NextSteps @('Reinstall AITriad, or rebuild the package with scripts/Build-Module.ps1 (it bundles taxonomy/schemas/topic.schema.json)')
        $Rec.Exception.Data['TopicCode'] = 'install_file_missing'
        throw $Rec
    }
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
    # The cache stamp of a topic.json path: size and write time, or 'absent'.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Path)
    if (Test-Path -LiteralPath $Path -PathType Leaf) { $i = Get-Item -LiteralPath $Path; return "$($i.Length)|$($i.LastWriteTimeUtc.Ticks)" }
    'absent'
}

$script:TopicNodePrefixCache = @{}

function Get-TopicNodePrefixMap {
    <#
    .SYNOPSIS
        The id-prefix maps of the active topic, from its manifest (t/1973 slice 2): the camps in manifest order, then the situations.
    .DESCRIPTION
        Returns @{ PovByGlob; PrefixByPov; CampKeys }. CampKeys is the camp keys in manifest order (t/1973 slice 4, the ValidateSet generator). PovByGlob is an ordered map '<prefix>-*' -> bucket name (a camp's key, or 'situations'
        for the situations prefix), the form Get-ClaimNodePov and Get-POVSummaryNodePov match with -like. PrefixByPov maps a camp key
        to '<prefix>-' (camps only; the situations bucket is not a POV scope), case-insensitive like the literal hashtable it replaces.
        Built from Get-AITriadTopicManifestForRead (so an absent or invalid topic.json is the built-in AI pack) and cached per
        topic.json path and file state, because the callers run once per node id. The result is shared: callers must not edit it.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([string]$DataRoot)
    if (-not $DataRoot) { $DataRoot = Get-DataRoot }
    $Path = Join-Path $DataRoot 'topic.json'
    $Stamp = Get-TopicManifestFileStamp -Path $Path
    $Hit = $script:TopicNodePrefixCache[$Path]
    if ($Hit -and $Hit.Stamp -eq $Stamp) { return $Hit.Maps }
    $Manifest = Get-AITriadTopicManifestForRead -DataRoot $DataRoot
    $PovByGlob = [ordered]@{}
    $PrefixByPov = @{}
    $CampKeys = [System.Collections.Generic.List[string]]::new()
    foreach ($Camp in @($Manifest['camps'])) {
        if (-not $Camp['prefix'] -or -not $Camp['key']) { continue }
        $CampKeys.Add([string]$Camp['key'])
        $PovByGlob["$($Camp['prefix'])-*"] = [string]$Camp['key']
        $PrefixByPov[[string]$Camp['key']] = "$($Camp['prefix'])-"
    }
    $Sit = $Manifest['situations']
    if ($Sit -and $Sit['prefix']) { $PovByGlob["$($Sit['prefix'])-*"] = 'situations' }
    $Maps = @{ PovByGlob = $PovByGlob; PrefixByPov = $PrefixByPov; CampKeys = @($CampKeys) }
    $script:TopicNodePrefixCache[$Path] = @{ Stamp = $Stamp; Maps = $Maps }
    $Maps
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
        foreach ($w in @($Warn)) { if ($script:TopicManifestReadWarned.Add("$Key|$w")) { Write-Warning ([string]$w) } }
    }
    catch {
        $Msg = $_.Exception.Message
        $Code = if ($_.Exception.Data.Contains('TopicCode')) { [string]$_.Exception.Data['TopicCode'] } else { 'unreadable' }
        # A file this INSTALLATION should carry is missing (the topic schema, the built-in manifest): that is not the pack's fault, so it is not softened into "topic.json is invalid" (t/2124).
        if ($Code -eq 'install_file_missing' -or ($_.TargetObject -is [System.Collections.IDictionary] -and "$($_.TargetObject['ErrorType'])" -eq 'install_file_missing')) { throw }
        if ($script:TopicManifestReadWarned.Add("$Key|invalid")) {
            Write-Warning "ERROR: topic.json at '$Path' is invalid [$Code]; this read uses the built-in AI topic manifest. $(($Msg -split "`n" | Where-Object { $_ -match 'Error:|Problem' } | Select-Object -First 1))".TrimEnd()
        }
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
