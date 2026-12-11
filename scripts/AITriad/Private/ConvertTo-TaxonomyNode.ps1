# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Converts a raw JSON node object into a typed [TaxonomyNode] instance.
.DESCRIPTION
    Takes a deserialized JSON node (from a POV or cross-cutting taxonomy file)
    and maps its properties onto the TaxonomyNode class defined in AITriad.psm1.
    Handles both POV nodes (which have category, parent_id, children,
    cross_cutting_refs) and cross-cutting nodes (which have interpretations and
    linked_nodes).  Graph attributes from Invoke-AttributeExtraction are carried
    through when present.
.PARAMETER PovKey
    The POV key this node belongs to: 'accelerationist', 'safetyist', 'skeptic',
    or 'cross-cutting'.
.PARAMETER Node
    The raw PSObject deserialized from the taxonomy JSON file.  Must have at
    minimum 'id', 'label', and 'description' properties.
.PARAMETER Score
    Optional relevance score (0.0–1.0) assigned during search or embedding
    similarity operations.  Defaults to 0.
.EXAMPLE
    $Json = Get-Content accelerationist.json | ConvertFrom-Json
    $Nodes = $Json.nodes | ForEach-Object { ConvertTo-TaxonomyNode -PovKey 'accelerationist' -Node $_ }

    Converts all nodes from the accelerationist taxonomy file into typed objects.
.EXAMPLE
    ConvertTo-TaxonomyNode -PovKey 'cross-cutting' -Node $CcNode -Score 0.87

    Converts a cross-cutting node with a similarity score from an embedding search.
#>
function ConvertTo-TaxonomyNode {
    param(
        [string]$PovKey,
        [PSObject]$Node,
        [double]$Score = 0
    )

    $Obj = [TaxonomyNode]::new()
    $Obj.POV         = $PovKey
    # Guard id/label under Set-StrictMode -Version Latest: a non-POV node (e.g. a
    # sidecar-log entry keyed by 'node_id') has no 'id'/'label' property, and a bare
    # $Node.id would throw PropertyNotFoundException (t/1834). The loaders shape-gate
    # such files out of $script:TaxonomyData; this is defense-in-depth for any caller
    # that hands us a raw node directly.
    $Obj.Id          = if ($null -ne $Node.PSObject.Properties['id'])    { $Node.id }    else { '' }
    $Obj.Label       = if ($null -ne $Node.PSObject.Properties['label']) { $Node.label } else { '' }
    $Obj.Description = if ($null -ne $Node.PSObject.Properties['description']) { $Node.description } else { '' }
    $Obj.Score       = $Score

    # POV files (accelerationist, safetyist, skeptic) have category/parent/children
    if ($null -ne $Node.PSObject.Properties['category']) {
        $Obj.Category         = $Node.category
        $Obj.ParentId         = $Node.parent_id
        $Obj.Children         = @($Node.children)
        # Accept both cross_cutting_refs and situation_refs (Phase 1D shim)
        $Refs = @()
        if ($null -ne $Node.PSObject.Properties['situation_refs']) {
            $Refs = @($Node.situation_refs)
        }
        elseif ($null -ne $Node.PSObject.Properties['cross_cutting_refs']) {
            $Refs = @($Node.cross_cutting_refs)
        }
        $Obj.CrossCuttingRefs = $Refs
        $Obj.SituationRefs    = $Refs

        if ($null -ne $Node.PSObject.Properties['parent_relationship']) {
            $Obj.ParentRelationship = $Node.parent_relationship
        }
        if ($null -ne $Node.PSObject.Properties['parent_rationale']) {
            $Obj.ParentRationale = $Node.parent_rationale
        }

        # t/1588 — structural signals for the severeTestScheduler-parity
        # importance computation in Get-NodeTestingRecord -SortBy Deficit.
        # All three optional on the JSON; default to empty / $false.
        if ($null -ne $Node.PSObject.Properties['conflict_ids']) {
            $Obj.ConflictIds = @($Node.conflict_ids)
        }
        if ($null -ne $Node.PSObject.Properties['doctrinally_anchored']) {
            $Obj.DoctrinallyAnchored = [bool]$Node.doctrinally_anchored
        }
        if ($null -ne $Node.PSObject.Properties['debate_refs']) {
            $Obj.DebateRefs = @($Node.debate_refs)
        }

        # t/3197 — G1 grounding refs (t/3157), written onto POV nodes by the G7 reconciler
        # (reconcile_grounding.py). Overwrite ONLY when present; the class defaults both to a
        # non-null empty array, so an ungrounded node keeps [] (not $null) and
        # `Get-Tax | Where-Object { $_.ConceptRefs.Count }` / `... EntityRefs.Count` filter safely
        # under StrictMode. (An `else { @() }` here would re-null the property — @() coerces to $null.)
        if ($null -ne $Node.PSObject.Properties['concept_refs']) { $Obj.ConceptRefs = @($Node.concept_refs) }
        if ($null -ne $Node.PSObject.Properties['entity_refs'])  { $Obj.EntityRefs  = @($Node.entity_refs) }
    }

    # Cross-cutting file has interpretations and linked_nodes
    if ($null -ne $Node.PSObject.Properties['interpretations']) {
        $Obj.Interpretations = $Node.interpretations
    }
    if ($null -ne $Node.PSObject.Properties['linked_nodes']) {
        $Obj.LinkedNodes = @($Node.linked_nodes)
    }

    # Graph attributes (from Invoke-AttributeExtraction)
    if ($null -ne $Node.PSObject.Properties['graph_attributes']) {
        $Obj.GraphAttributes = $Node.graph_attributes
    }

    # Plain-language description (from Invoke-VernacularBatch)
    if ($null -ne $Node.PSObject.Properties['plain_description']) {
        $Obj.PlainDescription = $Node.plain_description
    }
    if ($null -ne $Node.PSObject.Properties['plain_description_version']) {
        $Obj.PlainDescriptionVersion = $Node.plain_description_version
    }
    if ($null -ne $Node.PSObject.Properties['plain_description_provenance']) {
        $Obj.PlainDescriptionProvenance = $Node.plain_description_provenance
    }

    # Edit history
    if ($null -ne $Node.PSObject.Properties['label_history']) {
        $Obj.LabelHistory = @($Node.label_history)
    }
    if ($null -ne $Node.PSObject.Properties['description_history']) {
        $Obj.DescriptionHistory = @($Node.description_history)
    }
    if ($null -ne $Node.PSObject.Properties['change_history']) {
        $Obj.ChangeHistory = @($Node.change_history)
    }

    $Obj
}
