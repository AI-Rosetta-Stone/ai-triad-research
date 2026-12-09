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
    $policy = [pscustomobject]@{ Version = [int]$raw.version; CommonWords = @(& $nfc $raw.commonWords); ExactCase = @(& $nfc $raw.exactCase); Stop = @(& $nfc $raw.stop); MaskPatterns = $maskPatterns; MaskRegexes = $maskRegexes }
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

function New-EntityAliasMatcher {
    <#
    .SYNOPSIS
        { Mode; Regex } for one surface, or $null for a stop surface or one that normalises to nothing. insensitive: the D1-normalised surface, matched against
        the NFC + lowercased text. exact_case: the NFC tokens as written, matched against the NFC text. Both tolerate any run of the pinned whitespace
        set between tokens and need a word boundary on each side. The caller picks the haystack by Mode.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Surface, $Policy)
    Set-StrictMode -Version Latest
    $mode = Get-EntityAliasMode -Surface $Surface -Policy $Policy
    if ($mode -eq 'stop') { return $null }
    $norm = if ($mode -eq 'insensitive') { Get-NormalizedName -Name $Surface } else { $Surface.Normalize([System.Text.NormalizationForm]::FormC).Trim() }
    if (-not $norm) { return $null }
    $tokens = @([regex]::Split($norm, $script:PinnedWhitespaceClass) | Where-Object { $_ -ne '' })
    if ($tokens.Count -eq 0) { return $null }
    $pattern = (($tokens | ForEach-Object { [regex]::Escape($_) }) -join "$script:PinnedWhitespaceClass+")
    [pscustomobject]@{ Mode = $mode; Regex = [regex]::new("(?<!\w)$pattern(?!\w)") }
}
