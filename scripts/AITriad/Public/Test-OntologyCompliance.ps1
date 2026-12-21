# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-OntologyCompliance {
    <#
    .SYNOPSIS
        Tests taxonomy data for ontological compliance (DOLCE, BDI, AIF).
    .DESCRIPTION
        Runs structured checks against the taxonomy, summaries, edges, conflicts,
        and debates to verify compliance with the project's ontological framework:

        - Schema validation against JSON schemas
        - Referential integrity (edges, situation_refs, conflict_ids)
        - DOLCE checks (genus-differentia descriptions, D&S roles)
        - BDI checks (category/bdi_layer alignment)
        - AIF checks (canonical edge types, node_scope population)

        Each check emits pass/fail with actionable fix instructions.
    .PARAMETER RepoRoot
        Repository root path. Defaults to module-resolved root.
    .PARAMETER PassThru
        Return the results object for piping.
    .PARAMETER Quiet
        Only show failures and warnings.
    .EXAMPLE
        Test-OntologyCompliance
    .EXAMPLE
        $r = Test-OntologyCompliance -PassThru; $r.Failures
    .LINK
        Show-AITriadHelp
    .LINK
        Get-Tax
    .LINK
        Get-GraphNode
    .LINK
        Get-TaxonomyHealth
    .LINK
        Compare-Taxonomy
    .LINK
        Test-TaxonomyIntegrity
    .LINK
        Get-RelevantTaxonomyNodes
    #>
    [CmdletBinding()]
    param(
        [string]$RepoRoot = $script:RepoRoot,
        [switch]$PassThru,
        [switch]$Quiet
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    $TaxDir       = Get-TaxonomyDir
    $SummariesDir = Get-SummariesDir
    $ConflictsDir = Get-ConflictsDir
    $DebatesDir   = Get-DebatesDir

    $Results = [System.Collections.Generic.List[PSObject]]::new()
    # The checks below (one function each, t/2684) report through Add-OcCheck into this one list; the pass/warn/fail
    # counts are the list's own, taken at the summary.
    $Oc = [PSCustomObject]@{ Results = $Results; Quiet = [bool]$Quiet }

    Write-Host "`n══════════════════════════════════════════════════════════════" -ForegroundColor Cyan
    Write-Host "  ONTOLOGY COMPLIANCE AUDIT" -ForegroundColor White
    Write-Host "══════════════════════════════════════════════════════════════`n" -ForegroundColor Cyan

    # ── Load data ─────────────────────────────────────────────────────────────
    $PovFiles = Get-TopicPovFileMapForRead   # camp keys then situations from the manifest, a read path (t/1973 slice 13)
    $AllNodes = Read-OcNodes -Oc $Oc -TaxDir $TaxDir -PovFiles $PovFiles
    $AllEdges = @(Read-OcEdges -Oc $Oc -TaxDir $TaxDir)

    # ══════════════════════════════════════════════════════════════════════════
    # 1. SCHEMA VALIDATION
    # ══════════════════════════════════════════════════════════════════════════
    Write-Host "── Schema ──" -ForegroundColor Cyan
    Test-OcFilesParse -Oc $Oc -TaxDir $TaxDir -PovFiles $PovFiles
    Test-OcRequiredFields -Oc $Oc -AllNodes $AllNodes

    # ══════════════════════════════════════════════════════════════════════════
    # 2. REFERENTIAL INTEGRITY
    # ══════════════════════════════════════════════════════════════════════════
    Write-Host "── Referential Integrity ──" -ForegroundColor Cyan
    Test-OcEdgeRefs -Oc $Oc -AllNodes $AllNodes -AllEdges $AllEdges
    Test-OcSituationRefs -Oc $Oc -AllNodes $AllNodes
    Test-OcParentRefs -Oc $Oc -AllNodes $AllNodes

    # ══════════════════════════════════════════════════════════════════════════
    # 3. DOLCE CHECKS
    # ══════════════════════════════════════════════════════════════════════════
    Write-Host "── DOLCE ──" -ForegroundColor Cyan
    Test-OcGenus -Oc $Oc -AllNodes $AllNodes
    Test-OcBoundary -Oc $Oc -AllNodes $AllNodes
    Test-OcCategoryField -Oc $Oc -AllNodes $AllNodes

    # ══════════════════════════════════════════════════════════════════════════
    # 4. BDI CHECKS
    # ══════════════════════════════════════════════════════════════════════════
    Write-Host "── BDI ──" -ForegroundColor Cyan
    Test-OcCategoryValues -Oc $Oc -AllNodes $AllNodes
    Test-OcBdiLayers -Oc $Oc -DebatesDir $DebatesDir
    Test-OcSituationBdi -Oc $Oc -AllNodes $AllNodes

    # ══════════════════════════════════════════════════════════════════════════
    # 5. AIF CHECKS
    # ══════════════════════════════════════════════════════════════════════════
    Write-Host "── AIF ──" -ForegroundColor Cyan
    Test-OcEdgeTypes -Oc $Oc -AllEdges $AllEdges
    Test-OcNodeScope -Oc $Oc -AllNodes $AllNodes

    # ══════════════════════════════════════════════════════════════════════════
    # SUMMARY
    # ══════════════════════════════════════════════════════════════════════════
    $Passed = @($Results | Where-Object { $_.Status -eq 'pass' }).Count
    $Warned = @($Results | Where-Object { $_.Status -eq 'warn' }).Count
    $Failed = @($Results | Where-Object { $_.Status -eq 'fail' }).Count
    Write-OcSummary -Passed $Passed -Warned $Warned -Failed $Failed

    if ($PassThru) {
        return [PSCustomObject][ordered]@{
            Timestamp = (Get-Date).ToString('o')
            NodeCount = $AllNodes.Count
            EdgeCount = $AllEdges.Count
            Passed    = $Passed
            Warned    = $Warned
            Failed    = $Failed
            Checks    = $Results.ToArray()
            Failures  = @($Results | Where-Object { $_.Status -eq 'fail' })
            Warnings  = @($Results | Where-Object { $_.Status -eq 'warn' })
        }
    }
}

# ── The checks of Test-OntologyCompliance (t/2684: split from the one function, behaviour unchanged) ─────────────────
# Each takes the run's $Oc (its result list and -Quiet) and reports through Add-OcCheck. They run under the caller's
# StrictMode and ErrorActionPreference.

function Add-OcCheck {
    param(
        [Parameter(Mandatory)]$Oc,
        [string]$Category,
        [string]$Check,
        [ValidateSet('pass','fail','warn')]
        [string]$Status,
        [string]$Detail,
        [string[]]$Fix = @()
    )
    $Oc.Results.Add([PSCustomObject][ordered]@{
        Category = $Category
        Check    = $Check
        Status   = $Status
        Detail   = $Detail
        Fix      = $Fix -join '; '
    })
    switch ($Status) {
        'pass' { if (-not $Oc.Quiet) { Write-Host "  PASS  $Category / $Check" -ForegroundColor Green } }
        'fail' { Write-Host "  FAIL  $Category / $Check — $Detail" -ForegroundColor Red; if ($Fix) { foreach ($F in $Fix) { Write-Host "        Fix: $F" -ForegroundColor Yellow } } }
        'warn' { Write-Host "  WARN  $Category / $Check — $Detail" -ForegroundColor Yellow }
    }
}

function Read-OcNodes {
    # Every node of the POV files, by id: @{ Node; POV }. A file that does not parse is a Schema failure.
    param([Parameter(Mandatory)]$Oc, [string]$TaxDir, [System.Collections.IDictionary]$PovFiles)
    $AllNodes = @{}
    foreach ($PovKey in $PovFiles.Keys) {
        $FilePath = Join-Path $TaxDir $PovFiles[$PovKey]
        if (Test-Path $FilePath) {
            try {
                $Data = Get-Content -Raw -Path $FilePath | ConvertFrom-Json
                foreach ($Node in $Data.nodes) {
                    $AllNodes[$Node.id] = @{ Node = $Node; POV = $PovKey }
                }
            }
            catch {
                Add-OcCheck -Oc $Oc -Category 'Schema' -Check "Parse $($PovFiles[$PovKey])" -Status 'fail' `
                    -Detail "JSON parse failed: $($_.Exception.Message)" `
                    -Fix "Fix JSON syntax in $($PovFiles[$PovKey])"
            }
        }
    }
    return $AllNodes
}

function Read-OcEdges {
    param([Parameter(Mandatory)]$Oc, [string]$TaxDir)
    $EdgesPath = Join-Path $TaxDir 'edges.json'
    $AllEdges = @()
    if (Test-Path $EdgesPath) {
        try {
            $EdgesData = Get-Content -Raw -Path $EdgesPath | ConvertFrom-Json
            $AllEdges = @($EdgesData.edges)
        }
        catch {
            Add-OcCheck -Oc $Oc -Category 'Schema' -Check 'Parse edges.json' -Status 'fail' `
                -Detail "JSON parse failed: $($_.Exception.Message)"
        }
    }
    return $AllEdges
}

function Test-OcFilesParse {
    param([Parameter(Mandatory)]$Oc, [string]$TaxDir, [System.Collections.IDictionary]$PovFiles)
    # Check all taxonomy files parse
    foreach ($PovKey in $PovFiles.Keys) {
        $FilePath = Join-Path $TaxDir $PovFiles[$PovKey]
        if (Test-Path $FilePath) {
            Add-OcCheck -Oc $Oc -Category 'Schema' -Check "Parse $($PovFiles[$PovKey])" -Status 'pass' -Detail 'OK'
        }
        else {
            Add-OcCheck -Oc $Oc -Category 'Schema' -Check "Exists $($PovFiles[$PovKey])" -Status 'fail' `
                -Detail "File not found" -Fix "Ensure $($PovFiles[$PovKey]) exists in taxonomy/Origin/"
        }
    }
}

function Measure-OcRequiredFields {
    # How many nodes miss each required field: @{ Id; Label; Desc }.
    param([hashtable]$AllNodes)
    $MissingId = 0; $MissingLabel = 0; $MissingDesc = 0
    foreach ($Entry in $AllNodes.Values) {
        $N = $Entry.Node
        if (-not $N.PSObject.Properties['id'] -or -not $N.id) { $MissingId++ }
        if (-not $N.PSObject.Properties['label'] -or -not $N.label) { $MissingLabel++ }
        if (-not $N.PSObject.Properties['description'] -or -not $N.description) { $MissingDesc++ }
    }
    @{ Id = $MissingId; Label = $MissingLabel; Desc = $MissingDesc }
}

function Test-OcRequiredFields {
    param([Parameter(Mandatory)]$Oc, [hashtable]$AllNodes)
    # Check required fields on all nodes
    $Missing = Measure-OcRequiredFields -AllNodes $AllNodes
    $MissingId = $Missing.Id; $MissingLabel = $Missing.Label; $MissingDesc = $Missing.Desc

    if ($MissingId -eq 0 -and $MissingLabel -eq 0 -and $MissingDesc -eq 0) {
        Add-OcCheck -Oc $Oc -Category 'Schema' -Check 'Required fields (id, label, description)' -Status 'pass' -Detail "All $($AllNodes.Count) nodes OK"
    }
    else {
        Add-OcCheck -Oc $Oc -Category 'Schema' -Check 'Required fields' -Status 'fail' `
            -Detail "Missing: id=$MissingId, label=$MissingLabel, description=$MissingDesc" `
            -Fix 'Run: grep for nodes with null id/label/description fields'
    }
}

function Test-OcEdgeRefs {
    param([Parameter(Mandatory)]$Oc, [hashtable]$AllNodes, [object[]]$AllEdges)
    # Edge references valid nodes
    $OrphanEdges = 0
    $OrphanEdgeDetails = [System.Collections.Generic.List[string]]::new()
    foreach ($Edge in $AllEdges) {
        $SrcOk = $AllNodes.ContainsKey($Edge.source) -or $Edge.source -match '^pol-'
        $TgtOk = $AllNodes.ContainsKey($Edge.target) -or $Edge.target -match '^pol-'
        if (-not $SrcOk -or -not $TgtOk) {
            $OrphanEdges++
            if ($OrphanEdgeDetails.Count -lt 5) {
                $OrphanEdgeDetails.Add("$($Edge.source) → $($Edge.target)")
            }
        }
    }

    if ($OrphanEdges -eq 0) {
        Add-OcCheck -Oc $Oc -Category 'Integrity' -Check 'Edge node references' -Status 'pass' -Detail "All $($AllEdges.Count) edges valid"
    }
    else {
        Add-OcCheck -Oc $Oc -Category 'Integrity' -Check 'Edge node references' -Status 'fail' `
            -Detail "$OrphanEdges edge(s) reference missing nodes (e.g. $($OrphanEdgeDetails[0]))" `
            -Fix 'Run: Get-Edge | Where-Object orphan to find and remove stale edges'
    }
}

function Test-OcSituationRefs {
    param([Parameter(Mandatory)]$Oc, [hashtable]$AllNodes)
    # situation_refs reference valid cc- nodes
    $BadRefs = 0
    foreach ($Entry in $AllNodes.Values) {
        $N = $Entry.Node
        $Refs = $null
        if ($N.PSObject.Properties['situation_refs']) { $Refs = $N.situation_refs }
        elseif ($N.PSObject.Properties['cross_cutting_refs']) { $Refs = $N.cross_cutting_refs }
        if ($Refs) {
            foreach ($Ref in @($Refs)) {
                if ($Ref -and -not $AllNodes.ContainsKey($Ref)) { $BadRefs++ }
            }
        }
    }

    if ($BadRefs -eq 0) {
        Add-OcCheck -Oc $Oc -Category 'Integrity' -Check 'situation_refs targets' -Status 'pass' -Detail 'All refs valid'
    }
    else {
        Add-OcCheck -Oc $Oc -Category 'Integrity' -Check 'situation_refs targets' -Status 'fail' `
            -Detail "$BadRefs ref(s) point to missing nodes" `
            -Fix 'Grep for situation_refs values that are not in situations.json node IDs'
    }
}

function Test-OcParentRefs {
    param([Parameter(Mandatory)]$Oc, [hashtable]$AllNodes)
    # parent_id references valid nodes in same file
    $BadParents = 0
    foreach ($Entry in $AllNodes.Values) {
        $N = $Entry.Node
        if ($N.PSObject.Properties['parent_id'] -and $N.parent_id) {
            if (-not $AllNodes.ContainsKey($N.parent_id)) { $BadParents++ }
        }
    }

    if ($BadParents -eq 0) {
        Add-OcCheck -Oc $Oc -Category 'Integrity' -Check 'parent_id references' -Status 'pass' -Detail 'All valid'
    }
    else {
        Add-OcCheck -Oc $Oc -Category 'Integrity' -Check 'parent_id references' -Status 'fail' `
            -Detail "$BadParents node(s) have parent_id pointing to missing nodes" `
            -Fix 'Set orphaned parent_id to $null or correct the reference'
    }
}

function Test-OcGenus {
    param([Parameter(Mandatory)]$Oc, [hashtable]$AllNodes)
    # Genus-differentia pattern compliance
    $GenusOk = 0; $GenusFail = 0
    $GenusFailIds = [System.Collections.Generic.List[string]]::new()
    foreach ($Entry in $AllNodes.Values) {
        $N = $Entry.Node; $Pov = $Entry.POV
        $NDesc = if ($N.PSObject.Properties['description']) { [string]$N.description } else { '' }
        if (-not $NDesc) { $GenusFail++; continue }

        if ($Pov -eq 'situations') {
            $IsGenus = $NDesc -match '^A\s+situation\s+that\s+'
        }
        else {
            $IsGenus = $NDesc -match '^An?\s+(Belief|Desire|Intention)\s+within\s+'
        }

        if ($IsGenus) { $GenusOk++ }
        else {
            $GenusFail++
            if ($GenusFailIds.Count -lt 10) { $GenusFailIds.Add($N.id) }
        }
    }

    $GenusPct = [Math]::Round($GenusOk / [Math]::Max(1, $AllNodes.Count) * 100, 1)
    if ($GenusPct -ge 90) {
        Add-OcCheck -Oc $Oc -Category 'DOLCE' -Check "Genus-differentia descriptions ($GenusPct%)" -Status 'pass' `
            -Detail "$GenusOk/$($AllNodes.Count) nodes compliant"
    }
    elseif ($GenusPct -ge 50) {
        Add-OcCheck -Oc $Oc -Category 'DOLCE' -Check "Genus-differentia descriptions ($GenusPct%)" -Status 'warn' `
            -Detail "$GenusFail node(s) non-compliant (e.g. $($GenusFailIds[0]))" `
            -Fix 'Run Invoke-AttributeExtraction to regenerate descriptions'
    }
    else {
        Add-OcCheck -Oc $Oc -Category 'DOLCE' -Check "Genus-differentia descriptions ($GenusPct%)" -Status 'fail' `
            -Detail "$GenusFail node(s) non-compliant" `
            -Fix @('Run Invoke-AttributeExtraction -Force to regenerate', "First 10: $($GenusFailIds -join ', ')")
    }
}

function Test-OcBoundary {
    param([Parameter(Mandatory)]$Oc, [hashtable]$AllNodes)
    # Encompasses/Excludes clause compliance
    $BoundaryOk = 0; $BoundaryFail = 0
    $BoundaryFailIds = [System.Collections.Generic.List[string]]::new()
    foreach ($Entry in $AllNodes.Values) {
        $N = $Entry.Node
        $NDesc = if ($N.PSObject.Properties['description']) { [string]$N.description } else { '' }
        if (-not $NDesc) { $BoundaryFail++; continue }
        $HasEncompasses = $NDesc -match 'Encompasses:'
        $HasExcludes    = $NDesc -match 'Excludes:'
        if ($HasEncompasses -and $HasExcludes) { $BoundaryOk++ }
        else {
            $BoundaryFail++
            if ($BoundaryFailIds.Count -lt 10) { $BoundaryFailIds.Add($N.id) }
        }
    }

    $BoundaryPct = [Math]::Round($BoundaryOk / [Math]::Max(1, $AllNodes.Count) * 100, 1)
    if ($BoundaryPct -ge 90) {
        Add-OcCheck -Oc $Oc -Category 'DOLCE' -Check "Encompasses/Excludes clauses ($BoundaryPct%)" -Status 'pass' `
            -Detail "$BoundaryOk/$($AllNodes.Count) nodes have boundary clauses"
    }
    elseif ($BoundaryPct -ge 50) {
        Add-OcCheck -Oc $Oc -Category 'DOLCE' -Check "Encompasses/Excludes clauses ($BoundaryPct%)" -Status 'warn' `
            -Detail "$BoundaryFail node(s) missing clauses (e.g. $($BoundaryFailIds[0]))" `
            -Fix 'Run Invoke-DescriptionRewrite.ps1 to add boundary clauses'
    }
    else {
        Add-OcCheck -Oc $Oc -Category 'DOLCE' -Check "Encompasses/Excludes clauses ($BoundaryPct%)" -Status 'fail' `
            -Detail "$BoundaryFail node(s) missing clauses" `
            -Fix @('Run Invoke-DescriptionRewrite.ps1 to add boundary clauses', "First 10: $($BoundaryFailIds -join ', ')")
    }
}

function Test-OcCategoryField {
    param([Parameter(Mandatory)]$Oc, [hashtable]$AllNodes)
    # Category field present on POV nodes
    $PovNoCat = 0
    foreach ($Entry in $AllNodes.Values) {
        if ($Entry.POV -eq 'situations') { continue }
        $N = $Entry.Node
        if (-not $N.PSObject.Properties['category'] -or -not $N.category) { $PovNoCat++ }
    }

    if ($PovNoCat -eq 0) {
        Add-OcCheck -Oc $Oc -Category 'DOLCE' -Check 'Category field on POV nodes' -Status 'pass' -Detail 'All POV nodes have category'
    }
    else {
        Add-OcCheck -Oc $Oc -Category 'DOLCE' -Check 'Category field on POV nodes' -Status 'fail' `
            -Detail "$PovNoCat POV node(s) missing category" `
            -Fix 'Add category (Beliefs/Desires/Intentions) to nodes missing it'
    }
}

function Measure-OcCategoryValues {
    # How many POV nodes carry a pre-BDI category, and how many some other non-BDI value: @{ Legacy; Invalid }.
    param([hashtable]$AllNodes)
    # Category values are valid BDI names
    $ValidCats = @('Beliefs', 'Desires', 'Intentions')
    $InvalidCats = 0; $LegacyCats = 0
    foreach ($Entry in $AllNodes.Values) {
        if ($Entry.POV -eq 'situations') { continue }
        $N = $Entry.Node
        if ($N.PSObject.Properties['category'] -and $N.category) {
            if ($N.category -in @('Data/Facts', 'Goals/Values', 'Methods/Arguments')) { $LegacyCats++ }
            elseif ($N.category -notin $ValidCats) { $InvalidCats++ }
        }
    }
    @{ Legacy = $LegacyCats; Invalid = $InvalidCats }
}

function Test-OcCategoryValues {
    param([Parameter(Mandatory)]$Oc, [hashtable]$AllNodes)
    $Counts = Measure-OcCategoryValues -AllNodes $AllNodes
    $LegacyCats = $Counts.Legacy; $InvalidCats = $Counts.Invalid

    if ($LegacyCats -eq 0 -and $InvalidCats -eq 0) {
        Add-OcCheck -Oc $Oc -Category 'BDI' -Check 'Category values (Beliefs/Desires/Intentions)' -Status 'pass' -Detail 'All valid'
    }
    else {
        $Msg = @()
        if ($LegacyCats -gt 0) { $Msg += "$LegacyCats legacy (pre-BDI migration)" }
        if ($InvalidCats -gt 0) { $Msg += "$InvalidCats invalid" }
        Add-OcCheck -Oc $Oc -Category 'BDI' -Check 'Category values' -Status 'fail' `
            -Detail ($Msg -join ', ') `
            -Fix 'Run Invoke-BDIMigration.ps1 to migrate remaining legacy values'
    }
}

function Test-OcBdiLayers {
    param([Parameter(Mandatory)]$Oc, [string]$DebatesDir)
    # bdi_layer values on debates
    $BadBdi = 0
    $ValidBdiLayers = @('belief', 'desire', 'intention')
    $LegacyBdiLayers = @('value', 'conceptual')
    if (Test-Path $DebatesDir) {
        foreach ($DebFile in Get-ChildItem -Path $DebatesDir -Filter '*.json' -File -ErrorAction SilentlyContinue) {
            try {
                $Raw = Get-Content -Raw -Path $DebFile.FullName
                foreach ($Legacy in $LegacyBdiLayers) {
                    if ($Raw -match """bdi_layer""\s*:\s*""$Legacy""") { $BadBdi++ }
                }
            }
            catch { }
        }
    }

    if ($BadBdi -eq 0) {
        Add-OcCheck -Oc $Oc -Category 'BDI' -Check 'bdi_layer values (no legacy)' -Status 'pass' -Detail 'No legacy values found'
    }
    else {
        Add-OcCheck -Oc $Oc -Category 'BDI' -Check 'bdi_layer values' -Status 'fail' `
            -Detail "$BadBdi occurrence(s) of legacy bdi_layer values" `
            -Fix 'Run Invoke-BDIMigration.ps1 to fix value→desire, conceptual→intention'
    }
}

function Test-OcSituationBdi {
    param([Parameter(Mandatory)]$Oc, [hashtable]$AllNodes)
    # Situation interpretations: per-POV BDI decomposition (t/1312)
    # Every non-deprecated situation must carry a proper interpretations block where
    # {accelerationist, safetyist, skeptic} each have non-empty belief + desire +
    # intention. Deprecation is signalled by a description that starts with '[DEPRECATED]'.
    # Classification logic extracted to the Private helper Test-SituationBdiDecomposition
    # (t/2332) so it can be unit-tested against synthetic fixtures independent of the live
    # corpus — the live-data NNN/NNN baseline now lives in the data-triggered compliance
    # job (tests/data-compliance/), not this required gate. CL-approved Detail wording
    # (t/1312#2) stays here, below.
    $SitNodes = foreach ($Entry in $AllNodes.Values) {
        if ($Entry.POV -eq 'situations') { $Entry.Node }
    }
    $SitResult = Test-SituationBdiDecomposition -Node @($SitNodes)
    $SitPass             = $SitResult.Pass
    $SitNonDep           = $SitResult.NonDeprecated
    $SitDeprecated       = $SitResult.Deprecated
    $SitNonDecomposed    = $SitResult.NonDecomposed
    $SitEmpty            = $SitResult.Empty
    $SitNonDecomposedIds = @($SitResult.NonDecomposedIds)
    $SitEmptyIds         = @($SitResult.EmptyIds)

    $SitFail = $SitResult.Fail
    if ($SitFail -eq 0) {
        Add-OcCheck -Oc $Oc -Category 'BDI' `
            -Check   'Situation interpretations: per-POV BDI decomposition' `
            -Status  'pass' `
            -Detail  "$SitPass / $SitNonDep non-deprecated situations carry full per-POV BDI decomposition ($SitDeprecated exempt via [DEPRECATED] prefix)."
    } else {
        $IdSample = @()
        if ($SitNonDecomposedIds.Count -gt 0) {
            $more = if ($SitNonDecomposed -gt $SitNonDecomposedIds.Count) { " (+ $($SitNonDecomposed - $SitNonDecomposedIds.Count) more)" } else { '' }
            $IdSample += "non-decomposed sample: $($SitNonDecomposedIds -join ', ')$more"
        }
        if ($SitEmptyIds.Count -gt 0) {
            $more = if ($SitEmpty -gt $SitEmptyIds.Count) { " (+ $($SitEmpty - $SitEmptyIds.Count) more)" } else { '' }
            $IdSample += "empty sample: $($SitEmptyIds -join ', ')$more"
        }
        Add-OcCheck -Oc $Oc -Category 'BDI' `
            -Check   'Situation interpretations: per-POV BDI decomposition' `
            -Status  'fail' `
            -Detail  "$SitPass / $SitNonDep non-deprecated situations have full per-POV BDI decomposition (all three POVs carry non-empty belief + desire + intention). $SitFail fail: $SitNonDecomposed non-decomposed, $SitEmpty missing the interpretations block. $($IdSample -join '; ')" `
            -Fix @(
                'Run the situation BDI-decomposition backfill to expand non-decomposed / empty interpretations.',
                "For any NEW situation, call the CL-owned UsageID via Invoke-AIByUsage -UsageId 'enrichment.situation-bdi-decomposition' -Values @{situation_id=...; label=...; description=...; existing_interpretations=...} — reuse the prompt, do not fork it."
            )
    }
}

function Test-OcEdgeTypes {
    param([Parameter(Mandatory)]$Oc, [object[]]$AllEdges)
    # Canonical edge types
    $CanonicalTypes = @('SUPPORTS', 'CONTRADICTS', 'ASSUMES', 'WEAKENS', 'RESPONDS_TO', 'TENSION_WITH', 'INTERPRETS')
    $NonCanonical = 0
    $NonCanonicalTypes = @{}
    foreach ($Edge in $AllEdges) {
        if ($Edge.type -notin $CanonicalTypes) {
            $NonCanonical++
            if (-not $NonCanonicalTypes.ContainsKey($Edge.type)) { $NonCanonicalTypes[$Edge.type] = 0 }
            $NonCanonicalTypes[$Edge.type]++
        }
    }

    if ($NonCanonical -eq 0) {
        Add-OcCheck -Oc $Oc -Category 'AIF' -Check 'Canonical edge types' -Status 'pass' -Detail "All $($AllEdges.Count) edges use canonical types"
    }
    else {
        $TypeList = ($NonCanonicalTypes.GetEnumerator() | Sort-Object Value -Descending | ForEach-Object { "$($_.Key):$($_.Value)" }) -join ', '
        Add-OcCheck -Oc $Oc -Category 'AIF' -Check 'Canonical edge types' -Status 'warn' `
            -Detail "$NonCanonical edge(s) use non-canonical types ($TypeList)" `
            -Fix 'Map legacy edge types to canonical 7 (see AGENTS.md edge type list)'
    }
}

function Test-OcNodeScope {
    param([Parameter(Mandatory)]$Oc, [hashtable]$AllNodes)
    # node_scope coverage
    $ScopeCount = 0
    foreach ($Entry in $AllNodes.Values) {
        $N = $Entry.Node
        if ($N.PSObject.Properties['graph_attributes']) { $GA = $N.graph_attributes } else { $GA = $null }
        if ($GA -and $GA.PSObject.Properties['node_scope'] -and $GA.node_scope) {
            $ScopeCount++
        }
    }

    $ScopePct = [Math]::Round($ScopeCount / [Math]::Max(1, $AllNodes.Count) * 100, 1)
    if ($ScopePct -ge 90) {
        Add-OcCheck -Oc $Oc -Category 'AIF' -Check "node_scope populated ($ScopePct%)" -Status 'pass' -Detail "$ScopeCount/$($AllNodes.Count) nodes"
    }
    elseif ($ScopePct -ge 50) {
        Add-OcCheck -Oc $Oc -Category 'AIF' -Check "node_scope populated ($ScopePct%)" -Status 'warn' `
            -Detail "$($AllNodes.Count - $ScopeCount) node(s) missing node_scope" `
            -Fix 'Run Invoke-AttributeExtraction for nodes without graph_attributes'
    }
    else {
        Add-OcCheck -Oc $Oc -Category 'AIF' -Check "node_scope populated ($ScopePct%)" -Status 'fail' `
            -Detail "$($AllNodes.Count - $ScopeCount) node(s) missing node_scope" `
            -Fix 'Run Invoke-AttributeExtraction -Force to populate all nodes'
    }
}

function Write-OcSummary {
    param([int]$Passed, [int]$Warned, [int]$Failed)
    Write-Host "`n══════════════════════════════════════════════════════════════" -ForegroundColor Cyan
    Write-Host "  RESULTS: $Passed passed, $Warned warnings, $Failed failed" -ForegroundColor $(if ($Failed -gt 0) { 'Red' } elseif ($Warned -gt 0) { 'Yellow' } else { 'Green' })
    Write-Host "══════════════════════════════════════════════════════════════`n" -ForegroundColor Cyan
}
