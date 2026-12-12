# Tag: unit (t/2530)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    L14 regression (t/2530): Protect-SensitiveText scrubs API keys / tokens from
    text (AI error bodies + exception messages) before it is logged. Pure PS,
    keyless — always runs.
#>

BeforeAll {
    # Protect-SensitiveText lives in AIEnrich.psm1 (t/3123) — its sole runtime caller is
    # Invoke-AIApi's error path, and AIEnrich is a separate module scope, so the function
    # must be defined + exported there (was mis-homed in AITriad/Private).
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AIEnrich.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
    # t/2094: AIEnrich is imported alone here, so register a no-op default call logger (the backend will refuse unlogged calls).
    Set-AIDefaultCallLogger -Logger { param($RetryCount, $Status, $Context) }
}

Describe 'Protect-SensitiveText (t/2530 L14)' -Tag 'unit' {

    It 'redacts an explicitly-supplied literal secret' {
        InModuleScope AIEnrich {
            $out = Protect-SensitiveText -Text 'the key was sekret-value-abc in the body' -Secret 'sekret-value-abc'
            $out | Should -Not -Match 'sekret-value-abc'
            $out | Should -Match '\[REDACTED\]'
        }
    }

    It 'redacts a ?key= query parameter' {
        InModuleScope AIEnrich {
            (Protect-SensitiveText -Text 'GET https://api/models?key=AIzaSyABCDEF123456') | Should -Not -Match 'AIzaSy'
        }
    }

    It 'redacts Google AIza + AQ. keys, a Bearer token, sk-, and gsk_ tokens' {
        InModuleScope AIEnrich {
            # Synthetic, never-valid fixture. Split so the source literal cannot match a
            # Google-key pattern — the inline form tripped GitHub secret scanning as a
            # false positive (alert #12). Runtime value is unchanged.
            (Protect-SensitiveText -Text ('AIza' + 'SyABCDEFGHIJKLMNOPQRSTUVWXYZ0123456')) | Should -Not -Match 'AIzaSyABCDEF'
            # t/3140: the newer Gemini AQ.<...> format must redact too (classic AIza… pattern missed it).
            (Protect-SensitiveText -Text ('AQ.' + 'SYNTHETICtestkeyNOTreal000000000000')) | Should -Not -Match 'AQ\.SYNTHETIC'
            (Protect-SensitiveText -Text ('AQ.' + 'SYNTHETICtestkeyNOTreal000000000000')) | Should -Match '\[REDACTED\]'
            (Protect-SensitiveText -Text 'Authorization: Bearer abc.def.ghijklmnop') | Should -Not -Match 'abc\.def\.ghijklmnop'
            (Protect-SensitiveText -Text 'sk-ant-api03-AAAAAAAAAAAAAAAA') | Should -Not -Match 'sk-ant-api03-A'
            (Protect-SensitiveText -Text 'gsk_ABCDEFGHIJKLMNOPQRST') | Should -Not -Match 'gsk_ABCDEFGH'
        }
    }

    It 'returns null/empty input unchanged' {
        InModuleScope AIEnrich {
            (Protect-SensitiveText -Text '') | Should -Be ''
            (Protect-SensitiveText -Text $null) | Should -BeNullOrEmpty
        }
    }

    It 'truncates output past MaxLength' {
        InModuleScope AIEnrich {
            $long = 'a' * 2000
            $out = Protect-SensitiveText -Text $long -MaxLength 100
            $out.Length | Should -BeLessThan 200
            $out | Should -Match 'truncated'
        }
    }

    It 'leaves benign text intact' {
        InModuleScope AIEnrich {
            (Protect-SensitiveText -Text 'model overloaded, please retry') | Should -Be 'model overloaded, please retry'
        }
    }
}
