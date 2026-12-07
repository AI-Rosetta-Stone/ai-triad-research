# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/590 (TL p/45#819): ANON_GET_ALLOWLIST_ENFORCE is wired for STAGING ONLY, through a Bicep parameter (never a hand-applied
# --set-env-vars, which the next apply wipes: t/4728). Empty = the variable is absent = report-only, which is the rollback.
# Prod carries no parameter and no entry until the PI's go on a release SHA. Static parse of the real main.bicep.

BeforeAll {
    $script:Bicep = Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw
    function Get-VarLine([string]$Name) {
        $m = [regex]::Match($script:Bicep, "(?m)^var $Name\s*=\s*(.+)$")
        if (-not $m.Success) { throw "var $Name not found in main.bicep" }
        $m.Groups[1].Value.Trim()
    }
}

Describe 'ANON_GET_ALLOWLIST_ENFORCE is a staging-only parameter (t/590)' {
    It 'declares one staging parameter that enforces by default and has no prod twin' {
        $script:Bicep | Should -Match "(?m)^param anonGetAllowlistEnforceStaging string = '1'\s*$"
        ([regex]::Matches($script:Bicep, '(?m)^param anonGetAllowlistEnforce\w*')).Count | Should -Be 1
    }
    It 'adds the variable to staging only when the parameter is non-empty, with the parameter as the value' {
        Get-VarLine 'stagingExtraAnonGetAllowlistEnforce' | Should -Be "empty(anonGetAllowlistEnforceStaging) ? [] : [ { name: 'ANON_GET_ALLOWLIST_ENFORCE', value: anonGetAllowlistEnforceStaging } ]"
        Get-VarLine 'stagingContainerEnv' | Should -Match 'stagingExtraAnonGetAllowlistEnforce\)$'
    }
    It 'keeps it out of baseEnv and prod containerEnv (a literal there would reach prod)' {
        $m = [regex]::Match($script:Bicep, '(?s)var baseEnv = \[.*?\r?\n\]')
        $m.Success | Should -BeTrue
        $m.Value | Should -Not -Match 'ANON_GET_ALLOWLIST_ENFORCE'
        Get-VarLine 'containerEnv' | Should -Not -Match 'AnonGetAllowlist'
        ([regex]::Matches($script:Bicep, "name: 'ANON_GET_ALLOWLIST_ENFORCE'")).Count | Should -Be 1
    }
}
