# Tag: taxonomy (t/2685)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization pins for Invoke-PerNodeEdgeDiscovery (t/2685), before its complexity refactor.
.NOTES
    The private function is called directly with fixture nodes (tests/fixtures/per-node-edge-discovery/). Each run is pinned
    whole: every host and verbose line in order, the returned object, every edge added, the edge keys and evaluated pairs,
    the discovery log, the checkpoint data, and each mocked call with its arguments (the per-node prompts in full).
    The parallel path runs real -Parallel workers against a stand-in AIEnrich (its Invoke-AIApi answers per node), so the
    real Invoke-NodeEdgeDiscovery runs in them; its merge reads a ConcurrentBag, so that run's lines are sorted.
    Re-record the expected lines (only on the ORIGINAL code) with $env:PN_RECORD_DIR set to a directory.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    . (Join-Path $PSScriptRoot 'fixtures' 'per-node-edge-discovery' 'PerNodeEdgeDiscoveryFixtures.ps1')
    . (Join-Path $PSScriptRoot 'HostCapture.ps1')

    $script:Expected = @{
        'seq' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST|\n▶  [1/4] acc-beliefs-001 (accelerationist)|Cyan
HOST|   →  acc-beliefs-001: API response in 1.5s|Gray
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001 → zzz-gone-001: target not in taxonomy, skipping|Yellow
HOST|   ⚠  acc-beliefs-001: self-edge skipped|Yellow
HOST|   ⚠  acc-beliefs-001 → saf-beliefs-001: dropped type='CITES' — CITES is not in canonical vocabulary and has no reclassify mapping|Yellow
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — MOTIVATES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — ENABLES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: dedup drop (SUPPORTS already exists)
HOST|   ⚠  acc-beliefs-001 → sit-001: confidence 0.4 < 0.5, skipping|Yellow
HOST|   →  New edge type proposed: X_TYPE — def x|Gray
HOST|   →  New edge type proposed: Y_TYPE — desc y|Gray
HOST|   →  New edge type proposed: Z_TYPE — (no definition)|Gray
HOST|   ✓  acc-beliefs-001: 3 edge(s) proposed|Green
HOST|\n▶  [2/4] saf-beliefs-001 (safetyist)|Cyan
HOST|   ✗  saf-beliefs-001: API call failed: boom|Red
HOST|\n▶  [3/4] skp-desires-001 (skeptic)|Cyan
HOST|   →  skp-desires-001: API response in 2s|Gray
HOST|   →  skp-desires-001 → acc-beliefs-001 (SUPPORTS): already exists, skipping|Gray
HOST|   ✓  skp-desires-001: 1 edge(s) proposed|Green
VERBOSE|Performing the operation "Write checkpoint after 2 nodes" on target "C:/fake/edges.json".
HOST|   →  Checkpoint saved (4 edges)|Gray
HOST|\n▶  [4/4] sit-001 (situations)|Cyan
HOST|   →  sit-001: API response in 0s|Gray
HOST|   ✓  sit-001: 0 edge(s) proposed|Green
RETURN|{"ShouldReturn":false,"TotalProcessed":3,"TotalEdges":4,"TotalFailed":1,"NewEdgeTypes":[{"type":"X_TYPE","definition":"def x"},{"type":"Y_TYPE","description":"desc y"},{"type":"Z_TYPE"}],"MissingRationaleCount":2}
EDGE|{"source":"acc-beliefs-001","target":"saf-beliefs-001","type":"SUPPORTS","bidirectional":true,"confidence":0.9,"rationale":"r1","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.7,"strength":"strong","notes":"n1","rationale_source":"discovery"}
EDGE|{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.8,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"}
EDGE|{"source":"acc-beliefs-001","target":"skp-desires-001","type":"TENSION_WITH","bidirectional":false,"confidence":0.5,"rationale":"  ","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.0}
EDGE|{"source":"skp-desires-001","target":"saf-beliefs-001","type":"CONTRADICTS","bidirectional":false,"confidence":0.6,"rationale":"rk","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
KEYS|acc-beliefs-001|INTERPRETS|sit-001 ; acc-beliefs-001|SUPPORTS|saf-beliefs-001 ; acc-beliefs-001|TENSION_WITH|skp-desires-001 ; saf-beliefs-001|MOTIVATES|acc-beliefs-001 ; skp-desires-001|CONTRADICTS|saf-beliefs-001 ; skp-desires-001|SUPPORTS|acc-beliefs-001
PAIRS|acc-beliefs-001|saf-beliefs-001 ; acc-beliefs-001|sit-001 ; acc-beliefs-001|skp-desires-001 ; saf-beliefs-001|sit-001 ; saf-beliefs-001|skp-desires-001 ; sit-001|skp-desires-001
DISCLOG|{"node_id":"acc-beliefs-001","discovered_at":"2026-12-21","model":"model-x","edge_count":3,"candidates_evaluated":["saf-beliefs-001","skp-desires-001","sit-001"]}
DISCLOG|{"node_id":"skp-desires-001","discovered_at":"2026-12-21","model":"model-x","edge_count":1,"candidates_evaluated":["acc-beliefs-001","saf-beliefs-001","sit-001"]}
DISCLOG|{"node_id":"sit-001","discovered_at":"2026-12-21","model":"model-x","edge_count":0,"candidates_evaluated":["acc-beliefs-001","saf-beliefs-001","skp-desires-001"]}
EDGESDATA|{"edges":[{"source":"acc-beliefs-001","target":"saf-beliefs-001","type":"SUPPORTS","bidirectional":true,"confidence":0.9,"rationale":"r1","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.7,"strength":"strong","notes":"n1","rationale_source":"discovery"},{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.8,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"},{"source":"acc-beliefs-001","target":"skp-desires-001","type":"TENSION_WITH","bidirectional":false,"confidence":0.5,"rationale":"  ","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.0},{"source":"skp-desires-001","target":"saf-beliefs-001","type":"CONTRADICTS","bidirectional":false,"confidence":0.6,"rationale":"rk","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}],"last_modified":"2026-12-21"}
CALL|DISCOVER|acc-beliefs-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "acc-beliefs-001",\n  "pov": "accelerationist",\n  "label": "Acc one",\n  "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence.",\n  "category": "Beliefs",\n  "graph_attributes": {\n    "node_scope": "claim"\n  }\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|SURVIVOR|zzz-gone-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-old-001|Edge discovery acc-beliefs-001
CALL|DISCOVER|saf-beliefs-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "saf-beliefs-001",\n  "pov": "safetyist",\n  "label": "Saf one",\n  "description": "Short saf.",\n  "category": "Beliefs"\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|DISCOVER|skp-desires-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "skp-desires-001",\n  "pov": "skeptic",\n  "label": "Skp one"\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|SURVIVOR|acc-beliefs-001|Edge discovery skp-desires-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery skp-desires-001
CALL|WRITE|C:/fake/edges.json|edges=4|last=2026-12-21
CALL|DISCOVER|sit-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "sit-001",\n  "pov": "situations",\n  "label": "Sit one",\n  "description": "A situation.",\n  "interpretations": {\n    "accelerationist": "x"\n  }\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  }\n]\n\nSCHEMA PROMPT
'@
        'seq-whatif' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST|\n▶  [1/2] acc-beliefs-001 (accelerationist)|Cyan
HOST|   →  acc-beliefs-001: API response in 1.5s|Gray
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001 → zzz-gone-001: target not in taxonomy, skipping|Yellow
HOST|   ⚠  acc-beliefs-001: self-edge skipped|Yellow
HOST|   ⚠  acc-beliefs-001 → saf-beliefs-001: dropped type='CITES' — CITES is not in canonical vocabulary and has no reclassify mapping|Yellow
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — MOTIVATES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — ENABLES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: dedup drop (SUPPORTS already exists)
HOST|   ⚠  acc-beliefs-001 → sit-001: confidence 0.4 < 0.5, skipping|Yellow
HOST|   →  New edge type proposed: X_TYPE — def x|Gray
HOST|   →  New edge type proposed: Y_TYPE — desc y|Gray
HOST|   →  New edge type proposed: Z_TYPE — (no definition)|Gray
HOST|   ✓  acc-beliefs-001: 3 edge(s) proposed|Green
HOST|\n▶  [2/2] skp-desires-001 (skeptic)|Cyan
HOST|   →  skp-desires-001: API response in 2s|Gray
HOST|   ✓  skp-desires-001: 2 edge(s) proposed|Green
RETURN|{"ShouldReturn":false,"TotalProcessed":2,"TotalEdges":5,"TotalFailed":0,"NewEdgeTypes":[{"type":"X_TYPE","definition":"def x"},{"type":"Y_TYPE","description":"desc y"},{"type":"Z_TYPE"}],"MissingRationaleCount":2}
EDGE|{"source":"acc-beliefs-001","target":"saf-beliefs-001","type":"SUPPORTS","bidirectional":true,"confidence":0.9,"rationale":"r1","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.7,"strength":"strong","notes":"n1","rationale_source":"discovery"}
EDGE|{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.8,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"}
EDGE|{"source":"acc-beliefs-001","target":"skp-desires-001","type":"TENSION_WITH","bidirectional":false,"confidence":0.5,"rationale":"  ","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.0}
EDGE|{"source":"skp-desires-001","target":"acc-beliefs-001","type":"SUPPORTS","bidirectional":false,"confidence":0.9,"rationale":"dup","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
EDGE|{"source":"skp-desires-001","target":"saf-beliefs-001","type":"CONTRADICTS","bidirectional":false,"confidence":0.6,"rationale":"rk","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
KEYS|acc-beliefs-001|INTERPRETS|sit-001 ; acc-beliefs-001|SUPPORTS|saf-beliefs-001 ; acc-beliefs-001|TENSION_WITH|skp-desires-001 ; saf-beliefs-001|MOTIVATES|acc-beliefs-001 ; skp-desires-001|CONTRADICTS|saf-beliefs-001 ; skp-desires-001|SUPPORTS|acc-beliefs-001
PAIRS|acc-beliefs-001|saf-beliefs-001 ; acc-beliefs-001|sit-001 ; acc-beliefs-001|skp-desires-001 ; saf-beliefs-001|skp-desires-001 ; sit-001|skp-desires-001
DISCLOG|{"node_id":"acc-beliefs-001","discovered_at":"2026-12-21","model":"model-x","edge_count":3,"candidates_evaluated":["saf-beliefs-001","skp-desires-001","sit-001"]}
DISCLOG|{"node_id":"skp-desires-001","discovered_at":"2026-12-21","model":"model-x","edge_count":2,"candidates_evaluated":["acc-beliefs-001","saf-beliefs-001","sit-001"]}
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|DISCOVER|acc-beliefs-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "acc-beliefs-001",\n  "pov": "accelerationist",\n  "label": "Acc one",\n  "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence.",\n  "category": "Beliefs",\n  "graph_attributes": {\n    "node_scope": "claim"\n  }\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|SURVIVOR|zzz-gone-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-old-001|Edge discovery acc-beliefs-001
CALL|DISCOVER|skp-desires-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "skp-desires-001",\n  "pov": "skeptic",\n  "label": "Skp one"\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|SURVIVOR|acc-beliefs-001|Edge discovery skp-desires-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery skp-desires-001
'@
        'seq-writefail' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST|\n▶  [1/3] acc-beliefs-001 (accelerationist)|Cyan
HOST|   →  acc-beliefs-001: API response in 1.5s|Gray
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001 → zzz-gone-001: target not in taxonomy, skipping|Yellow
HOST|   ⚠  acc-beliefs-001: self-edge skipped|Yellow
HOST|   ⚠  acc-beliefs-001 → saf-beliefs-001: dropped type='CITES' — CITES is not in canonical vocabulary and has no reclassify mapping|Yellow
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — MOTIVATES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — ENABLES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: dedup drop (SUPPORTS already exists)
HOST|   ⚠  acc-beliefs-001 → sit-001: confidence 0.4 < 0.5, skipping|Yellow
HOST|   →  New edge type proposed: X_TYPE — def x|Gray
HOST|   →  New edge type proposed: Y_TYPE — desc y|Gray
HOST|   →  New edge type proposed: Z_TYPE — (no definition)|Gray
HOST|   ✓  acc-beliefs-001: 3 edge(s) proposed|Green
VERBOSE|Performing the operation "Write checkpoint after 1 nodes" on target "C:/fake/edges.json".
HOST|   ⚠  Checkpoint write failed: disk full|Yellow
HOST|\n▶  [2/3] skp-desires-001 (skeptic)|Cyan
HOST|   →  skp-desires-001: API response in 2s|Gray
HOST|   ✓  skp-desires-001: 2 edge(s) proposed|Green
VERBOSE|Performing the operation "Write checkpoint after 2 nodes" on target "C:/fake/edges.json".
HOST|   ⚠  Checkpoint write failed: disk full|Yellow
HOST|\n▶  [3/3] sit-001 (situations)|Cyan
HOST|   →  sit-001: API response in 0s|Gray
HOST|   ✓  sit-001: 0 edge(s) proposed|Green
VERBOSE|Performing the operation "Write checkpoint after 3 nodes" on target "C:/fake/edges.json".
HOST|   ⚠  Checkpoint write failed: disk full|Yellow
RETURN|{"ShouldReturn":false,"TotalProcessed":3,"TotalEdges":5,"TotalFailed":0,"NewEdgeTypes":[{"type":"X_TYPE","definition":"def x"},{"type":"Y_TYPE","description":"desc y"},{"type":"Z_TYPE"}],"MissingRationaleCount":2}
EDGE|{"source":"acc-beliefs-001","target":"saf-beliefs-001","type":"SUPPORTS","bidirectional":true,"confidence":0.9,"rationale":"r1","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.7,"strength":"strong","notes":"n1","rationale_source":"discovery"}
EDGE|{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.8,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"}
EDGE|{"source":"acc-beliefs-001","target":"skp-desires-001","type":"TENSION_WITH","bidirectional":false,"confidence":0.5,"rationale":"  ","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.0}
EDGE|{"source":"skp-desires-001","target":"acc-beliefs-001","type":"SUPPORTS","bidirectional":false,"confidence":0.9,"rationale":"dup","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
EDGE|{"source":"skp-desires-001","target":"saf-beliefs-001","type":"CONTRADICTS","bidirectional":false,"confidence":0.6,"rationale":"rk","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
KEYS|acc-beliefs-001|INTERPRETS|sit-001 ; acc-beliefs-001|SUPPORTS|saf-beliefs-001 ; acc-beliefs-001|TENSION_WITH|skp-desires-001 ; saf-beliefs-001|MOTIVATES|acc-beliefs-001 ; skp-desires-001|CONTRADICTS|saf-beliefs-001 ; skp-desires-001|SUPPORTS|acc-beliefs-001
PAIRS|acc-beliefs-001|saf-beliefs-001 ; acc-beliefs-001|sit-001 ; acc-beliefs-001|skp-desires-001 ; saf-beliefs-001|sit-001 ; saf-beliefs-001|skp-desires-001 ; sit-001|skp-desires-001
DISCLOG|{"node_id":"acc-beliefs-001","discovered_at":"2026-12-21","model":"model-x","edge_count":3,"candidates_evaluated":["saf-beliefs-001","skp-desires-001","sit-001"]}
DISCLOG|{"node_id":"skp-desires-001","discovered_at":"2026-12-21","model":"model-x","edge_count":2,"candidates_evaluated":["acc-beliefs-001","saf-beliefs-001","sit-001"]}
DISCLOG|{"node_id":"sit-001","discovered_at":"2026-12-21","model":"model-x","edge_count":0,"candidates_evaluated":["acc-beliefs-001","saf-beliefs-001","skp-desires-001"]}
EDGESDATA|{"edges":[{"source":"acc-beliefs-001","target":"saf-beliefs-001","type":"SUPPORTS","bidirectional":true,"confidence":0.9,"rationale":"r1","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.7,"strength":"strong","notes":"n1","rationale_source":"discovery"},{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.8,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"},{"source":"acc-beliefs-001","target":"skp-desires-001","type":"TENSION_WITH","bidirectional":false,"confidence":0.5,"rationale":"  ","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.0},{"source":"skp-desires-001","target":"acc-beliefs-001","type":"SUPPORTS","bidirectional":false,"confidence":0.9,"rationale":"dup","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"},{"source":"skp-desires-001","target":"saf-beliefs-001","type":"CONTRADICTS","bidirectional":false,"confidence":0.6,"rationale":"rk","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}],"last_modified":"2026-12-21"}
CALL|DISCOVER|acc-beliefs-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "acc-beliefs-001",\n  "pov": "accelerationist",\n  "label": "Acc one",\n  "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence.",\n  "category": "Beliefs",\n  "graph_attributes": {\n    "node_scope": "claim"\n  }\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|SURVIVOR|zzz-gone-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-old-001|Edge discovery acc-beliefs-001
CALL|WRITE|C:/fake/edges.json|edges=3|last=2026-12-21
CALL|DISCOVER|skp-desires-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "skp-desires-001",\n  "pov": "skeptic",\n  "label": "Skp one"\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|SURVIVOR|acc-beliefs-001|Edge discovery skp-desires-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery skp-desires-001
CALL|WRITE|C:/fake/edges.json|edges=5|last=2026-12-21
CALL|DISCOVER|sit-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "sit-001",\n  "pov": "situations",\n  "label": "Sit one",\n  "description": "A situation.",\n  "interpretations": {\n    "accelerationist": "x"\n  }\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  }\n]\n\nSCHEMA PROMPT
CALL|WRITE|C:/fake/edges.json|edges=5|last=2026-12-21
'@
        'seq-nocheckpoint' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST|\n▶  [1/2] acc-beliefs-001 (accelerationist)|Cyan
HOST|   →  acc-beliefs-001: API response in 1.5s|Gray
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001 → zzz-gone-001: target not in taxonomy, skipping|Yellow
HOST|   ⚠  acc-beliefs-001: self-edge skipped|Yellow
HOST|   ⚠  acc-beliefs-001 → saf-beliefs-001: dropped type='CITES' — CITES is not in canonical vocabulary and has no reclassify mapping|Yellow
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — MOTIVATES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — ENABLES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: dedup drop (SUPPORTS already exists)
HOST|   ⚠  acc-beliefs-001 → sit-001: confidence 0.4 < 0.5, skipping|Yellow
HOST|   →  New edge type proposed: X_TYPE — def x|Gray
HOST|   →  New edge type proposed: Y_TYPE — desc y|Gray
HOST|   →  New edge type proposed: Z_TYPE — (no definition)|Gray
HOST|   ✓  acc-beliefs-001: 3 edge(s) proposed|Green
HOST|\n▶  [2/2] skp-desires-001 (skeptic)|Cyan
HOST|   →  skp-desires-001: API response in 2s|Gray
HOST|   ✓  skp-desires-001: 2 edge(s) proposed|Green
RETURN|{"ShouldReturn":false,"TotalProcessed":2,"TotalEdges":5,"TotalFailed":0,"NewEdgeTypes":[{"type":"X_TYPE","definition":"def x"},{"type":"Y_TYPE","description":"desc y"},{"type":"Z_TYPE"}],"MissingRationaleCount":2}
EDGE|{"source":"acc-beliefs-001","target":"saf-beliefs-001","type":"SUPPORTS","bidirectional":true,"confidence":0.9,"rationale":"r1","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.7,"strength":"strong","notes":"n1","rationale_source":"discovery"}
EDGE|{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.8,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"}
EDGE|{"source":"acc-beliefs-001","target":"skp-desires-001","type":"TENSION_WITH","bidirectional":false,"confidence":0.5,"rationale":"  ","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.0}
EDGE|{"source":"skp-desires-001","target":"acc-beliefs-001","type":"SUPPORTS","bidirectional":false,"confidence":0.9,"rationale":"dup","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
EDGE|{"source":"skp-desires-001","target":"saf-beliefs-001","type":"CONTRADICTS","bidirectional":false,"confidence":0.6,"rationale":"rk","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
KEYS|acc-beliefs-001|INTERPRETS|sit-001 ; acc-beliefs-001|SUPPORTS|saf-beliefs-001 ; acc-beliefs-001|TENSION_WITH|skp-desires-001 ; saf-beliefs-001|MOTIVATES|acc-beliefs-001 ; skp-desires-001|CONTRADICTS|saf-beliefs-001 ; skp-desires-001|SUPPORTS|acc-beliefs-001
PAIRS|acc-beliefs-001|saf-beliefs-001 ; acc-beliefs-001|sit-001 ; acc-beliefs-001|skp-desires-001 ; saf-beliefs-001|skp-desires-001 ; sit-001|skp-desires-001
DISCLOG|{"node_id":"acc-beliefs-001","discovered_at":"2026-12-21","model":"model-x","edge_count":3,"candidates_evaluated":["saf-beliefs-001","skp-desires-001","sit-001"]}
DISCLOG|{"node_id":"skp-desires-001","discovered_at":"2026-12-21","model":"model-x","edge_count":2,"candidates_evaluated":["acc-beliefs-001","saf-beliefs-001","sit-001"]}
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|DISCOVER|acc-beliefs-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "acc-beliefs-001",\n  "pov": "accelerationist",\n  "label": "Acc one",\n  "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence.",\n  "category": "Beliefs",\n  "graph_attributes": {\n    "node_scope": "claim"\n  }\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|SURVIVOR|zzz-gone-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-old-001|Edge discovery acc-beliefs-001
CALL|DISCOVER|skp-desires-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "skp-desires-001",\n  "pov": "skeptic",\n  "label": "Skp one"\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|SURVIVOR|acc-beliefs-001|Edge discovery skp-desires-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery skp-desires-001
'@
        'filter' = @'
HOST|\n▶  Building per-node prompts|Cyan
VERBOSE|acc-beliefs-001: skipped 1 already-evaluated candidates (1 remaining)
HOST|\n▶  [1/2] acc-beliefs-001 (accelerationist)|Cyan
HOST|   →  acc-beliefs-001: API response in 1.5s|Gray
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001 → zzz-gone-001: target not in taxonomy, skipping|Yellow
HOST|   ⚠  acc-beliefs-001: self-edge skipped|Yellow
HOST|   ⚠  acc-beliefs-001 → saf-beliefs-001: dropped type='CITES' — CITES is not in canonical vocabulary and has no reclassify mapping|Yellow
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — MOTIVATES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — ENABLES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: dedup drop (SUPPORTS already exists)
HOST|   ⚠  acc-beliefs-001 → sit-001: confidence 0.4 < 0.5, skipping|Yellow
HOST|   →  New edge type proposed: X_TYPE — def x|Gray
HOST|   →  New edge type proposed: Y_TYPE — desc y|Gray
HOST|   →  New edge type proposed: Z_TYPE — (no definition)|Gray
HOST|   ✓  acc-beliefs-001: 3 edge(s) proposed|Green
HOST|\n▶  [2/2] skp-desires-001 (skeptic)|Cyan
HOST|   →  skp-desires-001: API response in 2s|Gray
HOST|   ✓  skp-desires-001: 2 edge(s) proposed|Green
VERBOSE|Performing the operation "Write checkpoint after 2 nodes" on target "C:/fake/edges.json".
HOST|   →  Checkpoint saved (5 edges)|Gray
RETURN|{"ShouldReturn":false,"TotalProcessed":2,"TotalEdges":5,"TotalFailed":0,"NewEdgeTypes":[{"type":"X_TYPE","definition":"def x"},{"type":"Y_TYPE","description":"desc y"},{"type":"Z_TYPE"}],"MissingRationaleCount":2}
EDGE|{"source":"acc-beliefs-001","target":"saf-beliefs-001","type":"SUPPORTS","bidirectional":true,"confidence":0.9,"rationale":"r1","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.7,"strength":"strong","notes":"n1","rationale_source":"discovery"}
EDGE|{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.8,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"}
EDGE|{"source":"acc-beliefs-001","target":"skp-desires-001","type":"TENSION_WITH","bidirectional":false,"confidence":0.5,"rationale":"  ","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.0}
EDGE|{"source":"skp-desires-001","target":"acc-beliefs-001","type":"SUPPORTS","bidirectional":false,"confidence":0.9,"rationale":"dup","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
EDGE|{"source":"skp-desires-001","target":"saf-beliefs-001","type":"CONTRADICTS","bidirectional":false,"confidence":0.6,"rationale":"rk","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
KEYS|acc-beliefs-001|INTERPRETS|sit-001 ; acc-beliefs-001|SUPPORTS|saf-beliefs-001 ; acc-beliefs-001|TENSION_WITH|skp-desires-001 ; saf-beliefs-001|MOTIVATES|acc-beliefs-001 ; skp-desires-001|CONTRADICTS|saf-beliefs-001 ; skp-desires-001|SUPPORTS|acc-beliefs-001
PAIRS|acc-beliefs-001|saf-beliefs-001 ; acc-beliefs-001|sit-001 ; acc-beliefs-001|skp-desires-001 ; saf-beliefs-001|skp-desires-001
DISCLOG|{"node_id":"acc-beliefs-001","discovered_at":"2026-12-21","model":"model-x","edge_count":3,"candidates_evaluated":"sit-001"}
DISCLOG|{"node_id":"skp-desires-001","discovered_at":"2026-12-21","model":"model-x","edge_count":2,"candidates_evaluated":["acc-beliefs-001","saf-beliefs-001"]}
EDGESDATA|{"edges":[{"source":"acc-beliefs-001","target":"saf-beliefs-001","type":"SUPPORTS","bidirectional":true,"confidence":0.9,"rationale":"r1","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.7,"strength":"strong","notes":"n1","rationale_source":"discovery"},{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.8,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"},{"source":"acc-beliefs-001","target":"skp-desires-001","type":"TENSION_WITH","bidirectional":false,"confidence":0.5,"rationale":"  ","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.0},{"source":"skp-desires-001","target":"acc-beliefs-001","type":"SUPPORTS","bidirectional":false,"confidence":0.9,"rationale":"dup","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"},{"source":"skp-desires-001","target":"saf-beliefs-001","type":"CONTRADICTS","bidirectional":false,"confidence":0.6,"rationale":"rk","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}],"last_modified":"2026-12-21"}
CALL|FILTER|acc-beliefs-001|allnodes=4|topk=7|minpov=2|minsim=0.25|emb=acc-beliefs-001|map=4
CALL|FILTER|skp-desires-001|allnodes=4|topk=7|minpov=2|minsim=0.25|emb=acc-beliefs-001|map=4
CALL|DISCOVER|acc-beliefs-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "acc-beliefs-001",\n  "pov": "accelerationist",\n  "label": "Acc one",\n  "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence.",\n  "category": "Beliefs",\n  "graph_attributes": {\n    "node_scope": "claim"\n  }\n}\n\n--- CANDIDATE NODES ---\n{\n  "id": "sit-001",\n  "pov": "situations",\n  "label": "Sit one",\n  "description": "A situation."\n}\n\nSCHEMA PROMPT
CALL|SURVIVOR|zzz-gone-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-old-001|Edge discovery acc-beliefs-001
CALL|DISCOVER|skp-desires-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "skp-desires-001",\n  "pov": "skeptic",\n  "label": "Skp one"\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  }\n]\n\nSCHEMA PROMPT
CALL|SURVIVOR|acc-beliefs-001|Edge discovery skp-desires-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery skp-desires-001
CALL|WRITE|C:/fake/edges.json|edges=5|last=2026-12-21
'@
        'filter-skip' = @'
HOST|\n▶  Building per-node prompts|Cyan
VERBOSE|acc-beliefs-001: skipped 1 already-evaluated candidates (1 remaining)
VERBOSE|saf-beliefs-001: skipped 1 already-evaluated candidates (0 remaining)
VERBOSE|saf-beliefs-001: all candidates already evaluated — skipping
HOST|\n▶  [1/2] acc-beliefs-001 (accelerationist)|Cyan
HOST|   →  acc-beliefs-001: API response in 1.5s|Gray
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001 → zzz-gone-001: target not in taxonomy, skipping|Yellow
HOST|   ⚠  acc-beliefs-001: self-edge skipped|Yellow
HOST|   ⚠  acc-beliefs-001 → saf-beliefs-001: dropped type='CITES' — CITES is not in canonical vocabulary and has no reclassify mapping|Yellow
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — MOTIVATES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — ENABLES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: dedup drop (SUPPORTS already exists)
HOST|   ⚠  acc-beliefs-001 → sit-001: confidence 0.4 < 0.5, skipping|Yellow
HOST|   →  New edge type proposed: X_TYPE — def x|Gray
HOST|   →  New edge type proposed: Y_TYPE — desc y|Gray
HOST|   →  New edge type proposed: Z_TYPE — (no definition)|Gray
HOST|   ✓  acc-beliefs-001: 3 edge(s) proposed|Green
RETURN|{"ShouldReturn":false,"TotalProcessed":1,"TotalEdges":3,"TotalFailed":0,"NewEdgeTypes":[{"type":"X_TYPE","definition":"def x"},{"type":"Y_TYPE","description":"desc y"},{"type":"Z_TYPE"}],"MissingRationaleCount":2}
EDGE|{"source":"acc-beliefs-001","target":"saf-beliefs-001","type":"SUPPORTS","bidirectional":true,"confidence":0.9,"rationale":"r1","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.7,"strength":"strong","notes":"n1","rationale_source":"discovery"}
EDGE|{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.8,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"}
EDGE|{"source":"acc-beliefs-001","target":"skp-desires-001","type":"TENSION_WITH","bidirectional":false,"confidence":0.5,"rationale":"  ","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.0}
KEYS|acc-beliefs-001|INTERPRETS|sit-001 ; acc-beliefs-001|SUPPORTS|saf-beliefs-001 ; acc-beliefs-001|TENSION_WITH|skp-desires-001 ; saf-beliefs-001|MOTIVATES|acc-beliefs-001
PAIRS|acc-beliefs-001|saf-beliefs-001 ; acc-beliefs-001|sit-001
DISCLOG|{"node_id":"acc-beliefs-001","discovered_at":"2026-12-21","model":"model-x","edge_count":3,"candidates_evaluated":"sit-001"}
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|FILTER|acc-beliefs-001|allnodes=4|topk=7|minpov=2|minsim=0.25|emb=acc-beliefs-001|map=4
CALL|FILTER|saf-beliefs-001|allnodes=4|topk=7|minpov=2|minsim=0.25|emb=acc-beliefs-001|map=4
CALL|DISCOVER|acc-beliefs-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "acc-beliefs-001",\n  "pov": "accelerationist",\n  "label": "Acc one",\n  "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence.",\n  "category": "Beliefs",\n  "graph_attributes": {\n    "node_scope": "claim"\n  }\n}\n\n--- CANDIDATE NODES ---\n{\n  "id": "sit-001",\n  "pov": "situations",\n  "label": "Sit one",\n  "description": "A situation."\n}\n\nSCHEMA PROMPT
CALL|SURVIVOR|zzz-gone-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-old-001|Edge discovery acc-beliefs-001
'@
        'filter-force' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST|\n▶  [1/1] saf-beliefs-001 (safetyist)|Cyan
HOST|   ✗  saf-beliefs-001: API call failed: boom|Red
RETURN|{"ShouldReturn":false,"TotalProcessed":0,"TotalEdges":0,"TotalFailed":1,"NewEdgeTypes":[],"MissingRationaleCount":0}
KEYS|
PAIRS|acc-beliefs-001|saf-beliefs-001
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|FILTER|saf-beliefs-001|allnodes=4|topk=7|minpov=2|minsim=0.25|emb=acc-beliefs-001|map=4
CALL|DISCOVER|saf-beliefs-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "saf-beliefs-001",\n  "pov": "safetyist",\n  "label": "Saf one",\n  "description": "Short saf.",\n  "category": "Beliefs"\n}\n\n--- CANDIDATE NODES ---\n{\n  "id": "acc-beliefs-001",\n  "pov": "accelerationist",\n  "label": "Acc one",\n  "category": "Beliefs",\n  "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n}\n\nSCHEMA PROMPT
'@
        'screen' = @'
HOST|\n▶  Building per-node prompts|Cyan
VERBOSE|acc-beliefs-001: screen passed 1/3 candidates
HOST|   ⚠  sit-001: screen failed (screen down) — proceeding with full candidate list|Yellow
HOST|\n▶  [1/3] acc-beliefs-001 (accelerationist)|Cyan
HOST|   →  acc-beliefs-001: API response in 1.5s|Gray
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge (missing target/type/confidence), skipping|Yellow
HOST|   ⚠  acc-beliefs-001 → zzz-gone-001: target not in taxonomy, skipping|Yellow
HOST|   ⚠  acc-beliefs-001: self-edge skipped|Yellow
HOST|   ⚠  acc-beliefs-001 → saf-beliefs-001: dropped type='CITES' — CITES is not in canonical vocabulary and has no reclassify mapping|Yellow
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — MOTIVATES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — ENABLES → SUPPORTS
VERBOSE|acc-beliefs-001 → saf-beliefs-001: dedup drop (SUPPORTS already exists)
HOST|   ⚠  acc-beliefs-001 → sit-001: confidence 0.4 < 0.5, skipping|Yellow
HOST|   →  New edge type proposed: X_TYPE — def x|Gray
HOST|   →  New edge type proposed: Y_TYPE — desc y|Gray
HOST|   →  New edge type proposed: Z_TYPE — (no definition)|Gray
HOST|   ✓  acc-beliefs-001: 3 edge(s) proposed|Green
HOST|\n▶  [2/3] saf-beliefs-001 (safetyist)|Cyan
HOST|   ✗  saf-beliefs-001: API call failed: boom|Red
HOST|\n▶  [3/3] sit-001 (situations)|Cyan
HOST|   →  sit-001: API response in 0s|Gray
HOST|   ✓  sit-001: 0 edge(s) proposed|Green
RETURN|{"ShouldReturn":false,"TotalProcessed":2,"TotalEdges":3,"TotalFailed":1,"NewEdgeTypes":[{"type":"X_TYPE","definition":"def x"},{"type":"Y_TYPE","description":"desc y"},{"type":"Z_TYPE"}],"MissingRationaleCount":2}
EDGE|{"source":"acc-beliefs-001","target":"saf-beliefs-001","type":"SUPPORTS","bidirectional":true,"confidence":0.9,"rationale":"r1","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.7,"strength":"strong","notes":"n1","rationale_source":"discovery"}
EDGE|{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.8,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"}
EDGE|{"source":"acc-beliefs-001","target":"skp-desires-001","type":"TENSION_WITH","bidirectional":false,"confidence":0.5,"rationale":"  ","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.0}
KEYS|acc-beliefs-001|INTERPRETS|sit-001 ; acc-beliefs-001|SUPPORTS|saf-beliefs-001 ; acc-beliefs-001|TENSION_WITH|skp-desires-001 ; saf-beliefs-001|MOTIVATES|acc-beliefs-001
PAIRS|acc-beliefs-001|sit-001 ; acc-beliefs-001|skp-desires-001 ; saf-beliefs-001|sit-001 ; sit-001|skp-desires-001
DISCLOG|{"node_id":"acc-beliefs-001","discovered_at":"2026-12-21","model":"model-x","edge_count":3,"candidates_evaluated":"skp-desires-001"}
DISCLOG|{"node_id":"sit-001","discovered_at":"2026-12-21","model":"model-x","edge_count":0,"candidates_evaluated":["acc-beliefs-001","saf-beliefs-001","skp-desires-001"]}
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|SCREEN|enrichment.edge-discovery.screen|acc-beliefs-001|key=screen-key|override=screen-model/object|prompt=SCREEN PROMPT|source(sorted)={"description":"Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence.","id":"acc-beliefs-001","label":"Acc one"}|candidates=[\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "description": "Short saf."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]
CALL|SCREEN|enrichment.edge-discovery.screen|saf-beliefs-001|key=screen-key|override=screen-model/object|prompt=SCREEN PROMPT|source(sorted)={"description":"Short saf.","id":"saf-beliefs-001","label":"Saf one"}|candidates=[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration..."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]
CALL|SCREEN|enrichment.edge-discovery.screen|sit-001|key=screen-key|override=screen-model/object|prompt=SCREEN PROMPT|source(sorted)={"description":"A situation.","id":"sit-001","label":"Sit one"}|candidates=[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "description": "Short saf."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  }\n]
CALL|DISCOVER|acc-beliefs-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "acc-beliefs-001",\n  "pov": "accelerationist",\n  "label": "Acc one",\n  "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence.",\n  "category": "Beliefs",\n  "graph_attributes": {\n    "node_scope": "claim"\n  }\n}\n\n--- CANDIDATE NODES ---\n{\n  "id": "skp-desires-001",\n  "pov": "skeptic",\n  "label": "Skp one"\n}\n\nSCHEMA PROMPT
CALL|SURVIVOR|zzz-gone-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-old-001|Edge discovery acc-beliefs-001
CALL|DISCOVER|saf-beliefs-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "saf-beliefs-001",\n  "pov": "safetyist",\n  "label": "Saf one",\n  "description": "Short saf.",\n  "category": "Beliefs"\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|DISCOVER|sit-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "sit-001",\n  "pov": "situations",\n  "label": "Sit one",\n  "description": "A situation.",\n  "interpretations": {\n    "accelerationist": "x"\n  }\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "skp-desires-001",\n    "pov": "skeptic",\n    "label": "Skp one"\n  }\n]\n\nSCHEMA PROMPT
'@
        'screen-skip' = @'
HOST|\n▶  Building per-node prompts|Cyan
VERBOSE|skp-desires-001: screen passed 0/3 candidates
VERBOSE|skp-desires-001: screen returned 0 candidates — skipping full classification
RETURN|{"ShouldReturn":false,"TotalProcessed":0,"TotalEdges":0,"TotalFailed":0,"NewEdgeTypes":[],"MissingRationaleCount":0}
KEYS|
PAIRS|
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|SCREEN|enrichment.edge-discovery.screen|skp-desires-001|key=screen-key|override=screen-model/object|prompt=SCREEN PROMPT|source(sorted)={"description":"","id":"skp-desires-001","label":"Skp one"}|candidates=[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "description": "Short saf."\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]
'@
        'screen-nocand' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST|   ⚠  sit-001: screen failed (screen down) — proceeding with full candidate list|Yellow
HOST|\n▶  [1/1] sit-001 (situations)|Cyan
HOST|   →  sit-001: API response in 0s|Gray
HOST|   ✓  sit-001: 0 edge(s) proposed|Green
RETURN|{"ShouldReturn":false,"TotalProcessed":1,"TotalEdges":0,"TotalFailed":0,"NewEdgeTypes":[],"MissingRationaleCount":0}
KEYS|
PAIRS|
DISCLOG|{"node_id":"sit-001","discovered_at":"2026-12-21","model":"model-x","edge_count":0,"candidates_evaluated":null}
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|FILTER|sit-001|allnodes=4|topk=7|minpov=2|minsim=0.25|emb=acc-beliefs-001|map=4
CALL|SCREEN|enrichment.edge-discovery.screen|sit-001|key=screen-key|override=screen-model/object|prompt=SCREEN PROMPT|source(sorted)={"description":"A situation.","id":"sit-001","label":"Sit one"}|candidates=
CALL|DISCOVER|sit-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "sit-001",\n  "pov": "situations",\n  "label": "Sit one",\n  "description": "A situation.",\n  "interpretations": {\n    "accelerationist": "x"\n  }\n}\n\n--- CANDIDATE NODES ---\n\n\nSCHEMA PROMPT
'@
        'screen-nocand-answered' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST|   ⚠  sit-001: screen failed (The property 'Count' cannot be found on this object. Verify that the property exists.) — proceeding with full candidate list|Yellow
HOST|\n▶  [1/1] sit-001 (situations)|Cyan
HOST|   →  sit-001: API response in 0s|Gray
HOST|   ✓  sit-001: 0 edge(s) proposed|Green
RETURN|{"ShouldReturn":false,"TotalProcessed":1,"TotalEdges":0,"TotalFailed":0,"NewEdgeTypes":[],"MissingRationaleCount":0}
KEYS|
PAIRS|
DISCLOG|{"node_id":"sit-001","discovered_at":"2026-12-21","model":"model-x","edge_count":0,"candidates_evaluated":null}
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|FILTER|sit-001|allnodes=4|topk=7|minpov=2|minsim=0.25|emb=acc-beliefs-001|map=4
CALL|SCREEN|enrichment.edge-discovery.screen|sit-001|key=screen-key|override=screen-model/object|prompt=SCREEN PROMPT|source(sorted)={"description":"A situation.","id":"sit-001","label":"Sit one"}|candidates=
CALL|DISCOVER|sit-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "sit-001",\n  "pov": "situations",\n  "label": "Sit one",\n  "description": "A situation.",\n  "interpretations": {\n    "accelerationist": "x"\n  }\n}\n\n--- CANDIDATE NODES ---\n\n\nSCHEMA PROMPT
'@
        'nomap' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST|\n▶  [1/1] skp-desires-001 ()|Cyan
HOST|   →  skp-desires-001: API response in 2s|Gray
HOST|   ✓  skp-desires-001: 2 edge(s) proposed|Green
RETURN|{"ShouldReturn":false,"TotalProcessed":1,"TotalEdges":2,"TotalFailed":0,"NewEdgeTypes":[],"MissingRationaleCount":0}
EDGE|{"source":"skp-desires-001","target":"acc-beliefs-001","type":"SUPPORTS","bidirectional":false,"confidence":0.9,"rationale":"dup","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
EDGE|{"source":"skp-desires-001","target":"saf-beliefs-001","type":"CONTRADICTS","bidirectional":false,"confidence":0.6,"rationale":"rk","status":"proposed","discovered_at":"2026-12-21","model":"model-x","rationale_source":"discovery"}
KEYS|skp-desires-001|CONTRADICTS|saf-beliefs-001 ; skp-desires-001|SUPPORTS|acc-beliefs-001
PAIRS|acc-beliefs-001|skp-desires-001 ; saf-beliefs-001|skp-desires-001 ; sit-001|skp-desires-001
DISCLOG|{"node_id":"skp-desires-001","discovered_at":"2026-12-21","model":"model-x","edge_count":2,"candidates_evaluated":["acc-beliefs-001","saf-beliefs-001","sit-001"]}
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|DISCOVER|skp-desires-001|model=model-x|key=key-x|temp=0.3|schema=edges|prompt=SYSTEM LINE 1\nSYSTEM LINE 2\n\n--- SOURCE NODE ---\n{\n  "id": "skp-desires-001",\n  "pov": null,\n  "label": "Skp one"\n}\n\n--- CANDIDATE NODES ---\n[\n  {\n    "id": "acc-beliefs-001",\n    "pov": "accelerationist",\n    "label": "Acc one",\n    "category": "Beliefs",\n    "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration descripti..."\n  },\n  {\n    "id": "saf-beliefs-001",\n    "pov": "safetyist",\n    "label": "Saf one",\n    "category": "Beliefs",\n    "description": "Short saf."\n  },\n  {\n    "id": "sit-001",\n    "pov": "situations",\n    "label": "Sit one",\n    "description": "A situation."\n  }\n]\n\nSCHEMA PROMPT
CALL|SURVIVOR|acc-beliefs-001|Edge discovery skp-desires-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery skp-desires-001
'@
        'dryrun-long' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST||default
HOST|=== PROMPT PREVIEW (first node) ===|Cyan
HOST||default
HOST|SYS 1\nSYS 2\nSYS 3\nSYS 4\nSYS 5\nSYS 6\nSYS 7\nSYS 8\nSYS 9\nSYS 10\nSYS 11\nSYS 12\nSYS 13\nSYS 14\nSYS 15|DarkGray
HOST|  ... (20 total lines)|DarkGray
HOST||default
HOST|--- SOURCE NODE ---|Yellow
HOST|{\n  "id": "acc-beliefs-001",\n  "pov": "accelerationist",\n  "label": "Acc one",\n  "description": "Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence. Acceleration description sentence.",\n  "category": "Beliefs",\n  "graph_attributes": {\n    "node_scope": "claim"\n  }\n}|White
HOST||default
HOST|--- CANDIDATE NODES ---|Yellow
HOST|(2 candidates, ~274 chars)|DarkGray
HOST|  (filtered from 4 using embeddings)|DarkGray
HOST||default
HOST|Total prompt length: ~943 chars (~236 tokens est.)|Cyan
HOST|Nodes to process: 2|Cyan
RETURN|{"ShouldReturn":true,"TotalProcessed":0,"TotalEdges":0,"TotalFailed":0,"NewEdgeTypes":[],"MissingRationaleCount":0}
KEYS|
PAIRS|
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|FILTER|acc-beliefs-001|allnodes=4|topk=7|minpov=2|minsim=0.25|emb=acc-beliefs-001|map=4
'@
        'dryrun-short' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST||default
HOST|=== PROMPT PREVIEW (first node) ===|Cyan
HOST||default
HOST|SYSTEM LINE 1\nSYSTEM LINE 2|DarkGray
HOST||default
HOST|--- SOURCE NODE ---|Yellow
HOST|{\n  "id": "skp-desires-001",\n  "pov": "skeptic",\n  "label": "Skp one"\n}|White
HOST||default
HOST|--- CANDIDATE NODES ---|Yellow
HOST|(3 candidates, ~622 chars)|DarkGray
HOST||default
HOST|Total prompt length: ~795 chars (~199 tokens est.)|Cyan
HOST|Nodes to process: 1|Cyan
RETURN|{"ShouldReturn":true,"TotalProcessed":0,"TotalEdges":0,"TotalFailed":0,"NewEdgeTypes":[],"MissingRationaleCount":0}
KEYS|
PAIRS|
EDGESDATA|{"edges":[],"last_modified":"never"}
'@
        'dryrun-15' = @'
HOST|\n▶  Building per-node prompts|Cyan
HOST||default
HOST|=== PROMPT PREVIEW (first node) ===|Cyan
HOST||default
HOST|SYS 1\nSYS 2\nSYS 3\nSYS 4\nSYS 5\nSYS 6\nSYS 7\nSYS 8\nSYS 9\nSYS 10\nSYS 11\nSYS 12\nSYS 13\nSYS 14\nSYS 15|DarkGray
HOST||default
HOST|--- SOURCE NODE ---|Yellow
HOST|{\n  "id": "sit-001",\n  "pov": "situations",\n  "label": "Sit one",\n  "description": "A situation.",\n  "interpretations": {\n    "accelerationist": "x"\n  }\n}|White
HOST||default
HOST|--- CANDIDATE NODES ---|Yellow
HOST|(3 candidates, ~591 chars)|DarkGray
HOST||default
HOST|Total prompt length: ~919 chars (~230 tokens est.)|Cyan
HOST|Nodes to process: 1|Cyan
RETURN|{"ShouldReturn":true,"TotalProcessed":0,"TotalEdges":0,"TotalFailed":0,"NewEdgeTypes":[],"MissingRationaleCount":0}
KEYS|
PAIRS|
EDGESDATA|{"edges":[],"last_modified":"never"}
'@
        'empty' = @'
HOST|\n▶  Building per-node prompts|Cyan
RETURN|{"ShouldReturn":false,"TotalProcessed":0,"TotalEdges":0,"TotalFailed":0,"NewEdgeTypes":[],"MissingRationaleCount":0}
KEYS|
PAIRS|
EDGESDATA|{"edges":[],"last_modified":"never"}
'@
        'parallel' = @'
HOST|   →  acc-beliefs-001: <sec>s|Gray
HOST|   →  New edge type proposed: P_TYPE — pd|Gray
HOST|   →  New edge type proposed: Q_TYPE — (no definition)|Gray
HOST|   →  Running 2 parallel workers|Gray
HOST|   →  skp-desires-001: <sec>s|Gray
HOST|   ⚠  acc-beliefs-001 → saf-beliefs-001: dropped type='CITES' — CITES is not in canonical vocabulary and has no reclassify mapping|Yellow
HOST|   ⚠  acc-beliefs-001 → zzz-gone-001: target not in taxonomy, skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge, skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge, skipping|Yellow
HOST|   ⚠  acc-beliefs-001: malformed edge, skipping|Yellow
HOST|   ✓  acc-beliefs-001: 1 edge(s)|Green
HOST|   ✓  skp-desires-001: 2 edge(s)|Green
HOST|   ✗  saf-beliefs-001: API call failed: boom-saf|Red
HOST|\n▶  Building per-node prompts|Cyan
HOST|\n▶  Merging parallel results|Cyan
VERBOSE|acc-beliefs-001 → saf-beliefs-001: reclassified — MOTIVATES → SUPPORTS
RETURN|{"ShouldReturn":false,"TotalProcessed":2,"TotalEdges":3,"TotalFailed":1,"NewEdgeTypes":[{"type":"P_TYPE","definition":"pd"},{"type":"Q_TYPE"}],"MissingRationaleCount":2}
EDGE|{"source":"acc-beliefs-001","target":"sit-001","type":"INTERPRETS","bidirectional":false,"confidence":0.7,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"}
EDGE|{"source":"skp-desires-001","target":"acc-beliefs-001","type":"WEAKENS","bidirectional":false,"confidence":0.5,"rationale":"","status":"proposed","discovered_at":"2026-12-21","model":"model-x"}
EDGE|{"source":"skp-desires-001","target":"sit-001","type":"ASSUMES","bidirectional":false,"confidence":0.8,"rationale":"pk","status":"proposed","discovered_at":"2026-12-21","model":"model-x","weight":0.4,"strength":"medium","notes":"pk-n","rationale_source":"discovery"}
KEYS|acc-beliefs-001|INTERPRETS|sit-001 ; acc-beliefs-001|SUPPORTS|saf-beliefs-001 ; skp-desires-001|ASSUMES|sit-001 ; skp-desires-001|WEAKENS|acc-beliefs-001
PAIRS|
DISCLOG|{"node_id":"acc-beliefs-001","discovered_at":"2026-12-21","model":"model-x","edge_count":1,"candidates_evaluated":["saf-beliefs-001","skp-desires-001","sit-001"]}
DISCLOG|{"node_id":"skp-desires-001","discovered_at":"2026-12-21","model":"model-x","edge_count":2,"candidates_evaluated":["acc-beliefs-001","saf-beliefs-001","sit-001"]}
EDGESDATA|{"edges":[],"last_modified":"never"}
CALL|SURVIVOR|acc-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|acc-beliefs-001|Edge discovery skp-desires-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|saf-beliefs-001|Edge discovery skp-desires-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery acc-beliefs-001
CALL|SURVIVOR|sit-001|Edge discovery skp-desires-001
CALL|SURVIVOR|zzz-gone-001|Edge discovery acc-beliefs-001
'@
    }

    function Invoke-PnRun {
        # Runs the private function with $A (verbose on) and returns its comparable lines.
        param([hashtable]$A, [switch]$Sort, [switch]$WhatIf)
        $script:PnCalls.Clear()
        # A run that throws keeps the lines it wrote before the throw, then one { Thrown = <message> } object.
        $Out = InModuleScope AITriad -Parameters @{ A = $A; W = [bool]$WhatIf } {
            param($A, $W)
            try { Invoke-PerNodeEdgeDiscovery @A -Verbose -WhatIf:$W -Confirm:$false 6>&1 4>&1 }
            catch { [PSCustomObject]@{ Thrown = $_.Exception.Message } }
        }
        ConvertTo-PnLines -Output $Out -State $A -Calls $script:PnCalls -Sort:$Sort
    }

    function Assert-PnLines {
        param([string]$Key, [string[]]$Lines)
        if ($env:PN_RECORD_DIR) {
            "        '$Key' = @'", $Lines, "'@" | ForEach-Object { $_ } | Add-Content -Path (Join-Path $env:PN_RECORD_DIR 'expected.txt') -Encoding utf8
            return
        }
        $Act = $Lines -join "`n"
        $Exp = ($script:Expected[$Key] -split "`r?`n") -join "`n"
        if ([Environment]::NewLine -ne "`r`n") {
            # Recorded on Windows. The dry run reports JSON lengths ('~N chars', '~N tokens'), and ConvertTo-Json ends its
            # lines with the platform's newline, so on Linux those numbers are smaller; everything else is the same.
            $Mask = { param($s) $s -replace '~\d+ chars', '~<n> chars' -replace '~\d+ tokens', '~<n> tokens' }
            $Act = & $Mask $Act; $Exp = & $Mask $Exp
        }
        $Act | Should -BeExactly $Exp
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'Invoke-PerNodeEdgeDiscovery characterization (t/2685)' -Tag 'taxonomy' {

    BeforeEach {
        $script:PnCalls = [System.Collections.Generic.List[string]]::new()
        Register-HostCaptureMock   # platform-independent host colours (bare Write-Host is 'default'), as CI runs on Linux
        $script:PnWriteThrows = $false
        $script:PnScreenAnswers = $false
        $script:Nodes = New-PnNodes
        Mock -ModuleName AITriad Get-Date { [datetime]'2026-12-21T09:30:00' }
        Mock -ModuleName AITriad Get-AICallLogPath { 'C:/fake/ai-calls.log' }
        Mock -ModuleName AITriad ConvertTo-SurvivorNodeId {
            $script:PnCalls.Add("SURVIVOR|$Id|$Context")
            if ($Id -eq 'acc-old-001') { 'skp-desires-001' } else { $Id }
        }
        Mock -ModuleName AITriad Get-FilteredCandidates {
            $script:PnCalls.Add("FILTER|$SourceId|allnodes=$(@($AllNodes).Count)|topk=$TopK|minpov=$MinPerOtherPov|minsim=$MinSimilarity|emb=$(@($Embeddings.Keys) -join ',')|map=$($NodePovMap.Count)")
            $Pick = switch ($SourceId) {
                'acc-beliefs-001' { 'saf-beliefs-001', 'sit-001' }
                'saf-beliefs-001' { 'acc-beliefs-001' }
                'sit-001' { @() }   # no candidate at all: the filter returns nothing
                default { 'acc-beliefs-001', 'saf-beliefs-001' }
            }
            @($AllNodes | Where-Object { $_.id -in $Pick })
        }
        Mock -ModuleName AITriad Invoke-AIByUsage {
            $Src = ($Values.source_json | ConvertFrom-Json).id
            # The screen's source JSON comes from an unordered hashtable, so its key order differs per process: pinned key-sorted.
            $SrcHash = $Values.source_json | ConvertFrom-Json -AsHashtable
            $SrcSorted = [ordered]@{}; foreach ($k in ($SrcHash.Keys | Sort-Object)) { $SrcSorted[$k] = $SrcHash[$k] }
            $script:PnCalls.Add("SCREEN|$UsageId|$Src|key=$ApiKey|override=$($Override.model)/$($Override.responseSchema.type)|prompt=$($Values.screen_prompt)|source(sorted)=$($SrcSorted | ConvertTo-Json -Compress)|candidates=$($Values.candidates_json)")
            switch ($Src) {
                'acc-beliefs-001' { [PSCustomObject]@{ Text = '```json' + "`n" + '{"related_ids":["skp-desires-001"]}' + "`n" + '```' } }
                'saf-beliefs-001' { [PSCustomObject]@{ Text = '{"related_ids":[]}' } }
                'skp-desires-001' { [PSCustomObject]@{ Text = '{"related_ids":["nope-001"]}' } }
                default { if ($script:PnScreenAnswers) { [PSCustomObject]@{ Text = '{"related_ids":["acc-beliefs-001"]}' } } else { throw 'screen down' } }
            }
        } -ParameterFilter { $UsageId -eq 'enrichment.edge-discovery.screen' }
        Mock -ModuleName AITriad Write-EdgesFile {
            $script:PnCalls.Add("WRITE|$Path|edges=$(@($EdgesData.edges).Count)|last=$($EdgesData.last_modified)")
            if ($script:PnWriteThrows) { throw 'disk full' }
        }
    }

  Context 'discovery mocked (sequential runs, prompt building, dry run)' {

    BeforeEach {
        # Not mocked for the parallel run below: a mock is an alias, and the parallel path ships the real function's
        # ScriptBlock text to its workers.
        Mock -ModuleName AITriad Invoke-NodeEdgeDiscovery {
            $script:PnCalls.Add("DISCOVER|$($Node.id)|model=$Model|key=$ApiKey|temp=$Temperature|schema=$($ResponseSchema.name)|prompt=$FullPrompt")
            Get-PnDiscovery -NodeId $Node.id
        }
    }

    It 'sequential: every edge rule, the per-node prompts, the discovery log and the checkpoint every 2 nodes' {
        $A = New-PnArgs -Nodes $script:Nodes -Process 'acc-beliefs-001', 'saf-beliefs-001', 'skp-desires-001', 'sit-001'
        [void]$A.ExistingEdgeKeys.Add('skp-desires-001|SUPPORTS|acc-beliefs-001')
        Assert-PnLines 'seq' (Invoke-PnRun -A $A)
    }

    It 'sequential with -WhatIf: no checkpoint is written' {
        $A = New-PnArgs -Nodes $script:Nodes -Process 'acc-beliefs-001', 'skp-desires-001'
        Assert-PnLines 'seq-whatif' (Invoke-PnRun -A $A -WhatIf)
    }

    It 'sequential: a checkpoint that fails to write is a warning, and the run goes on' {
        $script:PnWriteThrows = $true
        $A = New-PnArgs -Nodes $script:Nodes -Process 'acc-beliefs-001', 'skp-desires-001', 'sit-001' -Override @{ CheckpointEvery = 1 }
        Assert-PnLines 'seq-writefail' (Invoke-PnRun -A $A)
    }

    It 'sequential: CheckpointEvery 0 never checkpoints' {
        $A = New-PnArgs -Nodes $script:Nodes -Process 'acc-beliefs-001', 'skp-desires-001' -Override @{ CheckpointEvery = 0 }
        Assert-PnLines 'seq-nocheckpoint' (Invoke-PnRun -A $A)
    }

    It 'candidates: from embeddings, and already-evaluated pairs dropped without -Force' {
        $A = New-PnArgs -Nodes $script:Nodes -Process 'acc-beliefs-001', 'skp-desires-001' -Override @{ Force = $false; Embeddings = @{ 'acc-beliefs-001' = @(1, 0) } }
        [void]$A.EvaluatedPairs.Add('acc-beliefs-001|saf-beliefs-001')
        Assert-PnLines 'filter' (Invoke-PnRun -A $A)
    }

    It 'candidates: a node whose candidates were all evaluated is skipped while building and never reaches discovery (t/2694)' {
        # t/2694: the build loop skips the node, and the execution loops now skip it too (it has no prompt). Before the fix,
        # discovery was called with no prompt and the parameter binding threw out of the whole run.
        $A = New-PnArgs -Nodes $script:Nodes -Process 'acc-beliefs-001', 'saf-beliefs-001' -Override @{ Force = $false; Embeddings = @{ 'acc-beliefs-001' = @(1, 0) } }
        [void]$A.EvaluatedPairs.Add('acc-beliefs-001|saf-beliefs-001')
        Assert-PnLines 'filter-skip' (Invoke-PnRun -A $A)
    }

    It 'candidates: with -Force the evaluated pairs are ignored' {
        $A = New-PnArgs -Nodes $script:Nodes -Process 'saf-beliefs-001' -Override @{ Force = $true; Embeddings = @{ 'acc-beliefs-001' = @(1, 0) } }
        [void]$A.EvaluatedPairs.Add('acc-beliefs-001|saf-beliefs-001')
        Assert-PnLines 'filter-force' (Invoke-PnRun -A $A)
    }

    It 'two-phase screen: a fenced filter, an empty list, and a failed screen' {
        $A = New-PnArgs -Nodes $script:Nodes -Process 'acc-beliefs-001', 'saf-beliefs-001', 'sit-001' -Override @{ TwoPhase = $true; CheckpointEvery = 0 }
        Assert-PnLines 'screen' (Invoke-PnRun -A $A)
    }

    It 'two-phase screen: a screen that leaves no candidate skips the node and the run completes (t/2694)' {
        $A = New-PnArgs -Nodes $script:Nodes -Process 'skp-desires-001' -Override @{ TwoPhase = $true; CheckpointEvery = 0 }
        Assert-PnLines 'screen-skip' (Invoke-PnRun -A $A)
    }

    It 'two-phase screen with embeddings that find no candidate at all: the screen still runs, on an empty list (Quality, #8090)' {
        $A = New-PnArgs -Nodes $script:Nodes -Process 'sit-001' -Override @{ TwoPhase = $true; CheckpointEvery = 0; Embeddings = @{ 'acc-beliefs-001' = @(1, 0) } }
        Assert-PnLines 'screen-nocand' (Invoke-PnRun -A $A)
    }

    It 'two-phase screen with embeddings that find no candidate, and a screen that names some: the screen''s strict-mode error is caught, and the node is still classified (Quality, #8090)' {
        # Today: the empty filter result has no Count under StrictMode, so reading it inside the screen's try throws; the
        # catch warns and goes on with the (empty) full list. The node is not skipped.
        $script:PnScreenAnswers = $true
        $A = New-PnArgs -Nodes $script:Nodes -Process 'sit-001' -Override @{ TwoPhase = $true; CheckpointEvery = 0; Embeddings = @{ 'acc-beliefs-001' = @(1, 0) } }
        Assert-PnLines 'screen-nocand-answered' (Invoke-PnRun -A $A)
    }

    It 'a node missing from the POV map: its prompt and step line carry no POV (null, not an empty string) (Quality, #8090)' {
        $Map = New-PnPovMap; $Map.Remove('skp-desires-001')
        $A = New-PnArgs -Nodes $script:Nodes -Process 'skp-desires-001' -Override @{ NodePovMap = $Map }
        Assert-PnLines 'nomap' (Invoke-PnRun -A $A)
    }

    It 'dry run: the first node''s prompt preview (long system prompt, embeddings), no screen, no discovery' {
        $Sys = (1..20 | ForEach-Object { "SYS $_" }) -join "`n"
        $A = New-PnArgs -Nodes $script:Nodes -Process 'acc-beliefs-001', 'saf-beliefs-001' -Override @{ DryRun = $true; TwoPhase = $true; SystemPrompt = $Sys; Embeddings = @{ 'acc-beliefs-001' = @(1, 0) } }
        Assert-PnLines 'dryrun-long' (Invoke-PnRun -A $A)
    }

    It 'dry run: a short system prompt is shown whole, and no embeddings line' {
        $A = New-PnArgs -Nodes $script:Nodes -Process 'skp-desires-001' -Override @{ DryRun = $true }
        Assert-PnLines 'dryrun-short' (Invoke-PnRun -A $A)
    }

    It 'dry run: exactly 15 system prompt lines are shown whole' {
        $Sys = (1..15 | ForEach-Object { "SYS $_" }) -join "`n"
        $A = New-PnArgs -Nodes $script:Nodes -Process 'sit-001' -Override @{ DryRun = $true; SystemPrompt = $Sys }
        Assert-PnLines 'dryrun-15' (Invoke-PnRun -A $A)
    }

    It 'no nodes: nothing is built or run' {
        $A = New-PnArgs -Nodes $script:Nodes -Process @()
        Assert-PnLines 'empty' (Invoke-PnRun -A $A)
    }

  }

  Context 'parallel (real workers)' {

    It 'parallel: real workers on a stand-in AIEnrich; the merge applies its own (quieter) edge rules' {
        if ($PSVersionTable.PSVersion.Major -lt 7) { Set-ItResult -Skipped -Because 'ForEach-Object -Parallel requires PS7+'; return }
        $Root = New-PnFakeAIEnrich -Dir (Join-Path $TestDrive 'fake-aienrich')
        $A = New-PnArgs -Nodes $script:Nodes -Process 'acc-beliefs-001', 'saf-beliefs-001', 'skp-desires-001' -Override @{ MaxConcurrent = 2; ModuleRoot = $Root }
        [void]$A.ExistingEdgeKeys.Add('acc-beliefs-001|SUPPORTS|saf-beliefs-001')
        Assert-PnLines 'parallel' (Invoke-PnRun -A $A -Sort)
    }
  }
}
