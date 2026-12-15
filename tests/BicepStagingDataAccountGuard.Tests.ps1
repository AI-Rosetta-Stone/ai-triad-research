# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2211 (Second Opinion, t/2209): main.bicep reads the staging data account as an `existing` resource (stagingDataAccount) while it
# DECLARES the main storage account (name 'staitriad' + a 13-character uniqueString). If stagingDataAccountName were ever set to the
# declared account's name, ARM would reject the template at deploy time ('defined multiple times', the class that stopped release AK),
# and what-if would not show it. These tests keep the two names apart at review time; `az deployment group validate` in
# Invoke-WhatIfVerdict is the second line of defence.
Describe 'main.bicep stagingDataAccountName cannot name the declared storage account (t/2211)' {
    BeforeAll {
        $root = Split-Path $PSScriptRoot -Parent
        $script:Bicep = Get-Content -LiteralPath (Join-Path $root 'deploy' 'azure' 'main.bicep') -Raw
        $script:Root = $root
    }

    It 'the declared account name is staitriad + uniqueSuffix, and the staging account is read with existing' {
        $script:Bicep | Should -Match 'resource storageAccount ''Microsoft\.Storage/storageAccounts@[0-9-]+'' = \{\s*name: ''staitriad\$\{uniqueSuffix\}'''
        $script:Bicep | Should -Match 'resource stagingDataAccount ''Microsoft\.Storage/storageAccounts@[0-9-]+'' existing = \{\s*name: stagingDataAccountName'
    }

    It 'the default stagingDataAccountName does not have the shape of the declared account name (staitriad + 13 characters)' {
        $m = [regex]::Match($script:Bicep, 'param stagingDataAccountName string = ''([^'']+)''')
        $m.Success | Should -BeTrue
        $m.Groups[1].Value | Should -Not -Match '^staitriad[a-z0-9]{13}$'
    }

    It 'no workflow or script sets stagingDataAccountName to something of that shape' {
        $hits = @(Get-ChildItem -LiteralPath (Join-Path $script:Root '.github') -Recurse -File -Include *.yml, *.yaml |
            Select-String -Pattern 'stagingDataAccountName\s*=\s*(\S+)' -AllMatches)
        foreach ($h in $hits) { foreach ($mm in $h.Matches) { $mm.Groups[1].Value | Should -Not -Match 'staitriad[a-z0-9]{13}\b' } }
    }
}
