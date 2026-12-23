# Tag: taxonomy (t/2075 step 5)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# The bytes of the proposal file Approve-TaxonomyProposal rewrites, pinned before that write moves to RosettaStone (PA t/2075#38 condition 2).

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    # ISO date, non-ASCII text and a 1.0: the shapes a plain round trip changes.
    $script:InputText = '{"generated_at":"2026-12-01T05:06:07Z","note":"café — 東京","proposals":[{"action":"NEW","suggested_id":"acc-beliefs-999","pov":"accelerationist","category":"Beliefs","label":"Żółć","weight":1.0}]}'

    function script:Get-ExpectedText([string]$Status) {
        $lines = @(
            '{'
            '  "generated_at": "2026-12-01T05:06:07Z",'
            '  "note": "café — 東京",'
            '  "proposals": ['
            '    {'
            '      "action": "NEW",'
            '      "suggested_id": "acc-beliefs-999",'
            '      "pov": "accelerationist",'
            '      "category": "Beliefs",'
            '      "label": "Żółć",'
            '      "weight": 1.0,'
            "      `"status`": `"$Status`""
            '    }'
            '  ]'
            '}'
        )
        ($lines -join "`n") + "`n"   # LF on Windows too, with a trailing newline
    }
}

AfterAll { Exit-IsolatedDataRoot }

Describe 'Approve-TaxonomyProposal: the proposal file it writes (t/2075#38)' -Tag 'taxonomy' {
    BeforeEach {
        $script:File = Join-Path $TestDrive "$([guid]::NewGuid().ToString('N')).json"
        [System.IO.File]::WriteAllText($script:File, $script:InputText, [System.Text.UTF8Encoding]::new($false))
    }

    It '<Name> writes these bytes' -ForEach @(
        @{ Name = 'approve'; Succeeds = $true; Decide = @{ Approve = $true }; Status = 'approved' }
        @{ Name = 'a failed apply'; Succeeds = $false; Decide = @{ Approve = $true }; Status = 'failed' }
        @{ Name = 'reject'; Succeeds = $true; Decide = @{ Reject = $true }; Status = 'rejected' }
    ) {
        $global:ApplySucceeds = $Succeeds
        Mock Invoke-ProposalApply -ModuleName AITriad { [pscustomobject]@{ Success = $global:ApplySucceeds; Error = 'boom' } }
        Approve-TaxonomyProposal -Path $script:File -Index 0 @Decide -Confirm:$false 6>$null
        $expected = [System.Text.UTF8Encoding]::new($false).GetBytes((Get-ExpectedText $Status))
        [Convert]::ToHexString([System.IO.File]::ReadAllBytes($script:File)) | Should -BeExactly ([Convert]::ToHexString($expected))
    }

    It 'a dry run of <Name> leaves the file byte for byte as it was (t/2075#38 condition 4)' -ForEach @(
        @{ Name = 'approve'; Decide = @{ Approve = $true } }
        @{ Name = 'reject'; Decide = @{ Reject = $true } }
        @{ Name = 'approve all'; Decide = @{ ApproveAll = $true } }
    ) {
        Mock Invoke-ProposalApply -ModuleName AITriad { throw 'a dry run must not apply' }
        $before = [Convert]::ToHexString([System.IO.File]::ReadAllBytes($script:File))
        if ($Decide.ContainsKey('ApproveAll')) { Approve-TaxonomyProposal -Path $script:File @Decide -DryRun -Confirm:$false 6>$null }
        else { Approve-TaxonomyProposal -Path $script:File -Index 0 @Decide -DryRun -Confirm:$false 6>$null }
        [Convert]::ToHexString([System.IO.File]::ReadAllBytes($script:File)) | Should -BeExactly $before
    }
}
