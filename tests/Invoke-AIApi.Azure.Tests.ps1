# Tag: enrichment (t/3884)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    An Azure deployment upgraded to a reasoning model refuses max_tokens and temperature; Invoke-AIApi re-sends
    once in the newer form (t/3884, ruling t/3875#3). Mocked replies only: we have no Azure resource.
#>

BeforeAll {
    $Script:SavedEndpoint = $env:AZURE_OPENAI_ENDPOINT
    $env:AZURE_OPENAI_ENDPOINT = 'https://t3884-fake-resource.openai.azure.com'

    function Script:New-Rejection([string]$Body, [int]$Status = 400) {
        $Response = [System.Net.Http.HttpResponseMessage]::new([System.Net.HttpStatusCode]$Status)
        $Record = [System.Management.Automation.ErrorRecord]::new(
            [Microsoft.PowerShell.Commands.HttpResponseException]::new("HTTP $Status", $Response), 'x', 'InvalidOperation', $null)
        $Record.ErrorDetails = [System.Management.Automation.ErrorDetails]::new($Body)
        $Record
    }
    function Script:New-Unsupported([string]$Param, [string]$Code = 'unsupported_parameter') {
        New-Rejection (@{ error = @{ code = $Code; param = $Param; message = "Unsupported parameter: '$Param' is not supported with this model." } } | ConvertTo-Json)
    }
    function Script:New-Reply([string]$Text = 'ok', [string]$Finish = 'stop') {
        [PSCustomObject]@{ model = 'gpt-5.1-2025-11-13'; choices = @([PSCustomObject]@{ message = [PSCustomObject]@{ content = $Text }; finish_reason = $Finish }) }
    }
    # Each request takes the next queued reply; every request body is kept.
    function Script:Invoke-Azure([string]$Model = 'azure-gpt-4o', [int]$MaxTokens = 100) {
        Invoke-AIApi -Prompt 'p' -Model $Model -ApiKey 'fake-key' -MaxTokens $MaxTokens -Temperature 0.2 -MaxRetries 3 -RetryDelays 0 -WarningVariable +Script:Warned 3>$null
    }
}

AfterAll { $env:AZURE_OPENAI_ENDPOINT = $Script:SavedEndpoint }

Describe 'Azure deployments upgraded to a reasoning model (t/3884)' -Tag 'enrichment' {
    BeforeEach {
        # A fresh module each time: the memo lasts for the life of the process.
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AIEnrich.psm1') -Force -WarningAction SilentlyContinue
        Set-AIDefaultCallLogger -Logger { param($RetryCount, $Status, $Context) }
        $Script:Queue = [System.Collections.Generic.Queue[object]]::new()
        $Script:Bodies = [System.Collections.Generic.List[object]]::new()
        $Script:Warned = @()
        Mock Invoke-RestMethod -ModuleName AIEnrich {
            $Script:Bodies.Add(([Text.Encoding]::UTF8.GetString($Body) | ConvertFrom-Json))
            $Next = $Script:Queue.Dequeue()
            if ($Next -is [System.Management.Automation.ErrorRecord]) { throw $Next }
            $Next
        }
    }

    It 're-sends once in the newer form when <Name>' -ForEach @(
        @{ Name = 'max_tokens is named'; Make = { New-Unsupported 'max_tokens' } }
        @{ Name = 'temperature is named'; Make = { New-Unsupported 'temperature' 'unsupported_value' } }
        @{ Name = 'only the message says it'; Make = { New-Rejection '{"error":{"message":"Unsupported parameter: ''max_tokens'' is not supported with this model."}}' } }
    ) {
        $Script:Queue.Enqueue((& $Make))
        $Script:Queue.Enqueue((New-Reply))
        (Invoke-Azure).Text | Should -BeExactly 'ok'

        $Script:Bodies.Count | Should -Be 2
        $Script:Bodies[1].PSObject.Properties['temperature'] | Should -BeNullOrEmpty
        $Script:Bodies[1].PSObject.Properties['max_tokens'] | Should -BeNullOrEmpty
        $Script:Bodies[1].max_completion_tokens | Should -Be 16384
        @($Script:Warned | Where-Object { $_.Message -like "*deployment 'gpt-4o' refused*gpt-5.1-2025-11-13*" }).Count | Should -Be 1
    }

    It 'sends the next call in the newer form at once' {
        $Script:Queue.Enqueue((New-Unsupported 'max_tokens'))
        $Script:Queue.Enqueue((New-Reply))
        $Script:Queue.Enqueue((New-Reply))
        Invoke-Azure | Out-Null
        Invoke-Azure -MaxTokens 40000 | Out-Null

        $Script:Bodies.Count | Should -Be 3
        $Script:Bodies[2].max_completion_tokens | Should -Be 40000
        $Script:Bodies[2].PSObject.Properties['temperature'] | Should -BeNullOrEmpty
    }

    It 'does not re-send for <Name>' -ForEach @(
        @{ Name = 'another unsupported parameter'; Make = { New-Unsupported 'response_format' } }
        @{ Name = 'another code naming max_tokens'; Make = { New-Unsupported 'max_tokens' 'invalid_value' } }
        @{ Name = 'a content filter refusal'; Make = { New-Rejection '{"error":{"code":"content_filter","message":"The response was filtered."}}' } }
    ) {
        $Script:Queue.Enqueue((& $Make))
        Invoke-Azure | Should -BeNullOrEmpty
        $Script:Bodies.Count | Should -Be 1
    }

    It 're-sends at most once' {
        $Script:Queue.Enqueue((New-Unsupported 'max_tokens'))
        $Script:Queue.Enqueue((New-Unsupported 'temperature'))
        Invoke-Azure | Should -BeNullOrEmpty
        $Script:Bodies.Count | Should -Be 2
    }

    It 'leaves a gpt-4o request as it was' {
        $Script:Queue.Enqueue((New-Reply))
        Invoke-Azure | Out-Null
        $Script:Bodies[0].max_tokens | Should -Be 100
        $Script:Bodies[0].temperature | Should -Be 0.2
        $Script:Bodies[0].PSObject.Properties['max_completion_tokens'] | Should -BeNullOrEmpty
    }

    It 'raises an error when the reasoning used the whole budget' {
        $Script:Queue.Enqueue((New-Unsupported 'max_tokens'))
        $Script:Queue.Enqueue((New-Reply -Text '' -Finish 'length'))
        { Invoke-Azure } | Should -Throw '*on reasoning*'
    }
}
