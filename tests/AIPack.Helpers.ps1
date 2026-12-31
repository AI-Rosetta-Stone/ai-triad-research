# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2802 (phase 4 B, rules 1 and 2): a Pester test that needs the AI topic's real data carries the tag 'ai-pack'. The platform run excludes the tag and fetches no
# AI data; the 'AI pack compatibility' job selects it and sets AI_TRIAD_REQUIRE_DATA=1. Dot-source this file in BeforeAll (or BeforeDiscovery for Test-AIPackData).
#
#   AI_TRIAD_REQUIRE_DATA   '1' = strict: a tagged test that finds no AI data FAILS (an error naming the tag and the file).
#                           unset or '0' = lenient: it is SKIPPED, with a reason that names the tag.
#                           anything else is an error, so a typo ('true', 'yes') can never turn strict into lenient.
#   "Has the data"          the data root, resolved as the code resolves it (AI_TRIAD_DATA_ROOT, else .aitriad.json data_root, else the sibling ai-triad-data), holds
#                           taxonomy/Origin/accelerationist.json (the guard the old per-file -Skip:(-not $HasDataRepo) used). Same meaning as Shared Lib's vitest helper.
#
#   Test-AIPackData      $true when the data is there
#   Get-AIPackRequireMode  $true (strict) / $false (lenient); throws on an unknown value
#   Use-AIPackData       inside an It: returns the data root, or (lenient) marks the test skipped and returns $null, or (strict) throws
#   Assert-AIPackData    in BeforeAll: throws when strict and the data is missing; returns whether the data is there
#   Confirm-AIPackExpectation  (t/3845) a statement that only describes the data: warns when it does not hold, never fails

# Use the module's standalone resolver verbatim: relative data paths anchor at the main
# checkout, not at a nested worktree (t/3869). No AITriad module import is needed.
. (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Public' 'Get-WorktreeMainRoot.ps1')

function Get-AIPackRequireMode {
    [CmdletBinding()]
    [OutputType([bool])]
    param()
    $v = $env:AI_TRIAD_REQUIRE_DATA
    if ([string]::IsNullOrEmpty($v) -or $v -eq '0') { return $false }
    if ($v -eq '1') { return $true }
    throw "AI_TRIAD_REQUIRE_DATA is '$v'. Allowed values: '1' (strict: a test that needs the AI data fails without it), '0' or unset (lenient: it is skipped). Fix the variable (t/2802)."
}

function Resolve-AIPackDataRoot {
    [CmdletBinding()]
    [OutputType([string])]
    param([string]$CheckoutRoot = '')
    if (-not [string]::IsNullOrWhiteSpace($env:AI_TRIAD_DATA_ROOT)) { return $env:AI_TRIAD_DATA_ROOT }
    if ([string]::IsNullOrWhiteSpace($CheckoutRoot)) { $CheckoutRoot = Join-Path $PSScriptRoot '..' }
    $CheckoutRoot = [System.IO.Path]::GetFullPath($CheckoutRoot)
    $mainRoot = Get-WorktreeMainRoot -Path $CheckoutRoot
    $anchor = if ($mainRoot) { [System.IO.Path]::GetFullPath($mainRoot) } else { $CheckoutRoot }
    $cfgPath = Join-Path $CheckoutRoot '.aitriad.json'
    if (Test-Path -LiteralPath $cfgPath) {
        try {
            $cfg = Get-Content -Raw -LiteralPath $cfgPath | ConvertFrom-Json
            if ($cfg.PSObject.Properties['data_root'] -and $cfg.data_root) {
                if ([System.IO.Path]::IsPathRooted($cfg.data_root)) { return [System.IO.Path]::GetFullPath($cfg.data_root) }
                return [System.IO.Path]::GetFullPath((Join-Path $anchor $cfg.data_root))
            }
        } catch { Write-Warning "AIPack.Helpers: could not read .aitriad.json ($($_.Exception.Message)); using the sibling ai-triad-data." }
    }
    return [System.IO.Path]::GetFullPath((Join-Path $anchor '..' 'ai-triad-data'))
}

function Test-AIPackData {
    [CmdletBinding()]
    [OutputType([bool])]
    param()
    $root = Resolve-AIPackDataRoot
    return (Test-Path -LiteralPath (Join-Path $root 'taxonomy' 'Origin' 'accelerationist.json'))
}

function Assert-AIPackData {
    [CmdletBinding()]
    [OutputType([bool])]
    param([string]$TestFile = '')
    $strict = Get-AIPackRequireMode
    $has = Test-AIPackData
    if (-not $has -and $strict) {
        throw "A test tagged 'ai-pack'$(if ($TestFile) { " ($TestFile)" }) needs the AI data, and none was found at '$(Resolve-AIPackDataRoot)' (expected taxonomy/Origin/accelerationist.json). AI_TRIAD_REQUIRE_DATA=1 makes this a failure. Check out ai-triad-data, or set AI_TRIAD_DATA_ROOT (t/2802)."
    }
    return $has
}

function Use-AIPackData {
    [CmdletBinding()]
    param()
    if (Assert-AIPackData) { return (Resolve-AIPackDataRoot) }
    Set-ItResult -Skipped -Because "needs the AI pack data (tag 'ai-pack'; set AI_TRIAD_REQUIRE_DATA=1 to fail instead of skip)"
    return $null
}

function Confirm-AIPackExpectation {
    <#
    .SYNOPSIS
        t/3845: for what only DESCRIBES the AI data (named organizations, counts). Unmet: a warning in the log and a GitHub annotation; the test still
        passes. Never use it for a load, schema or reference check, and read the data outside it so a read error still fails.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][bool]$Met, [Parameter(Mandatory)][string]$What)
    if ($Met) { return }
    Write-Warning "ai-pack data expectation not met: $What"
    Write-Host "::warning title=ai-pack data::$($What -replace '%', '%25' -replace '\r', '%0D' -replace '\n', '%0A')"
}

function Get-AIPackUntaggedFile {
    <#
    .SYNOPSIS
        The test files that reach the REAL data root without the 'ai-pack' tag and without isolating it (t/2802 rule 3). Names only, sorted.
    .DESCRIPTION
        A file reaches the real data root when it names ai-triad-data or .aitriad.json, or imports AITriad/RosettaStone and reads the taxonomy
        (a data-path function or taxonomy/Origin). It is excused by the tag 'ai-pack', by Enter-IsolatedDataRoot (the t/2238 helper), or by pointing
        AI_TRIAD_DATA_ROOT somewhere itself. A heuristic: it counts what a file says, not what it does; a file that reaches the data only through a
        helper it dot-sources is not seen. The baseline (tests/baselines/ai-pack-untagged.txt) holds today's files and may only shrink (B3, t/2805).
    #>
    [CmdletBinding()]
    [OutputType([string[]])]
    param([string]$TestsDir = $PSScriptRoot)
    $names = $(
        foreach ($f in Get-ChildItem -LiteralPath $TestsDir -Filter '*.Tests.ps1') {
            if ($f.Name -in 'AIPackTag.Tests.ps1') { continue }
            $c = Get-Content -Raw -LiteralPath $f.FullName
            if ($c -match "(?s)-Tag\s+[^\r\n]*['""]ai-pack['""]") { continue }
            if ($c -match 'Enter-IsolatedDataRoot' -or $c -match '\$env:AI_TRIAD_DATA_ROOT\s*=') { continue }
            $naming = $c -match 'ai-triad-data|\.aitriad\.json'
            $reads = ($c -match 'Import-Module[^\r\n]*(AITriad|RosettaStone)') -and ($c -match 'Get-TaxonomyDir|Get-DataRoot|Get-SourcesDir|Get-SummariesDir|Get-ConflictsDir|Get-TaxonomyData|taxonomy[\/]+Origin')
            if ($naming -or $reads) { $f.Name }
        }
    )
    return @($names | Sort-Object { $_ } -CaseSensitive)
}
