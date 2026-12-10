# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1522: the per-node key-point derivation, $0 and no model call. A node's links come from the t/1272 claim-to-node mapping output (one JSON file per
# node); the claims come from the claims/v2 store. Rule (TL t/1522#4, CL-confirmed t/1522#5): one group per node; order by (document, first evidence
# start, claim id); duplicates collapse by proposition_sha256, keeping the earliest in that order. A1 the kept entry carries also_in (document, claim id)
# of the collapsed members and a count. A2 each entry keeps its link's relation, why and ranks, the group states its link count, and no link is dropped
# by score. A3 a claim with no evidence span sorts last in its document, by claim id, and is flagged no_span. A node with no mapping output is the
# explicit state 'not_mapped_yet', never an empty group. Published key-point consumers do not switch to this (design 4.4).

function Get-ClaimNodeKeyPointGroup {
    <#
    .SYNOPSIS
        The key-point group of one taxonomy node, derived from its t/1272 mapping file and the claims/v2 store. No model call, no write.
    .PARAMETER NodeId
        The taxonomy node id, e.g. acc-beliefs-043, or a situation or policy id such as sit-098.
    .PARAMETER MappingDir
        Folder holding <NodeId>.json (the enriched run output) or nodes/<NodeId>.json (the raw run output).
    .PARAMETER StoreRoot
        The claims/v2 folder of the data repo.
    .OUTPUTS
        { node_id; state ('mapped' or 'not_mapped_yet'); link_count; entry_count; collapsed_count; missing_claims; entries }
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$NodeId, [Parameter(Mandatory)][string]$MappingDir, [Parameter(Mandatory)][string]$StoreRoot)
    Set-StrictMode -Version Latest
    if ($NodeId -cnotmatch '^[a-z]+(-[a-z]+)?-\d+$') {
        throw (New-ActionableError -AsErrorRecord -Goal 'Derive a node key-point group' -Problem "'$NodeId' is not a taxonomy node id." -Location 'ClaimNodeKeyPoints.ps1: Get-ClaimNodeKeyPointGroup' -NextSteps @('Pass an id like acc-beliefs-043'))
    }
    $file = @((Join-Path $MappingDir "$NodeId.json"), (Join-Path (Join-Path $MappingDir 'nodes') "$NodeId.json")) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $file) {
        return [pscustomobject]@{ node_id = $NodeId; state = 'not_mapped_yet'; link_count = 0; entry_count = 0; collapsed_count = 0; missing_claims = @(); entries = @() }
    }
    $map = [System.IO.File]::ReadAllText($file) | ConvertFrom-Json
    $links = if ($map.PSObject.Properties['links']) { @($map.links) } else { @() }
    $prop = { param($o, $k) if ($null -ne $o -and $o.PSObject.Properties[$k]) { $o.$k } else { $null } }
    $claimsByDoc = @{}; $missing = [System.Collections.Generic.List[string]]::new(); $rows = [System.Collections.Generic.List[object]]::new()
    foreach ($l in $links) {
        $cid = [string](& $prop $l 'claimId'); $doc = [string](& $prop $l 'docId')
        if (-not $claimsByDoc.ContainsKey($doc)) {
            $byId = @{}
            try { foreach ($c in @((Get-ClaimEnrichRun -StoreRoot $StoreRoot -DocId $doc).Claims)) { $byId[[string]$c.claim_id] = $c } }
            catch { Write-Warning "Get-ClaimNodeKeyPointGroup: no claims for document '$doc' ($($_.Exception.Message)); its links for $NodeId are listed as missing." }
            $claimsByDoc[$doc] = $byId
        }
        $c = $claimsByDoc[$doc][$cid]
        if ($null -eq $c) { $missing.Add($cid); continue }
        $ev = @(if ($c.PSObject.Properties['evidence']) { $c.evidence }) | Where-Object { $null -ne $_ }
        $starts = @($ev | Where-Object { $_.PSObject.Properties['start'] -and $null -ne $_.start } | ForEach-Object { [long]$_.start })
        $first = if ($starts.Count) { [long]($starts | Measure-Object -Minimum).Minimum } else { [long]::MaxValue }
        $rows.Add([pscustomobject]@{ Doc = $doc; First = $first; Id = $cid; Sha = [string](& $prop $c 'proposition_sha256'); Ev = @($ev); Claim = $c; Link = $l })
    }
    $cmp = [System.Comparison[object]] { param($a, $b)
        $r = [string]::CompareOrdinal($a.Doc, $b.Doc); if ($r -ne 0) { return $r }
        $r = $a.First.CompareTo($b.First); if ($r -ne 0) { return $r }
        [string]::CompareOrdinal($a.Id, $b.Id) }
    $list = [System.Collections.Generic.List[object]]::new($rows); $list.Sort($cmp)
    $entries = [System.Collections.Generic.List[object]]::new(); $keptBySha = @{}; $collapsed = 0
    foreach ($r in $list) {
        if ($r.Sha -and $keptBySha.ContainsKey($r.Sha)) {
            $k = $keptBySha[$r.Sha]; $k.also_in.Add([ordered]@{ doc_id = $r.Doc; claim_id = $r.Id }); $collapsed++; continue
        }
        $e = [ordered]@{
            claim_id = $r.Id; doc_id = $r.Doc; proposition = [string]$r.Claim.proposition; proposition_sha256 = $r.Sha; status = [string]$r.Claim.status
            relation = [string](& $prop $r.Link 'relation'); why = [string](& $prop $r.Link 'why'); faithfulness = [string](& $prop $r.Link 'faithfulness')
            source = (& $prop $r.Link 'source'); fused_rank = (& $prop $r.Link 'fusedRank'); dense_rank = (& $prop $r.Link 'denseRank'); bm25_rank = (& $prop $r.Link 'bm25Rank')
            evidence = @($r.Ev | ForEach-Object { [ordered]@{ segment_id = (& $prop $_ 'segment_id'); start = (& $prop $_ 'start'); end = (& $prop $_ 'end') } })
            no_span = ($r.First -eq [long]::MaxValue); also_in = [System.Collections.Generic.List[object]]::new()
        }
        $entries.Add($e); if ($r.Sha) { $keptBySha[$r.Sha] = $e }
    }
    foreach ($e in $entries) { $e['also_in_count'] = $e['also_in'].Count; $e['also_in'] = @($e['also_in']) }
    [pscustomobject]@{ node_id = $NodeId; state = 'mapped'; link_count = $links.Count; entry_count = $entries.Count; collapsed_count = $collapsed; missing_claims = @($missing); entries = @($entries) }
}
