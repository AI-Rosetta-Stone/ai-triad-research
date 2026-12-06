# Tag: taxonomy (t/1348)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1348: a node's confidence_history, priority_history and operationality_history are ARRAYS in the saved JSON, also with one entry.
.DESCRIPTION
    26 taxonomy nodes were found with a single object instead of a one-entry array (all from the 2026-06-11 re-evaluation), which crashes the
    Diagnostics view that iterates them. The writer in the repo today (Add-BdiWeightToNode) already emits arrays; this pins it for all three fields,
    through a real ConvertTo-Json / ConvertFrom-Json round trip, and also when the node is rewritten (a second entry is not needed for the array form).
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:In([scriptblock]$Block, [object[]]$ArgumentList = @()) { & (Get-Module AITriad) $Block @ArgumentList }
}

Describe 'Add-BdiWeightToNode writes the *_history field as an array (t/1348)' -Tag 'taxonomy' {
    It 'writes a one-entry array for <Field>, which stays an array through a JSON round trip' -ForEach @(
        @{ Field = 'confidence'; Value = 0.52 }, @{ Field = 'priority'; Value = 3 }, @{ Field = 'operationality'; Value = 5 }
    ) {
        $node = [pscustomobject]@{ id = 'saf-test-001' }
        In { param($n, $f, $v) Add-BdiWeightToNode -Node $n -Field $f -Value $v -Reason 'r' -Today '2026-12-05' } @($node, $Field, $Value)
        $hist = $node."${Field}_history"
        ($hist -is [array]) | Should -BeTrue
        @($hist).Count | Should -Be 1
        $json = $node | ConvertTo-Json -Depth 6 -Compress
        $json | Should -Match ('"' + $Field + '_history":\[\{')                 # a JSON array, not an object
        $back = $json | ConvertFrom-Json
        ($back."${Field}_history" -is [array]) | Should -BeTrue
        $back."${Field}_history"[0].value | Should -Be $Value
    }
    It 'replaces an old single-object history with an array' {
        $node = [pscustomobject]@{ id = 'saf-test-002'; confidence = 0.4; confidence_history = [pscustomobject]@{ date = '2026-06-11'; value = 0.4; delta = 0; reason = 'old' } }
        In { param($n) Add-BdiWeightToNode -Node $n -Field 'confidence' -Value 0.6 -Reason 'r' -Today '2026-12-05' } @($node)
        ($node.confidence_history -is [array]) | Should -BeTrue
        ($node | ConvertTo-Json -Depth 6 -Compress) | Should -Match '"confidence_history":\[\{'
    }
}
