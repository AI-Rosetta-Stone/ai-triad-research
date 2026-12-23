# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# UsageID registry loader + template renderer (t/1261).
# Dot-sourced by AITriad.psm1 — do NOT export.
#
# PS mirror of the TypeScript lib/ai-client/usageRegistry.ts (t/1259/t/1260).
# Reads ai-usages.json at the code repo root, resolves _extends chains, and
# renders {{var}} templates. Consumers pass a UsageID + values hashtable and
# get back a resolved parameter bag suitable for splatting to Invoke-AIApi.

$script:UsageRegistryCache          = $null
$script:UsageRegistryCacheTimestamp = $null
$script:UsageRegistryCachePath      = $null

function Get-UsageRegistryPath {
    [CmdletBinding()]
    [OutputType([string])]
    param()
    $root = Get-CodeRoot
    return Join-Path $root 'ai-usages.json'
}

function Get-UsageRegistry {
    <#
    .SYNOPSIS
        Loads (or returns cached) ai-usages.json content as a PSCustomObject.
    .DESCRIPTION
        Reads $repoRoot/ai-usages.json, caches parsed structure. Invalidates
        on file mtime change. Returns the raw parsed object; consumers should
        use Get-UsageConfig for per-id lookup with _extends resolution.
    .PARAMETER Force
        Bypass the cache and re-read from disk.
    .PARAMETER Path
        Override the source file path. Defaults to repo-root/ai-usages.json.
    #>
    [CmdletBinding()]
    param(
        [switch]$Force,
        [string]$Path
    )
    Set-StrictMode -Version Latest

    if ($Path) { $p = $Path } else { $p = Get-UsageRegistryPath }

    if (-not (Test-Path $p)) {
        throw (New-ActionableError -PassThru `
            -Goal 'Load ai-usages registry' `
            -Problem "ai-usages.json not found at $p" `
            -Location 'Get-UsageRegistry' `
            -NextSteps @(
                'Verify the code repo root contains ai-usages.json',
                'Check Get-CodeRoot resolves the expected path',
                'Restore ai-usages.json from git if the file was deleted'
            ))
    }

    $mtime = (Get-Item $p).LastWriteTimeUtc
    if (-not $Force -and $script:UsageRegistryCache -and $script:UsageRegistryCacheTimestamp -eq $mtime -and $script:UsageRegistryCachePath -eq $p) {
        return $script:UsageRegistryCache
    }
    try {
        $raw = Get-Content -Raw -Path $p -Encoding utf8
        $parsed = $raw | ConvertFrom-Json
    } catch {
        throw (New-ActionableError -PassThru `
            -Goal 'Parse ai-usages registry' `
            -Problem "Failed to parse ai-usages.json: $($_.Exception.Message)" `
            -Location 'Get-UsageRegistry' `
            -NextSteps @(
                'Validate JSON with: Get-Content ai-usages.json | ConvertFrom-Json',
                'Check for trailing commas or unbalanced brackets'
            ))
    }
    $script:UsageRegistryCache          = $parsed
    $script:UsageRegistryCacheTimestamp = $mtime
    $script:UsageRegistryCachePath      = $p
    return $parsed
}

function Clear-UsageRegistryCache {
    [CmdletBinding()]
    param()
    $script:UsageRegistryCache          = $null
    $script:UsageRegistryCacheTimestamp = $null
    $script:UsageRegistryCachePath      = $null
}

function Get-UsageConfig {
    <#
    .SYNOPSIS
        Resolves a UsageID to its fully-materialized config with _extends chain applied.
    .DESCRIPTION
        Walks the _extends chain (single-level per convention — cycles refused
        with an ActionableError). Child fields override parent fields. Skips
        the top-level _schema_version and _doc keys.

        Returns a hashtable with keys matching the on-disk schema (model,
        temperature, maxTokens, timeoutMs, jsonMode, responseSchema,
        systemMessage, systemMessageTemplate, message, messageTemplate,
        tools, tags, description).
    .PARAMETER UsageId
        The usage identifier (e.g., 'enrichment.metadata-extraction').
    .PARAMETER Registry
        Optional pre-loaded registry (from Get-UsageRegistry). Loaded lazily otherwise.
    #>
    [CmdletBinding()]
    [OutputType([hashtable])]
    param(
        [Parameter(Mandatory)]
        [ValidateNotNullOrEmpty()]
        [string]$UsageId,

        [object]$Registry,

        # The topic's manifest (default: the AI pack's context, Get-AITriadTopicContext) and its campWorldview wording slot, for the placeholders (t/2768).
        [System.Collections.IDictionary]$Manifest,
        [System.Collections.IDictionary]$CampWorldview
    )
    Set-StrictMode -Version Latest

    if (-not $Registry) { $Registry = Get-UsageRegistry }
    if (-not $Registry.PSObject.Properties[$UsageId]) {
        throw (New-ActionableError -PassThru `
            -Goal 'Resolve usage config' `
            -Problem "UsageID '$UsageId' not found in ai-usages.json" `
            -Location 'Get-UsageConfig' `
            -NextSteps @(
                'Check spelling: Invoke-AIByUsage tab-completes UsageIDs',
                'List available usages with: (Get-UsageRegistry).PSObject.Properties.Name | Where-Object { $_ -notmatch ''^_'' }',
                "Add a new entry to ai-usages.json for '$UsageId'"
            ))
    }

    # Walk _extends chain. Guard against cycles with a bounded depth + visited set.
    $chain = [System.Collections.Generic.List[string]]::new()
    $visited = [System.Collections.Generic.HashSet[string]]::new()
    $cursor = $UsageId
    $max = 8
    while ($cursor -and $chain.Count -lt $max) {
        if (-not $visited.Add($cursor)) {
            throw (New-ActionableError -PassThru `
                -Goal 'Resolve usage config' `
                -Problem "_extends cycle detected: $($chain -join ' → ') → $cursor" `
                -Location 'Get-UsageConfig' `
                -NextSteps @("Break the cycle in ai-usages.json — remove _extends from one of the entries"))
        }
        $chain.Add($cursor)
        $node = $Registry.$cursor
        if ($node.PSObject.Properties['_extends']) {
            $cursor = [string]$node._extends
        } else {
            $cursor = $null
        }
    }
    if ($chain.Count -ge $max) {
        throw (New-ActionableError -PassThru `
            -Goal 'Resolve usage config' `
            -Problem "_extends chain exceeded max depth ($max)" `
            -Location 'Get-UsageConfig' `
            -NextSteps @('Flatten the extends chain in ai-usages.json'))
    }

    # Merge parent → child. Iterate from the deepest ancestor down so children override.
    $merged = @{}
    for ($i = $chain.Count - 1; $i -ge 0; $i--) {
        $entry = $Registry.($chain[$i])
        foreach ($prop in $entry.PSObject.Properties) {
            if ($prop.Name -eq '_extends') { continue }
            $merged[$prop.Name] = $prop.Value
        }
    }
    # t/2768: the camp tokens and the schema's $perCamp / $campKeys come from the topic's manifest (the AI pack's three camps give back today's entry byte for byte).
    if (-not $Manifest) {
        $context = Get-AITriadTopicContext
        $Manifest = $context.Manifest
        if (Test-UsageTopicToken -Config $merged) {
            # An invalid topic.json gives the built-in AI pack's manifest: a camp usage must not be filled from another topic's camps.
            if (-not $context.IsValid) {
                throw (New-ActionableError -PassThru -Goal "Resolve usage '$UsageId' for the active topic" `
                    -Problem "The topic pack is not valid: $($context.ValidityProblem)" -Location 'Get-UsageConfig' `
                    -NextSteps @("Fix topic.json in the data root, then check it with Test-TopicManifest"))
            }
            if (-not $CampWorldview) { $CampWorldview = Get-UsagePackCampWorldview -Manifest $Manifest -PackRoot $context.PackRoot }
        }
    }
    return (Resolve-UsagePlaceholder -Config $merged -Manifest $Manifest -CampWorldview $CampWorldview)
}

function Convert-UsageTemplate {
    <#
    .SYNOPSIS
        Renders a template string by substituting {{key}} placeholders from a values hashtable.
    .DESCRIPTION
        Missing placeholders throw an ActionableError so silent no-op substitution
        can't hide bugs. Empty template returns empty string. Non-string values
        are coerced via [string].
    .PARAMETER Template
        The template string with {{var}} placeholders.
    .PARAMETER Values
        Hashtable mapping placeholder names to values.
    .PARAMETER UsageIdContext
        Optional UsageID for improved error context.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [AllowNull()]
        [AllowEmptyString()]
        [string]$Template,

        [Parameter(Mandatory)]
        [hashtable]$Values,

        [string]$UsageIdContext = ''
    )
    Set-StrictMode -Version Latest

    if ([string]::IsNullOrEmpty($Template)) { return '' }

    $placeholders = [regex]::Matches($Template, '\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}')
    $missing = [System.Collections.Generic.List[string]]::new()
    foreach ($m in $placeholders) {
        $name = $m.Groups[1].Value
        if (-not $Values.ContainsKey($name)) {
            if (-not $missing.Contains($name)) { $missing.Add($name) }
        }
    }
    if ($missing.Count -gt 0) {
        $ctx = if ($UsageIdContext) { " for UsageID '$UsageIdContext'" } else { '' }
        throw (New-ActionableError -PassThru `
            -Goal 'Render usage template' `
            -Problem "Missing template value(s)${ctx}: $($missing -join ', ')" `
            -Location 'Convert-UsageTemplate' `
            -NextSteps @(
                'Add the missing keys to the -Values hashtable passed to Invoke-AIByUsage',
                'Or update ai-usages.json to remove the unused placeholder(s)'
            ))
    }

    return [regex]::Replace($Template, '\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}', {
        param($m)
        $name = $m.Groups[1].Value
        return [string]$Values[$name]
    })
}

# ── Placeholders from the topic (t/2756 contract, t/2768 reader) ─────────────────────────────────────────────────────────────────────────────────
# ai-usages.json carries {{camps.*}} / {{domainPhrase*}} tokens in systemMessage and $perCamp / $campKeys in a responseSchema instead of the AI camps. The reference
# resolver is tests/fixtures/ai-usages/resolve-reference.mjs and the byte-equal target is tests/fixtures/ai-usages/ai-topic-golden.json; this is its PowerShell twin.
# Only tokens starting {{camps. or {{domainPhrase are resolved (an unknown one of those is an error); every other {{name}} is a runtime variable and is left alone.

# The built-in AI topic's per-camp worldview phrases, used when its pack has no campWorldview slot (Shared Lib's BUILTIN_AI_CAMP_WORLDVIEW). Pinned to the golden by a test.
$script:BuiltinAiCampWorldview = [ordered]@{
    accelerationist = 'capability growth, scaling, transformative upside'
    safetyist       = 'alignment, catastrophic/existential risk, deployment caution'
    skeptic         = 'immediate harms, institutional capture, labor/bias, accountability'
}

function ConvertTo-UsageCountWord {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][int]$Count)
    $Words = 'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'
    if ($Count -ge 0 -and $Count -lt $Words.Count) { $Words[$Count] } else { [string]$Count }
}

function Get-UsageCampWorldviewText {
    # ` (key: text; key: text; ...)` for the topic: the pack's slot, else (non-AI) the camps' manifest descriptions with one WARN, else (the built-in AI topic) the built-in text.
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest,
        [System.Collections.IDictionary]$CampWorldview,
        [string]$BuiltinTopicId = 'ai-policy'
    )
    $TopicId = [string]$Manifest['topic']['id']
    $Camps = @($Manifest['camps'])
    $Pairs = [System.Collections.Generic.List[object]]::new()
    $Source = if ($CampWorldview) { 'slot' } elseif ($TopicId -ceq $BuiltinTopicId) { 'builtin' } else { 'descriptions' }
    if ($Source -eq 'descriptions') { Write-Warning "campWorldview absent for ${TopicId}; camp descriptions used" }
    foreach ($C in $Camps) {
        $Key = [string]$C['key']
        $Text = switch ($Source) {
            'slot'         { if ($CampWorldview.Contains($Key)) { $CampWorldview[$Key] } else { $null } }
            'builtin'      { if ($script:BuiltinAiCampWorldview.Contains($Key)) { $script:BuiltinAiCampWorldview[$Key] } else { $null } }
            'descriptions' { if ($C.Contains('description')) { $C['description'] } else { $null } }
        }
        if ($Text -isnot [string] -or [string]::IsNullOrWhiteSpace($Text)) {
            throw (New-ActionableError -PassThru -Goal 'Resolve {{camps.worldviews}} in a usage' `
                -Problem "Camp '$Key' of topic $TopicId has neither campWorldview text nor a description." -Location 'Get-UsageCampWorldviewText' `
                -NextSteps @("Add '$Key' to the pack's campWorldview wording slot", "Or give the camp a description in topic.json"))
        }
        $Pairs.Add("${Key}: $Text")
    }
    " ($($Pairs -join '; '))"
}

function Test-UsageTopicToken {
    # Does this usage take anything from the topic (a {{camps.*}} / {{domainPhrase*}} token, or $perCamp / $campKeys)?
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][hashtable]$Config)
    if ($Config.ContainsKey('systemMessage') -and ([string]$Config['systemMessage']) -match '\{\{\s*(camps\.|domainPhrase)') { return $true }
    $Config.ContainsKey('responseSchema') -and $null -ne $Config['responseSchema'] -and (ConvertTo-Json $Config['responseSchema'] -Depth 30) -match '\$(perCamp|campKeys)'
}

function Get-UsagePackCampWorldview {
    # The pack's campWorldview wording slot (the file named by topic.framing.examples), or $null: no file, no slot, or a slot that does not cover every camp.
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Manifest, [Parameter(Mandatory)][string]$PackRoot)
    $Framing = $Manifest['topic']['framing']
    if (-not ($Framing.Contains('examples') -and $Framing['examples'])) { return $null }
    $Path = Join-Path $PackRoot ([string]$Framing['examples'])
    try {
        if (-not (Test-Path -LiteralPath $Path)) { Write-Warning "PACK_CONTENT_UNREADABLE kind=wording topic=$($Manifest['topic']['id']): wording file '$Path' is named by the manifest but absent"; return $null }
        $Wording = Get-Content -Raw -LiteralPath $Path -Encoding utf8 | ConvertFrom-Json -AsHashtable -Depth 30
    }
    catch {
        Write-Warning "PACK_CONTENT_UNREADABLE kind=wording topic=$($Manifest['topic']['id']): wording file '$Path' could not be read: $($_.Exception.Message)"
        return $null
    }
    # The file is { wordingFormat, slots }, as the TypeScript reader takes it (lib/topic/wording.ts).
    if ($Wording -isnot [System.Collections.IDictionary] -or -not $Wording.Contains('wordingFormat') -or $Wording['wordingFormat'] -ne 1 -or
        -not $Wording.Contains('slots') -or $Wording['slots'] -isnot [System.Collections.IDictionary]) {
        Write-Warning "PACK_CONTENT_UNREADABLE kind=wording topic=$($Manifest['topic']['id']): wording file '$Path' is not a wordingFormat 1 file with a 'slots' object"
        return $null
    }
    if (-not $Wording['slots'].Contains('campWorldview')) { return $null }
    $Slot = $Wording['slots']['campWorldview']
    foreach ($C in @($Manifest['camps'])) {
        if ($Slot -isnot [System.Collections.IDictionary] -or -not $Slot.Contains([string]$C['key']) -or $Slot[[string]$C['key']] -isnot [string] -or [string]::IsNullOrWhiteSpace($Slot[[string]$C['key']])) {
            Write-Warning "wording slot 'campWorldview' of topic $($Manifest['topic']['id']) does not give text for every camp; ignored"
            return $null
        }
    }
    $Slot
}

function Resolve-UsageText {
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowEmptyString()][string]$Text, [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest, [System.Collections.IDictionary]$CampWorldview)
    $Camps = @($Manifest['camps']); $Keys = @($Camps | ForEach-Object { [string]$_['key'] })
    [regex]::Replace($Text, '\{\{((?:camps\.|domainPhrase)[^}|]*)((?:\|[a-z]+)*)\}\}', {
        param($M)
        $Name = $M.Groups[1].Value
        $Out = switch ($Name) {
            'camps.keys'       { $Keys -join ', ' }
            'camps.count'      { ConvertTo-UsageCountWord -Count $Keys.Count }
            'camps.count*3'    { ConvertTo-UsageCountWord -Count ($Keys.Count * 3) }
            'camps.worldviews' { Get-UsageCampWorldviewText -Manifest $Manifest -CampWorldview $CampWorldview }
            'domainPhrase'     { [string]$Manifest['topic']['framing']['domainPhrase'] }
            default { throw (New-ActionableError -PassThru -Goal 'Resolve a usage placeholder' -Problem "Unknown token {{$Name}}" -Location 'Resolve-UsageText' -NextSteps @('Use one of camps.keys, camps.count, camps.count*3, camps.worldviews, domainPhrase')) }
        }
        $Filters = if ($M.Groups[2].Value) { $M.Groups[2].Value.Substring(1).Split('|') } else { @() }
        foreach ($F in $Filters) {
            if ($F -eq 'hyphen') { $Out = [regex]::Replace($Out, '\s+', '-') }
            elseif ($F -eq 'indef') { $Out = "$(if ($Out -match '^[aeiouAEIOU]') { 'an' } else { 'a' }) $Out" }
            else { throw (New-ActionableError -PassThru -Goal 'Resolve a usage placeholder' -Problem "Unknown filter '$F' on {{$Name}}" -Location 'Resolve-UsageText' -NextSteps @('Use the hyphen or indef filter')) }
        }
        $Out
    })
}

function Resolve-UsageSchema {
    # Expands "$perCamp" (one property per camp, in manifest order, at its position) and "$campKeys" (the camp keys, in place) in a responseSchema (a parsed JSON tree).
    [CmdletBinding()]
    param([AllowNull()]$Node, [Parameter(Mandatory)][string[]]$Keys)
    if ($null -eq $Node -or $Node -is [string] -or $Node -is [ValueType]) { return $Node }
    if ($Node -is [System.Collections.IList]) {
        $Items = [System.Collections.Generic.List[object]]::new()
        foreach ($V in $Node) { if ($V -is [string] -and $V -ceq '$campKeys') { foreach ($K in $Keys) { $Items.Add($K) } } else { $Items.Add((Resolve-UsageSchema -Node $V -Keys $Keys)) } }
        return , $Items.ToArray()
    }
    $Out = [ordered]@{}
    foreach ($P in $Node.PSObject.Properties) {
        if ($P.Name -ceq 'properties' -and $P.Value -is [pscustomobject] -and $P.Value.PSObject.Properties['$perCamp']) {
            $Props = [ordered]@{}
            foreach ($Q in $P.Value.PSObject.Properties) {
                if ($Q.Name -ceq '$perCamp') { foreach ($K in $Keys) { $Props[$K] = Resolve-UsageSchema -Node (ConvertFrom-Json (ConvertTo-Json $Q.Value -Depth 30)) -Keys $Keys } }
                else { $Props[$Q.Name] = Resolve-UsageSchema -Node $Q.Value -Keys $Keys }
            }
            $Out[$P.Name] = [pscustomobject]$Props
        } else { $Out[$P.Name] = Resolve-UsageSchema -Node $P.Value -Keys $Keys }
    }
    [pscustomobject]$Out
}

function Resolve-UsagePlaceholder {
    # The resolved usage config: systemMessage tokens and the responseSchema's $perCamp / $campKeys expanded; everything else untouched.
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([Parameter(Mandatory)][hashtable]$Config, [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest, [System.Collections.IDictionary]$CampWorldview)
    $Out = @{}; foreach ($K in $Config.Keys) { $Out[$K] = $Config[$K] }
    if ($Out.ContainsKey('systemMessage') -and $Out['systemMessage'] -is [string]) { $Out['systemMessage'] = Resolve-UsageText -Text $Out['systemMessage'] -Manifest $Manifest -CampWorldview $CampWorldview }
    if ($Out.ContainsKey('responseSchema') -and $null -ne $Out['responseSchema']) {
        $Keys = [string[]]@(@($Manifest['camps']) | ForEach-Object { [string]$_['key'] })
        $Out['responseSchema'] = Resolve-UsageSchema -Node $Out['responseSchema'] -Keys $Keys
    }
    $Out
}
