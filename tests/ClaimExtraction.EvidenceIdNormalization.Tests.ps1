# Tag: ingestion (t/1358, t/1359#7)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Evidence-id normalization in the r5 extractor (TL t/1359#7): a local model writes '[s1]' for 's1'. One pair of surrounding square brackets and the
    whitespace around it are stripped, and the id is accepted only when the result exactly equals an id of the window; everything else is unchanged and
    dropped as before. A WARN carries the per-call count. A stub model returns each form; no spend.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    # a window that OWNS s2 and s3 and shows s1 as context; the model's reply is the one given
    function script:RunWindow([string]$Reply) {
        & (Get-Module AITriad) { param($reply)
            $segs = @(
                [pscustomobject]@{ id = 's1'; kind = 'sentence'; text = 'Context sentence before the window.'; heading_path = 'H'; eligible = $true },
                [pscustomobject]@{ id = 's2'; kind = 'sentence'; text = 'Reminders cut missed visits in a trial.'; heading_path = 'H'; eligible = $true },
                [pscustomobject]@{ id = 's3'; kind = 'sentence'; text = 'The trial did not measure overtime.'; heading_path = 'H'; eligible = $true })
            $win = [pscustomobject]@{ index = 0; heading_path = 'H'; owned = @('s2', 's3'); context_before = @('s1'); context_after = @(); table_header = $null; table_caption = $null }
            $inv = { param($p, $sy, $sc) [pscustomobject]@{ Text = $reply; FinishedByLength = $false } }.GetNewClosure()
            $w = $null
            $res = Invoke-ClaimWindowExtraction -Window $win -Segments $segs -Invoke $inv -WarningVariable w -WarningAction SilentlyContinue
            [pscustomobject]@{ Claims = @($res.Claims); Log = @($res.Log); Warnings = @($w | ForEach-Object { [string]$_ }) }
        } $Reply
    }
    function script:Reply($es) { (@{ claims = @(@{ p = 'A claim.'; e = @($es); t = 'emp' }) } | ConvertTo-Json -Depth 5 -Compress) }
}

Describe 'ConvertTo-ClaimWindowEvidenceIds / Invoke-ClaimWindowExtraction (t/1359#7)' -Tag 'ingestion' {
    It 'accepts a bracketed OWNED id as the owned id, and warns with the count' {
        $r = RunWindow (Reply @('[s2]'))
        $r.Claims.Count | Should -Be 1
        @($r.Claims[0].evidence) | Should -Be @('s2')
        ($r.Warnings -join ' ') | Should -Match 'normalized 1 bracketed evidence id'
        ($r.Log -join ' ') | Should -Match 'evidence_ids_normalized: 1 in the extraction reply'
    }
    It 'still drops a claim whose only id is a bracketed CONTEXT id (normalized to s1, which the window does not own)' {
        $r = RunWindow (Reply @('[s1]'))
        $r.Claims.Count | Should -Be 0
        ($r.Log -join ' ') | Should -Match 'claim_dropped_no_owned_evidence'
    }
    It 'drops a claim whose bracketed id is not in the window at all' {
        $r = RunWindow (Reply @('[s99]'))
        $r.Claims.Count | Should -Be 0
        ($r.Log -join ' ') | Should -Match 'claim_dropped_no_owned_evidence'
        ($r.Warnings -join ' ') | Should -Not -Match 'normalized'
    }
    It 'leaves nested or partial brackets unchanged (and so dropped)' {
        foreach ($bad in '[[s2]]', '[s2', 's2]', '[ [s2] ]', '[s2][s3]', '[]', '[s2] x') {
            $r = RunWindow (Reply @($bad))
            $r.Claims.Count | Should -Be 0 -Because "form $bad"
            ($r.Warnings -join ' ') | Should -Not -Match 'normalized' -Because "form $bad"
        }
    }
    It 'strips whitespace around the pair and inside it, counts every normalized id, and keeps an exact id as it is' {
        $r = RunWindow (Reply @(' [ s2 ] ', '[s3]', 's2'))
        $r.Claims.Count | Should -Be 1
        @($r.Claims[0].evidence) | Should -Be @('s2', 's3', 's2')
        ($r.Warnings -join ' ') | Should -Match 'normalized 2 bracketed evidence id'
        $e = RunWindow (Reply @('s2'))
        $e.Claims.Count | Should -Be 1; ($e.Warnings -join ' ') | Should -Not -Match 'normalized'
    }
    It 'a mixed list normalizes the id it can and leaves the unknown one: the claim then fails its hard check, and a repair reply without an action (a model answering with claims JSON) is unparsable, not a crash' {
        $r = RunWindow (Reply @('[s2]', '[s99]'))
        $r.Claims.Count | Should -Be 1
        $r.Claims[0].status | Should -Be 'rejected'
        @($r.Claims[0].evidence) | Should -Be @('s2', '[s99]')
        ($r.Log -join ' ') | Should -Match 'repair_unparsable'
    }
}
