# Tag: unit (t/1516)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1516 (PI request: Ollama models on a remote machine in every picker; HLD remote-ollama 2.1, 2.3, 2.4): one host variable OLLAMA_HOST, live model names from {host}/api/tags
    (short timeout, cached, silent on failure), and an overlay id 'ollama:<host hash>:<name>' that resolves to backend ollama with <name> as the wire name: registry first,
    anything else unknown. The host hash must equal lib/ai-client/ollamaUrl.ts ollamaHostHash (the vectors below were computed with that function).
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:Enrich([scriptblock]$Block, [object[]]$ArgumentList = @()) { & (Get-Module -All | Where-Object Name -eq 'AIEnrich' | Select-Object -First 1) $Block @ArgumentList }
    function script:Reset { script:Enrich { $script:OllamaLiveCache = @{}; $script:OllamaBaseUrlWarned = $false } }
}

Describe 'Get-OllamaHostHash and Get-OllamaBaseUrl (t/1516)' -Tag 'unit' {
    BeforeEach { $script:SavedHost = $env:OLLAMA_HOST; $script:SavedOld = $env:OLLAMA_BASE_URL; $env:OLLAMA_HOST = $null; $env:OLLAMA_BASE_URL = $null; script:Reset }
    AfterEach { $env:OLLAMA_HOST = $script:SavedHost; $env:OLLAMA_BASE_URL = $script:SavedOld; script:Reset }

    It 'the host hash equals the TypeScript ollamaHostHash for <Url>' -ForEach @(
        @{ Url = 'http://localhost:11434'; Hash = 'bd38822b' }
        @{ Url = 'http://192.168.1.20:11434'; Hash = '8e48625e' }
        @{ Url = 'https://example.com/ollama'; Hash = 'd6a47dc2' }
        @{ Url = 'http://gpu-box:11434'; Hash = '3e965070' }
        # a hash with a leading zero must keep all 8 characters (ToString('x8'), not 'x'): the id pattern needs 8 and the TypeScript id has them
        @{ Url = 'http://gpu-box-13:11434'; Hash = '0490dde9' }
        @{ Url = 'http://gpu-box-17:11434'; Hash = '0268a50d' }
    ) {
        script:Enrich { param($u) Get-OllamaHostHash -BaseUrl $u } @($Url) | Should -Be $Hash
    }

    It 'the base URL for <Raw>' -ForEach @(
        @{ Raw = $null; Want = 'http://localhost:11434' }
        @{ Raw = 'http://192.168.1.20:11434/'; Want = 'http://192.168.1.20:11434' }
        @{ Raw = 'HTTP://Gpu-Box:80/'; Want = 'http://gpu-box' }
        @{ Raw = 'https://example.com/ollama//'; Want = 'https://example.com/ollama' }
        @{ Raw = 'ftp://host:11434'; Want = $null }
        @{ Raw = 'http://user:pw@host:11434'; Want = $null }
        @{ Raw = 'not a url'; Want = $null }
    ) {
        $env:OLLAMA_HOST = $Raw
        script:Enrich { Get-OllamaBaseUrl } | Should -Be $Want
    }

    It 'the old OLLAMA_BASE_URL is read when OLLAMA_HOST is unset, with ONE warning per session; OLLAMA_HOST wins when both are set' {
        $env:OLLAMA_BASE_URL = 'http://old-host:11434'
        $first = script:Enrich { $w = $null; $v = Get-OllamaBaseUrl -WarningVariable w -WarningAction SilentlyContinue; [pscustomobject]@{ Url = $v; Warnings = @($w).Count } }
        $first.Url | Should -Be 'http://old-host:11434'
        $first.Warnings | Should -Be 1
        $second = script:Enrich { $w = $null; $v = Get-OllamaBaseUrl -WarningVariable w -WarningAction SilentlyContinue; [pscustomobject]@{ Url = $v; Warnings = @($w).Count } }
        $second.Url | Should -Be 'http://old-host:11434'
        $second.Warnings | Should -Be 0 -Because 'once per session'
        $env:OLLAMA_HOST = 'http://new-host:11434'
        script:Enrich { Get-OllamaBaseUrl } | Should -Be 'http://new-host:11434'
    }
}

Describe 'live Ollama models: listing, caching, resolution (t/1516)' -Tag 'unit' {
    BeforeEach {
        $script:SavedHost = $env:OLLAMA_HOST; $env:OLLAMA_HOST = 'http://gpu-box:11434'; script:Reset
        $global:OllamaCalls = 0; $global:OllamaAnswer = { [pscustomobject]@{ models = @([pscustomobject]@{ name = 'llama3:8b' }, [pscustomobject]@{ name = 'gemma4:e4b' }) } }
        Mock Invoke-RestMethod -ModuleName AIEnrich { $global:OllamaCalls++; & $global:OllamaAnswer }
        $script:Hash = '3e965070'   # http://gpu-box:11434
    }
    AfterEach { $env:OLLAMA_HOST = $script:SavedHost; script:Reset }

    It 'lists the names from /api/tags as overlay ids, asks once per session, and a refresh asks again' {
        $m = @(script:Enrich { Get-OllamaLiveModel })
        @($m | ForEach-Object Name) | Should -Be @('llama3:8b', 'gemma4:e4b')
        $m[0].Id | Should -Be "ollama:$($script:Hash):llama3:8b"
        $null = script:Enrich { Get-OllamaLiveModel }
        $global:OllamaCalls | Should -Be 1
        $null = script:Enrich { Get-OllamaLiveModel -Refresh }
        $global:OllamaCalls | Should -Be 2
        Should -Invoke Invoke-RestMethod -ModuleName AIEnrich -ParameterFilter { $Uri -eq 'http://gpu-box:11434/api/tags' -and $TimeoutSec -le 3 }
    }

    It 'an unreachable server gives an empty list, silently (no warning, no error), and the failure is cached so a completer does not wait again' {
        $global:OllamaAnswer = { throw 'connection refused' }
        # a caught exception still lands in -ErrorVariable, so silence is asserted on what the stream shows: nothing on the error or warning streams
        $out = @(script:Enrich { $m = @(Get-OllamaLiveModel); "models=$($m.Count)" } 2>&1 3>&1)
        $out | Should -Be @('models=0') -Because 'no error or warning record is emitted'
        $null = script:Enrich { Get-OllamaLiveModel }
        $global:OllamaCalls | Should -Be 1
    }

    It 'a cached failure expires after 30 seconds: asked again after 31 s, still cached at 29 s' {
        $global:OllamaAnswer = { throw 'connection refused' }
        $null = script:Enrich { Get-OllamaLiveModel }
        $global:OllamaCalls | Should -Be 1
        script:Enrich { $script:OllamaLiveCache['http://gpu-box:11434'].At = (Get-Date).AddSeconds(-29) }
        $null = script:Enrich { Get-OllamaLiveModel }
        $global:OllamaCalls | Should -Be 1 -Because '29 s is inside the window'
        script:Enrich { $script:OllamaLiveCache['http://gpu-box:11434'].At = (Get-Date).AddSeconds(-31) }
        $null = script:Enrich { Get-OllamaLiveModel }
        $global:OllamaCalls | Should -Be 2 -Because 'the failure is older than 30 s, so a server that came up is found'
    }

    It 'a success is cached for the session however old: no new call after 10 minutes' {
        $null = script:Enrich { Get-OllamaLiveModel }
        script:Enrich { $script:OllamaLiveCache['http://gpu-box:11434'].At = (Get-Date).AddMinutes(-10) }
        $null = script:Enrich { Get-OllamaLiveModel }
        $global:OllamaCalls | Should -Be 1
    }

    It 'the model name compare is case-sensitive: a listed llama3:8b does not resolve Llama3:8b' {
        (script:Enrich { param($id) Get-AIModelInfo -Model $id } @("ollama:$($script:Hash):llama3:8b")).Backend | Should -Be 'ollama'
        (script:Enrich { param($id) Get-AIModelInfo -Model $id } @("ollama:$($script:Hash):Llama3:8b")) | Should -BeNullOrEmpty
    }

    It 'resolution: the registry first; an overlay id only for the current host hash and a listed name; anything else is unknown' {
        (script:Enrich { (Get-AIModelInfo -Model 'gemini-3.5-flash-lite').Backend }) | Should -Be 'gemini'
        $info = script:Enrich { param($id) Get-AIModelInfo -Model $id } @("ollama:$($script:Hash):llama3:8b")
        $info.Backend | Should -Be 'ollama'
        $info.ApiModelId | Should -Be 'llama3:8b' -Because 'the wire name is the model name, not the overlay id'
        (script:Enrich { param($id) Get-AIModelInfo -Model $id } @("ollama:$($script:Hash):not-listed:1b")) | Should -BeNullOrEmpty
        (script:Enrich { Get-AIModelInfo -Model 'ollama:deadbeef:llama3:8b' }) | Should -BeNullOrEmpty -Because 'another host'   # model-lint:allow-nonselect negative case: a live id of another host must stay unknown
        (script:Enrich { Get-AIModelInfo -Model 'ollama-llama3-8b' }) | Should -BeNullOrEmpty -Because 'a prefix is never a guess (t/4087)'   # model-lint:allow-nonselect negative case: an unregistered prefix id must stay unknown
    }

    It 'the cmdlets see it: Get-AIModelBackend resolves a live id to ollama, Test-AIModelId accepts it and still refuses an unlisted one, the -Model completer offers it' {
        $id = "ollama:$($script:Hash):llama3:8b"
        (& (Get-Module AITriad) { param($i) Get-AIModelBackend -Model $i } $id) | Should -Be 'ollama'
        (& (Get-Module AITriad) { param($i) Test-AIModelId $i } $id) | Should -BeTrue
        { & (Get-Module AITriad) { param($i) Test-AIModelId $i } "ollama:$($script:Hash):nope:1b" } | Should -Throw '*Invalid model*'
        { & (Get-Module AITriad) { param($i) Get-AIModelBackend -Model $i } "ollama:$($script:Hash):nope:1b" } | Should -Throw '*not a model id registered*'
        $c = & (Get-Module AITriad) { & $script:AIModelCompleter 'Invoke-X' 'Model' 'ollama:' $null @{} }
        @($c | ForEach-Object CompletionText) | Should -Contain $id
    }
}

Describe 'Register-AIBackend writes OLLAMA_HOST (t/1516)' -Tag 'unit' {
    It 'every write path names OLLAMA_HOST; OLLAMA_BASE_URL appears only as the legacy read' {
        $src = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Public' 'Register-AIBackend.ps1')
        ([regex]::Matches($src, "'OLLAMA_HOST'").Count) | Should -BeGreaterOrEqual 5
        $legacy = @($src -split "`n" | Where-Object { $_ -match 'OLLAMA_BASE_URL' })
        @($legacy | Where-Object { $_ -notmatch "legacy|migrat|no longer used|old name|Persisted\[|'OLLAMA_HOST', 'OLLAMA_BASE_URL'" }).Count | Should -Be 0
        $src | Should -Match "ollama_url\s+=\s+'OLLAMA_HOST'"
    }
}
