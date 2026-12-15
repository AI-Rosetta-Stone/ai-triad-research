# Tag: unit (t/150)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/150 -> t/2095 (TL t/2088#4): AIEnrich has NO default call-log destination; AITriad registers the AI pack's logger at import.
.DESCRIPTION
    A call logs EXACTLY ONE entry whenever the Invoke-AIApi it reaches has a registered logger: AITriad alone, AIEnrich then AITriad
    (scripts/Invoke-DisagreementTypeBackfill.ps1), and any call made from inside AITriad's scope in every order. AIEnrich ALONE has no logger, so
    a direct call is REFUSED with an ActionableError and writes nothing; so is a direct call after AITriad THEN a forced AIEnrich import (a new
    instance, no registration: PA t/2088#6 B), while AITriad's own calls keep logging. Invoke-AIByUsage's own logger replaces the default: still
    one entry. Module state is per process, so each order runs in a child pwsh; HTTP is faked inside the AIEnrich instance that DEFINES the
    resolved Invoke-AIApi (no network, no spend).
#>

BeforeAll {
    $script:Repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $script:Pwsh = (Get-Process -Id $PID).Path

    # Runs one import order in a child pwsh with a temp data root; returns { Resolved; Ready; Entries; Tokens }.
    function script:Invoke-OrderProbe([string]$Order, [string]$Call = 'direct') {
        $dataRoot = Join-Path $TestDrive ("dr-" + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $dataRoot | Out-Null
        $child = @'
param($Repo, $Order, $Call)
$ErrorActionPreference = 'Stop'
$at = Join-Path $Repo 'scripts/AITriad/AITriad.psm1'; $ae = Join-Path $Repo 'scripts/AIEnrich.psm1'
switch ($Order) {
  'AIEnrich-only'         { Import-Module $ae -Force -WarningAction SilentlyContinue }
  'AITriad-only'          { Import-Module $at -Force -WarningAction SilentlyContinue }
  'AIEnrich-then-AITriad' { Import-Module $ae -Force -WarningAction SilentlyContinue; Import-Module $at -Force -WarningAction SilentlyContinue }
  'AITriad-then-AIEnrich' { Import-Module $at -Force -WarningAction SilentlyContinue; Import-Module $ae -Force -WarningAction SilentlyContinue }
}
$cmd = Get-Command Invoke-AIApi -ErrorAction SilentlyContinue
$out = @{ Resolved = [bool]$cmd; Ready = $null; Entries = -1; Tokens = $null; Refused = $false }
if ($cmd) {
    # Fake HTTP + key in EVERY AIEnrich instance: the one defining the resolved command AND AITriad's
    # nested one (they differ when AIEnrich is re-imported after AITriad) -- no network, no spend.
    $owners = @($cmd.ScriptBlock.Module)
    if (Get-Module AITriad) { $owners += (& (Get-Module AITriad) { Get-Command Invoke-AIApi }).ScriptBlock.Module }
    # No Select-Object -Unique: it compares PSModuleInfo by ToString(), and both instances are 'AIEnrich'.
    foreach ($owner in $owners) {
        & $owner {
            function script:Resolve-AIApiKey { 'fake-key' }
            function script:Start-Sleep { }
            function script:Invoke-RestMethod {
                [pscustomobject]@{
                    candidates    = @([pscustomobject]@{ content = [pscustomobject]@{ parts = @([pscustomobject]@{ text = 'ok' }) }; finishReason = 'STOP' })
                    usageMetadata = [pscustomobject]@{ promptTokenCount = 7; candidatesTokenCount = 3; totalTokenCount = 10 }
                }
            }
        }
    }
    if (Get-Command Test-AICallLogReady -ErrorAction SilentlyContinue) { $out.Ready = [bool](Test-AICallLogReady) }
    if ($Call -eq 'byusage') {
        & (Get-Module AITriad) {
            function script:Get-UsageConfig { @{ message = 'Say hi'; model = 'gemini-3.5-flash-lite' } }
            Invoke-AIByUsage -UsageId 'enrichment.demo-scenario' -Values @{} -WarningAction SilentlyContinue | Out-Null
        }
    } elseif ($Call -eq 'aitriadscope') {
        # The exact #4846 call site (Ai Triad Research's harness): Invoke-AIApi from INSIDE AITriad's scope.
        $P = @{ Prompt = 'hi'; Model = 'gemini-3.5-flash-lite'; FallbackModels = @(); SkipTokenCheck = $true; WarningAction = 'SilentlyContinue' }
        & (Get-Module AITriad) { param($P) Invoke-AIApi @P } $P | Out-Null
    } else {
        try { Invoke-AIApi -Prompt 'hi' -Model 'gemini-3.5-flash-lite' -FallbackModels @() -SkipTokenCheck -WarningAction SilentlyContinue | Out-Null }
        catch { $out.Refused = ($_.FullyQualifiedErrorId -eq 'ActionableError' -and $_.Exception.Message -like '*No call logger is registered*') }
    }
    $log = Join-Path $env:AI_TRIAD_DATA_ROOT 'ai-call-log.jsonl'
    $lines = @(if (Test-Path $log) { Get-Content $log | Where-Object { $_ } })   # @() outside: a 1-line file must stay an array
    $out.Entries = $lines.Count
    if ($lines.Count) { $r = $lines[0] | ConvertFrom-Json; $out.Tokens = "$($r.InputTokens)/$($r.OutputTokens)" }
}
'T150JSON:' + ($out | ConvertTo-Json -Compress)
'@
        $childFile = Join-Path $TestDrive "probe-$Order-$Call.ps1"
        Set-Content -LiteralPath $childFile -Value $child -Encoding utf8
        $env:AI_CALL_LOG_ENABLED = '1'
        $prior = $env:AI_TRIAD_DATA_ROOT
        $env:AI_TRIAD_DATA_ROOT = $dataRoot
        try {
            $json = & $script:Pwsh -NoProfile -NonInteractive -File $childFile -Repo $script:Repo -Order $Order -Call $Call 2>$null |
                Where-Object { "$_" -like 'T150JSON:*' } | Select-Object -Last 1
        } finally {
            $env:AI_TRIAD_DATA_ROOT = $prior
            Remove-Item Env:AI_CALL_LOG_ENABLED -ErrorAction SilentlyContinue
        }
        if (-not $json) { throw "probe '$Order/$Call' printed no T150JSON line" }
        return (($json -replace '^T150JSON:', '') | ConvertFrom-Json)
    }
}

Describe 'Invoke-AIApi logs exactly once per call in every import order (t/150)' -Tag 'unit' {

    It '<Order>: a direct call logs one entry with tokens where a logger is registered' -TestCases @(
        @{ Order = 'AITriad-only' }
        @{ Order = 'AIEnrich-then-AITriad' }
    ) {
        param($Order)
        $r = Invoke-OrderProbe -Order $Order
        $r.Resolved | Should -BeTrue -Because 'AITriad re-exports Invoke-AIApi'
        $r.Entries  | Should -Be 1 -Because 'logging is a property of Invoke-AIApi: never 0 (spend-guard hole), never 2 (double count)'
        $r.Tokens   | Should -Be '7/3'
        $r.Refused  | Should -BeFalse
        $r.Ready    | Should -BeTrue
    }

    It '<Order>: a direct call is REFUSED, never unlogged and never sent to the AI pack by default, and writes nothing' -TestCases @(
        @{ Order = 'AIEnrich-only' }
        @{ Order = 'AITriad-then-AIEnrich' }
    ) {
        param($Order)
        $r = Invoke-OrderProbe -Order $Order
        $r.Resolved | Should -BeTrue
        $r.Refused  | Should -BeTrue -Because 'this AIEnrich instance has no registered logger and the call passed none (t/2095)'
        $r.Entries  | Should -Be 0
    }

    It 'Invoke-AIApi called from inside AITriad''s module scope (#4846''s call site) writes exactly one entry, 7/3 — <Order>' -TestCases @(
        @{ Order = 'AITriad-only' }
        @{ Order = 'AIEnrich-then-AITriad' }
        @{ Order = 'AITriad-then-AIEnrich' }
    ) {
        param($Order)
        $r = Invoke-OrderProbe -Order $Order -Call 'aitriadscope'
        $r.Entries | Should -Be 1 -Because 'a double entry would make the t/106 spend guard double-count'
        $r.Tokens  | Should -Be '7/3'
    }

    It 'Invoke-AIByUsage with both modules loaded still writes exactly one entry (its logger replaces the default)' {
        $r = Invoke-OrderProbe -Order 'AIEnrich-then-AITriad' -Call 'byusage'
        $r.Entries | Should -Be 1
    }
}

Describe 'ONE call-log writer, in AIEnrich; the log PATH belongs to the AI pack, in AITriad (t/2095, PA t/2088#6 A)' -Tag 'unit' {
    It 'AIEnrich has no log path of its own, and AITriad names the AI pack''s file under the resolved data root' {
        $child = @'
param($Repo)
Import-Module (Join-Path $Repo 'scripts/AITriad/AITriad.psm1') -Force -WarningAction SilentlyContinue
$nested = (& (Get-Module AITriad) { Get-Command Invoke-AIApi }).ScriptBlock.Module
$a = & (Get-Module AITriad) { Get-AICallLogPath }
$e = [bool](& $nested { Get-Command Get-AICallLogPath -ErrorAction SilentlyContinue })
$w = (& $nested { (Get-Command Write-AIEnrichCallLogEntry).Parameters['Path'].Attributes | Where-Object { $_ -is [System.Management.Automation.ParameterAttribute] } | ForEach-Object { $_.Mandatory } | Select-Object -First 1 })
'T150JSON:' + (@{ AITriad = $a; EnrichHasPath = $e; PathMandatory = [bool]$w } | ConvertTo-Json -Compress)
'@
        $f = Join-Path $TestDrive 'parity.ps1'
        Set-Content -LiteralPath $f -Value $child -Encoding utf8
        $prior = $env:AI_TRIAD_DATA_ROOT
        try {
            $env:AI_TRIAD_DATA_ROOT = Join-Path $TestDrive 'explicit-root'
            $line = & $script:Pwsh -NoProfile -NonInteractive -File $f -Repo $script:Repo 2>$null | Where-Object { "$_" -like 'T150JSON:*' } | Select-Object -Last 1
            $p = ($line -replace '^T150JSON:', '') | ConvertFrom-Json
            $p.EnrichHasPath | Should -BeFalse
            $p.PathMandatory | Should -BeTrue -Because 'the writer has no default destination'
            $p.AITriad | Should -BeLike '*explicit-root*ai-call-log.jsonl'
        } finally {
            if ($null -ne $prior) { $env:AI_TRIAD_DATA_ROOT = $prior } else { Remove-Item Env:AI_TRIAD_DATA_ROOT -ErrorAction SilentlyContinue }
        }
    }
}

Describe 'Test-AICallLogReady (t/150)' -Tag 'unit' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    }
    AfterEach { Remove-Item Env:AI_CALL_LOG_ENABLED -ErrorAction SilentlyContinue }

    It 'is false (with a reason) when the call log is disabled' {
        Remove-Item Env:AI_CALL_LOG_ENABLED -ErrorAction SilentlyContinue
        Test-AICallLogReady | Should -BeFalse
        (Test-AICallLogReady -Detailed).Reason | Should -Match 'AI_CALL_LOG_ENABLED'
    }

    It 'is true when enabled and the resolved Invoke-AIApi has its default logger' {
        $env:AI_CALL_LOG_ENABLED = '1'
        $d = Test-AICallLogReady -Detailed
        $d.Ready | Should -BeTrue
        $d.InvokeAIApiResolved | Should -BeTrue
        $d.DefaultLoggerRegistered | Should -BeTrue
    }
}

Describe 'scripts/Invoke-DisagreementTypeBackfill.ps1 resolves Invoke-AIApi in its import order (t/150)' -Tag 'unit' {
    It 'the script imports AIEnrich then AITriad, and Invoke-AIApi resolves after both (it failed on main)' {
        $src = Get-Content -Raw (Join-Path $script:Repo 'scripts' 'Invoke-DisagreementTypeBackfill.ps1')
        $src | Should -Match 'AIEnrich\.psm1'
        $src | Should -Match 'Invoke-AIApi'
        (Invoke-OrderProbe -Order 'AIEnrich-then-AITriad').Resolved | Should -BeTrue
    }
}
