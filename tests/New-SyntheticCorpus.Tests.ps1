# Tag: ingestion (t/1416)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    New-SyntheticCorpus -Models accepts registry models only (t/1416). The old default named claude-sonnet-4, which is
    not in ai-models.json. An unregistered id must be refused before any prompt is built or any call is made.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'New-SyntheticCorpus -Models' -Tag 'ingestion' {
    It 'refuses an unregistered model id with the list of registered ones' {
        { New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -Models 'claude-sonnet-4' -WhatIf } | Should -Throw -ExpectedMessage '*Invalid model*claude-sonnet-4*'
    }
    It 'refuses a mix when one of the ids is unregistered' {
        { New-SyntheticCorpus -PilotNodes 'acc-beliefs-001' -Models 'gemini-3.5-flash-lite', 'no-such-model' -WhatIf } | Should -Throw -ExpectedMessage '*no-such-model*'
    }
    It 'defaults to registered models only' {
        $file = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Public' 'New-SyntheticCorpus.ps1'
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$null)
        $p = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.ParameterAst] -and $n.Name.VariablePath.UserPath -eq 'Models' }, $true)
        $ids = @($p.DefaultValue.FindAll({ param($n) $n -is [System.Management.Automation.Language.StringConstantExpressionAst] }, $true) | ForEach-Object Value)
        $ids.Count | Should -BeGreaterThan 0
        foreach ($m in $ids) { (& (Get-Module AITriad) { param($x) Test-AIModelId $x } $m) | Should -BeTrue }
    }
}
