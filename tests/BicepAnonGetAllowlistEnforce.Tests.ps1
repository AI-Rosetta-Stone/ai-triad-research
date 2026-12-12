# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/590 (TL p/45#819, p/45#823, p/45#1021; SO p/59#303): ANON_GET_ALLOWLIST_ENFORCE is wired through TWO Bicep parameters, one for
# staging and one for prod (never a hand-applied --set-env-vars, which the next apply wipes: t/4728). Staging's is an entry of
# stagingEnvOverrides, prod's an entry of baseEnv, so Get-BicepBaseEnv.ps1 -NamesOnly manages each in its own set: a variable outside
# the managed set is an orphan to Sync-StagingEnv.ps1 and is removed at every deploy-staging run. Staging enforces by default.
# Prod defaults to '1' (enforcing, the t/590 flip, PI go on the exact SHA; the server enforces only on the exact string '1'); rollback is '0', its own
# T2 change on the PI's go on a SHA. Rollback of either is '0'. The prod entry is declared in container-env-expected-changes.json.

BeforeAll {
    $script:Bicep = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw
    $script:Names = & (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'Get-BicepBaseEnv.ps1') -BicepPath (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -NamesOnly -ForStaging
    $script:ProdNames = & (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'Get-BicepBaseEnv.ps1') -BicepPath (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -NamesOnly
    $script:Expected = Get-Content (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'azure' 'container-env-expected-changes.json') -Raw | ConvertFrom-Json
}

Describe 'ANON_GET_ALLOWLIST_ENFORCE has exactly one staging and one prod parameter (t/590)' {
    It 'declares the staging parameter, allowed 0 or 1, enforcing by default' {
        $script:Bicep | Should -Match "(?s)@allowed\(\[\s*'0'\s*'1'\s*\]\)\s*@description\([^\r\n]*\)\s*param anonGetAllowlistEnforceStaging string = '1'"
    }
    It 'declares the prod parameter, allowed 0 or 1, report-only (0) by default' {
        $script:Bicep | Should -Match "(?s)@allowed\(\[\s*'0'\s*'1'\s*\]\)\s*@description\([^\r\n]*\)\s*param anonGetAllowlistEnforce string = '1'"
    }
    It 'has exactly these two parameters and no third' {
        $names = @([regex]::Matches($script:Bicep, '(?m)^param (anonGetAllowlistEnforce\w*)') | ForEach-Object { $_.Groups[1].Value } | Sort-Object)
        $names | Should -Be @('anonGetAllowlistEnforce', 'anonGetAllowlistEnforceStaging')
    }
    It 'staging is an entry of stagingEnvOverrides with the staging parameter as its value' {
        $m = [regex]::Match($script:Bicep, '(?s)var stagingEnvOverrides = \[.*?\r?\n\]')
        $m.Success | Should -BeTrue
        $m.Value | Should -Match "(?m)^\s*\{ name: 'ANON_GET_ALLOWLIST_ENFORCE', value: anonGetAllowlistEnforceStaging \}\s*$"
        $m.Value | Should -Not -Match 'value: anonGetAllowlistEnforce \}'
    }
    It 'prod is an entry of baseEnv with the prod parameter as its value, and baseEnv does not carry the staging one' {
        $m = [regex]::Match($script:Bicep, '(?s)var baseEnv = \[.*?\r?\n\]')
        $m.Success | Should -BeTrue
        $m.Value | Should -Match "(?m)^\s*\{ name: 'ANON_GET_ALLOWLIST_ENFORCE', value: anonGetAllowlistEnforce \}"
        $m.Value | Should -Not -Match 'anonGetAllowlistEnforceStaging'
    }
    It 'each set manages the variable (staging via the overrides, prod via baseEnv), so neither run removes it as an orphan' {
        @($script:Names) | Should -Contain 'ANON_GET_ALLOWLIST_ENFORCE'
        @($script:ProdNames) | Should -Contain 'ANON_GET_ALLOWLIST_ENFORCE'
    }
    It 'appears exactly twice in the template: once in baseEnv, once in stagingEnvOverrides' {
        ([regex]::Matches($script:Bicep, "name: 'ANON_GET_ALLOWLIST_ENFORCE'")).Count | Should -Be 2
    }
    It 'the prod variable is declared in container-env-expected-changes.json (names only, no value)' {
        $e = @($script:Expected.expectedChanges | Where-Object { $_.name -eq 'ANON_GET_ALLOWLIST_ENFORCE' })
        $e.Count | Should -Be 1
        $e[0].change | Should -Be 'changed'
        $e[0].PSObject.Properties.Name | Should -Not -Contain 'value'
    }
}
