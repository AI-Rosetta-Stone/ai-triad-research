# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/2766: the camp options AITriad hands to a Python script, and that the script's parser takes them.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Pack = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a'
}

Describe 'Get-CampPrefixArgument (t/2766)' {
    It 'passes the topic''s camps and situations prefix, in manifest order' {
        $Out = InModuleScope AITriad -Parameters @{ P = $script:Pack } {
            param($P)
            Get-CampPrefixArgument -Manifest (Get-AITriadTopicContext -DataRoot $P).Manifest
        }
        $Out -join ' ' | Should -Be '--camp-prefix builder=bld --camp-prefix steward=stw --camp-prefix witness=wit --situations-prefix sit'
    }

    It 'is what Repair-AITSummaryMappings adds to the backfill script''s command line' {
        $Source = Get-Content (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Public' 'Repair-AITSummaryMappings.ps1') -Raw
        $Source | Should -Match '\$PyArgs \+= Get-CampPrefixArgument -Manifest \(Get-AITriadTopicContext\)\.Manifest'
    }
}
