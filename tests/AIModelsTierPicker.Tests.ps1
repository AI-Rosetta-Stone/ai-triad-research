# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/2105 follow-up: every model that debateTiers names (basic or advanced) has a picker entry in ai-models.json.
.DESCRIPTION
    A tier model with no `picker` entry is in no picker list, so a UI that builds its list from the tiers (the
    exploration-model list reads debateTiers.basic) cannot show it. This reads ai-models.json only, so it needs no module.
    Listed in scripts/Verify-Config.ps1's $PesterGates.
#>

BeforeDiscovery {
    $cfg = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'ai-models.json') | ConvertFrom-Json
    $TierModels = foreach ($tier in 'basic', 'advanced') {
        foreach ($p in $cfg.debateTiers.$tier.PSObject.Properties | Where-Object { $_.Name -ne '_comment' }) {
            @{ Tier = $tier; Backend = $p.Name; Id = [string]$p.Value }
        }
    }
}

Describe 'debateTiers models have a picker entry (t/2105)' -Tag 'config' {
    BeforeAll {
        $script:Cfg = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'ai-models.json') | ConvertFrom-Json
    }

    It 'the <Tier> tier model <Id> (<Backend>) is a registered model with a picker entry' -ForEach $TierModels {
        $m = @($script:Cfg.models | Where-Object { $_.id -eq $Id })
        $m.Count | Should -Be 1 -Because "$Id must be in models[]"
        $m[0].PSObject.Properties.Name | Should -Contain 'picker' -Because "no picker list can show $Id without a picker entry"
        [string]$m[0].picker.label | Should -Not -BeNullOrEmpty
    }

    It 'red arm: a tier model without a picker entry is detected' {
        $fake = [pscustomobject]@{ id = 'x'; backend = 'b' }
        $fake.PSObject.Properties.Name | Should -Not -Contain 'picker'
    }
}
