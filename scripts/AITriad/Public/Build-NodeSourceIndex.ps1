# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Build-NodeSourceIndex {
    <#
    .SYNOPSIS
        Build the derived belief-node → primary-source index (t/3596). Inverts the
        summaries' existing node-citation links into a per-node source list.
    .DESCRIPTION
        Provenance today runs source→belief only (summaries carry the links). This
        materializes the inverse as a standalone, regenerable sidecar
        `taxonomy/Origin/source_index.json` — a map `node_id → sources[]` — so
        "trace this belief to its primary sources" is a one-hop, node-local lookup.

        Design is SO-cleared (schema/data-model class, t/3361; e/192) and CL-locked
        (t/3596#2/#4). It is an AGGREGATION of existing data, not new annotation, and
        a SIDECAR (nodes stay hand-authored; this file is derived). Cross-toolchain
        (PS writes, TS/metric reads) → ADR-0002: `schemaVersion` header + tolerant reads.

        Sources are inverted from both link surfaces, against LIVE node ids only
        (dead links are the companion cleanup t/3595 — this builder simply ignores
        any link whose node id is not live):
          - pov_summaries.{pov}.key_points[].taxonomy_node_id  (link_source=key_point)
          - factual_claims[].linked_taxonomy_nodes[]           (link_source=factual_claim)

        Entry shape (required link_source makes the nullable fields interpretable):
          { source_id, link_source, quote, doc_position, evidence_level, extraction_confidence }
          - source_id ← summary doc_id (resolves to ../ai-triad-sources/<id>/metadata.json;
            NOT denormalized — that file is the citation source of truth).
          - key_point   → quote=verbatim as written (a string, or an array of spans; t/1112), doc_position=$null, evidence_level=$null
          - factual_claim → quote=claim, doc_position, evidence_level=evidence_criteria

        Determinism (SO conditions 1 & 3): the file is BYTE-IDENTICAL across runs over
        identical inputs — NO wall-clock timestamp anywhere; all ordering via ordinal
        collation ([string]::CompareOrdinal), never culture-aware Sort-Object. A
        self-describing header carries schemaVersion, builder+version, an inputHash
        (sha256 over the inverted summaries), and count totals, so staleness (t/3598)
        is a hash compare and the count-reconcile checks the file's own totals.

        Dedup (SO condition 2, CL t/3596#4): collapse on the 4-tuple
        (source_id, quote, link_source, doc_position). doc_position is semantically
        distinguishing (same source quoting the same text to support vs contest a node
        is two grounding stances). On a residual collision (same 4-tuple, differing
        quality fields) the survivor is max extraction_confidence, carrying its paired
        evidence_level; ties broken by the total ordinal sort.

        All live belief nodes appear as keys (SO condition 4), zero-source nodes with
        an explicit empty array, so the index is self-describing for coverage (t/3597
        denominator = key count) and a missing key is unambiguously an error.

        DATA WRITE: producing the file mutates the data repo; it runs under the
        /data-mutation discipline (clean tree — enforced by the Write-Utf8NoBom guard —
        app-quiesce, second-agent count-reconcile) and must invert the CLEANED, live-id
        corpus (gated on t/3595). Use -WhatIf to preview without writing; -PassThru
        returns the built index in addition to writing it.
    .PARAMETER SummariesDir
        Directory of summary JSON files to invert. Default: Get-SummariesDir.
    .PARAMETER TaxonomyDir
        Directory holding the POV node files (accelerationist/safetyist/skeptic.json).
        Default: Get-TaxonomyDir.
    .PARAMETER OutputPath
        Where to write the index. Default: <TaxonomyDir>/source_index.json.
    .PARAMETER PassThru
        Return the built index object (ordered) instead of only writing it.
    .OUTPUTS
        [pscustomobject] the index (with -PassThru).
    .EXAMPLE
        Build-NodeSourceIndex -WhatIf
        # Preview: reports node/entry totals without writing.
    .EXAMPLE
        $ix = Build-NodeSourceIndex -PassThru
        $ix.index.'saf-beliefs-201'   # sources grounding that belief
    .LINK
        Get-TaxonomyHealth
    .LINK
        Show-AITriadHelp
    #>
    [CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'Medium')]
    [OutputType([pscustomobject])]
    param(
        [Parameter()]
        [string]$SummariesDir,

        [Parameter()]
        [string]$TaxonomyDir,

        [Parameter()]
        [string]$OutputPath,

        [Parameter()]
        [string]$SourcesDir,

        [switch]$PassThru
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    $SchemaVersion = 1
    $BuilderVersion = '1.4.0'   # bump on any output-shape/serialization change (NOT per run); 1.1.0: marksHash (t/4337); 1.2.0: duplicate-group evidence union, entries may carry via (t/4337, spec 7); 1.3.0: listed legacy chunks fold into their base, entries may carry chunk_of, header carries chunksHash (t/355, spec 6.2); 1.4.0: node source_refs become citation links with their own total (t/3182, D-147)

    if (-not $SummariesDir) { $SummariesDir = Get-SummariesDir }
    if (-not $TaxonomyDir)  { $TaxonomyDir  = Get-TaxonomyDir }
    if (-not $OutputPath)   { $OutputPath   = Join-Path $TaxonomyDir 'source_index.json' }
    if (-not $SourcesDir) {
        try { $SourcesDir = Get-SourcesDir }
        catch { Write-Warning "Build-NodeSourceIndex: no sources directory resolved ($($_.Exception.Message)); duplicate_of marks are not applied."; $SourcesDir = '' }
    }

    if (-not (Test-Path -LiteralPath $SummariesDir)) {
        throw (New-ActionableError -PassThru `
            -Goal 'Build the node→source index' `
            -Problem "Summaries directory not found: $SummariesDir" `
            -Location 'Build-NodeSourceIndex' `
            -NextSteps @('Confirm the data root resolves (Get-SummariesDir)', 'Pass -SummariesDir explicitly'))
    }

    # ── Live belief-node id set (acc/saf/skp) ───────────────────────────────────
    # The one shared function leg-c also uses (t/4441): keys are resolved ids, so a superseded node's links
    # fold onto its survivor; a missing POV file throws.
    $BeliefIds = Get-LiveBeliefNodeIds -TaxonomyDir $TaxonomyDir -Caller 'Build-NodeSourceIndex'
    $Live = $BeliefIds.Live
    if ($Live.Count -eq 0) {
        throw (New-ActionableError -PassThru `
            -Goal 'Build the node→source index' `
            -Problem 'No live belief-node ids loaded from the POV files' `
            -Location 'Build-NodeSourceIndex' `
            -NextSteps @('Confirm the POV node files are valid JSON with a nodes[] array'))
    }

    # ── Collect (per node) source entries ───────────────────────────────────────
    # inputHash (self-describing header, SO cond 1) is computed by the shared
    # Get-SummariesInputHash so the t/3598 staleness gate can never drift from the builder.
    $byNode = @{}   # node_id -> List[entry]
    foreach ($id in $Live) { $byNode[$id] = [System.Collections.Generic.List[object]]::new() }
    $nKp = 0; $nFc = 0; $nCitation = 0

    # duplicate_of (spec sections 6 and 7, t/4337): a marked copy's summary isn't read as its own
    # document. Its links come back through the group evidence union below: each copy link that
    # isn't near-equal to one already kept on that node is added, attributed to the canonical
    # (source_id) with the copy's exact id in `via`. Stored source ids are never rewritten (6.4).
    $resolution = Get-SourceResolution -SourcesDir $SourcesDir
    $allFiles = @(Get-ChildItem -LiteralPath $SummariesDir -Filter '*.json' -File | Sort-Object Name)
    # Legacy chunks (spec 6.2, t/355): a summary the legacy-chunk manifest lists is part of its base. Its
    # links join the base's group below and are written with `chunk_of` (or `via`, for a chunk of a copy).
    # Get-EvidenceChunkBase refuses a listed chunk whose base exists neither as a summary nor as a source
    # folder, and WARNs once for an unlisted id that only looks like a chunk; that one stays its own source.
    $knownDocs = @{}
    foreach ($f in $allFiles) { $knownDocs[$f.BaseName] = [pscustomobject]@{ HasSource = $false; Mark = $null } }
    if ($SourcesDir -and (Test-Path -LiteralPath $SourcesDir -PathType Container)) {
        foreach ($d in @(Get-ChildItem -LiteralPath $SourcesDir -Directory -Force | Where-Object { $_.Name -notmatch '^[._]' })) {
            $knownDocs[$d.Name] = [pscustomobject]@{ HasSource = $true; Mark = $null }
        }
    }
    $chunkManifest = Get-SourceResolutionChunk -Resolution $resolution
    foreach ($f in $allFiles) { $null = Get-EvidenceChunkBase -Id $f.BaseName -Docs $knownDocs -Manifest $chunkManifest }
    $files = @(Select-SelectableSummaryFile -Files $allFiles -Resolution $resolution -ExcludeChunks)
    $canonicals = [System.Collections.Generic.HashSet[string]]::new([string[]]@($resolution.Resolved.Values), [System.StringComparer]::Ordinal)
    foreach ($chunkId in @($chunkManifest.Keys)) { [void]$canonicals.Add((Resolve-SourceId -Resolution $resolution -Id ([string]$chunkId))) }
    $canonicalLinks = @{}   # canonical id -> its own links, for the union
    $renamedCopies = [System.Collections.Generic.List[object]]::new()
    foreach ($file in $files) {
        $raw = [System.IO.File]::ReadAllBytes($file.FullName)
        $s = [System.Text.Encoding]::UTF8.GetString($raw).TrimStart([char]0xFEFF) | ConvertFrom-Json
        if (-not $s.PSObject.Properties['doc_id'] -or -not $s.doc_id) { continue }
        $sourceId = [string]$s.doc_id
        if (-not (Test-SourceSelectable -Resolution $resolution -Id $sourceId)) {
            # A copy whose summary file is named differently from its doc_id: union it like the rest.
            $role = Get-SourceGroupRole -Resolution $resolution -Id $sourceId
            $renamedCopies.Add([pscustomobject]@{ CopyId = $sourceId; CanonicalId = $role.CanonicalId; Summary = $s; Kind = $role.Kind; Via = $role.Via })
            continue
        }
        $links = @(Get-NodeSourceIndexLink -Summary $s -SourceId $sourceId -Live $Live -ResolveMap $BeliefIds.ResolveMap)
        foreach ($l in $links) { $byNode[$l.node].Add($l.payload) }
        if ($canonicals.Contains($sourceId)) { $canonicalLinks[$sourceId] = $links }
    }

    # ── Duplicate-group evidence union (spec 7.4) ─────────────────────────────────
    $copies = @(Get-MarkedCopySummary -Files $allFiles -Resolution $resolution -Caller 'Build-NodeSourceIndex' -IncludeChunks) + @($renamedCopies)
    $nUnion = 0
    foreach ($g in @($copies | Group-Object CanonicalId)) {
        $canonicalId = [string]$g.Name
        $members = [System.Collections.Generic.List[object]]::new()
        $own = if ($canonicalLinks.ContainsKey($canonicalId)) { $canonicalLinks[$canonicalId] } else { @() }
        $members.Add([pscustomobject]@{ Id = $canonicalId; Links = @($own) })
        # Group-Object keeps the input order, which Get-MarkedCopySummary put in spec 7.1 order: copies,
        # then the canonical's chunks, then each copy's chunks. Merge-GroupEvidence keeps chunks in it.
        foreach ($c in $g.Group) {
            $members.Add([pscustomobject]@{
                    Id = $c.CopyId; Kind = $c.Kind; Via = $c.Via
                    Links = @(Get-NodeSourceIndexLink -Summary $c.Summary -SourceId $canonicalId -Live $Live -ResolveMap $BeliefIds.ResolveMap)
                })
        }
        $u = Merge-GroupEvidence -CanonicalId $canonicalId -Members $members.ToArray()
        foreach ($nid in $u.Keys) {
            foreach ($e in @($u[$nid])) {
                $hasVia = [bool]$e.PSObject.Properties['via']; $hasChunk = [bool]$e.PSObject.Properties['chunk_of']
                if (-not $hasVia -and -not $hasChunk) { continue }   # the canonical's own entries are already in
                $p = $e.payload
                # `via` and `chunk_of` are provenance only: NO consumer branches on them. THE EXEMPTION LAPSES
                # the moment a reader of source_index.json branches on either (spec 7.6, 7.6a). An entry
                # carries at most one of them.
                $row = [ordered]@{
                    source_id = $p.source_id; link_source = $p.link_source; quote = $p.quote
                    doc_position = $p.doc_position; evidence_level = $p.evidence_level
                    extraction_confidence = $p.extraction_confidence
                }
                if ($hasVia) { $row['via'] = [string]$e.via } else { $row['chunk_of'] = [string]$e.chunk_of }
                $byNode[$nid].Add([pscustomobject]$row)
                $nUnion++
            }
        }
    }
    if ($nUnion -gt 0) { Write-Verbose "Build-NodeSourceIndex: $nUnion entr(ies) added from marked copies and legacy chunks by the spec 7 evidence union." }

    # D-147 / t/3182: a node's own source_refs are citations only when no passage from that
    # document was linked by a summary (or the duplicate-group evidence union). They never
    # count as evidence. The live AI pack stays citation-free until the #8527 reader is
    # production; made-up and new-topic packs may use the citation link kind.
    $emitCitations = [string](Get-AITriadTopicManifest)['topic']['id'] -ne 'ai-policy'
    if ($emitCitations) {
        foreach ($node in @($BeliefIds.Nodes)) {
            if (-not $node.PSObject.Properties['source_refs']) { continue }
            $resolved = [string](Resolve-NodeSourceIndexId ([string]$node.id) $BeliefIds.ResolveMap)
            if (-not $resolved -or -not $Live.Contains($resolved)) { continue }
            $evidenceSources = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
            foreach ($entry in @($byNode[$resolved])) {
                if ($entry.link_source -in @('key_point', 'factual_claim')) { [void]$evidenceSources.Add([string]$entry.source_id) }
            }
            foreach ($ref in @($node.source_refs)) {
                $sourceId = ([string]$ref).Trim()
                if (-not $sourceId -or $evidenceSources.Contains($sourceId)) { continue }
                $byNode[$resolved].Add([pscustomobject]@{
                    source_id = $sourceId; link_source = 'citation'; quote = $null
                    doc_position = $null; evidence_level = $null; extraction_confidence = $null
                })
            }
        }
    }

    # CL (t/1112, p/70#379): a blank span in a stored array quote is an upstream defect and stays visible in the payload (not dropped); the build says how many it met.
    $nBlankSpans = 0
    foreach ($nid in @($byNode.Keys)) {
        foreach ($e in $byNode[$nid]) {
            if ($e.quote -is [System.Collections.IEnumerable] -and $e.quote -isnot [string]) { $nBlankSpans += @(@($e.quote) | Where-Object { $_ -is [string] -and [string]::IsNullOrWhiteSpace($_) }).Count }
        }
    }
    if ($nBlankSpans -gt 0) { Write-Warning "Build-NodeSourceIndex: $nBlankSpans blank span(s) in array quotes were kept as stored (an upstream defect in the summaries: a key point's verbatim holds an empty string)." }

    $inputHash = Get-SummariesInputHash -SummariesDir $SummariesDir
    # Separate from inputHash so the citation gate can still check summaries when no sources
    # checkout exists (-SkipSourceResolution); it compares marksHash only when sources resolve.
    $marksHash = Get-SourceMarksHash -Resolution $resolution
    # The legacy-chunk manifest is a third input (t/355): a changed list changes the correct index without
    # touching a summary or a mark, so the header carries its hash for the staleness check too.
    $chunksHash = Get-SourceChunksHash -Resolution $resolution

    # ── Dedup + ordinal sort per node ───────────────────────────────────────────
    # Dedup key: source_id | quote | link_source | doc_position (SO cond 2 / CL #4).
    # Collision survivor: max extraction_confidence (carry paired evidence_level).
    $dpKey = { param($v) if ($null -eq $v) { "`u{0000}" } else { [string]$v } }   # null sorts/keys distinctly
    # t/1112 (c): a quote may be an array of spans; key it by its spans joined with a separator that cannot occur in text,
    # so ['a b'] and ['a', 'b'] stay different entries and a plain string keys exactly as before.
    $quoteKey = { param($q) if ($q -is [System.Collections.IEnumerable] -and $q -isnot [string]) { "`u{0002}" + (@($q) -join "`u{0002}") } else { [string]$q } }
    function script:EntrySortKey($e) {
        # ordinal composite: source_id, doc_position (nulls last via high sentinel), quote, link_source
        $dp = if ($null -eq $e.doc_position) { "`u{FFFF}" } else { [string]$e.doc_position }
        $qk = if ($e.quote -is [System.Collections.IEnumerable] -and $e.quote -isnot [string]) { "`u{0002}" + (@($e.quote) -join "`u{0002}") } else { [string]$e.quote }
        "{0}`u{0001}{1}`u{0001}{2}`u{0001}{3}" -f $e.source_id, $dp, $qk, $e.link_source
    }
    $ordinalEntry = [System.Comparison[object]] {
        param($a, $b) [string]::CompareOrdinal((script:EntrySortKey $a), (script:EntrySortKey $b))
    }

    $index = [ordered]@{}
    $nodeIds = [System.Collections.Generic.List[string]]::new()
    foreach ($id in $Live) { $nodeIds.Add($id) }
    $nodeIds.Sort([System.StringComparer]::Ordinal)

    $totalEntries = 0
    foreach ($id in $nodeIds) {
        $raw = $byNode[$id]
        # dedup
        $seen = @{}
        $keep = [System.Collections.Generic.List[object]]::new()
        foreach ($e in $raw) {
            $k = '{0}|{1}|{2}|{3}' -f $e.source_id, (& $quoteKey $e.quote), $e.link_source, (& $dpKey $e.doc_position)
            if (-not $seen.ContainsKey($k)) {
                $seen[$k] = $keep.Count; $keep.Add($e)
            } else {
                $ix = $seen[$k]; $cur = $keep[$ix]
                # Spec 7.4: the canonical wins ties. A union entry (via) never displaces one of its own.
                $eUnion = $e.PSObject.Properties['via'] -or $e.PSObject.Properties['chunk_of']
                $curUnion = $cur.PSObject.Properties['via'] -or $cur.PSObject.Properties['chunk_of']
                if ($eUnion -and -not $curUnion) { continue }
                $newC = if ($null -eq $e.extraction_confidence) { -1 } else { [double]$e.extraction_confidence }
                $curC = if ($null -eq $cur.extraction_confidence) { -1 } else { [double]$cur.extraction_confidence }
                if ($newC -gt $curC) { $keep[$ix] = $e }   # survivor = max extraction_confidence (carries its evidence_level)
            }
        }
        $arr = $keep.ToArray()
        [System.Array]::Sort($arr, $ordinalEntry)
        $index[$id] = $arr
        $totalEntries += $arr.Count
        # byLinkSource is counted POST-dedup (t/3596#8 fix — CL reconcile): the per-class
        # split must match `entries`, so it counts the kept entries, not raw pre-dedup links.
        foreach ($e in $arr) {
            if ($e.link_source -eq 'key_point') { $nKp++ }
            elseif ($e.link_source -eq 'factual_claim') { $nFc++ }
            elseif ($e.link_source -eq 'citation') { $nCitation++ }
        }
    }

    # A citation total, even 0, tells the reader this index can tell a cited node from an unsourced one (lib/sourceIndex
    # indexDistinguishesCited). An index built without citation links must not carry it.
    $byLinkSource = [ordered]@{ key_point = $nKp; factual_claim = $nFc }
    if ($emitCitations) { $byLinkSource['citation'] = $nCitation }

    $result = [ordered]@{
        schemaVersion = $SchemaVersion
        builder       = 'Build-NodeSourceIndex'
        builderVersion = $BuilderVersion
        inputHash     = $inputHash
        marksHash     = $marksHash
        chunksHash    = $chunksHash
        totals        = [ordered]@{
            nodes   = $nodeIds.Count
            entries = $totalEntries
            byLinkSource = $byLinkSource
        }
        index = $index
    }

    Write-Host "Build-NodeSourceIndex: $($nodeIds.Count) live nodes, $totalEntries entries (key_point=$nKp, factual_claim=$nFc$(if ($emitCitations) { ", citation=$nCitation" })), inputHash=$($inputHash.Substring(0,12))…"

    # -Depth must exceed the deepest nesting (index → node → entry).
    $json = $result | ConvertTo-Json -Depth 8
    if ($PSCmdlet.ShouldProcess($OutputPath, "Write node→source index ($($nodeIds.Count) nodes, $totalEntries entries)")) {
        Write-Utf8NoBom -Path $OutputPath -Value $json
        Write-Host "Wrote $OutputPath"
    }
    # -PassThru returns the ON-DISK shape (parsed back), so a consumer sees the same
    # structure whether they read the file or -PassThru — the index's node ids are
    # object properties, not an in-memory OrderedDictionary's .NET members.
    if ($PassThru) { $json | ConvertFrom-Json }
}
