# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/2766: the camp options AITriad hands to a Python script, and that the script's parser takes them.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Pack = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a'
}

Describe 'Get-SyntheticCorpusArgument (t/2766)' {
    BeforeAll {
        $script:Run = {
            param($Root, $Command)
            InModuleScope AITriad -Parameters @{ R = $Root; C = $Command } {
                param($R, $C)
                (Get-SyntheticCorpusArgument -Command $C -Manifest (Get-AITriadTopicContext -DataRoot $R).Manifest -WarningVariable w -WarningAction SilentlyContinue) -join ' '
                "WARNINGS:$($w -join ';')"
            }
        }
        $script:NoPack = (New-Item -ItemType Directory (Join-Path $TestDrive 'nopack')).FullName
    }

    It 'passes each camp''s file, prefix and label to get-prompts, and no profile folder for another topic' {
        $Out, $Warned = & $script:Run $script:Pack 'get-prompts'
        $Out | Should -Match '^--camp-file builder=\S+\.json --camp-prefix builder=bld --camp-label builder=\S+ '
        $Out | Should -Not -Match '--profile-dir'
        $Warned | Should -Match 'is not the built-in AI topic'
    }

    It 'passes the repository''s profile folder for the built-in AI topic' {
        $Out, $Warned = & $script:Run $script:NoPack 'get-prompts'
        $Out | Should -Match '--camp-file accelerationist=accelerationist\.json --camp-prefix accelerationist=acc --camp-label accelerationist=Accelerationist'
        $Out | Should -Match '--profile-dir .*research[\\/]comp-linguist$'
    }

    It 'passes only what get-hashes and export-embeddings read' {
        (& $script:Run $script:Pack 'get-hashes')[0] | Should -Match '^(--camp-file \S+ ?){3}$'
        (& $script:Run $script:Pack 'export-embeddings')[0] | Should -Be '--camp-prefix builder=bld --camp-prefix steward=stw --camp-prefix witness=wit'
    }

    It 'is passed by each command that runs generate_corpus.py' -ForEach @(
        @{ Name = 'New-SyntheticCorpus' }, @{ Name = 'Sync-SyntheticCorpus' }, @{ Name = 'Update-SyntheticCorpus' }, @{ Name = 'Export-SyntheticEmbeddings' }
    ) {
        Get-Content (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Public' "$Name.ps1") -Raw | Should -Match 'Get-SyntheticCorpusArgument -Command '
    }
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
