# Tag: unit (t/2095, TL t/2088#4, PA t/2088#6)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    AIEnrich has no default call-log destination: it reads nothing of AITriad or the AI data root, has one call-log writer, and refuses an unlogged
    Invoke-AIApi call; the explicit empty logger is for tests only (t/2095).
#>

BeforeDiscovery {
    $script:Repo0 = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
}

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: never the real data root
    $null = Enter-IsolatedDataRoot
    $script:Repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:Enrich = Join-Path $script:Repo 'scripts' 'AIEnrich.psm1'
    Import-Module $script:Enrich -Force -WarningAction SilentlyContinue
    # Code tokens only: comments are allowed to explain what the module no longer does.
    function script:Get-CodeTokens([string]$Path) {
        $tokens = $null; $errs = $null
        [void][System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$errs)
        @($tokens | Where-Object { $_.Kind -ne [System.Management.Automation.Language.TokenKind]::Comment })
    }
}

Describe 'AIEnrich reads nothing of AITriad and no AI data root (PA t/2088#3 condition 1)' -Tag 'unit' {
    It 'no dot-source path names AITriad and no code token names an AI data root variable, .aitriad.json, or an AITriad helper' {
        $toks = script:Get-CodeTokens $script:Enrich
        $bad = @($toks | Where-Object { $_.Text -match 'AI_TRIAD_(DATA|CODE|SOURCES)_ROOT|\.aitriad\.json|scripts[\\/]+AITriad|Resolve-DataPath|Get-AITriadModuleRoot|Get-WorktreeMainRoot|Get-DataRoot' })
        $bad | ForEach-Object { "$($_.Extent.StartLineNumber): $($_.Text)" } | Should -BeNullOrEmpty
        $dots = @($toks | Where-Object { $_.Kind -eq [System.Management.Automation.Language.TokenKind]::Dot })
        foreach ($d in $dots) {
            $line = (Get-Content -LiteralPath $script:Enrich)[$d.Extent.StartLineNumber - 1]
            $line | Should -Not -Match 'AITriad' -Because "line $($d.Extent.StartLineNumber) dot-sources"
        }
    }
}

Describe 'ONE call-log writer (PA t/2088#6 A)' -Tag 'unit' {
    It 'AIEnrich holds the writer: it appends the record; AITriad''s file only names the AI pack''s path and delegates' {
        $enrich = Get-Content -Raw -LiteralPath $script:Enrich
        ([regex]::Matches($enrich, 'Add-Content')).Count | Should -BeGreaterThan 0
        $triad = Get-Content -Raw -LiteralPath (Join-Path $script:Repo 'scripts' 'AITriad' 'Private' 'AICallLog.ps1')
        $triad | Should -Not -Match 'Add-Content' -Because 'a second implementation of the log format would drift'
        $triad | Should -Not -Match 'ConvertTo-Json'
    }
    It 'the writer names no default file: -Path is mandatory' {
        $p = (Get-Command Write-AIEnrichCallLogEntry).Parameters['Path']
        ($p.Attributes | Where-Object { $_ -is [System.Management.Automation.ParameterAttribute] }).Mandatory | Should -BeTrue
        $p2 = (Get-Command Write-AIEnrichCallLogFromContext).Parameters['Path']
        ($p2.Attributes | Where-Object { $_ -is [System.Management.Automation.ParameterAttribute] }).Mandatory | Should -BeTrue
    }
}

Describe 'an unlogged Invoke-AIApi call is refused (TL t/2088#4)' -Tag 'unit' {
    BeforeEach { Set-AIDefaultCallLogger -Logger $null }
    AfterAll { Set-AIDefaultCallLogger -Logger { param($RetryCount, $Status, $Context) } }

    It 'with no registered logger and no -CallLogger it throws an ActionableError naming the fix, before any request' {
        $e = try { Invoke-AIApi -Prompt 'hi' -Model 'gemini-3.5-flash-lite' -FallbackModels @() -SkipTokenCheck -ErrorAction Stop; $null } catch { $_ }
        $e | Should -Not -BeNullOrEmpty
        $e.FullyQualifiedErrorId | Should -Be 'ActionableError'
        $e.Exception.Message | Should -BeLike '*No call logger is registered and none was passed*'
        $e.Exception.Message | Should -BeLike '*Set-AIDefaultCallLogger*'
        $e.Exception.Message | Should -Match '(?m)^  Location: Invoke-AIApi$'
        $e.Exception.Message | Should -BeLike '*Load the application that binds your topic AFTER this module (for the AI topic, AITriad)*'
        Test-AIDefaultCallLoggerRegistered | Should -BeFalse
    }
    It 'a registered logger or an explicit -CallLogger lets the call through to the request stage' {
        foreach ($mode in 'registered', 'explicit') {
            if ($mode -eq 'registered') { Set-AIDefaultCallLogger -Logger { param($RetryCount, $Status, $Context) } }
            $args2 = @{ Prompt = 'hi'; Model = 'gemini-3.5-flash-lite'; FallbackModels = @(); SkipTokenCheck = $true; ErrorAction = 'Stop' }
            if ($mode -eq 'explicit') { $args2['CallLogger'] = { param($RetryCount, $Status, $Context) } }
            $e = try { InModuleScope AIEnrich -Parameters @{ A = $args2 } {
                    param($A)
                    Mock Resolve-AIApiKey { 'fake-key' }; Mock Start-Sleep { }
                    Mock Invoke-RestMethod { throw 'stop here: the request stage was reached' }
                    Invoke-AIApi @A; $null } } catch { $_ }
            "$($e.Exception.Message)" | Should -Not -BeLike '*No call logger is registered*' -Because $mode
        }
    }
}

Describe 'the explicit empty logger is for tests only (PA t/2088#6 C)' -Tag 'unit' {
    It 'no file outside tests/ passes an empty script block as a call logger' {
        $files = @(& git -C $script:Repo ls-files '*.ps1' '*.psm1' | Where-Object { $_ -notmatch '^tests/' -and $_ -notmatch '^\.worktrees/' })
        $files.Count | Should -BeGreaterThan 100
        $hits = foreach ($f in $files) {
            $t = Get-Content -Raw -LiteralPath (Join-Path $script:Repo $f) -ErrorAction SilentlyContinue
            if ($t -and $t -match '(?i)(-CallLogger|Set-AIDefaultCallLogger(\s+-Logger)?)\s*\{\s*(param\([^)]*\))?\s*\}') { $f }
        }
        @($hits) | Should -BeNullOrEmpty
    }
}

Describe 'RosettaStone does not reach the AI backend yet (PA t/2088#3 condition 3, to be tightened by its one door)' -Tag 'unit' {
    It 'no file under scripts/RosettaStone names Invoke-AIApi, Invoke-AIByUsage or sets a default logger' {
        $hits = Get-ChildItem -Path (Join-Path $script:Repo 'scripts' 'RosettaStone') -Filter *.ps1 -Recurse |
            Where-Object { (Get-Content -Raw -LiteralPath $_.FullName) -match 'Invoke-AIApi|Invoke-AIByUsage|Set-AIDefaultCallLogger' } | ForEach-Object Name
        @($hits) | Should -BeNullOrEmpty
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
