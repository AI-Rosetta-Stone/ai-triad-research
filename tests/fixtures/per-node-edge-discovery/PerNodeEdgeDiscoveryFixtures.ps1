# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Fixtures for tests/Invoke-PerNodeEdgeDiscovery.Characterization.Tests.ps1 (t/2685). Dot-source; defines functions only.

function New-PnNodes {
    # Four nodes, one per POV bucket, each exercising a different part of the prompt builders.
    $Long = ('Acceleration description sentence. ' * 8).Trim()   # 279 chars: over both the 120 and the 200 cut
    $Json = @"
[
  { "id": "acc-beliefs-001", "label": "Acc one", "description": "$Long", "category": "Beliefs", "graph_attributes": { "node_scope": "claim" } },
  { "id": "saf-beliefs-001", "label": "Saf one", "description": "Short saf.", "category": "Beliefs" },
  { "id": "skp-desires-001", "label": "Skp one" },
  { "id": "sit-001", "label": "Sit one", "description": "A situation.", "interpretations": { "accelerationist": "x" } }
]
"@
    $Nodes = [System.Collections.Generic.List[PSObject]]::new()
    foreach ($n in ($Json | ConvertFrom-Json)) { $Nodes.Add($n) }
    ,$Nodes
}

function New-PnPovMap {
    @{ 'acc-beliefs-001' = 'accelerationist'; 'saf-beliefs-001' = 'safetyist'; 'skp-desires-001' = 'skeptic'; 'sit-001' = 'situations' }
}

function New-PnArgs {
    # The full parameter set of Invoke-PerNodeEdgeDiscovery, with the shared mutable state fresh each time.
    param([System.Collections.Generic.List[PSObject]]$Nodes, [string[]]$Process, [hashtable]$Override = @{})
    $ToProcess = [System.Collections.Generic.List[PSObject]]::new()
    foreach ($id in $Process) { $ToProcess.Add(($Nodes | Where-Object id -eq $id)) }
    $A = @{
        NodesToProcess   = $ToProcess
        NodePovMap       = (New-PnPovMap)
        Embeddings       = @{}
        AllNodes         = $Nodes
        TopKCandidates   = 7
        MinPerOtherPov   = 2
        MinSimilarity    = 0.25
        Force            = $true
        TwoPhase         = $false
        DryRun           = $false
        ScreenPrompt     = 'SCREEN PROMPT'
        ScreenModel      = 'screen-model'
        ScreenSchema     = @{ type = 'object' }
        ScreenKey        = 'screen-key'
        SystemPrompt     = "SYSTEM LINE 1`nSYSTEM LINE 2"
        SchemaPrompt     = 'SCHEMA PROMPT'
        EdgeSchema       = @{ type = 'object'; name = 'edges' }
        MaxConcurrent    = 1
        Model            = 'model-x'
        ResolvedKey      = 'key-x'
        Temperature      = 0.3
        CheckpointEvery  = 2
        EdgesPath        = 'C:/fake/edges.json'
        ModuleRoot       = 'C:/fake/module'
        EvaluatedPairs   = [System.Collections.Generic.HashSet[string]]::new()
        EdgesData        = [PSCustomObject]@{ edges = @(); last_modified = 'never' }
        EdgesList        = [System.Collections.Generic.List[PSObject]]::new()
        ExistingEdgeKeys = [System.Collections.Generic.HashSet[string]]::new()
        DiscLogEntries   = [System.Collections.Generic.List[PSObject]]::new()
    }
    foreach ($k in $Override.Keys) { $A[$k] = $Override[$k] }
    $A
}

function New-PnEdge {
    param([hashtable]$Fields)
    [PSCustomObject]$Fields
}

function Get-PnDiscovery {
    # The canned per-node discovery results of the sequential scenarios (what Invoke-NodeEdgeDiscovery returns).
    param([string]$NodeId)
    switch ($NodeId) {
        'acc-beliefs-001' {
            [PSCustomObject]@{
                NodeId = $NodeId; Error = $null; ElapsedSec = 1.5
                RawEdges = @(
                    (New-PnEdge @{ target = 'saf-beliefs-001' }),
                    (New-PnEdge @{ target = 'sit-001'; confidence = 0.9 }),
                    (New-PnEdge @{ target = 'sit-001'; type = 'SUPPORTS' }),
                    (New-PnEdge @{ target = 'zzz-gone-001'; type = 'SUPPORTS'; confidence = 0.9 }),
                    (New-PnEdge @{ target = 'acc-beliefs-001'; type = 'SUPPORTS'; confidence = 0.9 }),
                    (New-PnEdge @{ target = 'saf-beliefs-001'; type = 'CITES'; confidence = 0.9 }),
                    (New-PnEdge @{ target = 'saf-beliefs-001'; type = 'MOTIVATES'; confidence = 0.9; rationale = 'r1'; bidirectional = $true; weight = 0.7; strength = 'strong'; notes = 'n1' }),
                    (New-PnEdge @{ target = 'saf-beliefs-001'; type = 'ENABLES'; confidence = 0.9 }),
                    (New-PnEdge @{ target = 'sit-001'; type = 'supports'; confidence = 0.4 }),
                    (New-PnEdge @{ target = 'sit-001'; type = 'INTERPRETS'; confidence = 0.8; weight = 1.5 }),
                    (New-PnEdge @{ target = 'acc-old-001'; type = 'TENSION_WITH'; confidence = 0.5; rationale = '  '; weight = 0; strength = ''; notes = $null })
                )
                NewEdgeTypes = @(
                    [PSCustomObject]@{ type = 'X_TYPE'; definition = 'def x' },
                    [PSCustomObject]@{ type = 'Y_TYPE'; description = 'desc y' },
                    [PSCustomObject]@{ type = 'Z_TYPE' }
                )
            }
        }
        'saf-beliefs-001' { [PSCustomObject]@{ NodeId = $NodeId; Error = 'API call failed: boom'; ElapsedSec = 0.2; RawEdges = @(); NewEdgeTypes = @() } }
        'skp-desires-001' {
            [PSCustomObject]@{
                NodeId = $NodeId; Error = $null; ElapsedSec = 2
                RawEdges = @(
                    (New-PnEdge @{ target = 'acc-beliefs-001'; type = 'SUPPORTS'; confidence = 0.9; rationale = 'dup' }),
                    (New-PnEdge @{ target = 'saf-beliefs-001'; type = 'CONTRADICTS'; confidence = 0.6; rationale = 'rk'; bidirectional = $false })
                )
                NewEdgeTypes = @()
            }
        }
        'sit-001' { [PSCustomObject]@{ NodeId = $NodeId; Error = $null; ElapsedSec = 0; RawEdges = @(); NewEdgeTypes = @() } }
        default { throw "no canned discovery for $NodeId" }
    }
}

function New-PnFakeAIEnrich {
    # A stand-in AIEnrich.psm1 for the -Parallel workers, which import it by path from $ModuleRoot/..: its Invoke-AIApi
    # answers by the source node id in the prompt, so the real Invoke-NodeEdgeDiscovery runs on canned responses.
    param([Parameter(Mandatory)][string]$Dir)
    New-Item -ItemType Directory -Force -Path $Dir | Out-Null
    @'
function Set-AIDefaultCallLogger { param($Logger) }
function Write-AIEnrichCallLogFromContext { param($RetryCount, $Status, $Context, $Path) }
function Invoke-AIApi {
    param($Prompt, $Model, $ApiKey, $Temperature, $MaxTokens, $TimeoutSec, [switch]$JsonMode, $ResponseSchema)
    $Id = [regex]::Match($Prompt, '--- SOURCE NODE ---\s*\{\s*"id":\s*"([^"]+)"').Groups[1].Value
    switch ($Id) {
        'acc-beliefs-001' { [PSCustomObject]@{ Text = '```json' + "`n" + '{"edges":[{"target":"saf-beliefs-001"},{"target":"sit-001","confidence":0.9},{"target":"sit-001","type":"SUPPORTS"},{"target":"zzz-gone-001","type":"SUPPORTS","confidence":0.9},{"target":"acc-beliefs-001","type":"SUPPORTS","confidence":0.9},{"target":"saf-beliefs-001","type":"CITES","confidence":0.9},{"target":"saf-beliefs-001","type":"MOTIVATES","confidence":0.9,"rationale":"p1","bidirectional":true,"weight":0.3,"strength":"weak","notes":"pn"},{"target":"sit-001","type":"SUPPORTS","confidence":0.3},{"target":"saf-beliefs-001","type":"SUPPORTS","confidence":0.9},{"target":"sit-001","type":"INTERPRETS","confidence":0.7,"weight":-1}],"new_edge_types":[{"type":"P_TYPE","definition":"pd"},{"type":"Q_TYPE"}]}' + "`n" + '```' } }
        'saf-beliefs-001' { throw 'boom-saf' }
        'skp-desires-001' { [PSCustomObject]@{ Text = '{"edges":[{"target":"sit-001","type":"ASSUMES","confidence":0.8,"rationale":"pk","weight":0.4,"strength":"medium","notes":"pk-n"},{"target":"acc-beliefs-001","type":"WEAKENS","confidence":0.5},{"target":"saf-beliefs-001","type":"WEAKENS","confidence":0.49}]}' } }
        default { throw "fake AIEnrich: no response for '$Id'" }
    }
}
Export-ModuleMember -Function Set-AIDefaultCallLogger, Write-AIEnrichCallLogFromContext, Invoke-AIApi
'@ | Set-Content -Path (Join-Path $Dir 'AIEnrich.psm1')
    $Mod = Join-Path $Dir 'module'
    New-Item -ItemType Directory -Force -Path $Mod | Out-Null
    $Mod
}

function ConvertTo-PnLines {
    # One run as comparable lines: host ('HOST|<msg>|<colour>', newlines as \n) and verbose ('VERBOSE|<msg>') records in
    # order, then the returned object, the shared state the run mutated, and the calls the mocks recorded. -Sort sorts the
    # host/verbose lines and the edge list (the parallel merge reads a ConcurrentBag, whose order is not defined).
    param([object[]]$Output, [hashtable]$State, [System.Collections.IList]$Calls, [switch]$Sort)
    # Host records come through tests/HostCapture.ps1 (Register-HostCaptureMock): the colour is the one passed to
    # Write-Host, or 'default' when none was, the same on Windows and Linux (a bare Write-Host's colour is the host's).
    $Rec = foreach ($o in $Output) {
        if ($o -is [System.Management.Automation.InformationRecord]) {
            $h = Get-HostCaptureParts $o.MessageData
            if ($h) { "HOST|$($h.Message)|$($h.Color)" -replace "`r?`n", '\n' }
        }
        elseif ($o -is [System.Management.Automation.VerboseRecord]) { "VERBOSE|$($o.Message)" -replace "`r?`n", '\n' }
    }
    $Ret = @($Output | Where-Object { $_ -isnot [System.Management.Automation.InformationRecord] -and $_ -isnot [System.Management.Automation.VerboseRecord] })
    # The parallel workers time real calls: their 'id: <n>s' line carries a measured duration.
    if ($Sort) { $Rec = $Rec -replace '^(HOST\|   →  [a-z]+-[a-z0-9-]+): [\d.]+s\|', '$1: <sec>s|' | Sort-Object }
    $Rec
    foreach ($r in $Ret) { 'RETURN|' + ($r | ConvertTo-Json -Depth 6 -Compress) }
    $Edges = @($State.EdgesList | ForEach-Object { $_ | ConvertTo-Json -Depth 6 -Compress })
    if ($Sort) { $Edges = $Edges | Sort-Object }
    foreach ($e in $Edges) { "EDGE|$e" }
    'KEYS|' + ((@($State.ExistingEdgeKeys) | Sort-Object) -join ' ; ')
    'PAIRS|' + ((@($State.EvaluatedPairs) | Sort-Object) -join ' ; ')
    $Log = @($State.DiscLogEntries | ForEach-Object { $_ | ConvertTo-Json -Depth 6 -Compress })
    if ($Sort) { $Log = $Log | Sort-Object }
    foreach ($l in $Log) { "DISCLOG|$l" }
    'EDGESDATA|' + ($State.EdgesData | ConvertTo-Json -Depth 6 -Compress)
    $CallLines = @(foreach ($c in $Calls) { "CALL|$c" -replace "`r?`n", '\n' })
    if ($Sort) { $CallLines = $CallLines | Sort-Object }
    $CallLines
}
