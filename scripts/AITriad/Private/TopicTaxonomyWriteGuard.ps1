# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Where a topic keeps its taxonomy files, for the commands that write them (t/3271). All three functions read topic.json strictly: an invalid one refuses.

function Get-TopicTaxonomyWriteDir {
    # The full path of the taxonomy directory a data root's topic.json names (the schema's default is 'taxonomy').
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$DataRoot)
    Set-StrictMode -Version Latest
    $Topic = (Get-AITriadTopicManifest -DataRoot $DataRoot)['topic']
    $Relative = if ($Topic.Contains('taxonomyDir')) { [string]$Topic['taxonomyDir'] } else { 'taxonomy' }
    [System.IO.Path]::GetFullPath((Join-Path $DataRoot $Relative)).TrimEnd('\', '/')
}

function Test-TopicTaxonomyFilePath {
    # True when the nearest topic.json above -Path names that very file as a camp's taxonomy file or the situations file. False when there is no topic.json above it.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Path)
    Set-StrictMode -Version Latest
    $Full = [System.IO.Path]::GetFullPath($Path)
    $Dir = [System.IO.Path]::GetDirectoryName($Full)
    $Root = $Dir
    while ($Root -and -not (Test-Path -LiteralPath (Join-Path $Root 'topic.json') -PathType Leaf)) { $Root = [System.IO.Path]::GetDirectoryName($Root) }
    if (-not $Root) { return $false }
    $Cmp = if ($IsWindows) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
    if (-not [string]::Equals($Dir, (Get-TopicTaxonomyWriteDir -DataRoot $Root), $Cmp)) { return $false }
    @((Get-TopicPovFileMap -DataRoot $Root).Values) -ccontains [System.IO.Path]::GetFileName($Full)
}

function Assert-TopicTaxonomyWritable {
    <#
    .SYNOPSIS
        Refuses, before anything is written, when the topic and the data configuration do not agree about the taxonomy files (t/3271).
    .DESCRIPTION
        A command that writes several taxonomy files must not stop half way. It refuses when topic.json names another taxonomy directory than the one the
        command uses, and with -RequireFiles when a file topic.json names is absent: its nodes would look deleted, and a repair would prune every link to them.
        A data root with no topic.json (the built-in AI topic) is not checked.
    #>
    [CmdletBinding()]
    [OutputType([void])]
    param(
        [Parameter(Mandatory)][string]$DataRoot,
        [Parameter(Mandatory)][string]$TaxonomyDir,
        [Parameter(Mandatory)][string]$Command,
        [switch]$RequireFiles
    )
    Set-StrictMode -Version Latest
    $ManifestPath = Join-Path $DataRoot 'topic.json'
    if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) { return }
    $Used = [System.IO.Path]::GetFullPath($TaxonomyDir).TrimEnd('\', '/')
    $Named = Get-TopicTaxonomyWriteDir -DataRoot $DataRoot
    $Cmp = if ($IsWindows) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
    if (-not [string]::Equals($Used, $Named, $Cmp)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write the topic''s taxonomy files' `
                -Problem "The taxonomy directory this command uses ($Used) is not the one topic.json names ($Named). Nothing was written." `
                -Location $Command `
                -NextSteps @('Make taxonomy_dir in .aitriad.json and topic.taxonomyDir in topic.json name the same directory', "Run $Command again"))
    }
    if (-not $RequireFiles) { return }
    $Missing = @((Get-TopicPovFileMap -DataRoot $DataRoot).Values | Where-Object { -not (Test-Path -LiteralPath (Join-Path $Used $_) -PathType Leaf) })
    if ($Missing.Count -gt 0) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Write the topic''s taxonomy files' `
                -Problem "topic.json names taxonomy files that are not in $Used`: $($Missing -join ', '). Every link to their nodes would look broken and be removed. Nothing was written." `
                -Location $Command `
                -NextSteps @("Restore or create the missing files, or correct the names in $ManifestPath", "Run $Command again"))
    }
}
