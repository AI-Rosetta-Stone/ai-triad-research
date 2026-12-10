# Tag: ingestion (t/1787)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1787: a claim-pipeline call record says which model ANSWERED, not a copy of the request. Get-ClaimCallModel reads ServedModel / ReportedModel from the
    caller's result and (with -Assert) refuses a result served by another model than the pinned one; Get-AIReportedModel reads the model name the API reply carries;
    Invoke-ClaimModelCall passes both through.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'Get-ClaimCallModel' -Tag 'ingestion' {
    It 'a caller that reports no model is taken as the requested one (the result of a plain test caller)' {
        InModuleScope AITriad {
            $m = Get-ClaimCallModel -Result ([pscustomobject]@{ Text = 'x' }) -Requested 'gemini-3.5-flash-lite'
            $m.Served | Should -Be 'gemini-3.5-flash-lite'; $m.Reported | Should -Be ''; $m.Match | Should -BeTrue
            (Get-ClaimCallModel -Result $null -Requested 'gemini-3.5-flash-lite').Match | Should -BeTrue
        }
    }
    It 'reads ServedModel and ReportedModel from an object and from a hashtable' {
        InModuleScope AITriad {
            $o = Get-ClaimCallModel -Result ([pscustomobject]@{ ServedModel = 'gemini-3.5-flash-lite'; ReportedModel = 'gemini-3.5-flash-lite-001' }) -Requested 'gemini-3.5-flash-lite'
            $o.Served | Should -Be 'gemini-3.5-flash-lite'; $o.Reported | Should -Be 'gemini-3.5-flash-lite-001'; $o.Match | Should -BeTrue
            $h = Get-ClaimCallModel -Result @{ ServedModel = 'gemini-3.1-flash-lite'; ReportedModel = 'x' } -Requested 'gemini-3.5-flash-lite'
            $h.Served | Should -Be 'gemini-3.1-flash-lite'; $h.Match | Should -BeFalse
        }
    }
    It 'a result served by another model does not match, and -Assert throws naming both models; without -Assert it only reports' {
        InModuleScope AITriad {
            $r = [pscustomobject]@{ ServedModel = 'gemini-3.1-flash-lite' }
            (Get-ClaimCallModel -Result $r -Requested 'gemini-3.5-flash-lite').Match | Should -BeFalse
            { Get-ClaimCallModel -Result $r -Requested 'gemini-3.5-flash-lite' -Assert } | Should -Throw "*pinned 'gemini-3.5-flash-lite' but 'gemini-3.1-flash-lite' answered*"
            { Get-ClaimCallModel -Result ([pscustomobject]@{ ServedModel = 'gemini-3.5-flash-lite' }) -Requested 'gemini-3.5-flash-lite' -Assert } | Should -Not -Throw
        }
    }
    It 'the compare is case-sensitive (a model id is exact)' {
        InModuleScope AITriad {
            (Get-ClaimCallModel -Result ([pscustomobject]@{ ServedModel = 'Gemini-3.5-Flash-Lite' }) -Requested 'gemini-3.5-flash-lite').Match | Should -BeFalse
        }
    }
}

Describe 'Get-AIReportedModel' -Tag 'ingestion' {
    It 'reads modelVersion (Gemini), then model (Claude, chat, Responses); empty when the reply has neither' {
        & (Get-Module -All | Where-Object Name -eq 'AIEnrich' | Select-Object -First 1) {
            Get-AIReportedModel -Response ([pscustomobject]@{ modelVersion = 'gemini-3.5-flash-lite'; model = 'other' }) | Should -Be 'gemini-3.5-flash-lite'
            Get-AIReportedModel -Response ([pscustomobject]@{ model = 'claude-sonnet-5-5' }) | Should -Be 'claude-sonnet-5-5'
            Get-AIReportedModel -Response ([pscustomobject]@{ content = @() }) | Should -Be ''
            Get-AIReportedModel -Response $null | Should -Be ''
            Get-AIReportedModel -Response ([pscustomobject]@{ modelVersion = '  ' }) | Should -Be ''
        }
    }
}

Describe 'Invoke-ClaimModelCall passes the served and reported model through' -Tag 'ingestion' {
    It 'ServedModel and ReportedModel come from the Invoke-AIApi result; a result with neither is served by the named model' {
        InModuleScope AITriad {
            Mock Invoke-AIApi { [pscustomobject]@{ Text = '{}'; Truncated = $false; Usage = $null; ServedModel = 'gemini-3.5-flash-lite'; ReportedModel = 'gemini-3.5-flash-lite-001'; FallbackUsed = $false } }
            $r = Invoke-ClaimModelCall -Prompt 'P' -Model 'gemini-3.5-flash-lite' -Schema @{ type = 'object' }
            $r.ServedModel | Should -Be 'gemini-3.5-flash-lite'; $r.ReportedModel | Should -Be 'gemini-3.5-flash-lite-001'
            Mock Invoke-AIApi { @{ Text = '{}'; Truncated = $false; Usage = $null } }
            $r2 = Invoke-ClaimModelCall -Prompt 'P' -Model 'gemini-3.5-flash-lite' -Schema @{ type = 'object' }
            $r2.ServedModel | Should -Be 'gemini-3.5-flash-lite'; $r2.ReportedModel | Should -Be ''
        }
    }
}
