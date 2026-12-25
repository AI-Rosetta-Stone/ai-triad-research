# Tag: config (t/1705)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Tests for Test-AIModelsConfig (t/1705).
.DESCRIPTION
    Validates the ai-models.json config-defect checks that two 2026-07-24 flight
    recorder incidents would have caught: BOM (t/1702), orphaned model references
    (t/1703), incomplete models[] entries, and friendly-id-in-apiModelId.

    Severity model (matches lib/ai-client/registry.ts validateModelConfig):
    BOM / invalid JSON / incomplete entry / friendly-id-in-apiModelId are Errors
    (fail Pass); unresolved references are Warnings (surfaced but Pass-tolerant,
    because verbatim provider passthrough is intentional and can't be
    auto-distinguished from a typo).

    The "committed config has no Errors" test is BOTH the AC#1 gate AND the CI
    invocation (test-powershell runs all of ./tests/), and doubles as the drift
    tripwire for the ported getApiModelId/-latest resolver + the prefix-exempt
    backend set.
#>

BeforeAll {
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
    $script:RealConfig = Join-Path $PSScriptRoot '..' 'ai-models.json'

    function New-BrokenConfig {
        param([string]$Dir, [string]$Name, [switch]$WithBom)
        $json = @'
{
  "models": [
    { "id": "gemini-3.5-flash", "apiModelId": "gemini-3.5-flash", "backend": "gemini" },
    { "id": "gemini-2.5-flash", "apiModelId": "gemini-2.5-flash", "backend": "gemini" },
    { "id": "zai-glm-5-2",      "apiModelId": "zai-glm-5-2",      "backend": "zai" },
    { "id": "broken-model",     "apiModelId": "x",                "backend": "" }
  ],
  "defaults": { "gemini": "gemini-3.5-flash", "zai": "zai-missing-ref" },
  "debateTiers": { "_comment": "skip me", "basic": { "gemini": "gemini-3.5-flash" } },
  "fallbackChains": { "gemini-3.5-flash": ["gemini-2.5-flash", "also-missing"] }
}
'@
        $path = Join-Path $Dir $Name
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        if ($WithBom) { $bytes = ([byte[]](0xEF, 0xBB, 0xBF)) + $bytes }
        [System.IO.File]::WriteAllBytes($path, $bytes)
        return $path
    }
}

Describe 'Test-AIModelsConfig' -Tag 'config' {

    It 'has no Error-severity issues on the committed ai-models.json (AC#1; the CI invocation + resolver/exempt-set drift tripwire)' {
        $result = Test-AIModelsConfig -Path $script:RealConfig -WarningAction SilentlyContinue
        $errs = @($result.Issues | Where-Object { $_.Severity -eq 'Error' })
        $detail = ($errs | ForEach-Object { "$($_.Check) @ $($_.Site)" }) -join '; '
        $result.Pass | Should -BeTrue -Because "the committed config must be error-free; errors found: $detail"
        @($errs).Count | Should -Be 0
    }

    It 'reports BOM, unresolved refs, friendly-id-in-apiModelId, and incomplete entries on a broken config (AC#2)' {
        $broken = New-BrokenConfig -Dir $TestDrive -Name 'broken-bom.json' -WithBom
        $result = Test-AIModelsConfig -Path $broken -WarningAction SilentlyContinue

        $result.Pass | Should -BeFalse -Because 'Error-severity defects (BOM, incomplete entry, friendly-id apiModelId) must fail Pass'
        $checks = @($result.Issues.Check)
        $checks | Should -Contain 'BOM'                 -Because 'the UTF-8 BOM that breaks Electron JSON.parse (t/1702)'
        $checks | Should -Contain 'ApiModelIdPrefix'    -Because 'zai apiModelId "zai-glm-5-2" is the friendly id, not the API model name (t/1703 class)'
        $checks | Should -Contain 'IncompleteModel'     -Because 'the broken-model entry has an empty backend'
        $checks | Should -Contain 'UnresolvedReference' -Because 'defaults.zai and a fallbackChains entry reference ids with no models[] match'

        # Error vs Warning severities are assigned as designed.
        @($result.Issues | Where-Object { $_.Check -eq 'BOM' })[0].Severity                 | Should -Be 'Error'
        @($result.Issues | Where-Object { $_.Check -eq 'ApiModelIdPrefix' })[0].Severity    | Should -Be 'Error'
        @($result.Issues | Where-Object { $_.Check -eq 'UnresolvedReference' })[0].Severity | Should -Be 'Warning'

        # The specific orphaned references are named; legitimate ids are NOT flagged.
        $unresolved = @($result.Issues | Where-Object { $_.Check -eq 'UnresolvedReference' } | ForEach-Object { $_.Detail })
        ($unresolved -join ' ') | Should -Match 'zai-missing-ref'
        ($unresolved -join ' ') | Should -Match 'also-missing'
        ($result.Issues | Where-Object { $_.Detail -match "'gemini-3\.5-flash'" }) | Should -BeNullOrEmpty -Because 'gemini-3.5-flash is a real models[] id and must resolve'
    }

    It 'does not fire the BOM check when the file has no BOM (no false positives)' {
        $clean = New-BrokenConfig -Dir $TestDrive -Name 'broken-nobom.json'   # same defects, no BOM
        $result = Test-AIModelsConfig -Path $clean -WarningAction SilentlyContinue
        @($result.Issues | Where-Object { $_.Check -eq 'BOM' }).Count | Should -Be 0 -Because 'no BOM was written, so the BOM check must not fire'
    }

    It 'resolves a <family>-latest alias to a versioned family member (getApiModelId parity)' {
        $json = @'
{
  "models": [
    { "id": "gemini-3.5-flash", "apiModelId": "gemini-3.5-flash", "backend": "gemini" },
    { "id": "gemini-2.5-flash", "apiModelId": "gemini-2.5-flash", "backend": "gemini" }
  ],
  "defaults": { "gemini": "gemini-flash-latest" }
}
'@
        $path = Join-Path $TestDrive 'latest-alias.json'
        [System.IO.File]::WriteAllBytes($path, [System.Text.Encoding]::UTF8.GetBytes($json))
        $result = Test-AIModelsConfig -Path $path -WarningAction SilentlyContinue

        @($result.Issues | Where-Object { $_.Check -eq 'UnresolvedReference' }).Count |
            Should -Be 0 -Because '"gemini-flash-latest" must resolve to the highest-version gemini-*-flash member (mirrors registry.ts buildModelIdMap)'
    }

    It 'warns on a sibling ai-usages.json model that resolves to no models[] entry, and not on one that does (t/1856)' {
        # Isolated dir so the sibling ai-usages.json is scoped to THIS models file only
        # (other tests point -Path at bare $TestDrive files and must not see this registry).
        $dir = Join-Path $TestDrive 'usages-case'
        New-Item -ItemType Directory -Path $dir -Force | Out-Null

        $models = @'
{
  "models": [
    { "id": "gemini-3.5-flash", "apiModelId": "gemini-3.5-flash", "backend": "gemini" }
  ]
}
'@
        [System.IO.File]::WriteAllBytes((Join-Path $dir 'ai-models.json'), [System.Text.Encoding]::UTF8.GetBytes($models))

        $usages = @'
{
  "_schema_version": "1.0.0",
  "enrichment.good": { "model": "gemini-3.5-flash", "temperature": 0.1 },
  "enrichment.dangling": { "model": "gemini-3.1-removed", "temperature": 0.1 }
}
'@
        [System.IO.File]::WriteAllBytes((Join-Path $dir 'ai-usages.json'), [System.Text.Encoding]::UTF8.GetBytes($usages))

        $modelsPath = Join-Path $dir 'ai-models.json'
        $result = Test-AIModelsConfig -Path $modelsPath -WarningAction SilentlyContinue

        $result.Pass | Should -BeTrue -Because 'unresolved usage refs are Warnings, not Errors (TL ruling t/1856#1 — verbatim passthrough is load-bearing)'

        $usageWarnings = @($result.Issues | Where-Object { $_.Check -eq 'UnresolvedReference' -and $_.Site -like 'ai-usages.json*' })
        @($usageWarnings).Count | Should -Be 1 -Because 'exactly the dangling usage model must warn'
        $usageWarnings[0].Severity | Should -Be 'Warning'
        $usageWarnings[0].Site     | Should -Be 'ai-usages.json (enrichment.dangling).model'
        $usageWarnings[0].Detail   | Should -Match 'gemini-3\.1-removed'
        ($usageWarnings.Detail -join ' ') | Should -Not -Match 'gemini-3\.5-flash' -Because 'the valid usage model resolves and must not warn'
    }

    It 'reports UnknownAdapter and DanglingModelBackend for a fake backend entry (t/2097)' {
        # FAKE_BAD_BACKEND is declared in backends[] but has no client.ts switch case → UnknownAdapter.
        # UNDECLARED_BACKEND is not in backends[] at all → DanglingModelBackend.
        $json = @'
{
  "backends": [
    { "id": "gemini",           "label": "Gemini" },
    { "id": "FAKE_BAD_BACKEND", "label": "Fake"   }
  ],
  "models": [
    { "id": "gemini-3.5-flash",  "apiModelId": "gemini-3.5-flash", "backend": "gemini"               },
    { "id": "fake-model",        "apiModelId": "fake-model-api",   "backend": "FAKE_BAD_BACKEND"      },
    { "id": "dangling-model",    "apiModelId": "dangling-api",     "backend": "UNDECLARED_BACKEND"    }
  ]
}
'@
        $path = Join-Path $TestDrive 'fake-backend.json'
        [System.IO.File]::WriteAllBytes($path, [System.Text.Encoding]::UTF8.GetBytes($json))
        $result = Test-AIModelsConfig -Path $path -WarningAction SilentlyContinue

        $result.Pass | Should -BeFalse -Because 'UnknownAdapter and DanglingModelBackend are Error-severity and must fail Pass'
        $checks = @($result.Issues.Check)
        $checks | Should -Contain 'UnknownAdapter'       -Because 'FAKE_BAD_BACKEND has no switch case in client.ts callProvider'
        $checks | Should -Contain 'DanglingModelBackend' -Because 'dangling-model references UNDECLARED_BACKEND which is not in backends[].id'

        @($result.Issues | Where-Object { $_.Check -eq 'UnknownAdapter' })[0].Severity       | Should -Be 'Error'
        @($result.Issues | Where-Object { $_.Check -eq 'DanglingModelBackend' })[0].Severity  | Should -Be 'Error'

        ($result.Issues | Where-Object { $_.Detail -match "'gemini'" -and $_.Check -in @('UnknownAdapter','DanglingModelBackend') }) |
            Should -BeNullOrEmpty -Because 'gemini is a known adapter and must not be flagged'
    }

    It 'does not check usages when no sibling ai-usages.json exists (skip-if-absent)' {
        $json = @'
{ "models": [ { "id": "gemini-3.5-flash", "apiModelId": "gemini-3.5-flash", "backend": "gemini" } ] }
'@
        $dir = Join-Path $TestDrive 'no-usages-case'
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        $path = Join-Path $dir 'ai-models.json'
        [System.IO.File]::WriteAllBytes($path, [System.Text.Encoding]::UTF8.GetBytes($json))
        $result = Test-AIModelsConfig -Path $path -WarningAction SilentlyContinue

        @($result.Issues | Where-Object { $_.Site -like 'ai-usages.json*' }).Count |
            Should -Be 0 -Because 'no sibling ai-usages.json — usage validation must be skipped silently, not error'
    }
}

Describe 'Gemini thinking flag (t/3419)' -Tag 'config' {
    It 'every Gemini 3 or later menu model except Flash Lite declares thinks_by_default' {
        $registry = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'ai-models.json') | ConvertFrom-Json
        $models = @($registry.models | Where-Object {
            $_.backend -eq 'gemini' -and $_.PSObject.Properties['picker'] -and $_.id -notmatch 'flash-lite'
        })
        $models.Count | Should -BeGreaterThan 0
        $missing = @($models | Where-Object { -not ($_.PSObject.Properties['thinks_by_default'] -and $_.thinks_by_default) } |
            ForEach-Object id)
        $missing | Should -BeNullOrEmpty -Because 'without the flag the opening brief keeps the 16384-token default, which thinking can use up'
    }
}
