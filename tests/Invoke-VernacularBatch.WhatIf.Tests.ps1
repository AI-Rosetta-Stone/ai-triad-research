# Tag: ingestion (t/1420)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Invoke-VernacularBatch -WhatIf must not call the model and must not write (t/1420). The cmdlet declared SupportsShouldProcess but
    never called ShouldProcess, so -WhatIf ran the whole batch and spent money.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'Invoke-VernacularBatch -WhatIf' -Tag 'ingestion' {
    BeforeEach {
        $script:Tax = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $script:Tax | Out-Null
        $long = 'A Belief within accelerationist discourse that scaling compute reliably improves capability.'
        [System.IO.File]::WriteAllText((Join-Path $script:Tax 'accelerationist.json'), (@{ nodes = @(@{ id = 'acc-beliefs-001'; description = $long }, @{ id = 'acc-beliefs-002'; description = $long; plain_description = 'done'; plain_description_version = 'flash-lite:v2' }) } | ConvertTo-Json -Depth 5))
        $script:Before = [System.IO.File]::ReadAllBytes((Join-Path $script:Tax 'accelerationist.json'))
        Mock Invoke-AIApi { throw 'the model must not be called under -WhatIf' } -ModuleName AITriad
    }
    It 'makes no call, writes nothing, and reports how many nodes it would generate' {
        $r = Invoke-VernacularBatch -TaxonomyPath $script:Tax -WhatIf 6>$null
        $r.WouldGenerate | Should -Be 1
        $r.Generated | Should -Be 0; $r.Written | Should -Be 0; $r.Failed | Should -Be 0
        $r.Skipped | Should -Be 1                       # the node that already has a current plain description
        Should -Invoke Invoke-AIApi -ModuleName AITriad -Times 0 -Exactly
        [System.IO.File]::ReadAllBytes((Join-Path $script:Tax 'accelerationist.json')) | Should -Be $script:Before
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
