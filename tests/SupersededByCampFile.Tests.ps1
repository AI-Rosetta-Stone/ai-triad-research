# Tag: taxonomy (t/2984)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# A topic whose camp file name differs from the camp key: superseded nodes must still stay out of what the model sees.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    $script:TaxDir = Join-Path $script:IsoRoot 'camp-file-tax'
    $null = New-Item -ItemType Directory -Force -Path $script:TaxDir
    @{ nodes = @(
            @{ id = 'stw-beliefs-001'; label = 'live'; description = 'd' }
            @{ id = 'stw-beliefs-002'; label = 'retired'; description = 'd'; superseded_by = 'stw-beliefs-001' }
        ) } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $script:TaxDir 'steward-camp.json')
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'Superseded nodes stay out when a camp file is not named for its key (t/2984)' -Tag 'taxonomy' {
    It 'Import-HierarchyTaxonomy' {
        InModuleScope AITriad -Parameters @{ Tax = $script:TaxDir } {
            Mock Get-SupersessionSelectableKeys { 'steward-camp', 'situations' }
            $data = Import-HierarchyTaxonomy -TaxDir $Tax -PovFileMap ([ordered]@{ steward = 'steward-camp.json' }) 6>$null
            @($data['steward'].nodes.id) | Should -Be @('stw-beliefs-001')
        }
    }

    It 'Invoke-GraphQuery' {
        InModuleScope AITriad -Parameters @{ Tax = $script:TaxDir } {
            Mock Get-SupersessionSelectableKeys { 'steward-camp', 'situations' }
            Mock Get-TopicPovFileMapForRead { [ordered]@{ steward = 'steward-camp.json' } }
            Mock Get-TaxonomyDir { $Tax }
            Mock Get-AIModelKeyStatus { [pscustomobject]@{ HasKey = $true; Backend = 'stub'; EnvHint = '' } }
            Mock Get-SupersededNodeIdSet { , [System.Collections.Generic.HashSet[string]]::new() }
            Mock Get-Prompt { "prompt $Name" }
            # The model call is stubbed: it keeps the prompt and stops. Nothing leaves the machine.
            $script:seen = $null
            Mock Invoke-AIApi { $script:seen = $Prompt; throw 'stop at the model call' }
            { Invoke-GraphQuery -Question 'q' -Model 'gemini-3.5-flash-lite' 6>$null } | Should -Throw '*stop at the model call*'
            $script:seen | Should -BeLike '*stw-beliefs-001*'
            $script:seen | Should -Not -BeLike '*stw-beliefs-002*'
        }
    }
}
