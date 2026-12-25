# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-Policy {
    <#
    .SYNOPSIS
        Look up policies from the policy action registry.
    .DESCRIPTION
        Searches the policy_actions.json registry by ID, keyword, or POV.
        Returns policy entries with their cross-node usage and edge summary.
    .PARAMETER Id
        One or more policy IDs (e.g. pol-001). Supports wildcards. A merged policy is returned only by ID.
    .PARAMETER Keyword
        Search action text for this keyword (case-insensitive).
    .PARAMETER POV
        Filter to policies used by this POV.
    .PARAMETER CrossPOV
        Show only policies shared across multiple POVs.
    .PARAMETER IncludeUsage
        Include which nodes reference each policy and their framings.
    .EXAMPLE
        Get-Policy -Id pol-001
    .EXAMPLE
        Get-Policy -Keyword "retraining"
    .EXAMPLE
        Get-Policy -CrossPOV
    .EXAMPLE
        Get-Policy -POV accelerationist -IncludeUsage
    .LINK
        Show-AITriadHelp
    .LINK
        Find-PolicyAction
    .LINK
        Update-PolicyRegistry
    .LINK
        Invoke-PolicyRefinement
    #>
    [CmdletBinding(DefaultParameterSetName = 'All')]
    param(
        [Parameter(ParameterSetName = 'ById', Position = 0)]
        [string[]]$Id,

        [Parameter(ParameterSetName = 'ByKeyword')]
        [string]$Keyword,

        [ValidateSet([AITriadCampCrossCuttingSituationsValues])]
        [string]$POV,

        [switch]$CrossPOV,

        [switch]$IncludeUsage
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    $TaxDir = Get-TaxonomyDir
    $RegistryPath = Join-Path $TaxDir 'policy_actions.json'

    if (-not (Test-Path $RegistryPath)) {
        Write-Fail 'Policy registry not found. Run Find-PolicyAction to generate it.'
        return
    }

    $Registry = Get-Content -Raw -Path $RegistryPath | ConvertFrom-Json
    $Policies = @($Registry.policies)

    # ── Filter ──
    if ($Id) {
        $Policies = @($Policies | Where-Object {
            foreach ($Pattern in $Id) {
                if ($_.id -like $Pattern) { return $true }
            }
            return $false
        })
    }

    else {
        # A merged policy is returned only when asked for by ID (t/3246).
        $Policies = @($Policies | Where-Object { -not (Test-PolicyMerged $_) })
    }

    if ($Keyword) {
        $Policies = @($Policies | Where-Object { $_.action -match [regex]::Escape($Keyword) })
    }

    if ($POV) {
        $Policies = @($Policies | Where-Object { $_.source_povs -contains $POV })
    }

    if ($CrossPOV) {
        $Policies = @($Policies | Where-Object { $_.source_povs.Count -gt 1 })
    }

    # ── Build usage map if requested ──
    $UsageMap = @{}
    if ($IncludeUsage) {
        $PovFiles = Get-TopicPovFileMapForRead   # the active topic's buckets and files (t/3271)
        foreach ($PovKey in $PovFiles.Keys) {
            $FilePath = Join-Path $TaxDir $PovFiles[$PovKey]
            if (-not (Test-Path $FilePath)) {
                Write-MissingTopicFileWarning -Command 'Get-Policy -IncludeUsage' -Path $FilePath -Effect 'its nodes are left out of the policies'' usage'
                continue
            }
            $FileData = Get-Content -Raw -Path $FilePath | ConvertFrom-Json
            foreach ($Node in $FileData.nodes) {
                if (-not $Node.PSObject.Properties['graph_attributes'] -or $null -eq $Node.graph_attributes) { continue }
                if (-not $Node.graph_attributes.PSObject.Properties['policy_actions']) { continue }
                foreach ($PA in $Node.graph_attributes.policy_actions) {
                    $PolicyId = $PA.policy_id
                    if (-not $PolicyId) { continue }
                    if (-not $UsageMap.ContainsKey($PolicyId)) {
                        $UsageMap[$PolicyId] = [System.Collections.Generic.List[object]]::new()
                    }
                    $UsageMap[$PolicyId].Add([PSCustomObject]@{
                        NodeId  = $Node.id
                        POV     = $PovKey
                        Framing = $PA.framing
                    })
                }
            }
        }
    }

    # ── Output ──
    foreach ($Pol in $Policies) {
        $Refs = @()
        if ($Pol.PSObject.Properties['real_world_refs'] -and $Pol.real_world_refs) {
            $Refs = @($Pol.real_world_refs | ForEach-Object {
                "$($_.jurisdiction): $($_.instrument) [$($_.status)]"
            })
        }

        $Out = [PSCustomObject]@{
            Id             = $Pol.id
            Action         = $Pol.action
            SourcePOVs     = $Pol.source_povs -join ', '
            MemberCount    = $Pol.member_count
            Tags           = if ($Pol.PSObject.Properties['tags'] -and $Pol.tags) { $Pol.tags -join ', ' } else { '' }
            Status         = if ($Pol.PSObject.Properties['status']) { $Pol.status } else { '' }
            RealWorldRefs  = $Refs
        }

        if ($IncludeUsage -and $UsageMap.ContainsKey($Pol.id)) {
            $Out | Add-Member -NotePropertyName 'Usage' -NotePropertyValue @($UsageMap[$Pol.id])
        }

        $Out
    }
}
