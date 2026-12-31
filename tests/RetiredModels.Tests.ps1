# Tag: enrichment (t/3879)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    A retired model id (ai-models.json retiredModels, t/3872) runs its replacement, says so, records
    the model that ran, and never moves to another backend.
#>

BeforeDiscovery {
    $Config = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'ai-models.json') | ConvertFrom-Json
    $Script:Retired = @($Config.retiredModels.PSObject.Properties | ForEach-Object { @{ Old = $_.Name; New = [string]$_.Value } })
}

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AIEnrich.psm1') -Force -WarningAction SilentlyContinue
    $Config = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'ai-models.json') | ConvertFrom-Json
    $Script:Models = $Config.models
    # One retired OpenAI id and its replacement, read from the map so no retired id is a literal here.
    $Pair = @($Config.retiredModels.PSObject.Properties)[0]
    $Script:OldId = $Pair.Name
    $Script:NewId = [string]$Pair.Value
    $Script:NewApi = [string]($Script:Models | Where-Object id -EQ $Script:NewId).apiModelId
    $Script:Logged = [System.Collections.Generic.List[string]]::new()
    Set-AIDefaultCallLogger -Logger { param($RetryCount, $Status, $Context) $Script:Logged.Add([string]$Context.Model) }
    $Script:Reply = [PSCustomObject]@{
        status = 'completed'
        output = @([PSCustomObject]@{ type = 'message'; content = @([PSCustomObject]@{ type = 'output_text'; text = 'ok' }) })
        usage  = [PSCustomObject]@{ input_tokens = 1; output_tokens = 1; total_tokens = 2 }
    }
}

Describe 'retired models (t/3879)' -Tag 'enrichment' {

    It 'sends <Old> to a current model of the same backend (<New>)' -ForEach $Script:Retired {
        Resolve-AIModelId -Model $Old | Should -BeExactly $New
        $Was = $Script:Models | Where-Object id -EQ $Old
        $Now = $Script:Models | Where-Object id -EQ $New
        $Now.backend | Should -BeExactly $Was.backend
        Resolve-AIModelId -Model $New | Should -BeExactly $New -Because 'a replacement must not itself be retired'
        (Get-AIModelInfo -Model $Old).ApiModelId | Should -BeExactly $Now.apiModelId
    }

    It 'calls the replacement for a typed retired id, warns, and reports and logs the model that ran' {
        $Script:Logged.Clear()
        $Script:Sent = $null
        Mock Invoke-RestMethod { $Script:Sent = $Body; $Script:Reply } -ModuleName AIEnrich
        $Result = Invoke-AIApi -Prompt 'test' -Model $Script:OldId -ApiKey 'fake-key' -WarningVariable Warned 3>$null

        ([Text.Encoding]::UTF8.GetString($Script:Sent) | ConvertFrom-Json).model | Should -BeExactly $Script:NewApi
        $Result.Model | Should -BeExactly $Script:NewId
        $Result.ServedModel | Should -BeExactly $Script:NewId
        $Result.RequestedModel | Should -BeExactly $Script:OldId
        $Result.FallbackUsed | Should -BeFalse
        @($Script:Logged) | Should -Be @($Script:NewId)
        @($Warned | Where-Object { $_.Message -like "*'$Script:OldId' is retired*'$Script:NewId'*" }).Count | Should -Be 1
    }

    It 'asks OpenAI for at least 16384 output tokens (<Asked> asked, <Want> sent)' -ForEach @(
        @{ Asked = 100; Want = 16384 }, @{ Asked = 40000; Want = 40000 }
    ) {
        $Script:Sent = $null
        Mock Invoke-RestMethod { $Script:Sent = $Body; $Script:Reply } -ModuleName AIEnrich
        Invoke-AIApi -Prompt 'test' -Model $Script:NewId -ApiKey 'fake-key' -MaxTokens $Asked 3>$null | Out-Null
        ([Text.Encoding]::UTF8.GetString($Script:Sent) | ConvertFrom-Json).max_output_tokens | Should -Be $Want
    }

    It 'leaves a current model alone, with no warning' {
        Mock Invoke-RestMethod { $Script:Reply } -ModuleName AIEnrich
        $Result = Invoke-AIApi -Prompt 'test' -Model $Script:NewId -ApiKey 'fake-key' -WarningVariable Warned 3>$null
        $Result.RequestedModel | Should -BeExactly $Script:NewId
        @($Warned | Where-Object { $_.Message -like '*retired*' }).Count | Should -Be 0
    }

    It 'refuses a map that would send the call to another backend, and sends nothing' {
        Mock Invoke-RestMethod { $Script:Reply } -ModuleName AIEnrich
        InModuleScope AIEnrich -Parameters @{ OldId = $Script:OldId } {
            param($OldId)
            $Saved = $script:RetiredModels[$OldId]
            try {
                $script:RetiredModels[$OldId] = 'gemini-3.5-flash-lite'
                { Invoke-AIApi -Prompt 'test' -Model $OldId -ApiKey 'fake-key' 3>$null } | Should -Throw '*same backend*'
            }
            finally { $script:RetiredModels[$OldId] = $Saved }
        }
        Should -Invoke Invoke-RestMethod -ModuleName AIEnrich -Times 0 -Exactly
    }

    It 'is reachable from AITriad, and a summary records the model that ran' {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1') -Force -WarningAction SilentlyContinue
        InModuleScope AITriad -Parameters @{ OldId = $Script:OldId; NewId = $Script:NewId } {
            param($OldId, $NewId)
            $Info = New-SummaryModelInfo -Model $OldId -TaxonomyContext 'x'
            $Info['model'] | Should -BeExactly $NewId
        }
    }
}
