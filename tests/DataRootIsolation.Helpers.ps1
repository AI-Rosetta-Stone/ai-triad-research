# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2238: a test that writes taxonomy fixtures and MOCKS the data-path functions (Get-TaxonomyDir and the like) must also point the data root at a throwaway
# directory and prove it, so that a mock that does not take (Pester broken, a typo in a module name, a scope slip) lands in the throwaway directory, never in the
# real data checkout. Dot-source this file in BeforeAll, call Enter-IsolatedDataRoot FIRST (before importing the module), Assert-DataRootIsolated after the
# import, and Exit-IsolatedDataRoot in AfterAll. Get-DataRoot reads AI_TRIAD_DATA_ROOT on every call, so no re-import is needed for the variable to apply.

function Enter-IsolatedDataRoot {
    <#
    .SYNOPSIS
        Points AI_TRIAD_DATA_ROOT (and the sources/code roots) at a new empty temp directory with the usual sub-folders; returns the path.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param()
    $script:IsoSaved = @{
        DataRoot    = $env:AI_TRIAD_DATA_ROOT
        SourcesRoot = $env:AI_TRIAD_SOURCES_ROOT
    }
    $root = Join-Path ([System.IO.Path]::GetTempPath()) "isodr-$([guid]::NewGuid().ToString('N').Substring(0, 12))"
    foreach ($d in 'taxonomy/Origin', 'conflicts', 'summaries', 'sources') { [void][System.IO.Directory]::CreateDirectory((Join-Path $root $d)) }
    $env:AI_TRIAD_DATA_ROOT = $root
    $env:AI_TRIAD_SOURCES_ROOT = Join-Path $root 'sources'
    $script:IsoRoot = $root
    $root
}

function Exit-IsolatedDataRoot {
    <#
    .SYNOPSIS
        Restores the variables Enter-IsolatedDataRoot changed and removes its temp directory.
    #>
    [CmdletBinding()]
    param()
    if ($script:IsoSaved) {
        $env:AI_TRIAD_DATA_ROOT = $script:IsoSaved.DataRoot
        $env:AI_TRIAD_SOURCES_ROOT = $script:IsoSaved.SourcesRoot
        $script:IsoSaved = $null
    }
    if ($script:IsoRoot -and (Test-Path -LiteralPath $script:IsoRoot)) { Remove-Item -LiteralPath $script:IsoRoot -Recurse -Force -ErrorAction SilentlyContinue }
    $script:IsoRoot = $null
}

function Assert-PathUnderRoot {
    <#
    .SYNOPSIS
        Throws unless Path lies inside Root (whole segments, resolved, case-insensitive on Windows and macOS): the check a fixture writer runs BEFORE it writes.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Root, [string]$What = 'The path')
    $cmp = if ($IsWindows -or $IsMacOS) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
    $p = [System.IO.Path]::GetFullPath($Path).TrimEnd([char[]]@('\', '/'))
    $r = [System.IO.Path]::GetFullPath($Root).TrimEnd([char[]]@('\', '/'))
    if (-not ($p.Equals($r, $cmp) -or $p.StartsWith($r + [System.IO.Path]::DirectorySeparatorChar, $cmp))) {
        throw "REFUSED (t/2238): $What '$p' is not under the test's temp root '$r'. A test that writes fixtures must write only there; a mock of the data-path functions did not take, or the target is the real data checkout."
    }
}

function Assert-DataRootIsolated {
    <#
    .SYNOPSIS
        Fails closed unless AITriad's UNMOCKED data-path functions resolve under the isolation root.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Root)
    $resolved = InModuleScope AITriad { @{ DataRoot = (Get-DataRoot); TaxonomyDir = (Get-TaxonomyDir) } }
    Assert-PathUnderRoot -Path $resolved.DataRoot -Root $Root -What 'Get-DataRoot'
    Assert-PathUnderRoot -Path $resolved.TaxonomyDir -Root $Root -What 'Get-TaxonomyDir'
}
