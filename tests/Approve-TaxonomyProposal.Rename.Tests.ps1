# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Approve-TaxonomyProposal rename (t/3384)' -Tag 'taxonomy','topic' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
        $script:IsoRoot = Enter-IsolatedDataRoot
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    }
    AfterAll { Exit-IsolatedDataRoot }

    BeforeEach {
        $script:File = Join-Path $TestDrive 'proposal.json'
        $script:Description = 'Original description that must not change.'
        @{ proposals = @(
            [ordered]@{ action = 'NEW'; suggested_id = 'acc-beliefs-999'; pov = 'accelerationist'; category = 'Beliefs'; label = 'One-sided title'; description = $script:Description; rationale = 'rename test' },
            [ordered]@{ action = 'NEW'; suggested_id = 'acc-beliefs-998'; pov = 'accelerationist'; category = 'Beliefs'; label = 'Other title'; description = 'other'; rationale = 'other' }
        ) } | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $script:File -Encoding utf8NoBOM
        $tax = Join-Path $script:IsoRoot 'taxonomy' 'Origin'
        New-Item -ItemType Directory -Path $tax -Force | Out-Null
        @{ nodes = @(@{ id = 'acc-beliefs-001'; label = 'Existing title'; category = 'Beliefs' }) } |
            ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $tax 'accelerationist.json')
        foreach ($name in 'safetyist.json', 'skeptic.json', 'situations.json') {
            @{ nodes = @() } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $tax $name)
        }
        $script:ApplyCalls = [System.Collections.Generic.List[object]]::new()
        $script:SavedDocs = [System.Collections.Generic.List[object]]::new()
        Mock Invoke-ProposalApply -ModuleName AITriad {
            $script:ApplyCalls.Add($Proposal)
            [pscustomobject]@{ Success = $true; Error = $null; PovTagReview = @() }
        }
        Mock RosettaStone\Save-RSProposalFile -ModuleName AITriad {
            $script:SavedDocs.Add($Document)
        }
    }

    It 'renames with -Index -Approve, keeps the draft title and leaves description alone' {
        Approve-TaxonomyProposal -Path $script:File -Index 0 -Approve -Label 'Fairer title' -Confirm:$false 6>$null
        $script:ApplyCalls.Count | Should -Be 1
        $script:ApplyCalls[0].label | Should -Be 'Fairer title'
        $script:ApplyCalls[0].original_label | Should -Be 'One-sided title'
        $script:ApplyCalls[0].description | Should -Be $script:Description
        $doc = $script:SavedDocs[-1]
        $doc.proposals[0].label | Should -Be 'Fairer title'
        $doc.proposals[0].original_label | Should -Be 'One-sided title'
        $doc.proposals[0].description | Should -Be $script:Description
    }

    It 'renames interactively and asks again for a duplicate title' {
        $proposalData = Get-Content -Raw -LiteralPath $script:File | ConvertFrom-Json
        $proposalData.proposals[1] | Add-Member -NotePropertyName status -NotePropertyValue 'rejected' -Force
        $proposalData | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $script:File
        $script:Answers = [System.Collections.Generic.Queue[string]]::new()
        foreach ($answer in 'n', 'Existing title', 'Fairer title', 'a') { $script:Answers.Enqueue($answer) }
        Mock -ModuleName AITriad Read-Host { $script:Answers.Dequeue() }
        Approve-TaxonomyProposal -Path $script:File -Interactive -Confirm:$false 6>$null
        $script:ApplyCalls.Count | Should -Be 1
        $doc = $script:SavedDocs[-1]
        $doc.proposals[0].label | Should -Be 'Fairer title'
        $doc.proposals[0].original_label | Should -Be 'One-sided title'
        $doc.proposals[0].description | Should -Be $script:Description
    }

    It 'renames a MERGE proposal with no drafted label' {
        @{ proposals = @(
            [ordered]@{ action = 'MERGE'; suggested_id = 'acc-beliefs-999'; target_node_id = 'acc-beliefs-001'; pov = 'accelerationist'; description = 'merge without a label'; rationale = 'rename test' }
        ) } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $script:File
        { Approve-TaxonomyProposal -Path $script:File -Index 0 -Approve -Label 'Merged title' -Confirm:$false 6>$null } | Should -Not -Throw
        $doc = $script:SavedDocs[-1]
        $doc.proposals[0].label | Should -Be 'Merged title'
        $doc.proposals[0].original_label | Should -Be ''
    }

    It 'lets the person quit the new-title prompt without changing the idea' {
        $proposalData = Get-Content -Raw -LiteralPath $script:File | ConvertFrom-Json
        $proposalData.proposals[1] | Add-Member -NotePropertyName status -NotePropertyValue 'rejected' -Force
        $proposalData | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $script:File
        $script:Answers = [System.Collections.Generic.Queue[string]]::new()
        foreach ($answer in 'n', 'Q', 's') { $script:Answers.Enqueue($answer) }
        $script:Prompts = [System.Collections.Generic.List[string]]::new()
        Mock -ModuleName AITriad Read-Host {
            param($Prompt)
            $script:Prompts.Add($Prompt)
            $script:Answers.Dequeue()
        }
        $output = Approve-TaxonomyProposal -Path $script:File -Interactive -Confirm:$false 6>&1 | Out-String
        $script:Prompts | Should -Contain '  New title (q keeps the current title)'
        $script:ApplyCalls.Count | Should -Be 0
        $doc = $script:SavedDocs[-1]
        $doc.proposals[0].label | Should -Be 'One-sided title'
        $doc.proposals[0].PSObject.Properties['original_label'] | Should -BeNullOrEmpty
    }

    It 'discards a title changed and then skipped instead of waiting for another decision to save it' {
        $proposalData = Get-Content -Raw -LiteralPath $script:File | ConvertFrom-Json
        $proposalData.proposals[1] | Add-Member -NotePropertyName status -NotePropertyValue 'rejected' -Force
        $proposalData | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $script:File
        $script:Answers = [System.Collections.Generic.Queue[string]]::new()
        foreach ($answer in 'n', 'Fairer title', 's') { $script:Answers.Enqueue($answer) }
        Mock -ModuleName AITriad Read-Host { $script:Answers.Dequeue() }
        $output = Approve-TaxonomyProposal -Path $script:File -Interactive -Confirm:$false 6>&1 | Out-String
        $output | Should -Match 'Rename discarded'
        $script:ApplyCalls.Count | Should -Be 0
        $doc = $script:SavedDocs[-1]
        $doc.proposals[0].label | Should -Be 'One-sided title'
        $doc.proposals[0].PSObject.Properties['original_label'] | Should -BeNullOrEmpty
    }

    It 'undoes a rename when the person quits after approving an earlier idea' {
        $script:Answers = [System.Collections.Generic.Queue[string]]::new()
        foreach ($answer in 'a', 'n', 'Fairer title', 'q') { $script:Answers.Enqueue($answer) }
        Mock -ModuleName AITriad Read-Host { $script:Answers.Dequeue() }
        Approve-TaxonomyProposal -Path $script:File -Interactive -Confirm:$false 6>$null
        $script:ApplyCalls.Count | Should -Be 1
        $doc = $script:SavedDocs[-1]
        $doc.proposals[0].label | Should -Be 'One-sided title'
        $doc.proposals[1].label | Should -Be 'Other title'
        $doc.proposals[1].PSObject.Properties['original_label'] | Should -BeNullOrEmpty
    }

    It 'keeps an earlier saved rename when a later rename is skipped' {
        $proposalData = Get-Content -Raw -LiteralPath $script:File | ConvertFrom-Json
        $proposalData.proposals[0].label = 'Saved rename'
        $proposalData.proposals[0] | Add-Member -NotePropertyName original_label -NotePropertyValue 'First draft' -Force
        $proposalData.proposals[1] | Add-Member -NotePropertyName status -NotePropertyValue 'rejected' -Force
        $proposalData | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $script:File
        $script:Answers = [System.Collections.Generic.Queue[string]]::new()
        foreach ($answer in 'n', 'Another title', 's') { $script:Answers.Enqueue($answer) }
        Mock -ModuleName AITriad Read-Host { $script:Answers.Dequeue() }
        Approve-TaxonomyProposal -Path $script:File -Interactive -Confirm:$false 6>$null
        $script:ApplyCalls.Count | Should -Be 0
        $doc = $script:SavedDocs[-1]
        $doc.proposals[0].label | Should -Be 'Saved rename'
        $doc.proposals[0].original_label | Should -Be 'First draft'
    }

    It 'refuses an empty title, a title over 200 characters and an existing taxonomy label without applying' {
        foreach ($label in ' ', ('x' * 201), 'Existing title') {
            $output = Approve-TaxonomyProposal -Path $script:File -Index 0 -Approve -Label $label -Confirm:$false 6>&1 | Out-String
            $output | Should -Match 'title|Title'
        }
        $script:ApplyCalls.Count | Should -Be 0
    }

    It 'requires -Index -Approve for -Label and writes nothing on a dry run' {
        $before = [System.IO.File]::ReadAllText($script:File)
        $output = Approve-TaxonomyProposal -Path $script:File -Index 0 -Reject -Label 'Fairer title' -Confirm:$false 6>&1 | Out-String
        $output | Should -Match 'requires -Index'
        $output = Approve-TaxonomyProposal -Path $script:File -Index 0 -Approve -Label 'Fairer title' -DryRun -Confirm:$false 6>&1 | Out-String
        $output | Should -Match 'Fairer title'
        [System.IO.File]::ReadAllText($script:File) | Should -Be $before
        $script:ApplyCalls.Count | Should -Be 0
    }
}
