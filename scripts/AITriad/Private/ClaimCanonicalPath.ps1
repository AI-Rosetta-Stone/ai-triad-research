# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2039 (D-146 D): where a claim run's canonical.txt lives. The PowerShell twin of lib/claims/canonicalPath.ts (t/2037); both are
# pinned by lib/claims/__fixtures__/canonical-path-cases.json (tests/ClaimCanonicalPath.Tests.ps1 reads the same file).
#
#   new  <sources root>/<docId>/derived/<runId>/canonical.txt
#   old  <run dir>   (<data root>/claims/v2/<docId>/runs/<runId>/canonical.txt in production; the run dir the caller already holds)
#
# Readers take the new place first and fall back to the run dir with one WARN per run, only when a sources root is configured.
# Writers write the sources layout when a sources checkout holds the document. D-223 / t/2679: the run-dir copy is off by default;
# Write-ClaimRun still keeps it when no sources checkout holds the document, and Publish-ClaimRunStore never publishes it.
#
#   Get-ClaimCanonicalRelPath        { SourcesPath; DataPath } for a doc id and run id; refuses anything that is not one plain segment
#   Get-ClaimCanonicalSourcesRoot    the sources checkout, or $null when none is there
#   Resolve-ClaimCanonicalFile       { Path; Origin = sources|data } or $null
#   Read-ClaimCanonicalText          the text of a Get-ClaimEnrichRun run
#   Write-ClaimCanonicalToSources    writes the sources-layout copy; returns its path or $null

$script:ClaimCanonicalKeepRunDirCopy = $false   # D-223 / t/2679: canonical.txt belongs under the sources checkout, not public run data.
$script:ClaimCanonicalFallbackWarned = [System.Collections.Generic.HashSet[string]]::new()

function Assert-ClaimCanonicalSegment {
    param([string]$Kind, [string]$Value)
    # \A ... \z: no trailing-newline slack, the same strictness as the TypeScript /^...$/ without the m flag.
    if ($null -eq $Value -or $Value -cnotmatch '\A[A-Za-z0-9._-]+\z' -or $Value -ceq '.' -or $Value -ceq '..') {
        throw (New-ActionableError -AsErrorRecord -Goal "Locate canonical.txt for $Kind '$Value'" `
            -Problem "$Kind must be one path segment of letters, digits, dot, dash or underscore" -Location 'ClaimCanonicalPath.ps1' `
            -NextSteps @('Pass the document id and run id as recorded in current.json', 'Do not pass a path'))
    }
}

function Get-ClaimCanonicalRelPath {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$DocId, [Parameter(Mandatory)][AllowEmptyString()][string]$RunId)
    Set-StrictMode -Version Latest
    Assert-ClaimCanonicalSegment -Kind 'docId' -Value $DocId
    Assert-ClaimCanonicalSegment -Kind 'runId' -Value $RunId
    [pscustomobject]@{ SourcesPath = "$DocId/derived/$RunId/canonical.txt"; DataPath = "claims/v2/$DocId/runs/$RunId/canonical.txt" }
}

function Get-ClaimCanonicalSourcesRoot {
    <#
    .SYNOPSIS
        The sources checkout when one is there (Get-SourcesDir exists), else $null: nothing configured to be missing from, so no WARN.
        With -ForPath, $null unless that path is inside the live data root: a fixture store (tests, scratch exports) never reads or
        writes the live sources checkout.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([string]$ForPath)
    Set-StrictMode -Version Latest
    if ($ForPath) {
        $data = $null
        try { $data = Get-DataRoot } catch { Write-Verbose "Get-ClaimCanonicalSourcesRoot: no data root ($($_.Exception.Message))" }
        if (-not $data) { return $null }
        $p = [System.IO.Path]::GetFullPath($ForPath).TrimEnd([char]92, [char]47)
        $d = [System.IO.Path]::GetFullPath($data).TrimEnd([char]92, [char]47)
        $sep = [System.IO.Path]::DirectorySeparatorChar
        if (-not ($p.Equals($d, [StringComparison]::OrdinalIgnoreCase) -or $p.StartsWith($d + $sep, [StringComparison]::OrdinalIgnoreCase))) { return $null }
    }
    $dir = $null
    try { $dir = Get-SourcesDir } catch { Write-Verbose "Get-ClaimCanonicalSourcesRoot: no sources dir ($($_.Exception.Message))" }
    if ($dir -and (Test-Path -LiteralPath $dir -PathType Container)) { return [string]$dir }
    return $null
}

function Resolve-ClaimCanonicalFile {
    <#
    .SYNOPSIS
        Finds a run's canonical.txt, new place first. -SourcesRoot $null means no sources checkout is configured (no WARN on the
        fallback). A configured root that lacks the file warns once per run. Returns { Path; Origin } or $null when neither place has it.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$DocId, [Parameter(Mandatory)][string]$RunId, [Parameter(Mandatory)][string]$RunDir,
        [AllowNull()][AllowEmptyString()][string]$SourcesRoot
    )
    Set-StrictMode -Version Latest
    $rel = Get-ClaimCanonicalRelPath -DocId $DocId -RunId $RunId
    if ($SourcesRoot) {
        $new = Join-Path $SourcesRoot ($rel.SourcesPath -replace '/', [System.IO.Path]::DirectorySeparatorChar)
        if (Test-Path -LiteralPath $new -PathType Leaf) { return [pscustomobject]@{ Path = $new; Origin = 'sources' } }
    }
    $old = Join-Path $RunDir 'canonical.txt'
    if (-not (Test-Path -LiteralPath $old -PathType Leaf)) { return $null }
    if ($SourcesRoot -and $script:ClaimCanonicalFallbackWarned.Add("$DocId/$RunId")) {
        Write-Warning "WARN Resolve-ClaimCanonicalFile: $DocId run $RunId has no canonical.txt in the sources layout ($($rel.SourcesPath)); reading the old run directory copy (transition fallback, t/2039)"
    }
    return [pscustomobject]@{ Path = $old; Origin = 'data' }
}

function Read-ClaimCanonicalText {
    <#
    .SYNOPSIS
        The canonical text of a run from Get-ClaimEnrichRun (properties DocId, RunId, RunDir), read as exact UTF-8 text.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)]$Run, [AllowNull()][AllowEmptyString()][string]$SourcesRoot)
    Set-StrictMode -Version Latest
    if (-not $PSBoundParameters.ContainsKey('SourcesRoot')) { $SourcesRoot = Get-ClaimCanonicalSourcesRoot -ForPath ([string]$Run.RunDir) }
    $hit = Resolve-ClaimCanonicalFile -DocId ([string]$Run.DocId) -RunId ([string]$Run.RunId) -RunDir ([string]$Run.RunDir) -SourcesRoot $SourcesRoot
    if ($null -eq $hit) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Read a claim run''s canonical text' `
            -Problem "No canonical.txt for $($Run.DocId) run $($Run.RunId) in the sources layout or in $($Run.RunDir)" -Location 'ClaimCanonicalPath.ps1: Read-ClaimCanonicalText' `
            -NextSteps @('Check the sources checkout holds <doc>/derived/<run>/canonical.txt', 'Or restore the run directory copy'))
    }
    [System.IO.File]::ReadAllText($hit.Path)
}

function Write-ClaimCanonicalToSources {
    <#
    .SYNOPSIS
        Writes <sources root>/<doc>/derived/<run>/canonical.txt (exact bytes, UTF-8 no BOM) when the sources checkout holds the
        document folder; otherwise logs a WARN and returns $null (no stray document folders are created). Returns the path written.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)][string]$DocId, [Parameter(Mandatory)][string]$RunId, [Parameter(Mandatory)][AllowEmptyString()][string]$Text,
        [AllowNull()][AllowEmptyString()][string]$SourcesRoot
    )
    Set-StrictMode -Version Latest
    $rel = Get-ClaimCanonicalRelPath -DocId $DocId -RunId $RunId
    if (-not $SourcesRoot) {
        Write-Warning "WARN Write-ClaimCanonicalToSources: no sources checkout is configured; canonical.txt for $DocId run $RunId is not written to the sources layout (t/2039)"
        return $null
    }
    if (-not (Test-Path -LiteralPath (Join-Path $SourcesRoot $DocId) -PathType Container)) {
        Write-Warning "WARN Write-ClaimCanonicalToSources: the sources checkout '$SourcesRoot' has no folder for $DocId; canonical.txt for run $RunId is not written there (t/2039)"
        return $null
    }
    $file = Join-Path $SourcesRoot ($rel.SourcesPath -replace '/', [System.IO.Path]::DirectorySeparatorChar)
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $file) | Out-Null
    Write-Utf8NoBom -Path $file -Value $Text -NoNewline   # the guarded funnel, same call as the run-dir copy in Write-ClaimRun: canonical_sha256 covers these bytes
    $file
}
