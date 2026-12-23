# Tag: unit (t/2075, platform separation phase 7; TL p/37#1376)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Pins the non-test callers of Write-RSPackTextFile and Save-RSCampDocument to an allow-list, and requires each allowed caller to assert Assert-DataWriteAllowed first.
.DESCRIPTION
    RosettaStone's pack writer never calls AITriad, so it cannot run the data-tree sweep guard (Assert-DataWriteAllowed) itself: the CALLER must (the writer's help says so).
    A new caller that forgets the assert would write data-of-record files with no guard and no test failing. This file makes that a failing test:
      1. every non-comment use of Write-RSPackTextFile under scripts/ (outside its own definition file) is in $AllowedCallers;
      2. in each allowed caller, an Assert-DataWriteAllowed call appears BEFORE the first Write-RSPackTextFile use.
    Add a caller here only together with the assert and a test that the assert refuses first (Approve-TaxonomyProposal's move, t/2075, is the first expected one).
#>

BeforeAll {
    $script:Root = Join-Path $PSScriptRoot '..' 'scripts'
    $script:DefinitionFile = 'Resolve-RSPackPath.ps1'
    # Repo-relative paths (forward slashes) of files allowed to call a writer, each asserting first.
    $script:AllowedCallers = @('scripts/AITriad/Private/Invoke-ProposalApply.ps1', 'scripts/AITriad/Public/Approve-TaxonomyProposal.ps1')
    # The platform's own writing command: it calls the file writer and, never calling AITriad, leaves the guard to its callers (scanned below).
    $script:PlatformWriter = 'RSCampDocument.ps1', 'RSProposalDecision.ps1'

    # Lines of one file that USE the writer: not comment-only lines, not the 'function Write-RSPackTextFile' definition line.
    function script:Get-WriterUse([string[]]$Lines) {
        for ($i = 0; $i -lt $Lines.Count; $i++) {
            $t = $Lines[$i].TrimStart()
            if ($t.StartsWith('#')) { continue }
            if ($Lines[$i] -match '(?i)\bfunction\s+(Write-RSPackTextFile|Save-RSCampDocument|Save-RSProposalFile)\b') { continue }
            if ($Lines[$i] -match '\bWrite-RSPackTextFile\b|\bSave-RSCampDocument\s+-|\\Save-RSCampDocument\b|\bSave-RSProposalFile\s+-|\\Save-RSProposalFile\b') { $i + 1 }
        }
    }
    function script:Get-AssertBeforeWriter([string[]]$Lines) {
        $uses = @(Get-WriterUse $Lines)
        if ($uses.Count -eq 0) { return $true }
        $first = $uses[0] - 1
        for ($i = 0; $i -lt $first; $i++) {
            if ($Lines[$i].TrimStart().StartsWith('#')) { continue }
            if ($Lines[$i] -match '\bAssert-DataWriteAllowed\b') { return $true }
        }
        $false
    }
}

Describe 'Write-RSPackTextFile callers (t/2075)' -Tag 'unit' {
    It 'every non-test caller is on the allow-list' {
        $files = Get-ChildItem -LiteralPath $script:Root -Recurse -File -Include *.ps1, *.psm1 |
            Where-Object { $_.Name -ne $script:DefinitionFile -and $_.Name -notin $script:PlatformWriter -and $_.FullName -notmatch '[\/](Tests?)[\/]' -and $_.Name -notmatch '\.Tests\.ps1$' }
        $callers = foreach ($f in $files) {
            if ($f.Name -ne 'RosettaStone.psm1' -and @(Get-WriterUse (Get-Content -LiteralPath $f.FullName)).Count -gt 0) {
                $rel = $f.FullName.Substring((Resolve-Path (Join-Path $script:Root '..')).Path.Length + 1) -replace '\\', '/'
                $rel
            }
        }
        $unlisted = @($callers | Where-Object { $_ -notin $script:AllowedCallers })
        $unlisted | Should -BeNullOrEmpty -Because "Write-RSPackTextFile must be called only from a wrapper that asserts Assert-DataWriteAllowed first: add the file to AllowedCallers in tests/RosettaStone.WriterCallers.Tests.ps1 together with the assert (t/2075). Unlisted: $($unlisted -join ', ')"
    }

    It 'every allowed caller asserts Assert-DataWriteAllowed before its first use of the writer' {
        foreach ($rel in $script:AllowedCallers) {
            $path = Join-Path $script:Root '..' $rel
            $path | Should -Exist -Because "allowed caller $rel"
            Get-AssertBeforeWriter (Get-Content -LiteralPath $path) | Should -BeTrue -Because "$rel must call Assert-DataWriteAllowed before Write-RSPackTextFile"
        }
    }

    It 'the scanner itself: finds a use, ignores comments and the definition, and sees an assert only when it comes first' {
        @(Get-WriterUse @('# calls Write-RSPackTextFile', 'function Write-RSPackTextFile {', '    Write-RSPackTextFile -PackRoot $p')) | Should -Be @(3)
        Get-AssertBeforeWriter @('Assert-DataWriteAllowed -Path $p', 'Write-RSPackTextFile -PackRoot $p') | Should -BeTrue
        Get-AssertBeforeWriter @('Write-RSPackTextFile -PackRoot $p', 'Assert-DataWriteAllowed -Path $p') | Should -BeFalse
        Get-AssertBeforeWriter @('# Assert-DataWriteAllowed (comment only)', 'Write-RSPackTextFile -PackRoot $p') | Should -BeFalse
        Get-AssertBeforeWriter @('Write-Host hi') | Should -BeTrue
    }
}
