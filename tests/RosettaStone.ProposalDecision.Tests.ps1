# Tag: unit (t/2075 step 5; PA t/2075#38)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psm1') -Force
    $script:Manifest = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a' 'topic.json') | ConvertFrom-Json -AsHashtable
    $script:Root = Join-Path $TestDrive 'pack'
    $null = New-Item -ItemType Directory -Path $script:Root -Force
    $script:Ctx = New-RSTopicContext -Manifest $script:Manifest -DataRoot $script:Root -PackRoot $script:Root
    $script:Topic = $script:Ctx.TopicId

    function script:New-Doc([hashtable]$Extra = @{}) {
        $d = [ordered]@{ proposals = @([pscustomobject]@{ action = 'NEW'; suggested_id = 'x-1' }) }
        foreach ($k in $Extra.Keys) { $d[$k] = $Extra[$k] }
        [pscustomobject]$d
    }
}

Describe 'Set-RSProposalDecision' -Tag 'unit' {
    It '<Name> records <Status>' -ForEach @(
        @{ Name = 'an applied approval'; Decision = 'Approve'; Succeeds = $true; Status = 'approved' }
        @{ Name = 'a failed apply'; Decision = 'Approve'; Succeeds = $false; Status = 'failed' }
        @{ Name = 'a rejection'; Decision = 'Reject'; Succeeds = $true; Status = 'rejected' }
    ) {
        $doc = New-Doc @{ topic_id = $script:Topic }
        $global:RsDecide = $Succeeds
        $r = Set-RSProposalDecision -TopicContext $script:Ctx -Document $doc -Index 0 -Decision $Decision -Apply { param($p) [pscustomobject]@{ Success = $global:RsDecide; Error = 'boom' } }
        $doc.proposals[0].status | Should -Be $Status
        $r.Status | Should -Be $Status
        $r.Success | Should -Be $Succeeds
    }

    It 'a dry run neither applies nor records' {
        $doc = New-Doc @{ topic_id = $script:Topic }
        $r = Set-RSProposalDecision -TopicContext $script:Ctx -Document $doc -Index 0 -Decision Approve -DryRun -Apply { throw 'applied in a dry run' }
        $r.Status | Should -BeNullOrEmpty
        $doc.proposals[0].PSObject.Properties['status'] | Should -BeNullOrEmpty
    }

    It 'refuses a document of <Name> and applies nothing' -ForEach @(
        @{ Name = 'another topic'; Extra = @{ topic_id = 'someone-else' }; Shown = 'someone-else' }
        @{ Name = 'no topic, which is the AI topic'; Extra = @{}; Shown = 'ai-policy' }
    ) {
        $doc = New-Doc $Extra
        { Set-RSProposalDecision -TopicContext $script:Ctx -Document $doc -Index 0 -Decision Approve -Apply { throw 'applied' } } | Should -Throw -ExpectedMessage "*'$Shown'*"
        $doc.proposals[0].PSObject.Properties['status'] | Should -BeNullOrEmpty
    }
}

Describe 'Save-RSProposalFile' -Tag 'unit' {
    It 'rewrites an existing file <Name> the pack' -ForEach @(@{ Name = 'inside'; Inside = $true }, @{ Name = 'outside'; Inside = $false }) {
        $path = Join-Path $(if ($Inside) { $script:Root } else { $TestDrive }) 'proposal.json'
        Set-Content -LiteralPath $path -Value 'old'
        Save-RSProposalFile -TopicContext $script:Ctx -Path $path -Document (New-Doc) | Should -Not -BeNullOrEmpty
        $text = [System.IO.File]::ReadAllText($path)
        $text | Should -Match '"suggested_id": "x-1"'
        $text | Should -Not -Match "`r"
        $text.EndsWith("}`n") | Should -BeTrue
        @(Get-ChildItem -LiteralPath (Split-Path $path) -Filter '*.tmp' -Force) | Should -BeNullOrEmpty
    }

    It 'never creates a file' {
        $path = Join-Path $TestDrive 'absent.json'
        { Save-RSProposalFile -TopicContext $script:Ctx -Path $path -Document (New-Doc) } | Should -Throw -ExpectedMessage '*existing file*'
        $path | Should -Not -Exist
    }
}
