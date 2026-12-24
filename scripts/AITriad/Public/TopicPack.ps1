# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3174 (contract t/3149#9): the names people type for a topic pack. The pack's files, locks and git are RosettaStone's;
# Use-TopicPack is here because only AITriad turns its environment into what its commands read (scripts/RosettaStone/WRAPPER-RULE.md).

function New-TopicPack {
    <#
    .SYNOPSIS
        Creates an empty topic pack and makes its first commit. It does not open it: run Use-TopicPack.
    .EXAMPLE
        New-TopicPack -Path ~/Documents/energy-policy-data -Name 'Energy policy' | ForEach-Object { Use-TopicPack $_.Path }
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory, Position = 0)][string]$Path,
        [Parameter(Mandatory, Position = 1)][string]$Name
    )
    Set-StrictMode -Version Latest
    RosettaStone\New-RSTopicPack @PSBoundParameters
}

function Use-TopicPack {
    <#
    .SYNOPSIS
        Opens a topic pack for this session: every later command reads and writes that topic. Changes nothing on disk.
    .DESCRIPTION
        Sets the data root, the sources root (the pack's sources/ folder, as the desktop app reads it), the data folders inside the pack
        and RosettaStone's session topic together. A new PowerShell session starts with the configured topic again.
    .PARAMETER Path
        The pack folder.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory, Position = 0)][string]$Path)
    Set-StrictMode -Version Latest

    $Pack = RosettaStone\Get-RSTopicPack -Path $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
    if ($Pack.State -notin 'InSetup', 'Ready') {
        $Record = New-ActionableError -AsErrorRecord -Goal "Open the topic in '$($Pack.Path)'" -Problem $Pack.Reason -Location 'Use-TopicPack' `
            -NextSteps @('Choose a topic pack folder', 'Or create one with New-TopicPack')
        $Record.Exception.Data['TopicCode'] = 'InvalidPack'
        throw $Record
    }

    # Both repositories are checked before anything is opened; a refused one throws, naming its folder.
    $null = RosettaStone\Invoke-RSTopicGit -Path $Pack.Path -Arguments @('rev-parse', '--git-dir')
    $Sources = Join-Path $Pack.Path 'sources'
    if (Test-Path -LiteralPath (Join-Path $Sources '.git')) { $null = RosettaStone\Invoke-RSTopicGit -Path $Sources -Arguments @('rev-parse', '--git-dir') }
    else { Write-Warning "Use-TopicPack: '$Sources' is not a git repository, so no git runs in it and its documents are not versioned." }
    $script:OpenTopicPacks = @(@(Get-Variable -Scope Script -Name OpenTopicPacks -ValueOnly -ErrorAction SilentlyContinue) + $Pack.Path | Where-Object { $_ } | Select-Object -Unique)

    [Environment]::SetEnvironmentVariable('AI_TRIAD_DATA_ROOT', $Pack.Path)
    [Environment]::SetEnvironmentVariable('AI_TRIAD_SOURCES_ROOT', (Join-Path $Pack.Path 'sources'))
    Initialize-DataConfig
    $Config = $script:DataConfig.PSObject.Copy()
    # Every folder is the pack's own: a configured absolute path would send this topic's work into another topic.
    $Folders = @{ taxonomy_dir = $Pack.TaxonomyDir; sources_dir = 'sources'; summaries_dir = 'summaries'; conflicts_dir = 'conflicts'; debates_dir = 'debates'; queue_file = '.summarise-queue.json'; version_file = 'TAXONOMY_VERSION' }
    foreach ($Key in $Folders.Keys) { $Config | Add-Member -NotePropertyName $Key -NotePropertyValue $Folders[$Key] -Force }
    $script:DataConfig = $Config
    $script:TopicContextCache = @{}
    $script:TopicManifestReadCache = @{}
    $script:TaxonomyData = @{}
    $script:TaxonomyCacheLastCheck = $null
    $script:PillarNodeIds = $null
    $script:CachedEmbeddings = $null
    $script:CachedSyntheticVectors = $null
    $script:TaxonomySupersession = $null

    if ($Pack.State -eq 'Ready') { RosettaStone\Use-RSTopic -TopicContext (Get-AITriadTopicContext) }
    else { RosettaStone\Use-RSTopic -Clear }
    Write-Host "  Topic open: $(if ($Pack.Name) { $Pack.Name } else { '(unnamed)' }) [$($Pack.State)] $($Pack.Path)" -ForegroundColor Cyan
    [pscustomobject]@{ PSTypeName = 'RosettaStone.TopicPackState'; Path = $Pack.Path; TopicId = $Pack.TopicId; State = $Pack.State; Name = $Pack.Name }
}

function Save-TopicDraft {
    <#
    .SYNOPSIS
        Saves your working draft of one setup stage. Refused when someone else saved it since you opened it, or while the stage runs.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidateRange(1, 9)][int]$Stage,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Draft,
        [AllowEmptyString()][string]$DraftUpdatedAt = '',
        [string]$Path
    )
    Set-StrictMode -Version Latest
    if (-not $PSBoundParameters.ContainsKey('Path')) { $PSBoundParameters['Path'] = Get-DataRoot }
    Write-Host "  Saving to the topic in $($PSBoundParameters['Path'])" -ForegroundColor Cyan
    RosettaStone\Save-RSTopicDraft @PSBoundParameters
}
