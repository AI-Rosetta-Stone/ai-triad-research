# Tag: unit (t/2217)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterises what each ForEach-Object -Parallel worker's call-logger registration does (t/2217, before it is folded into one helper).
.DESCRIPTION
    Each site's own Set-AIDefaultCallLogger line is read from its source file and run in a real -Parallel runspace, after the same imports
    the worker makes. The default logger it registers is then called once, as Invoke-AIApi calls it. The pin: exactly one record lands in
    the AI pack's call log (the data root's ai-call-log.jsonl), carrying the call's model, status and retry count.
#>

Describe 'a parallel worker''s call-logger registration writes one record to the AI pack''s log (t/2217)' -Tag 'unit' {
    BeforeDiscovery {
        $root = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad'
        $script:Cases = @(
            # The worker imports AITriad, then AIEnrich -Force, and registers a block made in AITriad's scope.
            @{ Name = 'debate grounding'; File = (Join-Path $root 'Public' 'Invoke-DebateGroundingBatch.ps1'); ImportAITriad = $true }
            @{ Name = 'vernacular';       File = (Join-Path $root 'Public' 'Invoke-VernacularBatch.ps1');      ImportAITriad = $true }
            @{ Name = 'synthetic corpus'; File = (Join-Path $root 'Public' 'New-SyntheticCorpus.ps1');         ImportAITriad = $true }
            # The worker imports only AIEnrich and logs to the path its caller resolved ($WorkerLogPath).
            @{ Name = 'edge discovery';   File = (Join-Path $root 'Private' 'Invoke-PerNodeEdgeDiscovery.ps1'); ImportAITriad = $false }
        )
    }

    BeforeAll {
        $script:AITriadPsm1 = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
        $script:AIEnrichPsm1 = Join-Path $PSScriptRoot '..' 'scripts' 'AIEnrich.psm1'
        $script:SavedRoot = $env:AI_TRIAD_DATA_ROOT
        $script:SavedEnabled = $env:AI_CALL_LOG_ENABLED
    }

    AfterAll {
        $env:AI_TRIAD_DATA_ROOT = $script:SavedRoot
        $env:AI_CALL_LOG_ENABLED = $script:SavedEnabled
    }

    It '<Name>: the registered logger writes exactly one record with the call''s model, status and retry count' -ForEach $script:Cases {
        $line = @(Get-Content -LiteralPath $File | Where-Object { $_ -match '^\s*Set-AIDefaultCallLogger\s' })
        $line.Count | Should -Be 1 -Because "$File registers the logger on exactly one line"

        $dataRoot = Join-Path ([System.IO.Path]::GetTempPath()) "t2217-$([guid]::NewGuid().ToString('N'))"
        New-Item -ItemType Directory -Path $dataRoot | Out-Null
        try {
            $env:AI_TRIAD_DATA_ROOT = $dataRoot
            $env:AI_CALL_LOG_ENABLED = '1'
            $log = Join-Path $dataRoot 'ai-call-log.jsonl'
            $out = 1 | ForEach-Object -Parallel {
                if ($using:ImportAITriad) { Import-Module $using:AITriadPsm1 -Force -WarningAction SilentlyContinue }
                Import-Module $using:AIEnrichPsm1 -Force -WarningAction SilentlyContinue
                $WorkerLogPath = $using:log
                Invoke-Expression $using:line[0]
                $ctx = [pscustomobject]@{ Model = 'model-t2217'; Backend = 'backend-t2217'; PromptStart = 'hello' }
                & (Get-Module AIEnrich) { param($c) & $script:AIDefaultCallLogger -RetryCount 2 -Status 'ok-t2217' -Context $c } $ctx
                'ran'
            }
            $out | Should -Be 'ran'
            Test-Path -LiteralPath $log | Should -BeTrue
            $records = @(Get-Content -LiteralPath $log | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
            $records.Count | Should -Be 1
            $records[0].Model | Should -Be 'model-t2217'
            $records[0].Backend | Should -Be 'backend-t2217'
            $records[0].Status | Should -Be 'ok-t2217'
            $records[0].RetryCount | Should -Be 2
            $records[0].PromptStart | Should -Be 'hello'
        }
        finally {
            Remove-Item -LiteralPath $dataRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
