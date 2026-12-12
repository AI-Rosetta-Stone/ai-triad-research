# Tag: baseline (t/1953)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

Describe 'Measure-CampLiteral (counting mode, t/1953)' -Tag 'baseline' {
    It 'reports totals, never fails, and the committed baseline parses' {
        $Script = Join-Path $PSScriptRoot '..' 'scripts' 'Measure-CampLiteral.ps1'
        $T = & $Script -NoWrite
        $T.total | Should -BeGreaterThan 0
        $Base = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'baselines' 'camp-literals.json') | ConvertFrom-Json
        $Base.totals.total | Should -BeGreaterThan 0
        @($Base.files).Count | Should -Be $Base.totals.files
    }
}
