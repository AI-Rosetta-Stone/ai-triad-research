# Tag: unit (Deploy-TaxEditorRelease)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Get-ReleasePolicyRequired (t/974 item 3): envWiringGlobs and serializePathGlobs come from
    Data/release-policy.json and fail loud when the file or the key is missing; no default in code.
#>

BeforeAll {
    Set-StrictMode -Version Latest
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Data = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Data'
    $script:Tmp = Join-Path ([System.IO.Path]::GetTempPath()) "relpol-$([guid]::NewGuid())"
    $null = New-Item -ItemType Directory -Path $script:Tmp
    function global:Get-PolicyViaModule {
        param([string]$Name, [string]$Path)
        $a = @{ Name = $Name }
        if ($Path) { $a['Path'] = $Path }
        InModuleScope AITriad -Parameters @{ A = $a } { param($A) Get-ReleasePolicyRequired -Ctx $null @A }
    }
    function global:Write-PolicyFile { param([string]$Json) $p = Join-Path $script:Tmp "$([guid]::NewGuid()).json"; Set-Content -LiteralPath $p -Value $Json; $p }
}
AfterAll {
    Remove-Item -Recurse -Force $script:Tmp -ErrorAction SilentlyContinue
    Remove-Item function:global:Get-PolicyViaModule, function:global:Write-PolicyFile -ErrorAction SilentlyContinue
}

Describe 'Get-ReleasePolicyRequired' -Tag 'unit' {
    Context 'the shipped file' {
        It 'reads envWiringGlobs (the values the code used to carry in release-step-durations.json)' {
            $v = Get-PolicyViaModule -Name envWiringGlobs
            $v | Should -Contain 'deploy/azure/**.bicep'
            $v | Should -Contain '.github/workflows/deploy-azure.yml'
            @($v).Count | Should -Be 7
        }
        It 'reads serializePathGlobs' {
            $v = Get-PolicyViaModule -Name serializePathGlobs
            $v | Should -Contain 'taxonomy-editor/src/server/httpKit.ts'
            $v | Should -Not -Contain 'taxonomy-editor/src/main/fileIO.ts'   # t/3648: the website never runs it
            @($v).Count | Should -Be 3
        }
        It 'the two keys are gone from release-step-durations.json policy (one source)' {
            $d = Get-Content -Raw (Join-Path $script:Data 'release-step-durations.json') | ConvertFrom-Json -AsHashtable
            $d['policy'].ContainsKey('envWiringGlobs') | Should -BeFalse
            $d['policy'].ContainsKey('serializePathGlobs') | Should -BeFalse
        }
        It 'the prod preflight reads both keys through the required reader, with no -Default' {
            $src = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'TaxEditorRelease' 'Release.Production.ps1')
            $src | Should -Match "Get-ReleasePolicyRequired -Ctx \`$Ctx -Name 'envWiringGlobs'\)"
            $src | Should -Match "Get-ReleasePolicyRequired -Ctx \`$Ctx -Name 'serializePathGlobs'\)"
            $src | Should -Not -Match "Get-ReleasePolicyValue[^\r\n]*(envWiringGlobs|serializePathGlobs)"
        }
    }
    Context 'a temp file' {
        It 'an explicitly empty serializePathGlobs is valid and returns an empty array' {
            $p = Write-PolicyFile '{"envWiringGlobs":["a/**"],"serializePathGlobs":[]}'
            @(Get-PolicyViaModule -Name serializePathGlobs -Path $p).Count | Should -Be 0
            @(Get-PolicyViaModule -Name envWiringGlobs -Path $p) | Should -Be @('a/**')
        }
        It 'an ABSENT key stops loudly (no default), naming the key and the file' {
            $p = Write-PolicyFile '{"envWiringGlobs":["a/**"]}'
            { Get-PolicyViaModule -Name serializePathGlobs -Path $p } | Should -Throw "*no key 'serializePathGlobs'*"
            $p2 = Write-PolicyFile '{"serializePathGlobs":[]}'
            { Get-PolicyViaModule -Name envWiringGlobs -Path $p2 } | Should -Throw "*no key 'envWiringGlobs'*"
        }
        It 'a missing file stops loudly' {
            { Get-PolicyViaModule -Name envWiringGlobs -Path (Join-Path $script:Tmp 'nope.json') } | Should -Throw '*release-policy.json not found*'
        }
        It 'invalid JSON stops loudly' {
            { Get-PolicyViaModule -Name envWiringGlobs -Path (Write-PolicyFile '{ not json') } | Should -Throw '*not valid JSON*'
        }
        It 'a value that is not an array of non-empty strings stops: <j>' -ForEach @(
            @{ j = '{"envWiringGlobs":"deploy/azure/**"}' }
            @{ j = '{"envWiringGlobs":["a",""]}' }
            @{ j = '{"envWiringGlobs":["a",5]}' }
            @{ j = '{"envWiringGlobs":null}' }
        ) {
            { Get-PolicyViaModule -Name envWiringGlobs -Path (Write-PolicyFile $j) } | Should -Throw '*array of non-empty strings*'
        }
        It 'the stop is an ActionableError with Goal, Error, Location and resolve steps' {
            $e = try { Get-PolicyViaModule -Name envWiringGlobs -Path (Join-Path $script:Tmp 'nope.json') } catch { $_ }
            $m = $e.Exception.Message
            $m | Should -Match 'Goal'
            $m | Should -Match 'Error:'
            $m | Should -Match 'Location'
            $m | Should -Match 'Resolve:'
        }
    }
}
