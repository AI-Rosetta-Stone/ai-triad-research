# Tag: unit (t/1993)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1993: a dry run must never spend. -WhatIf makes ZERO model calls (and resolves no API key) in every
    command that declares SupportsShouldProcess and calls a model. Invoke-TaxonomyProposal and
    Invoke-QbafConflictAnalysis are pinned in their own suites.
#>

BeforeAll {
    Import-Module "$PSScriptRoot/../scripts/AITriad/AITriad.psm1" -Force -WarningAction SilentlyContinue
    Import-Module "$PSScriptRoot/../scripts/AIEnrich.psm1" -Force -WarningAction SilentlyContinue
    . (Join-Path $PSScriptRoot 'PolicyPovFixture.ps1')

    function script:Write-Json([string]$Path, $Obj) { Set-Content -LiteralPath $Path -Encoding utf8 -Value ($Obj | ConvertTo-Json -Depth 12) }
}

Describe 'WhatIf makes no model call (t/1993)' -Tag 'unit' {

    BeforeEach {
        $script:root   = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:taxDir = Join-Path $script:root 'taxonomy'
        New-Item -ItemType Directory -Path $script:taxDir -Force | Out-Null
        # One un-extracted skeptic node: eligible for every command below. policy-bearing node for refinement.
        Write-Json (Join-Path $script:taxDir 'skeptic.json') ([ordered]@{ last_modified = '2026-01-01'; nodes = @(
                    [ordered]@{ id = 'skp-beliefs-001'; category = 'Beliefs'; label = 'Audit claims'; description = 'Claims about AI capability need independent audits before they drive policy decisions.'
                        graph_attributes = [ordered]@{ policy_actions = @([ordered]@{ policy_id = 'pol-001'; action = 'Audit labs'; framing = 'f' }) } }) })
        Write-Json (Join-Path $script:taxDir 'safetyist.json') ([ordered]@{ last_modified = '2026-01-01'; nodes = @(
                    [ordered]@{ id = 'saf-beliefs-001'; category = 'Beliefs'; label = 'Safety'; description = 'Safety.'
                        graph_attributes = [ordered]@{ policy_actions = @([ordered]@{ policy_id = 'pol-001'; action = 'Audit labs'; framing = 'g' }) } }) })
        Add-PolicyPovFillers -Dir $script:taxDir
        Write-Json (Join-Path $script:taxDir 'policy_actions.json') ([ordered]@{ _schema_version = '1.0.0'; _doc = 'x'; policy_count = 1; policies = @(
                    [ordered]@{ id = 'pol-001'; action = 'Audit labs'; source_povs = @('skeptic', 'safetyist'); member_count = 2; status = 'active' }) })
        $dir = $script:taxDir
        Mock Get-TaxonomyDir      -ModuleName AITriad ({ $dir }.GetNewClosure())
        Mock Resolve-AIApiKey     -ModuleName AITriad { 'fake-key' }
        Mock Get-AIModelKeyStatus -ModuleName AITriad { [pscustomobject]@{ HasKey = $true; Backend = 'stub'; EnvHint = 'X' } }
        Mock Get-Prompt           -ModuleName AITriad { 'prompt text' }
        Mock Invoke-AIApi         -ModuleName AITriad { [PSCustomObject]@{ Text = '{}' } }
        Mock Invoke-AIByUsage     -ModuleName AITriad { [PSCustomObject]@{ Text = 'x'; Backend = 'stub'; Model = 'stub' } }
    }

    It 'Find-PolicyAction -WhatIf calls no model' {
        $null = Find-PolicyAction -POV skeptic -RepoRoot $script:root -Force -WhatIf -WarningAction SilentlyContinue *>&1
        Should -Invoke Invoke-AIApi -ModuleName AITriad -Times 0 -Exactly
    }
    It 'Find-PossibleFallacy -WhatIf calls no model' {
        $null = Find-PossibleFallacy -POV skeptic -RepoRoot $script:root -Force -WhatIf -WarningAction SilentlyContinue *>&1
        Should -Invoke Invoke-AIApi -ModuleName AITriad -Times 0 -Exactly
    }
    It 'Invoke-AttributeExtraction -WhatIf calls no model' {
        $null = Invoke-AttributeExtraction -POV skeptic -RepoRoot $script:root -Force -WhatIf -WarningAction SilentlyContinue *>&1
        Should -Invoke Invoke-AIApi -ModuleName AITriad -Times 0 -Exactly
    }
    It 'Invoke-PolicyRefinement -WhatIf calls no model' {
        $null = Invoke-PolicyRefinement -WhatIf -WarningAction SilentlyContinue *>&1
        Should -Invoke Invoke-AIApi -ModuleName AITriad -Times 0 -Exactly
    }
    It 'Invoke-AphorismBatch -WhatIf calls no model and reports WouldGenerate' {
        $r = Invoke-AphorismBatch -TaxonomyPath $script:taxDir -Force -Concurrency 1 -WhatIf 6>$null
        Should -Invoke Invoke-AIByUsage -ModuleName AITriad -Times 0 -Exactly
        $r.Generated | Should -Be 0
        $r.WouldGenerate | Should -BeGreaterThan 0
    }
    It 'Invoke-IssueTypeClassification -WhatIf calls no model' {
        InModuleScope AITriad {
            $script:TaxonomyData = @{ skp = [PSCustomObject]@{ nodes = @(
                        [PSCustomObject]@{ id = 'skp-beliefs-001'; label = 'Audit claims'; description = 'Claims need audits.'; category = 'Beliefs' }) } }
            $null = Invoke-IssueTypeClassification -NodeIds @('skp-beliefs-001') -SkipCrossCheck -OutputPath (Join-Path $TestDrive 'out.json') -WhatIf -WarningAction SilentlyContinue 6>$null
        }
        Should -Invoke Invoke-AIApi -ModuleName AITriad -Times 0 -Exactly
    }
    It 'Invoke-EdgeDiscovery -WhatIf calls no model' {
        InModuleScope AITriad {
            $TempDir = Join-Path ([System.IO.Path]::GetTempPath()) "edge-wi-$([guid]::NewGuid().ToString('N').Substring(0,8))"
            New-Item -ItemType Directory -Path $TempDir -Force | Out-Null
            @{ nodes = @(@{ id = 'acc-beliefs-001'; label = 'A'; description = 'A' }, @{ id = 'saf-beliefs-001'; label = 'B'; description = 'B' }) } |
                ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $TempDir 'accelerationist.json')
            foreach ($f in 'safetyist', 'skeptic', 'situations') { Set-Content -Path (Join-Path $TempDir "$f.json") -Value '{"nodes":[]}' }
            @{ nodes = [ordered]@{ 'acc-beliefs-001' = @{ vector = @(1.0, 0.0, 0.0) }; 'saf-beliefs-001' = @{ vector = @(0.99, 0.01, 0.0) } } } |
                ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $TempDir 'embeddings.json')
            Mock Get-TaxonomyDir { $TempDir }
            Mock Resolve-AIApiKey { 'fake-key' }
            Mock Write-Utf8NoBom { }
            Mock Invoke-AIByUsage { [PSCustomObject]@{ Text = '{"edges":[]}' } }
            $null = Invoke-EdgeDiscovery -EmbeddingFirst -Force -RepoRoot $TempDir -WhatIf -WarningAction SilentlyContinue 3>$null 6>$null
            Should -Invoke Invoke-AIByUsage -Times 0 -Exactly
            Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
