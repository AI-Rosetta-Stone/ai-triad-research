# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2244, PI D-190 (a): the prod storage account's BLOB diagnostic setting logs reads, writes and deletes to the workspace
# (D-98 had reads off for cost). These tests pin what the PI decided and what keeps the change safe: reads ON for the blob
# service only, no file-service logging, the setting's existing NAME kept (a new name would run beside the old setting and
# log every write twice), the workspace as the only destination, and no secret in it.
Describe 'main.bicep blob diagnostic setting (t/2244, D-190)' {
    BeforeAll {
        $root = Split-Path $PSScriptRoot -Parent
        $script:Bicep = Get-Content -LiteralPath (Join-Path $root 'deploy' 'azure' 'main.bicep') -Raw
        $m = [regex]::Match($script:Bicep, "resource blobDiagnostics 'Microsoft\.Insights/diagnosticSettings@[0-9a-z-]+' = \{(?<body>.*?)\n\}", 'Singleline')
        $script:Block = $m.Groups['body'].Value
    }

    It 'declares the blob diagnostic setting once, scoped to the blob service, with its existing name' {
        ([regex]::Matches($script:Bicep, "resource blobDiagnostics '")).Count | Should -Be 1
        $script:Block | Should -Match 'scope: blobService\s'
        $script:Block | Should -Match "name: 'blob-write-delete-logs'"
    }

    It 'logs StorageRead, StorageWrite and StorageDelete, each enabled, and nothing else' {
        $cats = @([regex]::Matches($script:Block, "\{ category: '(?<c>[A-Za-z]+)', enabled: (?<e>true|false) \}") | ForEach-Object { "$($_.Groups['c'].Value)=$($_.Groups['e'].Value)" })
        ($cats | Sort-Object) -join ',' | Should -Be 'StorageDelete=true,StorageRead=true,StorageWrite=true'
    }

    It 'sends to the workspace only (Dedicated tables), with no storage account, event hub or key in it' {
        $script:Block | Should -Match 'workspaceId: logAnalytics\.id'
        $script:Block | Should -Match "logAnalyticsDestinationType: 'Dedicated'"
        $script:Block | Should -Not -Match '(?i)storageAccountId|eventHub|serviceBusRule|key|sas|secret|password'
    }

    It 'adds no diagnostic setting for the FILE service (D-190: blob reads only)' {
        $script:Bicep | Should -Not -Match "(?s)diagnosticSettings@[0-9a-z-]+' = \{\s*scope: (fileService|[A-Za-z]*[Ff]ileServices?)\b"
        $script:Bicep | Should -Not -Match 'StorageFileLogs'
    }
}
