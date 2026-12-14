# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-PathInsideDirectory {
    <#
    .SYNOPSIS
        True when Path is the same directory as Root or lies inside it, by full path (t/2040).
    .DESCRIPTION
        Compares the resolved full paths segment by segment, so 'C:/data-other' is not inside 'C:/data'. Case-insensitive on Windows,
        case-sensitive elsewhere. It does not follow links: a link inside Root that points outside is still 'inside' by name.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Root)
    $Comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
    $Sep = [System.IO.Path]::DirectorySeparatorChar
    $P = [System.IO.Path]::GetFullPath($Path).TrimEnd('\', '/')
    $R = [System.IO.Path]::GetFullPath($Root).TrimEnd('\', '/')
    if ($P.Equals($R, $Comparison)) { return $true }
    return $P.StartsWith($R + $Sep, $Comparison)
}
