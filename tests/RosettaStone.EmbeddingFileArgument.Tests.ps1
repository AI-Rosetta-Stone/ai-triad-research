# Tag: unit (t/2223)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Get-RSEmbeddingFileArgument: the loader's file options from a manifest, in the order Update-RSTaxEmbeddings passes them.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force -WarningAction SilentlyContinue
    function script:Get-Pack { Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'ai-pack-topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    function script:Get-Args($M) { InModuleScope RosettaStone -Parameters @{ M = $M } { param($M) @(Get-RSEmbeddingFileArgument -Manifest $M) } }
}

Describe 'Get-RSEmbeddingFileArgument (t/2223)' -Tag 'unit' {
    It 'the AI pack: three camp files, the situations file and the policy file, in manifest order' {
        script:Get-Args (script:Get-Pack) | Should -Be @('--camp-file', 'accelerationist=accelerationist.json', '--camp-file', 'safetyist=safetyist.json', '--camp-file', 'skeptic=skeptic.json', '--situations-file', 'situations.json', '--policy-file', 'policy_actions.json')
    }
    It 'files not named after their keys are passed as named, and the key is the manifest key' {
        $m = script:Get-Pack
        $m['camps'][1]['taxonomyFile'] = 'blue_file.json'
        $m['situations']['file'] = 'places.json'
        $m['modules']['policyActions']['file'] = 'acts.json'
        script:Get-Args $m | Should -Be @('--camp-file', 'accelerationist=accelerationist.json', '--camp-file', 'safetyist=blue_file.json', '--camp-file', 'skeptic=skeptic.json', '--situations-file', 'places.json', '--policy-file', 'acts.json')
    }
    It 'every camp is passed, in manifest order, however many there are (a fourth camp is not dropped)' {
        $m = script:Get-Pack
        $m['camps'] += @{ key = 'fourth'; prefix = 'frt'; label = 'Fourth'; taxonomyFile = 'fourth.json' }
        $a = script:Get-Args $m
        @($a | Where-Object { $_ -like '*=*' }) | Should -Be @('accelerationist=accelerationist.json', 'safetyist=safetyist.json', 'skeptic=skeptic.json', 'fourth=fourth.json')
        @($a | Where-Object { $_ -eq '--camp-file' }).Count | Should -Be 4
    }
    It 'a policy module that is off gives --no-policy and no policy file' {
        $m = script:Get-Pack
        $m['modules']['policyActions']['enabled'] = $false
        $a = script:Get-Args $m
        $a[-1] | Should -Be '--no-policy'
        $a | Should -Not -Contain '--policy-file'
    }
    It 'a manifest with no policyActions module at all gives --no-policy' {
        $m = script:Get-Pack
        $m['modules'].Remove('policyActions')
        (script:Get-Args $m)[-1] | Should -Be '--no-policy'
    }
    It 'a manifest with no modules at all gives --no-policy' {
        $m = script:Get-Pack
        $m.Remove('modules')
        (script:Get-Args $m)[-1] | Should -Be '--no-policy'
    }
}
