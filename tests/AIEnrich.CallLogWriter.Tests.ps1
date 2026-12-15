# Tag: unit (t/2095)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    AIEnrich's own call-log writer (moved from AITriad, t/2095): the record it writes, the directory it makes, what it says when it cannot write, and the
    mapping from Invoke-AIApi's hook context. Run against AIEnrich alone: nothing here needs AITriad.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AIEnrich.psm1') -Force -WarningAction SilentlyContinue
    $script:SavedFlag = $env:AI_CALL_LOG_ENABLED
    function script:Read-Lines([string]$Path) { @(if (Test-Path -LiteralPath $Path) { Get-Content -LiteralPath $Path | Where-Object { $_ } | ForEach-Object { $_ | ConvertFrom-Json } }) }
}
AfterAll { if ($null -ne $script:SavedFlag) { $env:AI_CALL_LOG_ENABLED = $script:SavedFlag } else { Remove-Item Env:AI_CALL_LOG_ENABLED -ErrorAction SilentlyContinue } }

Describe 'Write-AIEnrichCallLogEntry' -Tag 'unit' {
    BeforeEach { $env:AI_CALL_LOG_ENABLED = '1' }

    It 'makes a missing parent directory and appends the ten fields in order' {
        $p = Join-Path $TestDrive 'new-dir/sub/ai-call-log.jsonl'
        Write-AIEnrichCallLogEntry -Scenario 'S' -PromptID 'P' -PromptStart 'start' -RetryCount 2 -Status '200' -Model 'gemini-3.5-flash-lite' -Backend 'gemini' -KeySource 'explicit' -Path $p
        $r = script:Read-Lines $p
        $r.Count | Should -Be 1
        (@($r[0].PSObject.Properties.Name) -join ',') | Should -Be 'ID,Datetime,Scenario,PromptID,PromptStart,RetryCount,Status,Model,Backend,KeySource'
        $r[0].ID | Should -Be 1
        $r[0].RetryCount | Should -Be 2
    }
    It 'works with an existing directory and with a bare file name in the current directory' {
        $p = Join-Path $TestDrive 'ai-call-log.jsonl'
        Write-AIEnrichCallLogEntry -Status '200' -Path $p
        Write-AIEnrichCallLogEntry -Status '200' -Path $p
        (script:Read-Lines $p).ID | Should -Be @(1, 2)
        Push-Location $TestDrive
        try { Write-AIEnrichCallLogEntry -Status '200' -Path 'bare.jsonl'; (script:Read-Lines (Join-Path $TestDrive 'bare.jsonl')).Count | Should -Be 1 } finally { Pop-Location }
    }
    It 'cuts PromptStart at 160 characters and keeps one of exactly 160' {
        $p = Join-Path $TestDrive 'cut.jsonl'
        Write-AIEnrichCallLogEntry -PromptStart ('a' * 200) -Path $p
        Write-AIEnrichCallLogEntry -PromptStart ('b' * 160) -Path $p
        $r = script:Read-Lines $p
        $r[0].PromptStart.Length | Should -Be 160
        $r[1].PromptStart | Should -Be ('b' * 160)
    }
    It 'writes the token fields only when BOTH counts are known, and the cache fields when given' {
        $p = Join-Path $TestDrive 'tok.jsonl'
        Write-AIEnrichCallLogEntry -InputTokens 5 -Path $p
        Write-AIEnrichCallLogEntry -InputTokens 5 -OutputTokens 7 -Path $p
        Write-AIEnrichCallLogEntry -InputTokens 5 -OutputTokens 7 -CachedInputTokens 3 -CacheCreationInputTokens 2 -Path $p
        $r = script:Read-Lines $p
        $r[0].PSObject.Properties['InputTokens'] | Should -BeNullOrEmpty
        "$($r[1].InputTokens)/$($r[1].OutputTokens)" | Should -Be '5/7'
        $r[1].PSObject.Properties['CachedInputTokens'] | Should -BeNullOrEmpty
        "$($r[2].CachedInputTokens)/$($r[2].CacheCreationInputTokens)" | Should -Be '3/2'
    }
    It 'writes an out-of-vocabulary KeySource as empty and says so' {
        $p = Join-Path $TestDrive 'ks.jsonl'
        $w = $null
        Write-AIEnrichCallLogEntry -KeySource 'sk-leaked-key' -Path $p -WarningVariable w -WarningAction SilentlyContinue
        (script:Read-Lines $p)[0].KeySource | Should -Be ''
        "$w" | Should -BeLike 'Write-AICallLogEntry: KeySource is not in the closed vocabulary*'
    }
    It 'never throws when it cannot write: a warning that names the file and the cause (the audit log must not break the call)' {
        $bad = Join-Path $TestDrive 'full-disk.jsonl'
        $r = InModuleScope AIEnrich -Parameters @{ P = $bad } {
            param($P)
            Mock Add-Content { throw 'disk full' }
            $w = $null; $threw = $false
            try { Write-AIEnrichCallLogEntry -Status '200' -Path $P -WarningVariable w -WarningAction SilentlyContinue } catch { $threw = $true }
            @{ Threw = $threw; W = "$w" }
        }
        $r.Threw | Should -BeFalse
        $r.W | Should -BeLike "Write-AICallLogEntry: failed to append to '$bad' (disk full); continuing (audit log is non-fatal)."
    }
    It 'writes nothing when the flag is off' {
        $env:AI_CALL_LOG_ENABLED = '0'
        $p = Join-Path $TestDrive 'off.jsonl'
        Write-AIEnrichCallLogEntry -Status '200' -Path $p
        Test-Path -LiteralPath $p | Should -BeFalse
    }
}

Describe 'Get-AIEnrichCallLogNextId' -Tag 'unit' {
    It 'is 1 for a missing file, last ID plus one otherwise, and 1 with a warning for an unreadable last line' {
        Get-AIEnrichCallLogNextId -Path (Join-Path $TestDrive 'absent.jsonl') | Should -Be 1
        $p = Join-Path $TestDrive 'ids.jsonl'
        Set-Content -LiteralPath $p -Value ('{"ID":4}', '{"ID":7}')
        Get-AIEnrichCallLogNextId -Path $p | Should -Be 8
        Add-Content -LiteralPath $p -Value 'not json at all'
        $w = $null
        Get-AIEnrichCallLogNextId -Path $p -WarningVariable w -WarningAction SilentlyContinue | Should -Be 1
        "$w" | Should -BeLike "Get-AICallLogNextId: could not parse the last log line in '$p'*restarting ID at 1."
        $q = Join-Path $TestDrive 'noid.jsonl'
        Set-Content -LiteralPath $q -Value '{"x":1}'
        Get-AIEnrichCallLogNextId -Path $q | Should -Be 1
    }
}

Describe 'Write-AIEnrichCallLogFromContext' -Tag 'unit' {
    BeforeEach { $env:AI_CALL_LOG_ENABLED = '1' }

    It 'writes nothing when the flag is off, even with no context' {
        $env:AI_CALL_LOG_ENABLED = ''
        $p = Join-Path $TestDrive 'ctx-off.jsonl'
        $w = $null
        Write-AIEnrichCallLogFromContext -Status '200' -Context $null -Path $p -WarningVariable w -WarningAction SilentlyContinue
        Test-Path -LiteralPath $p | Should -BeFalse
        @($w).Count | Should -Be 0
    }
    It 'maps every context member, tokens included, and passes Scenario, PromptID and RetryCount' {
        $p = Join-Path $TestDrive 'ctx.jsonl'
        $ctx = [pscustomobject]@{ Model = 'gemini-x'; Backend = 'gemini'; KeySource = 'env:GEMINI_API_KEY'; PromptStart = 'from-ctx'; InputTokens = 11; OutputTokens = 4; CachedInputTokens = 3; CacheCreationInputTokens = 2 }
        Write-AIEnrichCallLogFromContext -RetryCount 1 -Status '200' -Context $ctx -Scenario 'Debate' -PromptID 'u.id' -Path $p
        $r = (script:Read-Lines $p)[0]
        $r.Model | Should -Be 'gemini-x'; $r.Backend | Should -Be 'gemini'; $r.KeySource | Should -Be 'env:GEMINI_API_KEY'
        $r.PromptStart | Should -Be 'from-ctx'; $r.Scenario | Should -Be 'Debate'; $r.PromptID | Should -Be 'u.id'; $r.RetryCount | Should -Be 1
        "$($r.InputTokens)/$($r.OutputTokens)/$($r.CachedInputTokens)/$($r.CacheCreationInputTokens)" | Should -Be '11/4/3/2'
    }
    It 'an explicit PromptStart wins over the context''s, and an explicit empty one is kept' {
        $p = Join-Path $TestDrive 'ps.jsonl'
        $ctx = [pscustomobject]@{ PromptStart = 'from-ctx' }
        Write-AIEnrichCallLogFromContext -Status '429' -Context $ctx -PromptStart 'explicit' -Path $p
        Write-AIEnrichCallLogFromContext -Status '429' -Context $ctx -PromptStart '' -Path $p
        (script:Read-Lines $p).PromptStart | Should -Be @('explicit', '')
    }
    It 'no context at all is a warning that says so, and the entry is written with empty Model, Backend and KeySource' {
        $p = Join-Path $TestDrive 'noctx.jsonl'
        $w = $null
        Write-AIEnrichCallLogFromContext -Status '429' -Context $null -Path $p -WarningVariable w -WarningAction SilentlyContinue
        "$w" | Should -BeLike "Write-AICallLogFromContext: Invoke-AIApi passed no call context; logging Model/Backend/KeySource as '' (t/4088).*"
        $r = (script:Read-Lines $p)[0]
        $r.Model | Should -Be ''; $r.Backend | Should -Be ''; $r.KeySource | Should -Be ''
    }
    It 'a context WITH members and no usage on a 200 warns that spend is unknown and writes no token fields; other statuses and full usage do not warn' {
        $p = Join-Path $TestDrive 'usage.jsonl'
        $ctx = [pscustomobject]@{ Model = 'm1'; Backend = 'claude'; KeySource = 'store' }
        $w = $null
        Write-AIEnrichCallLogFromContext -Status '200' -Context $ctx -Path $p -WarningVariable w -WarningAction SilentlyContinue
        "$w" | Should -BeLike "AI call log: claude call to 'm1' reported no token usage; writing the entry without InputTokens/OutputTokens, so its spend is unknown (t/107)."
        (script:Read-Lines $p)[0].PSObject.Properties['InputTokens'] | Should -BeNullOrEmpty
        $w = $null
        Write-AIEnrichCallLogFromContext -Status '429' -Context $ctx -Path $p -WarningVariable w -WarningAction SilentlyContinue
        @($w).Count | Should -Be 0 -Because 'a failed call is not a missing-usage case'
        $half = [pscustomobject]@{ Model = 'm1'; Backend = 'claude'; KeySource = 'store'; InputTokens = 5 }
        $w = $null
        Write-AIEnrichCallLogFromContext -Status '200' -Context $half -Path $p -WarningVariable w -WarningAction SilentlyContinue
        @($w).Count | Should -Be 1 -Because 'one count without the other is still no spend source'
        $full = [pscustomobject]@{ Model = 'm1'; Backend = 'claude'; KeySource = 'store'; InputTokens = 5; OutputTokens = 2 }
        $w = $null
        Write-AIEnrichCallLogFromContext -Status '200' -Context $full -Path $p -WarningVariable w -WarningAction SilentlyContinue
        @($w).Count | Should -Be 0
    }
}
