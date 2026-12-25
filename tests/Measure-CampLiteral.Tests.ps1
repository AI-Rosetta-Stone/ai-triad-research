# Tag: baseline (t/1953, t/3266)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/3266: the committed baseline must equal a fresh count, file by file, as the TypeScript camp-literal baseline does. A rise means a
# camp name was added to the code; a drop means the baseline has to be lowered, so it can't hide a later rise.

Describe 'camp literals in scripts/AITriad (t/3266)' -Tag 'baseline' {
    It 'equals the committed baseline, file by file' {
        $Script = Join-Path $PSScriptRoot '..' 'scripts' 'Measure-CampLiteral.ps1'
        $Fresh = Join-Path $TestDrive 'camp-literals.json'
        $null = & $Script -OutputPath $Fresh
        $Read = {
            param($Path)
            $Map = @{}
            foreach ($Row in (Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json).files) {
                $Map[$Row.file] = "ValidateSetCamp=$($Row.ValidateSetCamp) TaxonomyFileName=$($Row.TaxonomyFileName) IdPrefixMap=$($Row.IdPrefixMap) CampNameLiteral=$($Row.CampNameLiteral)"
            }
            $Map
        }
        $Now = & $Read $Fresh
        $Base = & $Read (Join-Path $PSScriptRoot 'baselines' 'camp-literals.json')
        $Now.Count | Should -BeGreaterThan 0
        $Changed = @(foreach ($File in @($Now.Keys) + @($Base.Keys) | Sort-Object -Unique) {
                if ($Now[$File] -cne $Base[$File]) { "$File  baseline: $(if ($Base[$File]) { $Base[$File] } else { 'none' })  now: $(if ($Now[$File]) { $Now[$File] } else { 'none' })" }
            })
        $Changed | Should -BeNullOrEmpty -Because 'camp names come from the open topic, not from the code. Remove the new literal; or, if the change is right (or the count fell), rewrite the baseline with: pwsh scripts/Measure-CampLiteral.ps1'
    }
}
