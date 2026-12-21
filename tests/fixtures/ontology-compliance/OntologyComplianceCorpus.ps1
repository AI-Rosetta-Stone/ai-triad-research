# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Fixture corpora for tests/Test-OntologyCompliance.Characterization.Tests.ps1 (t/2684): small taxonomy, edge and
# debate files written under a root, one per scenario, so every check of Test-OntologyCompliance is driven from known
# data instead of the live corpus. Dot-source this file; it defines functions only.

function New-OcNode {
    # A POV node that passes every node-level check unless a switch breaks one.
    param(
        [Parameter(Mandatory)][string]$Id,
        [string]$Category = 'Beliefs',
        [switch]$NoGenus, [switch]$NoBoundary, [switch]$NoScope, [switch]$NoCategory,
        [switch]$NoLabel, [switch]$NoDescription,
        [string]$ParentId, [string[]]$SituationRefs, [string[]]$CrossCuttingRefs
    )
    $Genus = if ($NoGenus) { 'Something else entirely.' } else { 'A Belief within the frame that holds.' }
    $Boundary = if ($NoBoundary) { '' } else { ' Encompasses: a. Excludes: b.' }
    $Node = [ordered]@{ id = $Id }
    if (-not $NoLabel) { $Node.label = "Label $Id" }
    if (-not $NoDescription) { $Node.description = "$Genus$Boundary" }
    if (-not $NoCategory) { $Node.category = $Category }
    if ($ParentId) { $Node.parent_id = $ParentId }
    if ($SituationRefs) { $Node.situation_refs = $SituationRefs }
    if ($CrossCuttingRefs) { $Node.cross_cutting_refs = $CrossCuttingRefs }
    if (-not $NoScope) { $Node.graph_attributes = [ordered]@{ node_scope = 'claim' } }
    $Node
}

function New-OcSituation {
    # A situation node that passes every check unless a switch breaks one.
    param([Parameter(Mandatory)][string]$Id, [switch]$NoGenus, [switch]$NoDecomposition, [switch]$FlatInterpretations, [string]$Category)
    $Genus = if ($NoGenus) { 'Not the situation pattern.' } else { 'A situation that unfolds.' }
    $Node = [ordered]@{ id = $Id; label = "Label $Id"; description = "$Genus Encompasses: a. Excludes: b."; graph_attributes = [ordered]@{ node_scope = 'situation' } }
    if ($Category) { $Node.category = $Category }
    if ($FlatInterpretations) {
        # The legacy shape: one prose string per POV, no belief/desire/intention split (non-decomposed).
        $Node.interpretations = [ordered]@{ accelerationist = 'welcome'; safetyist = 'worry'; skeptic = 'doubt' }
    }
    elseif (-not $NoDecomposition) {
        $Bdi = [ordered]@{ belief = 'b'; desire = 'd'; intention = 'i' }
        $Node.interpretations = [ordered]@{ accelerationist = $Bdi; safetyist = $Bdi; skeptic = $Bdi }
    }
    $Node
}

function New-OcCorpus {
    # Writes one scenario under $Root: taxonomy/<file> per POV (a string value is written raw, so it can be broken JSON;
    # $null leaves the file absent), taxonomy/edges.json (string = raw, $null = absent), and debates/<name>.json.
    param(
        [Parameter(Mandatory)][string]$Root,
        [System.Collections.IDictionary]$Pov = [ordered]@{},
        $Edges = $null,
        [System.Collections.IDictionary]$Debates = [ordered]@{},
        [switch]$NoDebatesDir
    )
    $Tax = Join-Path $Root 'taxonomy'
    New-Item -ItemType Directory -Force -Path $Tax | Out-Null
    foreach ($Key in $Pov.Keys) {
        $Value = $Pov[$Key]
        if ($null -eq $Value) { continue }
        $Path = Join-Path $Tax "$Key.json"
        if ($Value -is [string]) { Set-Content -Path $Path -Value $Value -NoNewline }
        else { [ordered]@{ nodes = @($Value) } | ConvertTo-Json -Depth 10 | Set-Content -Path $Path }
    }
    if ($null -ne $Edges) {
        $EdgePath = Join-Path $Tax 'edges.json'
        if ($Edges -is [string]) { Set-Content -Path $EdgePath -Value $Edges -NoNewline }
        else { [ordered]@{ edges = @($Edges) } | ConvertTo-Json -Depth 10 | Set-Content -Path $EdgePath }
    }
    if (-not $NoDebatesDir) {
        $Deb = Join-Path $Root 'debates'
        New-Item -ItemType Directory -Force -Path $Deb | Out-Null
        foreach ($Name in $Debates.Keys) { Set-Content -Path (Join-Path $Deb "$Name.json") -Value $Debates[$Name] -NoNewline }
    }
    $Root
}

function ConvertTo-OcLines {
    # One run's output (Test-OntologyCompliance -PassThru 6>&1) as comparable lines: 'HOST|<message>|<colour>' per Write-Host
    # (newlines written as \n), then 'RESULT|...' and one 'CHECK|...' per check. Three parts are not stable across runs and
    # are normalized, each pinned separately by the tests: the node order of a hashtable walk (the 'e.g. <id>' sample of a
    # DOLCE check, and the order of a 'First 10:' list, which is sorted here), and the JSON parser's own message text.
    param([object[]]$Output)
    $Norm = {
        param([string]$s)
        $s = $s -replace 'JSON parse failed: [^|]*', 'JSON parse failed: <parser message>'
        $s = $s -replace '\(e\.g\. [a-z]+-[a-z]+-\d+\)', '(e.g. <id>)'
        # A capped list (ten ids) is a sample of more failures than it shows, so even its members follow the walk: '<ten ids>'.
        [regex]::Replace($s, 'First 10: ([^|]*)', { param($m) $ids = @($m.Groups[1].Value -split ', ' | Where-Object { $_ }); 'First 10: ' + $(if ($ids.Count -ge 10) { '<ten ids>' } else { ($ids | Sort-Object) -join ', ' }) })
    }
    foreach ($o in $Output) {
        if ($o -is [System.Management.Automation.InformationRecord]) {
            & $Norm ("HOST|$($o.MessageData.Message)|$($o.MessageData.ForegroundColor)" -replace "`r?`n", '\n')
        }
        else {
            "RESULT|NodeCount=$($o.NodeCount)|EdgeCount=$($o.EdgeCount)|Passed=$($o.Passed)|Warned=$($o.Warned)|Failed=$($o.Failed)|Failures=$(@($o.Failures).Count)|Warnings=$(@($o.Warnings).Count)"
            foreach ($c in $o.Checks) { & $Norm "CHECK|$($c.Category)|$($c.Check)|$($c.Status)|$($c.Detail)|$($c.Fix)" }
        }
    }
}

function Get-OcScenario {
    # The named scenarios. Each returns the New-OcCorpus arguments; the POV map order is the order the command reads.
    param([Parameter(Mandatory)][string]$Name)
    $Edge = { param($s, $t, $type = 'SUPPORTS') [ordered]@{ source = $s; target = $t; type = $type } }
    switch ($Name) {
        'clean' {
            @{
                Pov     = [ordered]@{
                    accelerationist = @(
                        (New-OcNode -Id 'acc-beliefs-001'),
                        (New-OcNode -Id 'acc-beliefs-002' -ParentId 'acc-beliefs-001' -SituationRefs @('sit-001')),
                        (New-OcNode -Id 'acc-desires-001' -Category 'Desires' -CrossCuttingRefs @('sit-001')))
                    safetyist       = @((New-OcNode -Id 'saf-intentions-001' -Category 'Intentions'))
                    situations      = @((New-OcSituation -Id 'sit-001' -Category 'Data/Facts'))
                }
                Edges   = @((& $Edge 'acc-beliefs-001' 'saf-intentions-001'), (& $Edge 'pol-001' 'acc-beliefs-002' 'ASSUMES'), (& $Edge 'sit-001' 'pol-002' 'INTERPRETS'))
                Debates = [ordered]@{ d1 = '{"bdi_layer": "belief"}' }
            }
        }
        'dirty' {
            $Acc = @(
                (New-OcNode -Id 'acc-beliefs-001' -NoGenus -NoBoundary -NoScope -Category 'Data/Facts' -ParentId 'acc-gone-001' -SituationRefs @('sit-gone', 'sit-001')),
                (New-OcNode -Id 'acc-beliefs-002' -NoGenus -NoBoundary -NoScope -Category 'Goals/Values' -CrossCuttingRefs @('sit-gone-2')),
                (New-OcNode -Id 'acc-beliefs-003' -NoGenus -NoBoundary -NoScope -Category 'Feelings'),
                (New-OcNode -Id 'acc-beliefs-004' -NoGenus -NoBoundary -NoScope -NoCategory),
                (New-OcNode -Id 'acc-beliefs-005' -NoLabel -NoDescription -NoScope),
                (New-OcNode -Id 'acc-beliefs-006' -Category 'Methods/Arguments'))
            @{
                Pov     = [ordered]@{
                    accelerationist = $Acc
                    safetyist       = '{ this is not json'
                    skeptic         = $null
                    situations      = @((New-OcSituation -Id 'sit-001' -NoGenus -NoDecomposition), (New-OcSituation -Id 'sit-002' -FlatInterpretations))
                }
                Edges   = @((& $Edge 'acc-beliefs-001' 'zzz-gone-1'), (& $Edge 'zzz-gone-2' 'acc-beliefs-002' 'RELATED'), (& $Edge 'acc-beliefs-001' 'acc-beliefs-002' 'RELATED'), (& $Edge 'acc-beliefs-002' 'acc-beliefs-003' 'CITES'))
                Debates = [ordered]@{ d1 = '{"bdi_layer": "value", "x": {"bdi_layer":"conceptual"}}'; d2 = '{"bdi_layer" : "value"}'; d3 = 'not json at all' }
            }
        }
        'edges-broken' {
            @{ Pov = [ordered]@{ accelerationist = @((New-OcNode -Id 'acc-beliefs-001')); situations = @((New-OcSituation -Id 'sit-001')) }; Edges = '{ broken'; Debates = [ordered]@{} }
        }
        'warn-a' {
            # 10 nodes: genus 9/10 (90.0%, the pass edge), boundary 5/10 (50.0%, the warn edge), node_scope 5/10 (warn).
            $Nodes = foreach ($i in 1..10) {
                New-OcNode -Id ('acc-beliefs-{0:000}' -f $i) -NoGenus:($i -eq 10) -NoBoundary:($i -gt 5) -NoScope:($i -gt 5)
            }
            @{ Pov = [ordered]@{ accelerationist = @($Nodes) }; Edges = @(); Debates = [ordered]@{} }
        }
        'warn-b' {
            # 10 nodes: genus 5/10 (warn), boundary 9/10 (pass), node_scope 9/10 (pass at 90.0%).
            $Nodes = foreach ($i in 1..10) {
                New-OcNode -Id ('acc-beliefs-{0:000}' -f $i) -NoGenus:($i -gt 5) -NoBoundary:($i -eq 10) -NoScope:($i -eq 10)
            }
            @{ Pov = [ordered]@{ accelerationist = @($Nodes) }; Edges = @(); Debates = [ordered]@{} }
        }
        'fail-many' {
            # 12 nodes, none compliant: the First-10 lists are capped at ten ids.
            $Nodes = foreach ($i in 1..12) { New-OcNode -Id ('acc-beliefs-{0:000}' -f $i) -NoGenus -NoBoundary }
            @{ Pov = [ordered]@{ accelerationist = @($Nodes) }; Edges = @(); Debates = [ordered]@{} }
        }
        'empty' {
            @{ Pov = [ordered]@{ accelerationist = $null; situations = $null }; Edges = $null; Debates = [ordered]@{}; NoDebatesDir = $true }
        }
        default { throw "Unknown scenario '$Name'" }
    }
}
