# Tag: unit (t/2934)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Update-EntityMentionIndex reads its own index and rewrites it: an extracted_at it keeps must stay an ISO string.

BeforeAll {
    . (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'ConvertFrom-JsonPreserveShape.ps1')
    . (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'EntityMentionIndexSteps.ps1')

    function script:Get-Kept([string]$Stored) {
        $path = Join-Path $TestDrive "$([guid]::NewGuid().ToString('N')).json"
        Set-Content -LiteralPath $path -Value "{`"last_modified`":`"2026-12-11T03:38:19Z`",`"containers`":{`"summary:a#1`":{`"text_sha256`":`"s`",`"extracted_at`":`"$Stored`",`"mentions`":[{`"entity_ref`":`"ent-1`",`"quote`":`"a`",`"offset`":0,`"discovered_by`":`"alias`"}]}}}"
        $existing = Read-EmiExistingIndex -OutPath $path
        @{ At = Get-EmiReusedExtractedAt -Existing $existing.ById['summary:a#1'] -Sha 's' -Mentions @([ordered]@{ entity_ref = 'ent-1'; quote = 'a'; offset = 0; discovered_by = 'alias' }); Modified = $existing.LastModified }
    }
}

Describe 'the extracted_at Update-EntityMentionIndex keeps' -Tag 'unit' {
    It 'keeps an ISO value and last_modified exactly' {
        $kept = script:Get-Kept '2026-12-11T03:38:18Z'
        $kept.At | Should -BeExactly '2026-12-11T03:38:18Z'
        $kept.Modified | Should -BeExactly '2026-12-11T03:38:19Z'
    }
    It 'restores the ISO form of a value the defect already wrote' {
        (script:Get-Kept '12/11/2026 03:38:18').At | Should -BeExactly '2026-12-11T03:38:18Z'
    }
}
