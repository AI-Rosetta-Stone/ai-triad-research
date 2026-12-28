# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Fixture nodes and the scenario runner for Get-RelevantTaxonomyNodes.Characterization.Tests.ps1 (t/3653).
# Dot-sourced inside the AITriad module scope, so the runner can seed the module's caches and call the command there.

# A unit vector whose cosine with (1, 0, 0) is $Sim.
function New-RnVector {
    param([double]$Sim)
    , [double[]]@($Sim, [Math]::Sqrt(1 - $Sim * $Sim), 0)
}

function New-RnNode {
    param([string]$Id, [string]$Label, [string]$Description, $Category)
    [PSCustomObject]@{ id = $Id; label = $Label; description = $Description; category = $Category; parent_id = ''; children = @() }
}

# Seeds every module cache the command reads. Ordered, so nodes with equal scores keep one order.
function Set-RnModuleState {
    $script:CachedEmbeddings = [ordered]@{
        'acc-beliefs-900'    = New-RnVector 0.99    # a pillar: never a candidate
        'saf-beliefs-800'    = New-RnVector 0.98    # superseded: never a candidate
        'saf-beliefs-600'    = New-RnVector 0.75    # selected, but in no taxonomy file: dropped at lookup
        'skp-beliefs-700'    = [double[]]@(1, 0)    # wrong dimension: skipped
        'saf-intentions-001' = New-RnVector 0.05
        'saf-desires-002'    = New-RnVector 0.10
        'sit-002'            = New-RnVector 0.12
        'acc-desires-001'    = New-RnVector 0.15
        'skp-desires-001'    = New-RnVector 0.18
        'skp-intentions-001' = New-RnVector 0.40
        'skp-beliefs-002'    = New-RnVector 0.45    # has synthetic vectors, which are used instead
        'skp-beliefs-001'    = New-RnVector 0.50
        'saf-beliefs-001'    = New-RnVector 0.55
        'acc-beliefs-002'    = New-RnVector 0.60
        'zzz-001'            = New-RnVector 0.65    # a prefix no camp has
        'saf-desires-001'    = New-RnVector 0.70
        'acc-intentions-001' = New-RnVector 0.80
        'sit-001'            = New-RnVector 0.85
        'acc-beliefs-001'    = New-RnVector 0.95
    }
    $Syn = [System.Collections.Generic.List[double[]]]::new()
    foreach ($Sim in 0.2, 0.9, 0.6, 0.4, 0.3) { $Syn.Add((New-RnVector $Sim)) }
    $script:CachedSyntheticVectors = @{ 'skp-beliefs-002' = $Syn }
    $script:TaxonomyData = [ordered]@{
        'accelerationist' = [PSCustomObject]@{ nodes = @(
                New-RnNode 'acc-beliefs-900' 'Acc pillar' '  A thematic pillar about growth.' 'Beliefs'
                New-RnNode 'acc-beliefs-001' 'Acc B1' ('x' * 201) 'Beliefs'
                New-RnNode 'acc-beliefs-002' 'Acc B2' ('y' * 200) 'Beliefs'
                New-RnNode 'acc-desires-001' 'Acc D1' 'Not a thematic pillar at the start.' 'Desires'
                New-RnNode 'acc-intentions-001' 'Acc I1' '' 'Intentions'
            ) }
        'safetyist'       = [PSCustomObject]@{ nodes = @(
                New-RnNode 'saf-beliefs-800' 'Saf old' 'Superseded.' 'Beliefs'
                New-RnNode 'saf-beliefs-001' 'Saf B1' 'Safety belief.' 'Beliefs'
                New-RnNode 'saf-desires-001' 'Saf D1' 'Safety desire.' 'Desires'
                New-RnNode 'saf-desires-002' 'Saf D2' 'Safety desire two.' 'Desires'
                New-RnNode 'saf-intentions-001' 'Saf I1' 'Safety intention.' 'Intentions'
            ) }
        'skeptic'         = [PSCustomObject]@{ nodes = @(
                New-RnNode 'skp-beliefs-001' 'Skp B1' 'Skeptic belief.' 'Beliefs'
                New-RnNode 'skp-beliefs-002' 'Skp B2' 'Skeptic belief two.' 'Beliefs'
                New-RnNode 'skp-beliefs-700' 'Skp short' 'Wrong size.' 'Beliefs'
                New-RnNode 'skp-desires-001' 'Skp D1' 'Skeptic desire.' 'Desires'
                New-RnNode 'skp-intentions-001' 'Skp I1' 'Skeptic intention.' 'Intentions'
            ) }
        'situations'      = [PSCustomObject]@{ nodes = @(
                [PSCustomObject]@{ id = 'sit-001'; label = 'Sit 1'; description = 'A situation.' }
                [PSCustomObject]@{ id = 'sit-002'; label = 'Sit 2' }
                [PSCustomObject]@{ id = 'zzz-001'; label = 'Zzz 1'; description = 'No camp.' }
            ) }
    }
    $script:PillarNodeIds = $null
    $script:TaxonomySupersession = [PSCustomObject]@{ SupersededIds = [System.Collections.Generic.HashSet[string]]::new([string[]]@('saf-beliefs-800')) }
    $script:LastRAGMetrics = $null
}

# Three windows that favour different nodes. A List, because @() would unroll the rows.
function New-RnWindows {
    $W = [System.Collections.Generic.List[double[]]]::new()
    $W.Add([double[]]@(1, 0, 0))
    $W.Add([double[]]@(0, 1, 0))
    $W.Add([double[]]@(0.6, 0.8, 0))
    , $W.ToArray()
}

# One line of text: the test drive, the repo and line endings read the same on every machine.
function Format-RnText {
    param([string]$Text)
    $Out = $Text
    foreach ($Pair in @(@($script:RnDrive, '<DRIVE>'), @($script:RnRepoRoot, '<REPO>'))) {
        if ($Pair[0]) { $Out = $Out.Replace($Pair[0], $Pair[1]) }
    }
    $Out = $Out -replace '(?<=<(DRIVE|REPO)>\S*)\\', '/'
    $Out.Replace("`r`n", "`n").Replace("`n", '\n')
}

# Runs the command once and returns everything it did, one line each, in order.
function Invoke-RnScenario {
    param([hashtable]$Params, [int]$PythonExit = 0, $PythonOutput = '[1, 0, 0]')
    $script:RnCalls = [System.Collections.Generic.List[string]]::new()
    $script:RnPythonExit = $PythonExit
    $script:RnPythonOutput = $PythonOutput
    $Lines = [System.Collections.Generic.List[string]]::new()
    try {
        Get-RelevantTaxonomyNodes @Params -Verbose 3>&1 4>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.VerboseRecord]) { $Lines.Add("VERBOSE|$(Format-RnText $_.Message)") }
            elseif ($_ -is [System.Management.Automation.WarningRecord]) { $Lines.Add("WARN|$(Format-RnText $_.Message)") }
            elseif ($_ -is [string]) { $Lines.Add("TEXT|$(Format-RnText $_)") }
            else { $Lines.Add("NODE|$($_.Id)|$($_.POV)|$($_.Category)|$($_.Label)|$($_.Score)") }
        }
    }
    catch { $Lines.Add("THROW|$(Format-RnText $_.Exception.Message)") }
    foreach ($C in $script:RnCalls) { $Lines.Add("CALL|$(Format-RnText $C)") }
    if ($script:LastRAGMetrics) { $Lines.Add("METRICS|$($script:LastRAGMetrics | ConvertTo-Json -Depth 5 -Compress)") }
    $Lines.ToArray()
}
