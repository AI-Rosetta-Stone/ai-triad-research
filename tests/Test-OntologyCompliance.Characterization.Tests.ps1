# Tag: taxonomy (t/2684)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization pins for Test-OntologyCompliance (t/2684), before its complexity refactor.
.NOTES
    Every check is driven from a small fixture corpus (tests/fixtures/ontology-compliance/), never the live data: the
    directory resolvers and the POV file map are mocked in the module. Each run is pinned whole: every Write-Host line with
    its colour, the result counts, and every check's Category, Check, Status, Detail and Fix. Three parts are not stable
    across runs and are normalized by ConvertTo-OcLines, then pinned on their own below: the node a DOLCE 'e.g.' sample
    names and the order of a 'First 10:' list (both follow a hashtable walk, whose order changes per process), and the
    JSON parser's message text.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
    . (Join-Path $PSScriptRoot 'fixtures' 'ontology-compliance' 'OntologyComplianceCorpus.ps1')

    $script:OcRoot = $null
    $script:OcKeys = @()
    Mock -ModuleName AITriad Get-TaxonomyDir { Join-Path $script:OcRoot 'taxonomy' }
    Mock -ModuleName AITriad Get-SummariesDir { Join-Path $script:OcRoot 'summaries' }
    Mock -ModuleName AITriad Get-ConflictsDir { Join-Path $script:OcRoot 'conflicts' }
    Mock -ModuleName AITriad Get-DebatesDir { Join-Path $script:OcRoot 'debates' }
    Mock -ModuleName AITriad Get-TopicPovFileMapForRead { $m = [ordered]@{}; foreach ($k in $script:OcKeys) { $m[$k] = "$k.json" }; $m }

    function Invoke-OcRun {
        # Writes the scenario's corpus under TestDrive and runs the command; returns the raw output (host records included).
        param([string]$Scenario, [hashtable]$Arguments = @{ PassThru = $true })
        $script:OcRoot = Join-Path $TestDrive ("{0}-{1}" -f $Scenario, [guid]::NewGuid().ToString('N').Substring(0, 8))
        $S = Get-OcScenario -Name $Scenario
        New-OcCorpus -Root $script:OcRoot @S | Out-Null
        $script:OcKeys = @($S.Pov.Keys)
        Test-OntologyCompliance @Arguments 6>&1
    }

    $script:Expected = @{
        'clean' = @'
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  ONTOLOGY COMPLIANCE AUDIT|White
HOST|══════════════════════════════════════════════════════════════\n|Cyan
HOST|── Schema ──|Cyan
HOST|  PASS  Schema / Parse accelerationist.json|Green
HOST|  PASS  Schema / Parse safetyist.json|Green
HOST|  PASS  Schema / Parse situations.json|Green
HOST|  PASS  Schema / Required fields (id, label, description)|Green
HOST|── Referential Integrity ──|Cyan
HOST|  PASS  Integrity / Edge node references|Green
HOST|  PASS  Integrity / situation_refs targets|Green
HOST|  PASS  Integrity / parent_id references|Green
HOST|── DOLCE ──|Cyan
HOST|  PASS  DOLCE / Genus-differentia descriptions (100%)|Green
HOST|  PASS  DOLCE / Encompasses/Excludes clauses (100%)|Green
HOST|  PASS  DOLCE / Category field on POV nodes|Green
HOST|── BDI ──|Cyan
HOST|  PASS  BDI / Category values (Beliefs/Desires/Intentions)|Green
HOST|  PASS  BDI / bdi_layer values (no legacy)|Green
HOST|  PASS  BDI / Situation interpretations: per-POV BDI decomposition|Green
HOST|── AIF ──|Cyan
HOST|  PASS  AIF / Canonical edge types|Green
HOST|  PASS  AIF / node_scope populated (100%)|Green
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  RESULTS: 15 passed, 0 warnings, 0 failed|Green
HOST|══════════════════════════════════════════════════════════════\n|Cyan
RESULT|NodeCount=5|EdgeCount=3|Passed=15|Warned=0|Failed=0|Failures=0|Warnings=0
CHECK|Schema|Parse accelerationist.json|pass|OK|
CHECK|Schema|Parse safetyist.json|pass|OK|
CHECK|Schema|Parse situations.json|pass|OK|
CHECK|Schema|Required fields (id, label, description)|pass|All 5 nodes OK|
CHECK|Integrity|Edge node references|pass|All 3 edges valid|
CHECK|Integrity|situation_refs targets|pass|All refs valid|
CHECK|Integrity|parent_id references|pass|All valid|
CHECK|DOLCE|Genus-differentia descriptions (100%)|pass|5/5 nodes compliant|
CHECK|DOLCE|Encompasses/Excludes clauses (100%)|pass|5/5 nodes have boundary clauses|
CHECK|DOLCE|Category field on POV nodes|pass|All POV nodes have category|
CHECK|BDI|Category values (Beliefs/Desires/Intentions)|pass|All valid|
CHECK|BDI|bdi_layer values (no legacy)|pass|No legacy values found|
CHECK|BDI|Situation interpretations: per-POV BDI decomposition|pass|1 / 1 non-deprecated situations carry full per-POV BDI decomposition (0 exempt via [DEPRECATED] prefix).|
CHECK|AIF|Canonical edge types|pass|All 3 edges use canonical types|
CHECK|AIF|node_scope populated (100%)|pass|5/5 nodes|
'@
        'clean-quiet' = @'
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  ONTOLOGY COMPLIANCE AUDIT|White
HOST|══════════════════════════════════════════════════════════════\n|Cyan
HOST|── Schema ──|Cyan
HOST|── Referential Integrity ──|Cyan
HOST|── DOLCE ──|Cyan
HOST|── BDI ──|Cyan
HOST|── AIF ──|Cyan
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  RESULTS: 15 passed, 0 warnings, 0 failed|Green
HOST|══════════════════════════════════════════════════════════════\n|Cyan
RESULT|NodeCount=5|EdgeCount=3|Passed=15|Warned=0|Failed=0|Failures=0|Warnings=0
CHECK|Schema|Parse accelerationist.json|pass|OK|
CHECK|Schema|Parse safetyist.json|pass|OK|
CHECK|Schema|Parse situations.json|pass|OK|
CHECK|Schema|Required fields (id, label, description)|pass|All 5 nodes OK|
CHECK|Integrity|Edge node references|pass|All 3 edges valid|
CHECK|Integrity|situation_refs targets|pass|All refs valid|
CHECK|Integrity|parent_id references|pass|All valid|
CHECK|DOLCE|Genus-differentia descriptions (100%)|pass|5/5 nodes compliant|
CHECK|DOLCE|Encompasses/Excludes clauses (100%)|pass|5/5 nodes have boundary clauses|
CHECK|DOLCE|Category field on POV nodes|pass|All POV nodes have category|
CHECK|BDI|Category values (Beliefs/Desires/Intentions)|pass|All valid|
CHECK|BDI|bdi_layer values (no legacy)|pass|No legacy values found|
CHECK|BDI|Situation interpretations: per-POV BDI decomposition|pass|1 / 1 non-deprecated situations carry full per-POV BDI decomposition (0 exempt via [DEPRECATED] prefix).|
CHECK|AIF|Canonical edge types|pass|All 3 edges use canonical types|
CHECK|AIF|node_scope populated (100%)|pass|5/5 nodes|
'@
        'dirty' = @'
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  ONTOLOGY COMPLIANCE AUDIT|White
HOST|══════════════════════════════════════════════════════════════\n|Cyan
HOST|  FAIL  Schema / Parse safetyist.json — JSON parse failed: <parser message>|Red
HOST|        Fix: Fix JSON syntax in safetyist.json|Yellow
HOST|── Schema ──|Cyan
HOST|  PASS  Schema / Parse accelerationist.json|Green
HOST|  PASS  Schema / Parse safetyist.json|Green
HOST|  FAIL  Schema / Exists skeptic.json — File not found|Red
HOST|        Fix: Ensure skeptic.json exists in taxonomy/Origin/|Yellow
HOST|  PASS  Schema / Parse situations.json|Green
HOST|  FAIL  Schema / Required fields — Missing: id=0, label=1, description=1|Red
HOST|        Fix: Run: grep for nodes with null id/label/description fields|Yellow
HOST|── Referential Integrity ──|Cyan
HOST|  FAIL  Integrity / Edge node references — 2 edge(s) reference missing nodes (e.g. acc-beliefs-001 → zzz-gone-1)|Red
HOST|        Fix: Run: Get-Edge | Where-Object orphan to find and remove stale edges|Yellow
HOST|  FAIL  Integrity / situation_refs targets — 2 ref(s) point to missing nodes|Red
HOST|        Fix: Grep for situation_refs values that are not in situations.json node IDs|Yellow
HOST|  FAIL  Integrity / parent_id references — 1 node(s) have parent_id pointing to missing nodes|Red
HOST|        Fix: Set orphaned parent_id to $null or correct the reference|Yellow
HOST|── DOLCE ──|Cyan
HOST|  FAIL  DOLCE / Genus-differentia descriptions (25%) — 6 node(s) non-compliant|Red
HOST|        Fix: Run Invoke-AttributeExtraction -Force to regenerate|Yellow
HOST|        Fix: First 10: acc-beliefs-001, acc-beliefs-002, acc-beliefs-003, acc-beliefs-004, sit-001|Yellow
HOST|  FAIL  DOLCE / Encompasses/Excludes clauses (37.5%) — 5 node(s) missing clauses|Red
HOST|        Fix: Run Invoke-DescriptionRewrite.ps1 to add boundary clauses|Yellow
HOST|        Fix: First 10: acc-beliefs-001, acc-beliefs-002, acc-beliefs-003, acc-beliefs-004|Yellow
HOST|  FAIL  DOLCE / Category field on POV nodes — 1 POV node(s) missing category|Red
HOST|        Fix: Add category (Beliefs/Desires/Intentions) to nodes missing it|Yellow
HOST|── BDI ──|Cyan
HOST|  FAIL  BDI / Category values — 3 legacy (pre-BDI migration), 1 invalid|Red
HOST|        Fix: Run Invoke-BDIMigration.ps1 to migrate remaining legacy values|Yellow
HOST|  FAIL  BDI / bdi_layer values — 3 occurrence(s) of legacy bdi_layer values|Red
HOST|        Fix: Run Invoke-BDIMigration.ps1 to fix value→desire, conceptual→intention|Yellow
HOST|  FAIL  BDI / Situation interpretations: per-POV BDI decomposition — 0 / 2 non-deprecated situations have full per-POV BDI decomposition (all three POVs carry non-empty belief + desire + intention). 2 fail: 1 non-decomposed, 1 missing the interpretations block. non-decomposed sample: sit-002; empty sample: sit-001|Red
HOST|        Fix: Run the situation BDI-decomposition backfill to expand non-decomposed / empty interpretations.|Yellow
HOST|        Fix: For any NEW situation, call the CL-owned UsageID via Invoke-AIByUsage -UsageId 'enrichment.situation-bdi-decomposition' -Values @{situation_id=...; label=...; description=...; existing_interpretations=...} — reuse the prompt, do not fork it.|Yellow
HOST|── AIF ──|Cyan
HOST|  WARN  AIF / Canonical edge types — 3 edge(s) use non-canonical types (RELATED:2, CITES:1)|Yellow
HOST|  FAIL  AIF / node_scope populated (37.5%) — 5 node(s) missing node_scope|Red
HOST|        Fix: Run Invoke-AttributeExtraction -Force to populate all nodes|Yellow
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  RESULTS: 3 passed, 1 warnings, 13 failed|Red
HOST|══════════════════════════════════════════════════════════════\n|Cyan
RESULT|NodeCount=8|EdgeCount=4|Passed=3|Warned=1|Failed=13|Failures=13|Warnings=1
CHECK|Schema|Parse safetyist.json|fail|JSON parse failed: <parser message>|Fix JSON syntax in safetyist.json
CHECK|Schema|Parse accelerationist.json|pass|OK|
CHECK|Schema|Parse safetyist.json|pass|OK|
CHECK|Schema|Exists skeptic.json|fail|File not found|Ensure skeptic.json exists in taxonomy/Origin/
CHECK|Schema|Parse situations.json|pass|OK|
CHECK|Schema|Required fields|fail|Missing: id=0, label=1, description=1|Run: grep for nodes with null id/label/description fields
CHECK|Integrity|Edge node references|fail|2 edge(s) reference missing nodes (e.g. acc-beliefs-001 → zzz-gone-1)|Run: Get-Edge | Where-Object orphan to find and remove stale edges
CHECK|Integrity|situation_refs targets|fail|2 ref(s) point to missing nodes|Grep for situation_refs values that are not in situations.json node IDs
CHECK|Integrity|parent_id references|fail|1 node(s) have parent_id pointing to missing nodes|Set orphaned parent_id to $null or correct the reference
CHECK|DOLCE|Genus-differentia descriptions (25%)|fail|6 node(s) non-compliant|Run Invoke-AttributeExtraction -Force to regenerate; First 10: acc-beliefs-001, acc-beliefs-002, acc-beliefs-003, acc-beliefs-004, sit-001
CHECK|DOLCE|Encompasses/Excludes clauses (37.5%)|fail|5 node(s) missing clauses|Run Invoke-DescriptionRewrite.ps1 to add boundary clauses; First 10: acc-beliefs-001, acc-beliefs-002, acc-beliefs-003, acc-beliefs-004
CHECK|DOLCE|Category field on POV nodes|fail|1 POV node(s) missing category|Add category (Beliefs/Desires/Intentions) to nodes missing it
CHECK|BDI|Category values|fail|3 legacy (pre-BDI migration), 1 invalid|Run Invoke-BDIMigration.ps1 to migrate remaining legacy values
CHECK|BDI|bdi_layer values|fail|3 occurrence(s) of legacy bdi_layer values|Run Invoke-BDIMigration.ps1 to fix value→desire, conceptual→intention
CHECK|BDI|Situation interpretations: per-POV BDI decomposition|fail|0 / 2 non-deprecated situations have full per-POV BDI decomposition (all three POVs carry non-empty belief + desire + intention). 2 fail: 1 non-decomposed, 1 missing the interpretations block. non-decomposed sample: sit-002; empty sample: sit-001|Run the situation BDI-decomposition backfill to expand non-decomposed / empty interpretations.; For any NEW situation, call the CL-owned UsageID via Invoke-AIByUsage -UsageId 'enrichment.situation-bdi-decomposition' -Values @{situation_id=...; label=...; description=...; existing_interpretations=...} — reuse the prompt, do not fork it.
CHECK|AIF|Canonical edge types|warn|3 edge(s) use non-canonical types (RELATED:2, CITES:1)|Map legacy edge types to canonical 7 (see AGENTS.md edge type list)
CHECK|AIF|node_scope populated (37.5%)|fail|5 node(s) missing node_scope|Run Invoke-AttributeExtraction -Force to populate all nodes
'@
        'dirty-quiet' = @'
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  ONTOLOGY COMPLIANCE AUDIT|White
HOST|══════════════════════════════════════════════════════════════\n|Cyan
HOST|  FAIL  Schema / Parse safetyist.json — JSON parse failed: <parser message>|Red
HOST|        Fix: Fix JSON syntax in safetyist.json|Yellow
HOST|── Schema ──|Cyan
HOST|  FAIL  Schema / Exists skeptic.json — File not found|Red
HOST|        Fix: Ensure skeptic.json exists in taxonomy/Origin/|Yellow
HOST|  FAIL  Schema / Required fields — Missing: id=0, label=1, description=1|Red
HOST|        Fix: Run: grep for nodes with null id/label/description fields|Yellow
HOST|── Referential Integrity ──|Cyan
HOST|  FAIL  Integrity / Edge node references — 2 edge(s) reference missing nodes (e.g. acc-beliefs-001 → zzz-gone-1)|Red
HOST|        Fix: Run: Get-Edge | Where-Object orphan to find and remove stale edges|Yellow
HOST|  FAIL  Integrity / situation_refs targets — 2 ref(s) point to missing nodes|Red
HOST|        Fix: Grep for situation_refs values that are not in situations.json node IDs|Yellow
HOST|  FAIL  Integrity / parent_id references — 1 node(s) have parent_id pointing to missing nodes|Red
HOST|        Fix: Set orphaned parent_id to $null or correct the reference|Yellow
HOST|── DOLCE ──|Cyan
HOST|  FAIL  DOLCE / Genus-differentia descriptions (25%) — 6 node(s) non-compliant|Red
HOST|        Fix: Run Invoke-AttributeExtraction -Force to regenerate|Yellow
HOST|        Fix: First 10: acc-beliefs-001, acc-beliefs-002, acc-beliefs-003, acc-beliefs-004, sit-001|Yellow
HOST|  FAIL  DOLCE / Encompasses/Excludes clauses (37.5%) — 5 node(s) missing clauses|Red
HOST|        Fix: Run Invoke-DescriptionRewrite.ps1 to add boundary clauses|Yellow
HOST|        Fix: First 10: acc-beliefs-001, acc-beliefs-002, acc-beliefs-003, acc-beliefs-004|Yellow
HOST|  FAIL  DOLCE / Category field on POV nodes — 1 POV node(s) missing category|Red
HOST|        Fix: Add category (Beliefs/Desires/Intentions) to nodes missing it|Yellow
HOST|── BDI ──|Cyan
HOST|  FAIL  BDI / Category values — 3 legacy (pre-BDI migration), 1 invalid|Red
HOST|        Fix: Run Invoke-BDIMigration.ps1 to migrate remaining legacy values|Yellow
HOST|  FAIL  BDI / bdi_layer values — 3 occurrence(s) of legacy bdi_layer values|Red
HOST|        Fix: Run Invoke-BDIMigration.ps1 to fix value→desire, conceptual→intention|Yellow
HOST|  FAIL  BDI / Situation interpretations: per-POV BDI decomposition — 0 / 2 non-deprecated situations have full per-POV BDI decomposition (all three POVs carry non-empty belief + desire + intention). 2 fail: 1 non-decomposed, 1 missing the interpretations block. non-decomposed sample: sit-002; empty sample: sit-001|Red
HOST|        Fix: Run the situation BDI-decomposition backfill to expand non-decomposed / empty interpretations.|Yellow
HOST|        Fix: For any NEW situation, call the CL-owned UsageID via Invoke-AIByUsage -UsageId 'enrichment.situation-bdi-decomposition' -Values @{situation_id=...; label=...; description=...; existing_interpretations=...} — reuse the prompt, do not fork it.|Yellow
HOST|── AIF ──|Cyan
HOST|  WARN  AIF / Canonical edge types — 3 edge(s) use non-canonical types (RELATED:2, CITES:1)|Yellow
HOST|  FAIL  AIF / node_scope populated (37.5%) — 5 node(s) missing node_scope|Red
HOST|        Fix: Run Invoke-AttributeExtraction -Force to populate all nodes|Yellow
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  RESULTS: 3 passed, 1 warnings, 13 failed|Red
HOST|══════════════════════════════════════════════════════════════\n|Cyan
RESULT|NodeCount=8|EdgeCount=4|Passed=3|Warned=1|Failed=13|Failures=13|Warnings=1
CHECK|Schema|Parse safetyist.json|fail|JSON parse failed: <parser message>|Fix JSON syntax in safetyist.json
CHECK|Schema|Parse accelerationist.json|pass|OK|
CHECK|Schema|Parse safetyist.json|pass|OK|
CHECK|Schema|Exists skeptic.json|fail|File not found|Ensure skeptic.json exists in taxonomy/Origin/
CHECK|Schema|Parse situations.json|pass|OK|
CHECK|Schema|Required fields|fail|Missing: id=0, label=1, description=1|Run: grep for nodes with null id/label/description fields
CHECK|Integrity|Edge node references|fail|2 edge(s) reference missing nodes (e.g. acc-beliefs-001 → zzz-gone-1)|Run: Get-Edge | Where-Object orphan to find and remove stale edges
CHECK|Integrity|situation_refs targets|fail|2 ref(s) point to missing nodes|Grep for situation_refs values that are not in situations.json node IDs
CHECK|Integrity|parent_id references|fail|1 node(s) have parent_id pointing to missing nodes|Set orphaned parent_id to $null or correct the reference
CHECK|DOLCE|Genus-differentia descriptions (25%)|fail|6 node(s) non-compliant|Run Invoke-AttributeExtraction -Force to regenerate; First 10: acc-beliefs-001, acc-beliefs-002, acc-beliefs-003, acc-beliefs-004, sit-001
CHECK|DOLCE|Encompasses/Excludes clauses (37.5%)|fail|5 node(s) missing clauses|Run Invoke-DescriptionRewrite.ps1 to add boundary clauses; First 10: acc-beliefs-001, acc-beliefs-002, acc-beliefs-003, acc-beliefs-004
CHECK|DOLCE|Category field on POV nodes|fail|1 POV node(s) missing category|Add category (Beliefs/Desires/Intentions) to nodes missing it
CHECK|BDI|Category values|fail|3 legacy (pre-BDI migration), 1 invalid|Run Invoke-BDIMigration.ps1 to migrate remaining legacy values
CHECK|BDI|bdi_layer values|fail|3 occurrence(s) of legacy bdi_layer values|Run Invoke-BDIMigration.ps1 to fix value→desire, conceptual→intention
CHECK|BDI|Situation interpretations: per-POV BDI decomposition|fail|0 / 2 non-deprecated situations have full per-POV BDI decomposition (all three POVs carry non-empty belief + desire + intention). 2 fail: 1 non-decomposed, 1 missing the interpretations block. non-decomposed sample: sit-002; empty sample: sit-001|Run the situation BDI-decomposition backfill to expand non-decomposed / empty interpretations.; For any NEW situation, call the CL-owned UsageID via Invoke-AIByUsage -UsageId 'enrichment.situation-bdi-decomposition' -Values @{situation_id=...; label=...; description=...; existing_interpretations=...} — reuse the prompt, do not fork it.
CHECK|AIF|Canonical edge types|warn|3 edge(s) use non-canonical types (RELATED:2, CITES:1)|Map legacy edge types to canonical 7 (see AGENTS.md edge type list)
CHECK|AIF|node_scope populated (37.5%)|fail|5 node(s) missing node_scope|Run Invoke-AttributeExtraction -Force to populate all nodes
'@
        'edges-broken' = @'
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  ONTOLOGY COMPLIANCE AUDIT|White
HOST|══════════════════════════════════════════════════════════════\n|Cyan
HOST|  FAIL  Schema / Parse edges.json — JSON parse failed: <parser message>|Red
HOST|── Schema ──|Cyan
HOST|  PASS  Schema / Parse accelerationist.json|Green
HOST|  PASS  Schema / Parse situations.json|Green
HOST|  PASS  Schema / Required fields (id, label, description)|Green
HOST|── Referential Integrity ──|Cyan
HOST|  PASS  Integrity / Edge node references|Green
HOST|  PASS  Integrity / situation_refs targets|Green
HOST|  PASS  Integrity / parent_id references|Green
HOST|── DOLCE ──|Cyan
HOST|  PASS  DOLCE / Genus-differentia descriptions (100%)|Green
HOST|  PASS  DOLCE / Encompasses/Excludes clauses (100%)|Green
HOST|  PASS  DOLCE / Category field on POV nodes|Green
HOST|── BDI ──|Cyan
HOST|  PASS  BDI / Category values (Beliefs/Desires/Intentions)|Green
HOST|  PASS  BDI / bdi_layer values (no legacy)|Green
HOST|  PASS  BDI / Situation interpretations: per-POV BDI decomposition|Green
HOST|── AIF ──|Cyan
HOST|  PASS  AIF / Canonical edge types|Green
HOST|  PASS  AIF / node_scope populated (100%)|Green
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  RESULTS: 14 passed, 0 warnings, 1 failed|Red
HOST|══════════════════════════════════════════════════════════════\n|Cyan
RESULT|NodeCount=2|EdgeCount=0|Passed=14|Warned=0|Failed=1|Failures=1|Warnings=0
CHECK|Schema|Parse edges.json|fail|JSON parse failed: <parser message>|
CHECK|Schema|Parse accelerationist.json|pass|OK|
CHECK|Schema|Parse situations.json|pass|OK|
CHECK|Schema|Required fields (id, label, description)|pass|All 2 nodes OK|
CHECK|Integrity|Edge node references|pass|All 0 edges valid|
CHECK|Integrity|situation_refs targets|pass|All refs valid|
CHECK|Integrity|parent_id references|pass|All valid|
CHECK|DOLCE|Genus-differentia descriptions (100%)|pass|2/2 nodes compliant|
CHECK|DOLCE|Encompasses/Excludes clauses (100%)|pass|2/2 nodes have boundary clauses|
CHECK|DOLCE|Category field on POV nodes|pass|All POV nodes have category|
CHECK|BDI|Category values (Beliefs/Desires/Intentions)|pass|All valid|
CHECK|BDI|bdi_layer values (no legacy)|pass|No legacy values found|
CHECK|BDI|Situation interpretations: per-POV BDI decomposition|pass|1 / 1 non-deprecated situations carry full per-POV BDI decomposition (0 exempt via [DEPRECATED] prefix).|
CHECK|AIF|Canonical edge types|pass|All 0 edges use canonical types|
CHECK|AIF|node_scope populated (100%)|pass|2/2 nodes|
'@
        'warn-a' = @'
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  ONTOLOGY COMPLIANCE AUDIT|White
HOST|══════════════════════════════════════════════════════════════\n|Cyan
HOST|── Schema ──|Cyan
HOST|  PASS  Schema / Parse accelerationist.json|Green
HOST|  PASS  Schema / Required fields (id, label, description)|Green
HOST|── Referential Integrity ──|Cyan
HOST|  PASS  Integrity / Edge node references|Green
HOST|  PASS  Integrity / situation_refs targets|Green
HOST|  PASS  Integrity / parent_id references|Green
HOST|── DOLCE ──|Cyan
HOST|  PASS  DOLCE / Genus-differentia descriptions (90%)|Green
HOST|  WARN  DOLCE / Encompasses/Excludes clauses (50%) — 5 node(s) missing clauses (e.g. <id>)|Yellow
HOST|  PASS  DOLCE / Category field on POV nodes|Green
HOST|── BDI ──|Cyan
HOST|  PASS  BDI / Category values (Beliefs/Desires/Intentions)|Green
HOST|  PASS  BDI / bdi_layer values (no legacy)|Green
HOST|  PASS  BDI / Situation interpretations: per-POV BDI decomposition|Green
HOST|── AIF ──|Cyan
HOST|  PASS  AIF / Canonical edge types|Green
HOST|  WARN  AIF / node_scope populated (50%) — 5 node(s) missing node_scope|Yellow
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  RESULTS: 11 passed, 2 warnings, 0 failed|Yellow
HOST|══════════════════════════════════════════════════════════════\n|Cyan
RESULT|NodeCount=10|EdgeCount=0|Passed=11|Warned=2|Failed=0|Failures=0|Warnings=2
CHECK|Schema|Parse accelerationist.json|pass|OK|
CHECK|Schema|Required fields (id, label, description)|pass|All 10 nodes OK|
CHECK|Integrity|Edge node references|pass|All 0 edges valid|
CHECK|Integrity|situation_refs targets|pass|All refs valid|
CHECK|Integrity|parent_id references|pass|All valid|
CHECK|DOLCE|Genus-differentia descriptions (90%)|pass|9/10 nodes compliant|
CHECK|DOLCE|Encompasses/Excludes clauses (50%)|warn|5 node(s) missing clauses (e.g. <id>)|Run Invoke-DescriptionRewrite.ps1 to add boundary clauses
CHECK|DOLCE|Category field on POV nodes|pass|All POV nodes have category|
CHECK|BDI|Category values (Beliefs/Desires/Intentions)|pass|All valid|
CHECK|BDI|bdi_layer values (no legacy)|pass|No legacy values found|
CHECK|BDI|Situation interpretations: per-POV BDI decomposition|pass|0 / 0 non-deprecated situations carry full per-POV BDI decomposition (0 exempt via [DEPRECATED] prefix).|
CHECK|AIF|Canonical edge types|pass|All 0 edges use canonical types|
CHECK|AIF|node_scope populated (50%)|warn|5 node(s) missing node_scope|Run Invoke-AttributeExtraction for nodes without graph_attributes
'@
        'warn-b' = @'
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  ONTOLOGY COMPLIANCE AUDIT|White
HOST|══════════════════════════════════════════════════════════════\n|Cyan
HOST|── Schema ──|Cyan
HOST|  PASS  Schema / Parse accelerationist.json|Green
HOST|  PASS  Schema / Required fields (id, label, description)|Green
HOST|── Referential Integrity ──|Cyan
HOST|  PASS  Integrity / Edge node references|Green
HOST|  PASS  Integrity / situation_refs targets|Green
HOST|  PASS  Integrity / parent_id references|Green
HOST|── DOLCE ──|Cyan
HOST|  WARN  DOLCE / Genus-differentia descriptions (50%) — 5 node(s) non-compliant (e.g. <id>)|Yellow
HOST|  PASS  DOLCE / Encompasses/Excludes clauses (90%)|Green
HOST|  PASS  DOLCE / Category field on POV nodes|Green
HOST|── BDI ──|Cyan
HOST|  PASS  BDI / Category values (Beliefs/Desires/Intentions)|Green
HOST|  PASS  BDI / bdi_layer values (no legacy)|Green
HOST|  PASS  BDI / Situation interpretations: per-POV BDI decomposition|Green
HOST|── AIF ──|Cyan
HOST|  PASS  AIF / Canonical edge types|Green
HOST|  PASS  AIF / node_scope populated (90%)|Green
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  RESULTS: 12 passed, 1 warnings, 0 failed|Yellow
HOST|══════════════════════════════════════════════════════════════\n|Cyan
RESULT|NodeCount=10|EdgeCount=0|Passed=12|Warned=1|Failed=0|Failures=0|Warnings=1
CHECK|Schema|Parse accelerationist.json|pass|OK|
CHECK|Schema|Required fields (id, label, description)|pass|All 10 nodes OK|
CHECK|Integrity|Edge node references|pass|All 0 edges valid|
CHECK|Integrity|situation_refs targets|pass|All refs valid|
CHECK|Integrity|parent_id references|pass|All valid|
CHECK|DOLCE|Genus-differentia descriptions (50%)|warn|5 node(s) non-compliant (e.g. <id>)|Run Invoke-AttributeExtraction to regenerate descriptions
CHECK|DOLCE|Encompasses/Excludes clauses (90%)|pass|9/10 nodes have boundary clauses|
CHECK|DOLCE|Category field on POV nodes|pass|All POV nodes have category|
CHECK|BDI|Category values (Beliefs/Desires/Intentions)|pass|All valid|
CHECK|BDI|bdi_layer values (no legacy)|pass|No legacy values found|
CHECK|BDI|Situation interpretations: per-POV BDI decomposition|pass|0 / 0 non-deprecated situations carry full per-POV BDI decomposition (0 exempt via [DEPRECATED] prefix).|
CHECK|AIF|Canonical edge types|pass|All 0 edges use canonical types|
CHECK|AIF|node_scope populated (90%)|pass|9/10 nodes|
'@
        'fail-many' = @'
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  ONTOLOGY COMPLIANCE AUDIT|White
HOST|══════════════════════════════════════════════════════════════\n|Cyan
HOST|── Schema ──|Cyan
HOST|  PASS  Schema / Parse accelerationist.json|Green
HOST|  PASS  Schema / Required fields (id, label, description)|Green
HOST|── Referential Integrity ──|Cyan
HOST|  PASS  Integrity / Edge node references|Green
HOST|  PASS  Integrity / situation_refs targets|Green
HOST|  PASS  Integrity / parent_id references|Green
HOST|── DOLCE ──|Cyan
HOST|  FAIL  DOLCE / Genus-differentia descriptions (0%) — 12 node(s) non-compliant|Red
HOST|        Fix: Run Invoke-AttributeExtraction -Force to regenerate|Yellow
HOST|        Fix: First 10: <ten ids>|Yellow
HOST|  FAIL  DOLCE / Encompasses/Excludes clauses (0%) — 12 node(s) missing clauses|Red
HOST|        Fix: Run Invoke-DescriptionRewrite.ps1 to add boundary clauses|Yellow
HOST|        Fix: First 10: <ten ids>|Yellow
HOST|  PASS  DOLCE / Category field on POV nodes|Green
HOST|── BDI ──|Cyan
HOST|  PASS  BDI / Category values (Beliefs/Desires/Intentions)|Green
HOST|  PASS  BDI / bdi_layer values (no legacy)|Green
HOST|  PASS  BDI / Situation interpretations: per-POV BDI decomposition|Green
HOST|── AIF ──|Cyan
HOST|  PASS  AIF / Canonical edge types|Green
HOST|  PASS  AIF / node_scope populated (100%)|Green
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  RESULTS: 11 passed, 0 warnings, 2 failed|Red
HOST|══════════════════════════════════════════════════════════════\n|Cyan
RESULT|NodeCount=12|EdgeCount=0|Passed=11|Warned=0|Failed=2|Failures=2|Warnings=0
CHECK|Schema|Parse accelerationist.json|pass|OK|
CHECK|Schema|Required fields (id, label, description)|pass|All 12 nodes OK|
CHECK|Integrity|Edge node references|pass|All 0 edges valid|
CHECK|Integrity|situation_refs targets|pass|All refs valid|
CHECK|Integrity|parent_id references|pass|All valid|
CHECK|DOLCE|Genus-differentia descriptions (0%)|fail|12 node(s) non-compliant|Run Invoke-AttributeExtraction -Force to regenerate; First 10: <ten ids>
CHECK|DOLCE|Encompasses/Excludes clauses (0%)|fail|12 node(s) missing clauses|Run Invoke-DescriptionRewrite.ps1 to add boundary clauses; First 10: <ten ids>
CHECK|DOLCE|Category field on POV nodes|pass|All POV nodes have category|
CHECK|BDI|Category values (Beliefs/Desires/Intentions)|pass|All valid|
CHECK|BDI|bdi_layer values (no legacy)|pass|No legacy values found|
CHECK|BDI|Situation interpretations: per-POV BDI decomposition|pass|0 / 0 non-deprecated situations carry full per-POV BDI decomposition (0 exempt via [DEPRECATED] prefix).|
CHECK|AIF|Canonical edge types|pass|All 0 edges use canonical types|
CHECK|AIF|node_scope populated (100%)|pass|12/12 nodes|
'@
        'empty' = @'
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  ONTOLOGY COMPLIANCE AUDIT|White
HOST|══════════════════════════════════════════════════════════════\n|Cyan
HOST|── Schema ──|Cyan
HOST|  FAIL  Schema / Exists accelerationist.json — File not found|Red
HOST|        Fix: Ensure accelerationist.json exists in taxonomy/Origin/|Yellow
HOST|  FAIL  Schema / Exists situations.json — File not found|Red
HOST|        Fix: Ensure situations.json exists in taxonomy/Origin/|Yellow
HOST|  PASS  Schema / Required fields (id, label, description)|Green
HOST|── Referential Integrity ──|Cyan
HOST|  PASS  Integrity / Edge node references|Green
HOST|  PASS  Integrity / situation_refs targets|Green
HOST|  PASS  Integrity / parent_id references|Green
HOST|── DOLCE ──|Cyan
HOST|  FAIL  DOLCE / Genus-differentia descriptions (0%) — 0 node(s) non-compliant|Red
HOST|        Fix: Run Invoke-AttributeExtraction -Force to regenerate|Yellow
HOST|        Fix: First 10: |Yellow
HOST|  FAIL  DOLCE / Encompasses/Excludes clauses (0%) — 0 node(s) missing clauses|Red
HOST|        Fix: Run Invoke-DescriptionRewrite.ps1 to add boundary clauses|Yellow
HOST|        Fix: First 10: |Yellow
HOST|  PASS  DOLCE / Category field on POV nodes|Green
HOST|── BDI ──|Cyan
HOST|  PASS  BDI / Category values (Beliefs/Desires/Intentions)|Green
HOST|  PASS  BDI / bdi_layer values (no legacy)|Green
HOST|  PASS  BDI / Situation interpretations: per-POV BDI decomposition|Green
HOST|── AIF ──|Cyan
HOST|  PASS  AIF / Canonical edge types|Green
HOST|  FAIL  AIF / node_scope populated (0%) — 0 node(s) missing node_scope|Red
HOST|        Fix: Run Invoke-AttributeExtraction -Force to populate all nodes|Yellow
HOST|\n══════════════════════════════════════════════════════════════|Cyan
HOST|  RESULTS: 9 passed, 0 warnings, 5 failed|Red
HOST|══════════════════════════════════════════════════════════════\n|Cyan
RESULT|NodeCount=0|EdgeCount=0|Passed=9|Warned=0|Failed=5|Failures=5|Warnings=0
CHECK|Schema|Exists accelerationist.json|fail|File not found|Ensure accelerationist.json exists in taxonomy/Origin/
CHECK|Schema|Exists situations.json|fail|File not found|Ensure situations.json exists in taxonomy/Origin/
CHECK|Schema|Required fields (id, label, description)|pass|All 0 nodes OK|
CHECK|Integrity|Edge node references|pass|All 0 edges valid|
CHECK|Integrity|situation_refs targets|pass|All refs valid|
CHECK|Integrity|parent_id references|pass|All valid|
CHECK|DOLCE|Genus-differentia descriptions (0%)|fail|0 node(s) non-compliant|Run Invoke-AttributeExtraction -Force to regenerate; First 10: 
CHECK|DOLCE|Encompasses/Excludes clauses (0%)|fail|0 node(s) missing clauses|Run Invoke-DescriptionRewrite.ps1 to add boundary clauses; First 10: 
CHECK|DOLCE|Category field on POV nodes|pass|All POV nodes have category|
CHECK|BDI|Category values (Beliefs/Desires/Intentions)|pass|All valid|
CHECK|BDI|bdi_layer values (no legacy)|pass|No legacy values found|
CHECK|BDI|Situation interpretations: per-POV BDI decomposition|pass|0 / 0 non-deprecated situations carry full per-POV BDI decomposition (0 exempt via [DEPRECATED] prefix).|
CHECK|AIF|Canonical edge types|pass|All 0 edges use canonical types|
CHECK|AIF|node_scope populated (0%)|fail|0 node(s) missing node_scope|Run Invoke-AttributeExtraction -Force to populate all nodes
'@
    }
    $script:Runs = @{
        'clean'        = @{ Scenario = 'clean'; Arguments = @{ PassThru = $true } }
        'clean-quiet'  = @{ Scenario = 'clean'; Arguments = @{ PassThru = $true; Quiet = $true } }
        'dirty'        = @{ Scenario = 'dirty'; Arguments = @{ PassThru = $true } }
        'dirty-quiet'  = @{ Scenario = 'dirty'; Arguments = @{ PassThru = $true; Quiet = $true } }
        'edges-broken' = @{ Scenario = 'edges-broken'; Arguments = @{ PassThru = $true } }
        'warn-a'       = @{ Scenario = 'warn-a'; Arguments = @{ PassThru = $true } }
        'warn-b'       = @{ Scenario = 'warn-b'; Arguments = @{ PassThru = $true } }
        'fail-many'    = @{ Scenario = 'fail-many'; Arguments = @{ PassThru = $true } }
        'empty'        = @{ Scenario = 'empty'; Arguments = @{ PassThru = $true } }
    }
}

Describe 'Test-OntologyCompliance characterization (t/2684)' -Tag 'taxonomy' {

    It 'pins the whole run, host lines and checks, for <_>' -ForEach @('clean', 'clean-quiet', 'dirty', 'dirty-quiet', 'edges-broken', 'warn-a', 'warn-b', 'fail-many', 'empty') {
        $Run = $script:Runs[$_]
        $Lines = ConvertTo-OcLines -Output (Invoke-OcRun -Scenario $Run.Scenario -Arguments $Run.Arguments)
        ($Lines -join "`n") | Should -BeExactly (($script:Expected[$_] -split "`r?`n") -join "`n")
    }

    It 'returns nothing but host lines without -PassThru' {
        $Out = @(Invoke-OcRun -Scenario 'clean' -Arguments @{})
        $Out.Count | Should -BeGreaterThan 0
        @($Out | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] }).Count | Should -Be 0
    }

    It 'stamps the result with the current time, round-trip format' {
        $Before = [datetime]::UtcNow.AddSeconds(-5)
        $R = Invoke-OcRun -Scenario 'clean' | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] }
        $R.Timestamp | Should -Match '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}'
        ([datetime]::Parse($R.Timestamp)).ToUniversalTime() | Should -BeGreaterThan $Before
    }

    It 'returns Failures and Warnings as the fail and warn checks, and Checks as an array' {
        $R = Invoke-OcRun -Scenario 'dirty' | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] }
        $R.Checks.GetType().IsArray | Should -BeTrue
        @($R.Failures | ForEach-Object Status | Select-Object -Unique) | Should -Be @('fail')
        @($R.Warnings | ForEach-Object Check) | Should -Be @('Canonical edge types')
        $R.Checks[0].PSObject.Properties.Name | Should -Be @('Category', 'Check', 'Status', 'Detail', 'Fix')
    }

    It 'names, as the e.g. sample of a DOLCE warning, one of the nodes that failed it' {
        $RA = Invoke-OcRun -Scenario 'warn-a' | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] }
        $BoundaryId = [regex]::Match(($RA.Checks | Where-Object Check -like 'Encompasses*').Detail, '\(e\.g\. (\S+)\)').Groups[1].Value
        $BoundaryId | Should -BeIn @('acc-beliefs-006', 'acc-beliefs-007', 'acc-beliefs-008', 'acc-beliefs-009', 'acc-beliefs-010')
        $RB = Invoke-OcRun -Scenario 'warn-b' | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] }
        $GenusId = [regex]::Match(($RB.Checks | Where-Object Check -like 'Genus*').Detail, '\(e\.g\. (\S+)\)').Groups[1].Value
        $GenusId | Should -BeIn @('acc-beliefs-006', 'acc-beliefs-007', 'acc-beliefs-008', 'acc-beliefs-009', 'acc-beliefs-010')
    }

    It 'caps each First 10 list at ten distinct failing ids, in the same order for both DOLCE checks' {
        $R = Invoke-OcRun -Scenario 'fail-many' | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] }
        $Lists = foreach ($c in @($R.Checks | Where-Object { $_.Category -eq 'DOLCE' -and $_.Status -eq 'fail' })) {
            ,@(([regex]::Match($c.Fix, 'First 10: (.*)$').Groups[1].Value) -split ', ')
        }
        $Lists.Count | Should -Be 2
        $Failing = 1..12 | ForEach-Object { 'acc-beliefs-{0:000}' -f $_ }
        foreach ($L in $Lists) {
            $L.Count | Should -Be 10
            @($L | Select-Object -Unique).Count | Should -Be 10
            @($L | Where-Object { $_ -notin $Failing }).Count | Should -Be 0
        }
        ($Lists[0] -join ',') | Should -BeExactly ($Lists[1] -join ',')
    }

    It 'reports a JSON parse failure with the parser''s own message' {
        $R = Invoke-OcRun -Scenario 'edges-broken' | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] }
        $c = $R.Checks | Where-Object Check -eq 'Parse edges.json'
        $c.Detail | Should -BeLike 'JSON parse failed: Conversion from JSON failed with error: *'
        $R2 = Invoke-OcRun -Scenario 'dirty' | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] }
        ($R2.Checks | Where-Object { $_.Check -eq 'Parse safetyist.json' -and $_.Status -eq 'fail' }).Detail | Should -BeLike 'JSON parse failed: Conversion from JSON failed with error: *'
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
