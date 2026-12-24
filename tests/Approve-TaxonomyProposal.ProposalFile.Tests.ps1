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

    It 'refuses a file reached through a link BEFORE applying anything (t/2075#47)' {
        Mock Invoke-ProposalApply -ModuleName AITriad { throw 'nothing may be applied' }
        $Real = (New-Item -ItemType Directory (Join-Path $script:IsoRoot "real-$([guid]::NewGuid().ToString('N'))")).FullName
        $Link = Join-Path $script:IsoRoot "link-$([guid]::NewGuid().ToString('N'))"
        New-Item -ItemType $(if ($IsWindows) { 'Junction' } else { 'SymbolicLink' }) -Path $Link -Target $Real | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $Real 'p.json'), $script:InputText, [System.Text.UTF8Encoding]::new($false))
        { Approve-TaxonomyProposal -Path (Join-Path $Link 'p.json') -ApproveAll -Confirm:$false 6>$null } | Should -Throw '*passes through a link*'
        Should -Invoke Invoke-ProposalApply -ModuleName AITriad -Times 0 -Exactly
        [System.IO.File]::ReadAllText((Join-Path $Real 'p.json')) | Should -BeExactly $script:InputText
    }

    It 'a -WhatIf preview of a linked file is not refused and applies nothing (Quality p/43#989)' {
        Mock Invoke-ProposalApply -ModuleName AITriad { throw 'nothing may be applied' }
        $Real = (New-Item -ItemType Directory (Join-Path $script:IsoRoot "real-$([guid]::NewGuid().ToString('N'))")).FullName
        $Link = Join-Path $script:IsoRoot "link-$([guid]::NewGuid().ToString('N'))"
        New-Item -ItemType $(if ($IsWindows) { 'Junction' } else { 'SymbolicLink' }) -Path $Link -Target $Real | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $Real 'p.json'), $script:InputText, [System.Text.UTF8Encoding]::new($false))
        { Approve-TaxonomyProposal -Path (Join-Path $Link 'p.json') -ApproveAll -WhatIf 6>$null } | Should -Not -Throw
        [System.IO.File]::ReadAllText((Join-Path $Real 'p.json')) | Should -BeExactly $script:InputText
    }

    It 'refuses another topic''s file, applies nothing and leaves it unchanged (t/2075#47)' {
        Mock Invoke-ProposalApply -ModuleName AITriad { throw 'nothing may be applied' }
        $Other = $script:InputText.Replace('{"generated_at"', '{"topic_id":"other-topic","generated_at"')
        [System.IO.File]::WriteAllText($script:File, $Other, [System.Text.UTF8Encoding]::new($false))
        { Approve-TaxonomyProposal -Path $script:File -Index 0 -Approve -Confirm:$false 6>$null } | Should -Throw "*topic 'other-topic'*"
        Should -Invoke Invoke-ProposalApply -ModuleName AITriad -Times 0 -Exactly
        [System.IO.File]::ReadAllText($script:File) | Should -BeExactly $Other
    }

    It 'a dry run''s summary says what would be approved, not that it was (t/2075#47)' {
        $Out = (Approve-TaxonomyProposal -Path $script:File -ApproveAll -DryRun -Confirm:$false 6>&1 | Out-String)
        $Out | Should -Match 'Dry run: 1 would be approved\. Nothing was applied or recorded\.'
        $Out | Should -Not -Match 'Batch approve complete|1 approved'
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
