# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-GraphNode {
    <#
    .SYNOPSIS
        Retrieves a taxonomy node with its edges and graph attributes.
    .DESCRIPTION
        Loads a node by ID and returns it enriched with all inbound and outbound
        edges from edges.json. Optionally traverses the graph to a given depth.
    .PARAMETER Id
        The node ID to retrieve (e.g., "acc-desires-001").
    .PARAMETER Depth
        How many hops of edges to include. Default: 1 (direct neighbors only).
    .PARAMETER EdgeType
        Filter to only show edges of this type (e.g., TENSION_WITH, ASSUMES).
    .PARAMETER Status
        Filter edges by approval status. Default: all statuses.
        Valid values: proposed, approved, rejected.
    .PARAMETER RepoRoot
        Path to the repository root. Defaults to the module-resolved repo root.
    .EXAMPLE
        Get-GraphNode -Id "saf-desires-001"
    .EXAMPLE
        Get-GraphNode -Id "acc-desires-001" -Depth 2 -EdgeType TENSION_WITH
    .EXAMPLE
        Get-GraphNode -Id "sit-001" -Status approved
    .LINK
        Show-AITriadHelp
    .LINK
        Get-Tax
    .LINK
        Get-TaxonomyHealth
    .LINK
        Compare-Taxonomy
    .LINK
        Test-TaxonomyIntegrity
    .LINK
        Test-OntologyCompliance
    .LINK
        Get-RelevantTaxonomyNodes
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory, Position = 0)]
        [string]$Id,

        [ValidateRange(0, 5)]
        [int]$Depth = 1,

        [string]$EdgeType = '',

        [ValidateSet('proposed', 'approved', 'rejected', '')]
        [string]$Status = '',

        [string]$RepoRoot = $script:RepoRoot
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    $TaxDir = Get-TaxonomyDir

    # Load all nodes
    $AllNodes = @{}
    $NodePovMap = @{}
    $PovFileMap = Get-TopicPovFileMapForRead   # t/1973 slice 23: the active topic's buckets and files (the built-in AI pack gives the same four)
    foreach ($PovKey in $PovFileMap.Keys) {
        $FilePath = Join-Path $TaxDir $PovFileMap[$PovKey]
        if (-not (Test-Path $FilePath)) { continue }
        try {
            $FileData = Get-Content -Raw -Path $FilePath | ConvertFrom-Json
        }
        catch {
            Write-Warn "Failed to load $($PovFileMap[$PovKey]) — $($_.Exception.Message)"
            continue
        }
        foreach ($Node in $FileData.nodes) {
            $AllNodes[$Node.id] = $Node
            $NodePovMap[$Node.id] = $PovKey
        }
    }

    if (-not $AllNodes.ContainsKey($Id)) {
        Write-Fail "Node not found: $Id"
        return
    }

    # Load edges
    $EdgesPath = Join-Path $TaxDir 'edges.json'
    $Edges = @()
    if (Test-Path $EdgesPath) {
        try {
            $EdgesData = Get-Content -Raw -Path $EdgesPath | ConvertFrom-Json
            $Edges = @($EdgesData.edges)
        }
        catch {
            Write-Warn "Failed to load edges.json — $($_.Exception.Message)"
        }
    }

    # BFS traversal
    $Visited = [System.Collections.Generic.HashSet[string]]::new()
    $Queue = [System.Collections.Generic.Queue[PSObject]]::new()
    $Queue.Enqueue([PSCustomObject]@{ Id = $Id; CurrentDepth = 0 })
    [void]$Visited.Add($Id)

    $ResultNodes = [System.Collections.Generic.List[PSObject]]::new()
    $ResultEdges = [System.Collections.Generic.List[PSObject]]::new()

    while ($Queue.Count -gt 0) {
        $Current = $Queue.Dequeue()
        $CurrentId = $Current.Id
        $CurrentDepth = $Current.CurrentDepth

        # Add node to results
        $Node = $AllNodes[$CurrentId]
        $NodeResult = [PSCustomObject]@{
            id               = $Node.id
            pov              = $NodePovMap[$CurrentId]
            label            = $Node.label
            description      = if ($Node.PSObject.Properties['description']) { $Node.description } else { '' }
            graph_attributes = if ($Node.PSObject.Properties['graph_attributes']) { $Node.graph_attributes } else { $null }
            depth            = $CurrentDepth
        }
        $ResultNodes.Add($NodeResult)

        if ($CurrentDepth -ge $Depth) { continue }

        # Find connected edges
        foreach ($Edge in $Edges) {
            $IsOutbound = $Edge.source -eq $CurrentId
            $IsInbound  = $Edge.target -eq $CurrentId
            $IsBidir    = $Edge.PSObject.Properties['bidirectional'] -and $Edge.bidirectional

            if (-not ($IsOutbound -or ($IsInbound -and $IsBidir))) { continue }

            # Apply filters
            if ($EdgeType -and $Edge.type -ne $EdgeType) { continue }
            if ($Status -and $Edge.status -ne $Status) { continue }

            if ($IsOutbound) { $NeighborId = $Edge.target } else { $NeighborId = $Edge.source }

            $ResultEdges.Add($Edge)

            if (-not $Visited.Contains($NeighborId) -and $AllNodes.ContainsKey($NeighborId)) {
                [void]$Visited.Add($NeighborId)
                $Queue.Enqueue([PSCustomObject]@{ Id = $NeighborId; CurrentDepth = $CurrentDepth + 1 })
            }
        }
    }

    [PSCustomObject]@{
        root_node = $Id
        nodes     = $ResultNodes
        edges     = $ResultEdges
        stats     = [PSCustomObject]@{
            node_count = $ResultNodes.Count
            edge_count = $ResultEdges.Count
            max_depth  = $Depth
        }
    }
}
