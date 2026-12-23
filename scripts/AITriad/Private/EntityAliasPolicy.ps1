# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1411: the alias matching policy of the entity-mention indexer and the claim-entity resolver. ONE data file, lib/entities/aliasPolicy.json, is read by both
# runtimes (this and lib/entities/aliasPolicy.ts), so they cannot drift; aliasPolicyFixtures.json is run by both. Default is the D1 rule (NFC, lowercase,
# whitespace-tolerant, word boundaries). A surface listed in exactCase, or a single-token surface whose lowercase form is in commonWords, is matched EXACT-CASE:
# only the registry's own spelling counts. A surface listed in stop is never matched. maskPatterns (t/1721): regexes applied case-insensitively to the NFC text BEFORE
# scanning; every match becomes the same number of U+0001 characters (offsets and the quote slice, taken from the original text, do not move; U+0001 is neither a word
# character nor in the pinned whitespace set, so no alias can match across or into it). It keeps node ids like 'saf-beliefs-039' from matching the alias SAF.

$script:EntityAliasPolicyCache = $null

function Get-EntityAliasPolicy {
    <#
    .SYNOPSIS
        The alias policy from lib/entities/aliasPolicy.json (cached per file write time). Throws when the file is missing: without it the indexer would
        silently match common words ('capital', 'nature', 'aims') everywhere.
    #>
    [CmdletBinding()]
    param([string]$Path)
    Set-StrictMode -Version Latest
    if (-not $Path) { $Path = Join-Path (Join-Path (Join-Path $script:RepoRoot 'lib') 'entities') 'aliasPolicy.json' }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Read the entity alias policy' -Problem "No alias policy file at $Path." -Location 'EntityAliasPolicy.ps1: Get-EntityAliasPolicy' -NextSteps @('Run from a repo checkout that has lib/entities/aliasPolicy.json (t/1411)', 'Or pass -Path'))
    }
    $stamp = (Get-Item -LiteralPath $Path).LastWriteTimeUtc.Ticks
    if ($script:EntityAliasPolicyCache -and $script:EntityAliasPolicyCache.Path -eq $Path -and $script:EntityAliasPolicyCache.Stamp -eq $stamp) { return $script:EntityAliasPolicyCache.Policy }
    $raw = [System.IO.File]::ReadAllText($Path) | ConvertFrom-Json
    $nfc = { param($list) @($list | ForEach-Object { ([string]$_).Normalize([System.Text.NormalizationForm]::FormC) }) }
    # maskPatterns is optional (t/1721): a policy file without it masks nothing. A pattern that does not compile throws, naming it (never silently skipped).
    $maskPatterns = if ($raw.PSObject.Properties['maskPatterns'] -and $raw.maskPatterns) { @($raw.maskPatterns | ForEach-Object { [string]$_ }) } else { @() }
    $maskRegexes = @(foreach ($mp in $maskPatterns) {
            try { [regex]::new($mp, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase -bor [System.Text.RegularExpressions.RegexOptions]::CultureInvariant) }
            catch { throw (New-ActionableError -AsErrorRecord -Goal 'Read the entity alias policy' -Problem "maskPatterns entry '$mp' is not a valid regex: $($_.Exception.Message)" -Location 'EntityAliasPolicy.ps1: Get-EntityAliasPolicy' -NextSteps @('Fix the pattern in lib/entities/aliasPolicy.json (it must be valid for .NET and JavaScript)')) }
        })
    # needsContext (t/1721): [{ surface, window, words[] }]: a hit of a matcher whose registry surface equals `surface` is dropped unless one of `words` occurs near it.
    $needs = @(if ($raw.PSObject.Properties['needsContext'] -and $raw.needsContext) {
            foreach ($nc in @($raw.needsContext)) {
                [pscustomobject]@{ Surface = ([string]$nc.surface).Normalize([System.Text.NormalizationForm]::FormC); Window = [int]$nc.window; Words = @(@($nc.words) | ForEach-Object { ([string]$_).Normalize([System.Text.NormalizationForm]::FormC).ToLowerInvariant() }) }
            }
        })
    $policy = [pscustomobject]@{ Version = [int]$raw.version; CommonWords = @(& $nfc $raw.commonWords); ExactCase = @(& $nfc $raw.exactCase); Stop = @(& $nfc $raw.stop); MaskPatterns = $maskPatterns; MaskRegexes = $maskRegexes; NeedsContext = $needs }
    $script:EntityAliasPolicyCache = @{ Path = $Path; Stamp = $stamp; Policy = $policy }
    $policy
}

function Get-EntityMaskedText {
    <#
    .SYNOPSIS
        The text with every maskPatterns match replaced by the same number of U+0001 characters (t/1721), so offsets are unchanged. Apply it to the NFC text and scan
        the result; slice the quote from the ORIGINAL text. With no maskPatterns it returns the text as given.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text, $Policy)
    Set-StrictMode -Version Latest
    if ($null -eq $Policy) { $Policy = Get-EntityAliasPolicy }
    $out = $Text
    $rxs = if ($Policy.PSObject.Properties['MaskRegexes']) { @($Policy.MaskRegexes) } else { @() }      # a policy object without the property (a test stub) masks nothing
    foreach ($rx in $rxs) {
        if ($null -eq $rx) { continue }
        $out = $rx.Replace($out, [System.Text.RegularExpressions.MatchEvaluator]{ param($m) [string]::new([char]1, $m.Length) })
    }
    $out
}

function Test-EntityContextOk {
    <#
    .SYNOPSIS
        t/1721 needsContext: $true when the hit may stay. A surface with no needsContext rule always stays. Otherwise some rule word (lowercase substring) must lie fully inside
        [offset - window, offset + length + window) of the lowercased MASKED text, clipped to the text. Apply per hit BEFORE overlap resolution.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([string]$Surface, [Parameter(Mandatory)][int]$Offset, [Parameter(Mandatory)][int]$Length, [Parameter(Mandatory)][AllowEmptyString()][string]$LowerMasked, $Policy)
    Set-StrictMode -Version Latest
    if ($null -eq $Policy) { $Policy = Get-EntityAliasPolicy }
    if (-not $Policy.PSObject.Properties['NeedsContext'] -or -not $Surface) { return $true }
    $nfcSurface = $Surface.Normalize([System.Text.NormalizationForm]::FormC)
    $rules = @($Policy.NeedsContext | Where-Object { $_.Surface -ceq $nfcSurface })
    if ($rules.Count -eq 0) { return $true }
    foreach ($r in $rules) {
        $start = [Math]::Max(0, $Offset - $r.Window)
        $end = [Math]::Min($LowerMasked.Length, $Offset + $Length + $r.Window)
        foreach ($w in $r.Words) {
            if ($w.Length -gt 0 -and $end -gt $start -and $LowerMasked.IndexOf($w, $start, $end - $start, [System.StringComparison]::Ordinal) -ge 0) { return $true }
        }
    }
    $false
}

function Get-EntityAliasMode {
    # insensitive | exact_case | stop, exactly aliasPolicy.ts matchMode().
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Surface, $Policy)
    Set-StrictMode -Version Latest
    if ($null -eq $Policy) { $Policy = Get-EntityAliasPolicy }
    $nfc = $Surface.Normalize([System.Text.NormalizationForm]::FormC).Trim()
    if ($nfc -eq '') { return 'stop' }
    if ($Policy.Stop -ccontains $nfc) { return 'stop' }
    if ($Policy.ExactCase -ccontains $nfc) { return 'exact_case' }
    $tokens = @([regex]::Split($nfc, $script:PinnedWhitespaceClass) | Where-Object { $_ -ne '' })
    if ($tokens.Count -eq 1 -and ($Policy.CommonWords -ccontains $tokens[0].ToLowerInvariant())) { return 'exact_case' }
    'insensitive'
}

function Test-EntityExactCaseAlias {
    <#
    .SYNOPSIS
        t/1920: $true when Surface (the record's name or one alias) is listed in the entity's exact_case_aliases, compared in NFC after a trim; $false for a null or empty list.
        Mirrors lib/entities/exactCaseAliases.ts isExactCaseAlias.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Surface, [AllowNull()][string[]]$ExactCaseAliases)
    Set-StrictMode -Version Latest
    if ($null -eq $ExactCaseAliases -or @($ExactCaseAliases).Count -eq 0) { return $false }
    $s = $Surface.Normalize([System.Text.NormalizationForm]::FormC).Trim()
    # ordinal, not -ceq: PowerShell's -ceq is culture-aware and treats canonically equivalent strings as equal, so the explicit NFC above would not be what decides
    foreach ($a in @($ExactCaseAliases)) { if ($null -ne $a -and [string]::Equals($a.Normalize([System.Text.NormalizationForm]::FormC).Trim(), $s, [System.StringComparison]::Ordinal)) { return $true } }
    $false
}

function New-EntityAliasMatcher {
    <#
    .SYNOPSIS
        { Mode; Regex } for one surface, or $null for a stop surface or one that normalises to nothing. insensitive: the D1-normalised surface, matched against
        the NFC + lowercased text. exact_case: the NFC tokens as written, matched against the NFC text. Both tolerate any run of the pinned whitespace
        set between tokens and need a word boundary on each side. The caller picks the haystack by Mode.
        t/1920: -ExactCaseAliases is the entity's exact_case_aliases (its own name or aliases that match only as written, NFC, case for case, whatever the general
        policy says). A listed surface that the policy would match case-insensitively becomes exact_case; a stop surface stays stop (the stop list still wins); absent or
        empty changes nothing. Mirrors lib/entities/exactCaseAliases.ts isExactCaseAlias.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Surface, $Policy, [AllowNull()][string[]]$ExactCaseAliases)
    Set-StrictMode -Version Latest
    $mode = Get-EntityAliasMode -Surface $Surface -Policy $Policy
    if ($mode -eq 'stop') { return $null }
    if ($mode -eq 'insensitive' -and (Test-EntityExactCaseAlias -Surface $Surface -ExactCaseAliases $ExactCaseAliases)) { $mode = 'exact_case' }
    $norm = if ($mode -eq 'insensitive') { Get-NormalizedName -Name $Surface } else { $Surface.Normalize([System.Text.NormalizationForm]::FormC).Trim() }
    if (-not $norm) { return $null }
    $tokens = @([regex]::Split($norm, $script:PinnedWhitespaceClass) | Where-Object { $_ -ne '' })
    if ($tokens.Count -eq 0) { return $null }
    $pattern = (($tokens | ForEach-Object { [regex]::Escape($_) }) -join "$script:PinnedWhitespaceClass+")
    # Key (t/3028): the surface's first word. The pattern can only match a text that holds it as a whole word; '' for a surface with no word character.
    [pscustomobject]@{ Mode = $mode; Regex = [regex]::new("(?<!\w)$pattern(?!\w)"); Key = [regex]::Match($norm, '\w+').Value }
}
