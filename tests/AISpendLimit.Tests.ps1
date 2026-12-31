# Tag: enrichment (t/3905)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The spending limit (AITRIAD_AI_SPEND_FILE): no request is sent that could take the recorded spend past the
    limit, it fails closed, and it holds in parallel runspaces, jobs and child processes (t/3905, ruling t/3905#5).
    Replies are mocked; the out-of-session cases use a limit of 0, so nothing is ever sent.
#>

BeforeAll {
    $Script:SavedSpendFile = $env:AITRIAD_AI_SPEND_FILE
    $Script:SavedKeys = @{}
    foreach ($Name in 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY') {
        $Script:SavedKeys[$Name] = [Environment]::GetEnvironmentVariable($Name)
        [Environment]::SetEnvironmentVariable($Name, 'fake-key-for-tests')
    }
    $Script:ModulePath = (Resolve-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AIEnrich.psm1')).Path
    $Script:Model = 'gemini-3.5-flash-lite'   # 0.3 in, 2.5 out per 1M tokens

    function Script:Set-Spend([double]$Limit, [double]$Spent = 0) {
        $env:AITRIAD_AI_SPEND_FILE = Join-Path $TestDrive "spend-$([guid]::NewGuid()).json"
        @{ limitUsd = $Limit; spentUsd = $Spent; note = 'kept' } | ConvertTo-Json | Set-Content $env:AITRIAD_AI_SPEND_FILE
    }
    function Script:Get-Spent { (Get-Content -Raw $env:AITRIAD_AI_SPEND_FILE | ConvertFrom-Json).spentUsd }
    function Script:New-Reply([int]$In = 1000, [int]$Out = 2000, [switch]$NoUsage) {
        $r = [ordered]@{ candidates = @([pscustomobject]@{ content = [pscustomobject]@{ parts = @([pscustomobject]@{ text = 'ok' }) }; finishReason = 'STOP' }) }
        if (-not $NoUsage) { $r.usageMetadata = [pscustomobject]@{ promptTokenCount = $In; candidatesTokenCount = $Out; thoughtsTokenCount = 500 } }
        [pscustomobject]$r
    }
    function Script:New-HttpError([int]$Status) {
        [Microsoft.PowerShell.Commands.HttpResponseException]::new("HTTP $Status", [System.Net.Http.HttpResponseMessage]::new([System.Net.HttpStatusCode]$Status))
    }
    function Script:Invoke-Model([string]$Model = $Script:Model) {
        Invoke-AIApi -Prompt 'a short prompt' -Model $Model -MaxTokens 4000 -MaxRetries 2 -RetryDelays 0 3>$null
    }
    # The same call from a session that only imports the module: returns 'refused' or what else happened.
    $Script:Probe = {
        param($ModulePath, $Model)
        Import-Module $ModulePath -Force -WarningAction SilentlyContinue
        Set-AIDefaultCallLogger -Logger { param($RetryCount, $Status, $Context) }
        try { $null = Invoke-AIApi -Prompt 'p' -Model $Model -MaxTokens 100 -MaxRetries 1 3>$null 6>$null; 'sent' }
        catch { if ($_.Exception.Data['AISpendRefused']) { 'refused' } else { "other: $($_.Exception.Message)" } }
    }
}

AfterAll {
    $env:AITRIAD_AI_SPEND_FILE = $Script:SavedSpendFile
    foreach ($Name in $Script:SavedKeys.Keys) { [Environment]::SetEnvironmentVariable($Name, $Script:SavedKeys[$Name]) }
}

Describe 'An Azure reply is priced by the model that answered (t/3916)' -Tag 'enrichment' {
    BeforeEach { Import-Module $Script:ModulePath -Force -WarningAction SilentlyContinue }

    It 'keeps the invoked price when <Name>' -ForEach @(
        @{ Name = 'the same model answered';        Model = 'azure-gpt-4o-mini'; Served = 'gpt-4o-mini' }
        @{ Name = 'a dated name of it answered';    Model = 'azure-gpt-4o-mini'; Served = 'gpt-4o-mini-2024-07-18' }
        @{ Name = 'no model is named';              Model = 'azure-gpt-4o-mini'; Served = '' }
        @{ Name = 'the backend is not Azure';       Model = 'gemini-3.5-flash-lite'; Served = 'gemini-other' }
    ) {
        Get-AIServedPriceOverride -Model $Model -Served $Served | Should -BeNullOrEmpty
    }

    It 'takes the answering Azure model''s price' {
        $p = Get-AIServedPriceOverride -Model 'azure-gpt-4o-mini' -Served 'gpt-4.1-2025-04-14'
        $p.Known | Should -BeTrue
        $p.InputPer1M | Should -Be 2
    }

    It 'counts the highest Azure price, with a warning, for a model that has none' {
        $p = Get-AIServedPriceOverride -Model 'azure-gpt-4o-mini' -Served 'gpt-9' -WarningVariable w -WarningAction SilentlyContinue
        $p.Known | Should -BeFalse
        $p.InputPer1M | Should -Be 2.5
        "$w" | Should -BeLike '*no Azure price*'
    }

    It 'reserves the dearest Azure price and then counts the answering model''s' {
        $saved = $env:AITRIAD_AI_SPEND_FILE
        try {
            Set-Spend -Limit 5
            InModuleScope AIEnrich {
                $r = Request-AISpend -Backend 'azure' -Model 'azure-gpt-4o-mini' -Body '{"max_tokens": 100000}'
                $r.Highest | Should -BeGreaterThan 0.9   # gpt-4o's output price (10 per 1M), not mini's
                Complete-AISpend -Reservation $r -Response ([pscustomobject]@{ model = 'gpt-4.1'; usage = [pscustomobject]@{ prompt_tokens = 1000; completion_tokens = 1000 } })
            }
            [math]::Round((Get-Spent), 9) | Should -Be 0.01   # 1000 in at 2 and 1000 out at 8 per 1M
        }
        finally { $env:AITRIAD_AI_SPEND_FILE = $saved }
    }
}

Describe 'The spending limit (t/3905)' -Tag 'enrichment' {
    BeforeEach {
        Import-Module $Script:ModulePath -Force -WarningAction SilentlyContinue
        Set-AIDefaultCallLogger -Logger { param($RetryCount, $Status, $Context) }
        $env:AITRIAD_AI_SPEND_FILE = $null
        $Script:Reply = { New-Reply }
        Mock Invoke-RestMethod -ModuleName AIEnrich { & $Script:Reply }
    }

    It 'changes nothing when no spend file is named' {
        (Invoke-Model).Text | Should -BeExactly 'ok'
        Should -Invoke -ModuleName AIEnrich Invoke-RestMethod -Times 1 -Exactly
    }

    It 'replaces the reservation with the reported cost, thinking tokens included, and keeps other fields' {
        Set-Spend -Limit 1 -Spent 0.25
        $null = Invoke-Model
        Get-Spent | Should -BeGreaterThan 0.25
        [math]::Round((Get-Spent) - 0.25, 9) | Should -Be ([math]::Round((1000 * 0.3 + 2500 * 2.5) / 1e6, 9))
        (Get-Content -Raw $env:AITRIAD_AI_SPEND_FILE | ConvertFrom-Json).note | Should -BeExactly 'kept'
    }

    It 'sends nothing when the highest cost would pass the limit' {
        Set-Spend -Limit 1 -Spent 0.999   # 4000 output tokens at 2.5 per 1M is 0.01
        { Invoke-Model } | Should -Throw '*USD limit*'
        Should -Invoke -ModuleName AIEnrich Invoke-RestMethod -Times 0 -Exactly
        Get-Spent | Should -Be 0.999
    }

    It 'sends nothing when <Name>' -ForEach @(
        @{ Name = 'the spend file is missing'; Break = { Remove-Item $env:AITRIAD_AI_SPEND_FILE } }
        @{ Name = 'the spend file is not JSON'; Break = { Set-Content $env:AITRIAD_AI_SPEND_FILE '{ half' } }
        @{ Name = 'the spend file is empty'; Break = { Set-Content $env:AITRIAD_AI_SPEND_FILE '' } }
        @{ Name = 'it has no limit'; Break = { Set-Content $env:AITRIAD_AI_SPEND_FILE '{"spentUsd":0}' } }
        @{ Name = 'the file cannot be written'; Break = { Set-ItemProperty $env:AITRIAD_AI_SPEND_FILE IsReadOnly $true } }
    ) {
        Set-Spend -Limit 1
        & $Break
        { Invoke-Model } | Should -Throw '*spend file*'
        Should -Invoke -ModuleName AIEnrich Invoke-RestMethod -Times 0 -Exactly
    }

    It 'sends nothing to a model that has no price' {
        Set-Spend -Limit 100
        InModuleScope AIEnrich { $script:ModelPricing.PSObject.Properties.Remove('gemini-3.5-flash-lite') }
        { Invoke-Model } | Should -Throw '*no price*'
        Should -Invoke -ModuleName AIEnrich Invoke-RestMethod -Times 0 -Exactly
    }

    It 'keeps the highest price when the reply reports no token counts' {
        Set-Spend -Limit 1
        $Script:Reply = { New-Reply -NoUsage }
        $null = Invoke-Model
        Get-Spent | Should -BeGreaterThan 0.01
    }

    It 'releases the reservation for a 4xx reply, on every attempt' {
        Set-Spend -Limit 1
        Mock Start-Sleep -ModuleName AIEnrich { }
        $Script:Reply = { throw (New-HttpError 429) }
        Invoke-Model | Should -BeNullOrEmpty
        Should -Invoke -ModuleName AIEnrich Invoke-RestMethod -Times 2 -Exactly
        Get-Spent | Should -Be 0
    }

    It 'keeps the highest price for a <Status> reply, once for each send' -ForEach @(
        @{ Status = 503 }
        @{ Status = 504 }
    ) {
        Set-Spend -Limit 1
        $Script:Reply = { throw (New-HttpError $Status) }
        Invoke-Model | Should -BeNullOrEmpty
        Should -Invoke -ModuleName AIEnrich Invoke-RestMethod -Times 2 -Exactly
        Get-Spent | Should -BeGreaterThan 0.019   # two sends of at least 0.01
    }

    It 'records a Claude call, cache reads and writes included' {
        Set-Spend -Limit 1
        $Script:Reply = {
            [pscustomobject]@{
                content     = @([pscustomobject]@{ type = 'text'; text = 'ok' })
                stop_reason = 'end_turn'
                usage       = [pscustomobject]@{ input_tokens = 1000; output_tokens = 2000; cache_read_input_tokens = 400; cache_creation_input_tokens = 800 }
            }
        }
        (Invoke-Model -Model 'claude-haiku-4-5').Text | Should -BeExactly 'ok'   # 1 in, 5 out
        [math]::Round((Get-Spent), 9) | Should -Be ([math]::Round(((1000 + 400 + 1.25 * 800) * 1 + 2000 * 5) / 1e6, 9))
    }

    It 'records an OpenAI call' {
        Set-Spend -Limit 10
        $Script:Reply = {
            [pscustomobject]@{
                status = 'completed'
                output = @([pscustomobject]@{ type = 'message'; content = @([pscustomobject]@{ type = 'output_text'; text = 'ok' }) })
                usage  = [pscustomobject]@{ input_tokens = 1000; output_tokens = 2000 }
            }
        }
        (Invoke-Model -Model 'openai-gpt-5.5').Text | Should -BeExactly 'ok'   # 5 in, 30 out
        [math]::Round((Get-Spent), 9) | Should -Be ([math]::Round((1000 * 5 + 2000 * 30) / 1e6, 9))
    }

    It 'takes the output limit from <Field> and the cost from prompt_tokens and completion_tokens' -ForEach @(
        @{ Field = 'max_tokens' }
        @{ Field = 'max_completion_tokens' }
    ) {
        Set-Spend -Limit 1
        InModuleScope AIEnrich -Parameters @{ Field = $Field } {
            $Reservation = Request-AISpend -Backend 'gemini' -Model 'gemini-3.5-flash-lite' -Body "{`"$Field`": 4000}"
            Complete-AISpend -Reservation $Reservation -Response ([pscustomobject]@{ usage = [pscustomobject]@{ prompt_tokens = 1000; completion_tokens = 2000 } })
        }
        [math]::Round((Get-Spent), 9) | Should -Be ([math]::Round((1000 * 0.3 + 2000 * 2.5) / 1e6, 9))
    }

    It 'sends nothing for a request that states no output limit' {
        Set-Spend -Limit 1
        InModuleScope AIEnrich { { Request-AISpend -Backend 'gemini' -Model 'gemini-3.5-flash-lite' -Body '{"contents":[]}' } | Should -Throw '*no output limit*' }
        Get-Spent | Should -Be 0
    }

    It 'lets a local model through at no cost' {
        Set-Spend -Limit 0
        InModuleScope AIEnrich { (Request-AISpend -Backend 'ollama' -Model 'any-local-model' -Body '{}').Highest | Should -Be 0 }   # model-lint:allow-nonselect a local model is in no registry
    }

    It 'prices the retry after a blocked reply at the same model' {
        Set-Spend -Limit 1
        $Script:Sends = 0
        $Script:Reply = {
            $Reply = New-Reply
            if ((++$Script:Sends) -eq 1) { $Reply.candidates[0].finishReason = 'SAFETY'; $Reply.candidates[0].content.parts = @() }
            $Reply
        }
        (Invoke-Model).Text | Should -BeExactly 'ok'
        Should -Invoke -ModuleName AIEnrich Invoke-RestMethod -Times 2 -Exactly
        [math]::Round((Get-Spent), 9) | Should -Be ([math]::Round(2 * (1000 * 0.3 + 2500 * 2.5) / 1e6, 9))
    }

    It 'keeps the highest price when the request timed out, once for each send' {
        Set-Spend -Limit 1
        $Script:Reply = { throw [System.Threading.Tasks.TaskCanceledException]::new('The request was canceled due to the configured HttpClient.Timeout') }
        Invoke-Model | Should -BeNullOrEmpty
        Get-Spent | Should -BeGreaterThan 0.019   # two sends
    }

    It 'holds in parallel runspaces' {
        Set-Spend -Limit 0
        $probe = $Script:Probe.ToString(); $module = $Script:ModulePath; $model = $Script:Model
        $out = 1..3 | ForEach-Object -Parallel { & ([scriptblock]::Create($using:probe)) $using:module $using:model } -ThrottleLimit 3
        $out | Should -Be @('refused', 'refused', 'refused')
    }

    It 'holds in a background job' {
        Set-Spend -Limit 0
        Start-Job -ScriptBlock ([scriptblock]::Create($Script:Probe.ToString())) -ArgumentList $Script:ModulePath, $Script:Model |
            Receive-Job -Wait -AutoRemoveJob | Should -BeExactly 'refused'
    }

    It 'holds in a child PowerShell process' {
        Set-Spend -Limit 0
        $file = Join-Path $TestDrive 'probe.ps1'
        Set-Content $file $Script:Probe.ToString()
        & (Join-Path $PSHOME 'pwsh') -NoProfile -NonInteractive -File $file $Script:ModulePath $Script:Model | Should -BeExactly 'refused'
    }

    It 'never counts past the limit when callers reserve at the same time' {
        Set-Spend -Limit 0.05   # each reservation is just over 0.01, so four fit
        $module = $Script:ModulePath; $model = $Script:Model
        $out = 1..12 | ForEach-Object -Parallel {
            Import-Module $using:module -Force -WarningAction SilentlyContinue
            & (Get-Module AIEnrich) {
                param($m)
                try { $null = Request-AISpend -Backend 'gemini' -Model $m -Body '{"maxOutputTokens":4000}'; 'reserved' } catch { 'refused' }
            } $using:model
        } -ThrottleLimit 12
        @($out | Where-Object { $_ -eq 'reserved' }).Count | Should -Be 4
        Get-Spent | Should -BeLessOrEqual 0.05
    }
}
