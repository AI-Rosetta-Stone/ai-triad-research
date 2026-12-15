# Tag: unit (t/2095)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Every ForEach-Object -Parallel worker that loads AIEnrich registers (unless it only calls Invoke-AIByUsage) its call logger (t/2095).
.DESCRIPTION
    AIEnrich has no default call-log destination, and a worker's Import-Module AIEnrich -Force makes a fresh module with none.
    A worker that skips the registration has every Invoke-AIApi call REFUSED, so each such import must be followed by Set-AIDefaultCallLogger.
    t/2217: a file is exempt by what it contains, not by its name: when neither its code nor a function it loads into the worker by body
    makes a direct Invoke-AIApi or Invoke-GeminiApi call (Test-ReachesDirectAICall, ParallelWorkerCallLogger.Helpers.ps1).
#>

Describe 'parallel workers register the AI call logger (t/2095)' -Tag 'unit' {
    BeforeDiscovery {
        . (Join-Path $PSScriptRoot 'ParallelWorkerCallLogger.Helpers.ps1')
        $root = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad'
        $all = @(Get-ChildItem -Path $root -Recurse -Filter '*.ps1' -File)
        $definedIn = {
            param($name)
            $hit = $all | Where-Object { (Get-Content -LiteralPath $_.FullName -Raw) -match "(?m)^\s*function\s+$([regex]::Escape($name))\b" } | Select-Object -First 1
            if ($hit) { Get-Content -LiteralPath $hit.FullName -Raw } else { $null }
        }.GetNewClosure()
        $script:Sites = foreach ($f in $all) {
            $lines = @(Get-Content -LiteralPath $f.FullName)
            # These workers reach the model only through Invoke-AIByUsage, which passes its own logger, so they need no registration.
            if (-not (Test-ReachesDirectAICall -Text ($lines -join "`n") -FunctionText $definedIn)) { continue }
            for ($i = 0; $i -lt $lines.Count; $i++) {
                if ($lines[$i] -match 'Import-Module\s+\$using:\w*(Enrich)\w*') {
                    @{ File = $f.Name; Line = $i + 1; Window = (($lines[$i..([math]::Min($i + 4, $lines.Count - 1))]) -join "`n") }
                }
            }
        }
        $script:SiteFiles = @(@($script:Sites | ForEach-Object { $_.File }) | Sort-Object -Unique)
    }

    It 'finds the worker import sites' -TestCases @(@{ N = @($script:Sites).Count }) {
        $N | Should -BeGreaterOrEqual 4
    }

    It '<File>:<Line> registers a logger right after the AIEnrich import' -ForEach @($script:Sites) {
        $Window | Should -Match 'Set-AIDefaultCallLogger'
    }

    It 'the content rule still guards edge discovery (its direct call is in a function it loads by body) and exempts the Invoke-AIByUsage-only workers' -TestCases @(@{ Files = $script:SiteFiles }) {
        $Files | Should -Contain 'Invoke-PerNodeEdgeDiscovery.ps1'
        foreach ($exempt in 'InvokeEntityExtractionSteps.ps1', 'Invoke-AphorismBatch.ps1', 'Invoke-OrgStanceExtraction.ps1') { $Files | Should -Not -Contain $exempt }
    }
}

Describe 'the exemption is by content (t/2217)' -Tag 'unit' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'ParallelWorkerCallLogger.Helpers.ps1')
        $script:None = { param($n) $null }
    }
    It 'a direct Invoke-AIApi call is not exempt' {
        Test-ReachesDirectAICall -Text '$r = Invoke-AIApi -Prompt $p' -FunctionText $script:None | Should -BeTrue
    }
    It 'a direct Invoke-GeminiApi call is not exempt' {
        Test-ReachesDirectAICall -Text 'Invoke-GeminiApi -Body $b' -FunctionText $script:None | Should -BeTrue
    }
    It 'a name that appears only in a comment is exempt' {
        Test-ReachesDirectAICall -Text "    # Invoke-AIApi is not called here`n`$r = Invoke-AIByUsage -Usage x" -FunctionText $script:None | Should -BeFalse
    }
    It 'Invoke-AIByUsage alone is exempt' {
        Test-ReachesDirectAICall -Text '$r = Invoke-AIByUsage -Usage x' -FunctionText $script:None | Should -BeFalse
    }
    It 'a function loaded by body that calls Invoke-AIApi is not exempt' {
        Test-ReachesDirectAICall -Text '$Body = (Get-Command Invoke-Thing).ScriptBlock.ToString()' -FunctionText { param($n) if ($n -eq 'Invoke-Thing') { 'function Invoke-Thing { Invoke-AIApi -Prompt 1 }' } } | Should -BeTrue
    }
    It 'a function loaded by body that makes no direct call is exempt' {
        Test-ReachesDirectAICall -Text '$Body = (Get-Command Invoke-Thing).ScriptBlock.ToString()' -FunctionText { param($n) 'function Invoke-Thing { Invoke-AIByUsage -Usage x }' } | Should -BeFalse
    }
    It 'a function that is not found is no direct call' {
        Test-ReachesDirectAICall -Text '$Body = (Get-Command Invoke-Missing).ScriptBlock.ToString()' -FunctionText $script:None | Should -BeFalse
    }
}
