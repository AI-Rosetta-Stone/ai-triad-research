# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/590 (TL p/45#819, p/45#823; SO p/59#303): ANON_GET_ALLOWLIST_ENFORCE is wired for STAGING ONLY, through a Bicep parameter
# (never a hand-applied --set-env-vars, which the next apply wipes: t/4728). It is an entry of stagingEnvOverrides so that
# Get-BicepBaseEnv.ps1 -NamesOnly manages it: a variable outside baseEnv + stagingEnvOverrides is an orphan to Sync-StagingEnv.ps1
# and is removed at every deploy-staging run. Rollback is '0'. Prod carries no parameter and no entry until the PI's go on a SHA.

BeforeAll {
    $script:Bicep = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw
    $script:Names = & (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'Get-BicepBaseEnv.ps1') -BicepPath (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -NamesOnly -ForStaging
    $script:ProdNames = & (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'Get-BicepBaseEnv.ps1') -BicepPath (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -NamesOnly
}

Describe 'ANON_GET_ALLOWLIST_ENFORCE is a staging-only parameter (t/590)' {
    It 'declares one staging parameter, allowed 0 or 1, enforcing by default, with no prod twin' {
        $script:Bicep | Should -Match "(?s)@allowed\(\[\s*'0'\s*'1'\s*\]\)\s*@description\([^\r\n]*\)\s*param anonGetAllowlistEnforceStaging string = '1'"
        ([regex]::Matches($script:Bicep, '(?m)^param anonGetAllowlistEnforce\w*')).Count | Should -Be 1
    }
    It 'is an entry of stagingEnvOverrides with the parameter as its value' {
        $m = [regex]::Match($script:Bicep, '(?s)var stagingEnvOverrides = \[.*?\r?\n\]')
        $m.Success | Should -BeTrue
        $m.Value | Should -Match "(?m)^\s*\{ name: 'ANON_GET_ALLOWLIST_ENFORCE', value: anonGetAllowlistEnforceStaging \}\s*$"
    }
    It 'is in the managed set Sync-StagingEnv.ps1 uses for staging (so it is never removed as an orphan), and not in prod''s' {
        @($script:Names) | Should -Contain 'ANON_GET_ALLOWLIST_ENFORCE'
        @($script:ProdNames) | Should -Not -Contain 'ANON_GET_ALLOWLIST_ENFORCE'
    }
    It 'appears once in the template, and not in baseEnv or prod containerEnv' {
        ([regex]::Matches($script:Bicep, "name: 'ANON_GET_ALLOWLIST_ENFORCE'")).Count | Should -Be 1
        $m = [regex]::Match($script:Bicep, '(?s)var baseEnv = \[.*?\r?\n\]')
        $m.Success | Should -BeTrue
        $m.Value | Should -Not -Match 'ANON_GET_ALLOWLIST_ENFORCE'
    }
}
