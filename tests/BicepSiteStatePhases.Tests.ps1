# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2429 ruling (c) (TL, p/45#1470; Platform Architect t/2429#10): `SITE_STATE_PHASES` is ONE comma-separated environment value that holds every
# site-state store's phase. A store left out of it is at phase 0 and the module does not refuse that, so a release built from a template that does not
# carry the value (or carries a shortened list) silently puts every store back to phase 0 -- for the authorized-users list that can give back revoked
# access. This test pins the EXACT list for prod (baseEnv) and for staging (stagingEnvOverrides), pins that each lists EVERY store the module knows, and
# pins deploy-azure.yml's ExpectedEnvVars to the prod value. Changing a phase is a deliberate edit of $script:Expected* below in the same PR as the
# template change (one entry, one step per flip: deploy/azure/runbooks/state-store-phase-flip.md).
# Static text parse; nothing is deployed or run.

BeforeAll {
    $script:Root = Split-Path $PSScriptRoot -Parent
    $script:Bicep = Get-Content -LiteralPath (Join-Path $script:Root 'deploy' 'azure' 'main.bicep') -Raw
    $script:Yml = Get-Content -LiteralPath (Join-Path $script:Root '.github' 'workflows' 'deploy-azure.yml') -Raw
    $script:Module = Get-Content -LiteralPath (Join-Path $script:Root 'taxonomy-editor' 'src' 'server' 'storage' 'siteStateStore.ts') -Raw

    # THE PINNED LISTS. Each environment's current phase per store; a flip edits one entry here and in main.bicep (t/2429).
    $script:ExpectedProd    = 'authorized-users=0,admin-allowlist=1,role-records=0,feature-flags=0,runtime-config=0,provider-bindings=0,proxy-tiers=0'
    $script:ExpectedStaging = 'authorized-users=0,admin-allowlist=2,role-records=0,feature-flags=0,runtime-config=0,provider-bindings=0,proxy-tiers=0'

    function Get-ArrayBody([string]$VarName) {
        $m = [regex]::Match($script:Bicep, "(?s)var $VarName = \[(?<b>.*?)\r?\n\]")
        return $m.Groups['b'].Value
    }
    $script:ProdBody = Get-ArrayBody 'baseEnv'
    $script:StagingBody = Get-ArrayBody 'stagingEnvOverrides'
    $script:Entry = "\{ name: 'SITE_STATE_PHASES',\s+value: '(?<v>[^']*)' \}"
}

Describe 'SITE_STATE_PHASES in main.bicep (t/2429)' {
    It 'finds baseEnv and stagingEnvOverrides' {
        $script:ProdBody | Should -Not -BeNullOrEmpty
        $script:StagingBody | Should -Not -BeNullOrEmpty
    }

    It 'prod carries the value exactly once, with the pinned list' {
        ([regex]::Matches($script:ProdBody, "name: 'SITE_STATE_PHASES'")).Count | Should -Be 1
        $m = [regex]::Match($script:ProdBody, $script:Entry)
        $m.Success | Should -BeTrue -Because 'baseEnv must carry SITE_STATE_PHASES as a literal, or the next release drops every store to phase 0'
        $m.Groups['v'].Value | Should -BeExactly $script:ExpectedProd
    }

    It 'staging carries its own value exactly once, with the pinned list (so a flip can go to staging first)' {
        ([regex]::Matches($script:StagingBody, "name: 'SITE_STATE_PHASES'")).Count | Should -Be 1
        $m = [regex]::Match($script:StagingBody, $script:Entry)
        $m.Success | Should -BeTrue
        $m.Groups['v'].Value | Should -BeExactly $script:ExpectedStaging
    }

    It 'each pinned list names every store the module knows, once, with a phase 0..5 (nothing left out = phase 0 silently)' {
        $tbl = [regex]::Match($script:Module, 'SITE_STATE_STORES: readonly StoreSpec\[\] = Object\.freeze\(\[(?<b>.*?)\n\]\)', 'Singleline')
        $tbl.Success | Should -BeTrue -Because 'the SITE_STATE_STORES table was not found in siteStateStore.ts'
        $names = @([regex]::Matches($tbl.Groups['b'].Value, "name: '(?<n>[a-z][a-z0-9-]*)'") | ForEach-Object { $_.Groups['n'].Value })
        $names.Count | Should -BeGreaterThan 0
        $entryLines = @($tbl.Groups['b'].Value -split "`r?`n" | Where-Object { $_.Trim() -match '^\{' })
        $names.Count | Should -Be $entryLines.Count -Because 'a store line the name pattern does not recognise would be dropped from this check'
        foreach ($list in $script:ExpectedProd, $script:ExpectedStaging) {
            $pairs = @($list -split ',' | ForEach-Object { $_.Trim() })
            $listed = @($pairs | ForEach-Object { ($_ -split '=')[0] })
            foreach ($p in $pairs) { $p | Should -Match '^[a-z][a-z0-9-]*=[0-5]$' }
            @($listed | Sort-Object -Unique).Count | Should -Be $listed.Count -Because 'a store listed twice fails the start'
            @($names | Where-Object { $_ -notin $listed }) | Should -BeNullOrEmpty -Because 'a store the module knows is missing from the list: it would run at phase 0 silently'
            @($listed | Where-Object { $_ -notin $names }) | Should -BeNullOrEmpty -Because 'an unknown store name fails the server start'
        }
    }

    It 'deploy-azure.yml ExpectedEnvVars carries the prod list exactly (the post-deploy gate sees a dropped value)' {
        $m = [regex]::Match($script:Yml, "SITE_STATE_PHASES\s+=\s+'(?<v>[^']*)'")
        $m.Success | Should -BeTrue
        $m.Groups['v'].Value | Should -BeExactly $script:ExpectedProd
    }
}
