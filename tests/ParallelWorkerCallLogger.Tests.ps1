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
#>

Describe 'parallel workers register the AI call logger (t/2095)' -Tag 'unit' {
    BeforeDiscovery {
        $root = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad'
        $script:Sites = foreach ($f in Get-ChildItem -Path $root -Recurse -Filter '*.ps1' -File) {
            $lines = @(Get-Content -LiteralPath $f.FullName)
            # These workers reach the model only through Invoke-AIByUsage, which passes its own logger, so they need no registration.
            if ($f.Name -in 'InvokeEntityExtractionSteps.ps1', 'Invoke-AphorismBatch.ps1', 'Invoke-OrgStanceExtraction.ps1') { continue }
            for ($i = 0; $i -lt $lines.Count; $i++) {
                if ($lines[$i] -match 'Import-Module\s+\$using:\w*(Enrich)\w*') {
                    @{ File = $f.Name; Line = $i + 1; Window = (($lines[$i..([math]::Min($i + 4, $lines.Count - 1))]) -join "`n") }
                }
            }
        }
    }

    It 'finds the worker import sites' -TestCases @(@{ N = @($script:Sites).Count }) {
        $N | Should -BeGreaterOrEqual 4
    }

    It '<File>:<Line> registers a logger right after the AIEnrich import' -ForEach @($script:Sites) {
        $Window | Should -Match 'Set-AIDefaultCallLogger'
    }
}
