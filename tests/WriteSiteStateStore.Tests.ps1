# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# deploy/azure/Write-SiteStateStore.ps1 (t/2428, Security's ruling t/2428#2): the one writer of the three operator-provisioned
# site-state stores. Every az and HTTP call goes through Invoke-GrantAz / Invoke-GrantHttp, which these tests replace; nothing
# here touches Azure. The tests pin the safety properties: a stale request is refused, the write is conditional, the read-back is
# compared, a canary never changes the hash, and no content or entry is ever printed.
Describe 'Write-SiteStateStore.ps1' {
    BeforeAll {
        $root = Split-Path $PSScriptRoot -Parent
        $script:ScriptPath = Join-Path $root 'deploy' 'azure' 'Write-SiteStateStore.ps1'
        . $script:ScriptPath -Environment staging -Store proxy-tiers -Phase blob-only -ExpectedSha256 ABSENT
        function Invoke-GrantHttp { param([string] $Uri, [string] $Method, [hashtable] $Headers, $Body) & $script:Handler $Uri $Method $Headers $Body }
        $script:Uri = 'https://a.blob.core.windows.net/staging-user-content/site-state/proxy-tiers.json'
        $script:Old = [System.Text.Encoding]::UTF8.GetBytes('{"tiers":["a","b"]}')
        $script:New = [System.Text.Encoding]::UTF8.GetBytes('{"tiers":["a","b","c"]}')
        $script:OldSha = Get-Sha256Hex $script:Old
        $script:NewSha = Get-Sha256Hex $script:New
        # A fake blob: GET returns its bytes and ETag; PUT replaces them when the If-Match / If-None-Match header allows.
        function New-FakeBlob([byte[]] $Initial) {
            $script:blob = @{ Bytes = $Initial; Etag = '"v1"'; Puts = @() }
            $script:Handler = {
                param([string] $Uri, [string] $Method, [hashtable] $Headers, $Body)
                if ($Method -eq 'Get') {
                    if ($null -eq $script:blob.Bytes) { return [pscustomobject]@{ StatusCode = 404; Headers = @{}; Content = '' } }
                    return [pscustomobject]@{ StatusCode = 200; Headers = @{ ETag = $script:blob.Etag }; Content = [System.Text.Encoding]::UTF8.GetString($script:blob.Bytes) }
                }
                $script:blob.Puts += , @{ IfMatch = $Headers['If-Match']; IfNone = $Headers['If-None-Match'] }
                if ($Headers.ContainsKey('If-Match') -and $Headers['If-Match'] -ne $script:blob.Etag) { return [pscustomobject]@{ StatusCode = 412 } }
                if ($Headers.ContainsKey('If-None-Match') -and $null -ne $script:blob.Bytes) { return [pscustomobject]@{ StatusCode = 409 } }
                $script:blob.Bytes = [byte[]]$Body; $script:Seen = $Body; $script:blob.Etag = '"v2"'
                return [pscustomobject]@{ StatusCode = 201 }
            }
        }
    }

    Context 'the conditional write' {
        It 'refuses a stale request: the current hash is not the one the request named, and nothing is written' {
            New-FakeBlob $script:Old
            { Invoke-ConditionalStoreWrite -BlobUri $script:Uri -Token t -Expected ('0' * 64) -NewBytes $script:New } | Should -Throw '*refused, nothing written*'
            $script:blob.Puts | Should -HaveCount 0
        }

        It 'writes with If-Match on the ETag it read, reads back, and returns the before and after hashes and the entry count' {
            New-FakeBlob $script:Old
            $r = Invoke-ConditionalStoreWrite -BlobUri $script:Uri -Token t -Expected $script:OldSha -NewBytes $script:New
            $r.Before | Should -Be $script:OldSha
            $r.After | Should -Be $script:NewSha
            $r.Entries | Should -Be 1
            $script:blob.Puts | Should -HaveCount 1
            $script:blob.Puts[0].IfMatch | Should -Be '"v1"'
        }

        It 'a concurrent change (412) is an error, never a forced overwrite' {
            New-FakeBlob $script:Old
            $script:blob.Etag = '"v1"'
            $script:Handler = {
                param([string] $Uri, [string] $Method, [hashtable] $Headers, $Body)
                if ($Method -eq 'Get') { return [pscustomobject]@{ StatusCode = 200; Headers = @{ ETag = '"v1"' }; Content = '{"tiers":["a","b"]}' } }
                return [pscustomobject]@{ StatusCode = 412 }
            }
            { Invoke-ConditionalStoreWrite -BlobUri $script:Uri -Token t -Expected $script:OldSha -NewBytes $script:New } | Should -Throw '*not 201*'
        }

        It 'ABSENT creates with If-None-Match and refuses when the blob already exists' {
            New-FakeBlob $null
            $r = Invoke-ConditionalStoreWrite -BlobUri $script:Uri -Token t -Expected ABSENT -NewBytes $script:New
            $r.Before | Should -Be 'ABSENT'
            $script:blob.Puts[0].IfNone | Should -Be '*'
            New-FakeBlob $script:Old
            { Invoke-ConditionalStoreWrite -BlobUri $script:Uri -Token t -Expected ABSENT -NewBytes $script:New } | Should -Throw '*expected it absent*'
            New-FakeBlob $null
            { Invoke-ConditionalStoreWrite -BlobUri $script:Uri -Token t -Expected $script:OldSha -NewBytes $script:New } | Should -Throw '*does not exist*'
        }

        It 'a read-back that does not hash to what was sent is an error (the write is not verified)' {
            $script:Handler = {
                param([string] $Uri, [string] $Method, [hashtable] $Headers, $Body)
                if ($Method -eq 'Put') { return [pscustomobject]@{ StatusCode = 201 } }
                return [pscustomobject]@{ StatusCode = 200; Headers = @{ ETag = '"v1"' }; Content = '{"tiers":["a","b"]}' }   # the old bytes come back
            }
            { Invoke-ConditionalStoreWrite -BlobUri $script:Uri -Token t -Expected $script:OldSha -NewBytes $script:New } | Should -Throw '*NOT verified*'
        }
    }

    Context 'bytes, not strings (Security, #7803)' {
        It 'a canary on a NON-UTF-8 existing blob rewrites the exact bytes and the read-back matches' {
            $odd = [byte[]](0x7B, 0x22, 0xE9, 0x22, 0x3A, 0x31, 0x7D)   # {"é":1} in Latin-1: not valid UTF-8
            New-FakeBlob $odd
            function Invoke-GrantHttp {
                param([string] $Uri, [string] $Method, [hashtable] $Headers, $Body)
                if ($Method -eq 'Get') { $ms = [System.IO.MemoryStream]::new($script:blob.Bytes); return [pscustomobject]@{ StatusCode = 200; Headers = @{ ETag = $script:blob.Etag }; RawContentStream = $ms } }
                $script:Seen = $Body; $script:blob.Bytes = [byte[]]$Body; return [pscustomobject]@{ StatusCode = 201 }
            }
            $sha = Get-Sha256Hex $odd
            $r = Invoke-ConditionalStoreWrite -BlobUri $script:Uri -Token t -Expected $sha -NewBytes @() -Canary
            $r.After | Should -Be $sha
            ,$script:Seen | Should -BeOfType [byte[]]
            (Get-Sha256Hex ([byte[]]$script:Seen)) | Should -Be $sha
        }
    }

    Context 'the phase gate, the content file and the validator (Security, #7803)' {
        It 'only the blob-only phase runs: dual and file-only are refused in every environment' {
            { Assert-PhaseAllowed -PhaseName 'blob-only' -EnvironmentName 'prod' } | Should -Not -Throw
            { Assert-PhaseAllowed -PhaseName 'blob-only' -EnvironmentName 'staging' } | Should -Not -Throw
            foreach ($p in 'dual', 'file-only') { foreach ($e in 'prod', 'staging') { { Assert-PhaseAllowed -PhaseName $p -EnvironmentName $e } | Should -Throw '*FILE side*' } }
        }

        # The script is run by the operator on Windows (%LOCALAPPDATA%, backslash paths); CI's Linux shards cannot exercise the path check.
        It 'the content file must sit in the private state-change folder, never in the repo, a worktree or C:\tmp' -Skip:(-not $IsWindows) {
            $allowed = Join-Path $TestDrive 'aitriad\state-change'
            $repo = Join-Path $TestDrive 'repo'
            { Assert-ContentFileLocation -FilePath (Join-Path $allowed 'x.json') -AllowedRoot $allowed -RepoRoot $repo } | Should -Not -Throw
            { Assert-ContentFileLocation -FilePath (Join-Path $repo 'x.json') -AllowedRoot $allowed -RepoRoot $repo } | Should -Throw '*inside*'
            { Assert-ContentFileLocation -FilePath 'C:\tmp\x.json' -AllowedRoot $allowed -RepoRoot $repo } | Should -Throw '*inside*'
            { Assert-ContentFileLocation -FilePath (Join-Path $TestDrive 'elsewhere\x.json') -AllowedRoot $allowed -RepoRoot $repo } | Should -Throw '*must be under*'
            { Assert-ContentFileLocation -FilePath (Join-Path $allowed '..\x.json') -AllowedRoot $allowed -RepoRoot $repo } | Should -Throw '*must be under*'
        }

        It 'no validator, no write: a missing validator script is a refusal' {
            { Invoke-StateValidator -RepoRoot $TestDrive -StoreName proxy-tiers -FilePath (Join-Path $TestDrive 'f.json') } | Should -Throw '*does not exist*'
        }
    }

    Context 'the canary' {
        It 'writes the SAME bytes it read: the hash is unchanged and a new version is the only effect' {
            New-FakeBlob $script:Old
            $r = Invoke-ConditionalStoreWrite -BlobUri $script:Uri -Token t -Expected $script:OldSha -NewBytes @() -Canary
            $r.Before | Should -Be $r.After
            $r.After | Should -Be $script:OldSha
            $script:blob.Puts | Should -HaveCount 1
        }

        It 'a canary on an absent blob is refused' {
            New-FakeBlob $null
            { Invoke-ConditionalStoreWrite -BlobUri $script:Uri -Token t -Expected ABSENT -NewBytes @() -Canary } | Should -Throw '*needs an existing blob*'
        }
    }

    Context 'the grant window' {
        It 'the capability probe passes only on PUT 201 then DELETE 202 inside site-state/' {
            $script:uris = @()
            $script:codes = @(201, 202)
            $script:Handler = { param([string] $Uri, [string] $Method, [hashtable] $Headers, $Body) $script:uris += $Uri; $c = $script:codes[0]; $script:codes = @($script:codes | Select-Object -Skip 1); [pscustomobject]@{ StatusCode = $c } }
            Test-StateWriteCapability -AccountName a -ContainerName staging-user-content -Token t | Should -BeTrue
            $script:uris[0] | Should -Match '/staging-user-content/site-state/_writer-probe/'
            $script:codes = @(403, 202); Test-StateWriteCapability -AccountName a -ContainerName staging-user-content -Token t | Should -BeFalse
            $script:codes = @(201, 500); Test-StateWriteCapability -AccountName a -ContainerName staging-user-content -Token t | Should -BeFalse
        }

        It 'maps the environment to its own container only' {
            Get-StoreContainer 'prod' | Should -Be 'user-content'
            Get-StoreContainer 'staging' | Should -Be 'staging-user-content'
        }
    }

    Context 'the script text' {
        BeforeAll { $script:Text = Get-Content -LiteralPath $script:ScriptPath -Raw }

        It 'the ABAC condition limits read, write and delete of blobs to site-state/, and the script calls it defence in depth' {
            $script:Text | Should -Match "StringStartsWith 'site-state/'"
            foreach ($a in 'read', 'write', 'delete', 'add/action', 'move/action', 'tags/write') { $script:Text | Should -Match "containers/blobs/$a'" }
            $script:Text | Should -Match 'DEFENCE IN DEPTH ONLY'
        }

        It 'checks for a standing grant BEFORE it creates anything, marks the grant made BEFORE the create, and removes it in a finally' {
            $guard = $script:Text.IndexOf('Assert-NoStandingGrant -RowsBefore $rowsBefore')
            $create = $script:Text.IndexOf("'role', 'assignment', 'create'")
            $guard | Should -BeGreaterThan -1
            $create | Should -BeGreaterThan -1
            $guard | Should -BeLessThan $create
            $script:Text | Should -Match '(?s)\$made = \$true[^\n]*\n\s*\$c = Invoke-GrantAz @\(''role'', ''assignment'', ''create'''
            $script:Text | Should -Match '(?s)finally \{\s*if \(\$made\) \{\s*\$null = Remove-GrantUntilGone'
        }

        It 'prints only hashes and counts: the content, an entry or the content file name is never written to the host' {
            $hostLines = [regex]::Matches($script:Text, '(?m)^\s*Write-Host .*$') | ForEach-Object Value
            foreach ($l in $hostLines) {
                $l | Should -Not -Match '\$text\b|\$newBytes|\$send|\$ContentFile|\$curBytes|\$backBytes'
            }
            $script:Text | Should -Match 'sha256-before=\{3\} sha256-after=\{4\} entries=\{5\}'
        }

        It 'never uses az storage blob download, never a JMESPath length() call, and never stores a path in $p' {
            $script:Text | Should -Not -Match 'blob download'
            $script:Text | Should -Not -Match "--query', 'length"
            $script:Text | Should -Not -Match '(?m)^\s*\$p\s*='
        }

        It 'every HTTP call has a timeout (a hung call would hold the grant), and the content file is hashed before and after the validator' {
            $script:Text | Should -Match 'TimeoutSec = 45'
            $script:Text | Should -Match 'hashBeforeValidator'
            $script:Text | Should -Match 'changed while the validator ran'
        }

        It 'documents the manual recovery for a disagreement between the ticket chain and the blob, and the staging rollback rehearsal' {
            $script:Text | Should -Match "IF THE TICKET'S HASH CHAIN AND THE BLOB DISAGREE"
            $script:Text | Should -Match 'rehearsed on staging BEFORE any prod write'
        }
        It 'accepts only the three stores and only the two environments' {
            $script:Text | Should -Match "ValidateSet\('authorized-users', 'role-records', 'proxy-tiers'\)"
            $script:Text | Should -Match "ValidateSet\('prod', 'staging'\)"
            $script:Text | Should -Match "ValidatePattern\('\^\(ABSENT\|\[0-9a-f\]\{64\}\)\$'\)"
        }
    }
}
