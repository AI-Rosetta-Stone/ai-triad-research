# Tag: ingestion (t/1271)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Publish-ClaimRunStore (t/1271): claims/v2/<doc> becomes a byte copy of the run store's folder, a replaced run is moved to the archive (never deleted), a failed
    run is never published, an unchanged file is not a freeze target, and the freeze record's hash is the one freeze_record_check.py computes.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:Put([string]$Path, [string]$Text) { New-Item -ItemType Directory -Force -Path (Split-Path $Path -Parent) | Out-Null; [System.IO.File]::WriteAllBytes($Path, [System.Text.UTF8Encoding]::new($false).GetBytes($Text)) }
    function script:Doc([string]$Store, [string]$Doc, [string]$Run, [bool]$Passed = $true) {
        script:Put (Join-Path $Store "$Doc/current.json") ('{"run_id":"' + $Run + '"}' + "`n")
        script:Put (Join-Path $Store "$Doc/runs/$Run/manifest.json") ('{"run_id":"' + $Run + '","checks":{"passed":' + $Passed.ToString().ToLower() + '}}' + "`n")
        script:Put (Join-Path $Store "$Doc/runs/$Run/claims.jsonl") ('{"claim_id":"' + $Doc + '@a#0","é":"unicode kept"}' + "`n")
    }
}

Describe 'Publish-ClaimRunStore' -Tag 'ingestion' {
    BeforeEach {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:Store = Join-Path $script:Root 'store'; $script:Data = Join-Path $script:Root 'data'; $script:Arch = Join-Path $script:Root 'archive'
        New-Item -ItemType Directory -Force -Path $script:Store, $script:Data, $script:Arch | Out-Null
        function script:Run([hashtable]$Extra = @{}) { Publish-ClaimRunStore -StoreRoot $script:Store -DataRoot $script:Data -ArchiveRoot $script:Arch @Extra -WarningAction SilentlyContinue }
    }
    It 'a dry run writes nothing and plans the targets' {
        script:Doc $script:Store 'doc-a' 'r2'
        $r = script:Run
        $r.Applied | Should -BeFalse
        @($r.Documents) | Should -Be @('doc-a')
        @($r.Targets).Count | Should -Be 3
        Test-Path (Join-Path $script:Data 'claims') | Should -BeFalse
    }
    It 'applies: byte copies, a replaced run goes to the archive (not deleted) and its files are removals; the record carries the hash' {
        script:Doc $script:Store 'doc-a' 'r2'
        script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' 'r1'
        $rec = Join-Path $script:Root 'rec/frozen_t.json'
        $r = script:Run @{ AllowRollback = $true; Apply = $true; FreezeRecordPath = $rec; Ticket = 't/9'; Go = 't/9#2' }
        $d = Join-Path $script:Data 'claims/v2/doc-a'
        (Get-Content -Raw (Join-Path $d 'current.json') | ConvertFrom-Json).run_id | Should -Be 'r2'
        Test-Path (Join-Path $d 'runs/r1') | Should -BeFalse
        Test-Path (Join-Path $script:Arch 'doc-a/r1/claims.jsonl') | Should -BeTrue
        @($r.Removals | Sort-Object) | Should -Be @('claims/v2/doc-a/runs/r1/claims.jsonl', 'claims/v2/doc-a/runs/r1/manifest.json')
        @($r.Archived) | Should -Be @('doc-a/r1')
        [System.IO.File]::ReadAllBytes((Join-Path $d 'runs/r2/claims.jsonl')) | Should -Be ([System.IO.File]::ReadAllBytes((Join-Path $script:Store 'doc-a/runs/r2/claims.jsonl')))
        $j = Get-Content -Raw $rec | ConvertFrom-Json
        $j.ticket | Should -Be 't/9'; $j.go | Should -Be 't/9#2'; $j.sha256 | Should -Be $r.RecordHash
        @($j.removals).Count | Should -Be 2
    }
    It 'an unchanged file is not a target, a second publish changes nothing' {
        script:Doc $script:Store 'doc-a' 'r2'
        $null = script:Run @{ Apply = $true }
        $r = script:Run @{ Apply = $true }
        @($r.Targets).Count | Should -Be 0
        @($r.Removals).Count | Should -Be 0
    }
    It 'a run whose checks did not pass is skipped with a reason and nothing is written for it' {
        script:Doc $script:Store 'doc-bad' 'r1' $false
        script:Doc $script:Store 'doc-ok' 'r1'
        $r = script:Run @{ Apply = $true }
        @($r.Documents) | Should -Be @('doc-ok')
        @($r.Skipped).Count | Should -Be 1
        $r.Skipped[0].reason | Should -BeLike '*passed checks*'
        Test-Path (Join-Path $script:Data 'claims/v2/doc-bad') | Should -BeFalse
    }
    It 'refuses an archive inside the data repo, and an existing archive target' {
        script:Doc $script:Store 'doc-a' 'r2'
        Push-Location $script:Data; try { git init -q 2>$null | Out-Null } finally { Pop-Location }
        { Publish-ClaimRunStore -AllowRollback -StoreRoot $script:Store -DataRoot $script:Data -ArchiveRoot (Join-Path $script:Data 'arch') -WarningAction SilentlyContinue } | Should -Throw '*inside*'
        script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' 'r1'
        New-Item -ItemType Directory -Force -Path (Join-Path $script:Arch 'doc-a/r1') | Out-Null
        { script:Run @{ AllowRollback = $true; Apply = $true } } | Should -Throw '*already exists*'
        Test-Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r1/claims.jsonl') | Should -BeTrue
    }
    It 'a forced copy failure leaves current.json unchanged and archives nothing (t/1271 order)' {
        script:Doc $script:Store 'doc-a' 'r2'
        script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' 'r1'
        # a directory where the new claims.jsonl must go makes the copy fail
        New-Item -ItemType Directory -Force -Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/claims.jsonl') | Out-Null
        { script:Run @{ AllowRollback = $true; Apply = $true } } | Should -Throw
        $d = Join-Path $script:Data 'claims/v2/doc-a'
        (Get-Content -Raw (Join-Path $d 'current.json') | ConvertFrom-Json).run_id | Should -Be 'r1'
        Test-Path (Join-Path $d 'runs/r1/claims.jsonl') | Should -BeTrue
        Test-Path (Join-Path $script:Arch 'doc-a') | Should -BeFalse
    }
    It 'current.json is written after every run file and the replaced run is archived after current.json' {
        script:Doc $script:Store 'doc-a' 'r2'
        script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' 'r1'
        $d = Join-Path $script:Data 'claims/v2/doc-a'
        $before = [datetime]::UtcNow
        $null = script:Run @{ AllowRollback = $true; Apply = $true }
        $cur = (Get-Item (Join-Path $d 'current.json')).LastWriteTimeUtc
        foreach ($f in Get-ChildItem (Join-Path $d 'runs/r2') -File) { $f.LastWriteTimeUtc | Should -BeLessOrEqual $cur }
        (Get-Item (Join-Path $script:Arch 'doc-a/r1')).LastWriteTimeUtc | Should -BeGreaterOrEqual $before.AddSeconds(-1)
    }
    It 'a dry run with an old run present archives and moves nothing' {
        script:Doc $script:Store 'doc-a' 'r2'
        script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' 'r1'
        $r = script:Run @{ AllowRollback = $true }
        @($r.Archived) | Should -Be @('doc-a/r1')
        Test-Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r1/claims.jsonl') | Should -BeTrue
        Test-Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r2') | Should -BeFalse
        Test-Path (Join-Path $script:Arch 'doc-a') | Should -BeFalse
    }
    Context 'an older store never brings back an older run (t/3724)' {
        BeforeEach {
            function script:Published { (Get-Content -Raw (Join-Path $script:Data 'claims/v2/doc-a/current.json') | ConvertFrom-Json).run_id }
            function script:Snap { @(Get-ChildItem -LiteralPath $script:Data -File -Recurse | Sort-Object FullName | ForEach-Object { "$($_.FullName)=$((Get-FileHash -LiteralPath $_.FullName).Hash)" }) -join ';' }
        }
        It 'skips a document whose published run the store does not hold, naming both runs, and writes and moves nothing' {
            script:Doc $script:Store 'doc-a' '20261207T200000Z-f011a1'
            script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' '20261230T000000Z-1fec76'
            script:Doc $script:Store 'doc-b' '20261207T200000Z-f011a1'
            $before = script:Snap
            $out = Publish-ClaimRunStore -StoreRoot $script:Store -DataRoot $script:Data -ArchiveRoot $script:Arch -DocId doc-a -Apply 3>&1
            $r = @($out | Where-Object { $_ -isnot [System.Management.Automation.WarningRecord] })[0]
            "$(@($out)[0])" | Should -Match 'doc-a skipped.*20261230T000000Z-1fec76 is not in the store.*20261207T200000Z-f011a1.*-AllowRollback'
            @($r.Documents).Count | Should -Be 0
            @($r.Skipped)[0].doc | Should -Be 'doc-a'
            @($r.Targets).Count + @($r.Removals).Count + @($r.Archived).Count | Should -Be 0
            script:Snap | Should -BeExactly $before
            Test-Path (Join-Path $script:Arch 'doc-a') | Should -BeFalse
            @((script:Run @{ Apply = $true }).Documents) | Should -Be @('doc-b') -Because 'the other documents still publish'
        }
        It 'skips a document whose published run is newer than the store''s current one, though the store holds both' {
            script:Doc $script:Store 'doc-a' '20261230T000000Z-1fec76'
            script:Doc $script:Store 'doc-a' '20261207T200000Z-f011a1'   # current.json of the store now names the older run
            script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' '20261230T000000Z-1fec76'
            $r = script:Run @{ Apply = $true }
            @($r.Skipped)[0].reason | Should -Match '20261230T000000Z-1fec76 is newer than the store''s run 20261207T200000Z-f011a1'
            script:Published | Should -Be '20261230T000000Z-1fec76'
        }
        It 'publishes a newer run over one the store holds, with no switch' {
            script:Doc $script:Store 'doc-a' '20261207T200000Z-f011a1'
            script:Doc $script:Store 'doc-a' '20261230T000000Z-1fec76'
            script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' '20261207T200000Z-f011a1'
            @((script:Run @{ Apply = $true }).Documents) | Should -Be @('doc-a')
            script:Published | Should -Be '20261230T000000Z-1fec76'
        }
        It 'goes back with -AllowRollback, and says so in a WARN' {
            script:Doc $script:Store 'doc-a' '20261207T200000Z-f011a1'
            script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' '20261230T000000Z-1fec76'
            $out = Publish-ClaimRunStore -StoreRoot $script:Store -DataRoot $script:Data -ArchiveRoot $script:Arch -AllowRollback -Apply 3>&1
            @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }) -join ' ' | Should -Match 'published with -AllowRollback although.*20261230T000000Z-1fec76'
            script:Published | Should -Be '20261207T200000Z-f011a1'
        }
        It 'skips when the published current.json cannot be read' {
            script:Doc $script:Store 'doc-a' 'r2'
            script:Put (Join-Path $script:Data 'claims/v2/doc-a/current.json') 'not json'
            $r = script:Run @{ Apply = $true }
            @($r.Skipped)[0].reason | Should -Match 'names no run that can be read'
        }
    }
    It 'a dry run does not write the freeze record' {
        script:Doc $script:Store 'doc-a' 'r2'
        $rec = Join-Path $script:Root 'rec/frozen.json'
        $null = script:Run @{ FreezeRecordPath = $rec; Ticket = 't/9'; Go = 't/9#2' }
        Test-Path $rec | Should -BeFalse
    }
    It 'a same-named run directory is replaced wholesale: a stale file in it is a removal and is gone; non-run files under the doc folder stay' {
        script:Doc $script:Store 'doc-a' 'r2'
        script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' 'r2'
        script:Put (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/stale.txt') 'old'
        script:Put (Join-Path $script:Data 'claims/v2/doc-a/notes.md') 'keep me'
        $r = script:Run @{ Apply = $true }
        @($r.Removals) | Should -Be @('claims/v2/doc-a/runs/r2/stale.txt')
        Test-Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/stale.txt') | Should -BeFalse
        Test-Path (Join-Path $script:Data 'claims/v2/doc-a/notes.md') | Should -BeTrue
    }
    It 'with two replaced runs, an existing archive target for the second stops before the first is moved' {
        script:Doc $script:Store 'doc-a' 'r3'
        script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' 'r1'
        script:Put (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/manifest.json') '{}'
        New-Item -ItemType Directory -Force -Path (Join-Path $script:Arch 'doc-a/r2') | Out-Null
        { script:Run @{ AllowRollback = $true; Apply = $true } } | Should -Throw '*nothing was written or moved*'
        Test-Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r1/claims.jsonl') | Should -BeTrue
        Test-Path (Join-Path $script:Arch 'doc-a/r1') | Should -BeFalse
    }
    It 'the published doc_analysis row has no perspective_stance (raw store only); the store copy keeps it' {
        script:Doc $script:Store 'doc-a' 'r2'
        $row = '{"doc_id":"doc-a","thesis":"T.","perspective_stance":{"skeptic":{"stance":"mixed","basis":[]}},"schools_of_thought":[]}'
        script:Put (Join-Path $script:Store 'doc-a/runs/r2/enrich/doc_analysis.abc123.jsonl') ($row + "`
")
        script:Put (Join-Path $script:Store 'doc-a/runs/r2/enrich/doc_analysis.calls.abc123.jsonl') ('{"call":1,"perspective_stance":"x"}' + "`
")
        $r = script:Run @{ Apply = $true }
        $pub = Get-Content -Raw (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/enrich/doc_analysis.abc123.jsonl') | ConvertFrom-Json
        $pub.PSObject.Properties['perspective_stance'] | Should -BeNullOrEmpty
        $pub.perspective_stance_published | Should -BeFalse
        $pub.thesis | Should -Be 'T.'
        (Get-Content -Raw (Join-Path $script:Store 'doc-a/runs/r2/enrich/doc_analysis.abc123.jsonl')) | Should -BeLike '*perspective_stance":{"skeptic"*'
        (Get-Content -Raw (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/enrich/doc_analysis.calls.abc123.jsonl')) | Should -BeLike '*perspective_stance":"x"*'
        $r.FileSha256['claims/v2/doc-a/runs/r2/enrich/doc_analysis.abc123.jsonl'] | Should -Be ([System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData([System.IO.File]::ReadAllBytes((Join-Path $script:Data 'claims/v2/doc-a/runs/r2/enrich/doc_analysis.abc123.jsonl')))).Replace('-', '').ToLower())
    }
    It 'a copy that no longer matches its source is caught before current.json: the publish throws, current.json stays, nothing is archived (t/1475 slice 2: hash verification and flush order)' {
        script:Doc $script:Store 'doc-a' 'r2'
        script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' 'r1'
        $d = Join-Path $script:Data 'claims/v2/doc-a'
        $global:PcrsTarget = Join-Path $d 'runs/r2/claims.jsonl'; $global:PcrsCalls = 0
        # corrupt the first copied file once the NEXT file's directory is being made (nothing runs between a write and the flush otherwise)
        Mock New-Item -ModuleName AITriad {
            $global:PcrsCalls++
            $r = Microsoft.PowerShell.Management\New-Item @PesterBoundParameters
            if ($global:PcrsCalls -eq 2 -and (Test-Path -LiteralPath $global:PcrsTarget)) { [System.IO.File]::WriteAllText($global:PcrsTarget, 'CORRUPT') }
            $r
        }
        { script:Run @{ AllowRollback = $true; Apply = $true } } | Should -Throw '*does not match its source*'
        (Get-Content -Raw (Join-Path $d 'current.json') | ConvertFrom-Json).run_id | Should -Be 'r1' -Because 'the corrupt copy is found before current.json is written'
        Test-Path (Join-Path $d 'runs/r1/claims.jsonl') | Should -BeTrue -Because 'the replaced run is archived only after current.json'
        Test-Path (Join-Path $script:Arch 'doc-a') | Should -BeFalse
    }
    It 'only the files this run wrote are verified: an unchanged destination file is never re-read as a copy, and the next document is verified on its own' {
        script:Doc $script:Store 'doc-a' 'r2'
        script:Doc $script:Store 'doc-b' 'r1'
        $null = script:Run @{ Apply = $true }
        # a second publish with doc-a unchanged and doc-b changed: doc-a contributes no targets, doc-b's new file is the only one copied and verified
        script:Put (Join-Path $script:Store 'doc-b/runs/r1/claims.jsonl') ('{"claim_id":"doc-b@a#0","changed":true}' + "`n")
        $r = script:Run @{ Apply = $true }
        @($r.Targets) | Should -Be @('claims/v2/doc-b/runs/r1/claims.jsonl')
        [System.IO.File]::ReadAllBytes((Join-Path $script:Data 'claims/v2/doc-b/runs/r1/claims.jsonl')) | Should -Be ([System.IO.File]::ReadAllBytes((Join-Path $script:Store 'doc-b/runs/r1/claims.jsonl')))
    }
    It 'a dry run keeps a stale file of a same-named run: it is listed as a removal and not deleted' {
        script:Doc $script:Store 'doc-a' 'r2'
        script:Doc (Join-Path $script:Data 'claims/v2') 'doc-a' 'r2'
        script:Put (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/stale.txt') 'old'
        $r = script:Run
        @($r.Removals) | Should -Be @('claims/v2/doc-a/runs/r2/stale.txt')
        Test-Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/stale.txt') | Should -BeTrue
    }
    It 'a store folder with no current.json is skipped with a reason and a warning, and the other documents still publish' {
        script:Doc $script:Store 'doc-ok' 'r1'
        script:Put (Join-Path $script:Store 'doc-nocur/runs/r1/manifest.json') '{"checks":{"passed":true}}'
        $w = $null
        $r = Publish-ClaimRunStore -StoreRoot $script:Store -DataRoot $script:Data -ArchiveRoot $script:Arch -Apply -WarningVariable w -WarningAction SilentlyContinue
        @($r.Documents) | Should -Be @('doc-ok')
        @($r.Skipped).Count | Should -Be 1
        $r.Skipped[0].doc | Should -Be 'doc-nocur'
        $r.Skipped[0].reason | Should -BeLike '*no current.json*'
        @($w | Where-Object { $_.Message -like '*doc-nocur*no current.json*' }).Count | Should -Be 1
        Test-Path (Join-Path $script:Data 'claims/v2/doc-nocur') | Should -BeFalse
    }
    It 'a freeze record needs a ticket as well as a go ref' {
        script:Doc $script:Store 'doc-a' 'r2'
        { script:Run @{ Apply = $true; FreezeRecordPath = (Join-Path $script:Root 'r.json'); Ticket = ''; Go = 't/9#2' } } | Should -Throw '*-Ticket*'
    }
    It 'refuses a freeze record without a ticket and a go ref' {
        script:Doc $script:Store 'doc-a' 'r2'
        { script:Run @{ Apply = $true; FreezeRecordPath = (Join-Path $script:Root 'r.json'); Ticket = 't/9'; Go = 'soon' } } | Should -Throw '*-Go*'
    }

    It 'never stages runs/<run>/canonical.txt with -Include <Mode>; it is returned in Excluded (t/2679)' -ForEach @(
        @{ Mode = 'All'; Extra = @{} },
        @{ Mode = 'InGit'; Extra = @{ Include = 'InGit'; ArchiveRef = 'claims-v2-r5/batch3.tar.gz'; ArchiveSha256 = ('ab' * 32) } }
    ) {
        script:Doc $script:Store 'doc-a' 'r2'
        script:Put (Join-Path $script:Store 'doc-a/runs/r2/canonical.txt') 'sources-only text'
        $r = script:Run ($Extra + @{ Apply = $true })
        $rel = 'claims/v2/doc-a/runs/r2/canonical.txt'
        Test-Path -LiteralPath (Join-Path $script:Data $rel) | Should -BeFalse
        @($r.Targets) | Should -Not -Contain $rel
        @($r.Excluded) | Should -Be @($rel)
        Test-Path -LiteralPath (Join-Path $script:Store 'doc-a/runs/r2/canonical.txt') | Should -BeTrue
        Test-Path -LiteralPath (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/claims.jsonl') | Should -BeTrue
    }

    Context '-Include InGit (t/1781: archival kinds stay out of git)' {
        BeforeEach {
            $script:Ig = @{ Include = 'InGit'; ArchiveRef = 'claims-v2-r5/batch3.tar.gz'; ArchiveSha256 = ('ab' * 32) }
            script:Doc $script:Store 'doc-a' 'r2'
            $rd = 'doc-a/runs/r2'
            $script:Archival = @('calls.jsonl', 'windows.jsonl', 'dropped.jsonl', 'enrich/embeddings.abc123def456.npy', 'enrich/relations.calls.abc123def456.jsonl',
                'enrich/doc_analysis.dropped.abc123def456.jsonl', 'enrich/evidence_profile.calls.abc123def456.jsonl')
            $script:Kept = @('claims.jsonl', 'manifest.json', 'enrich/relations.abc123def456.jsonl', 'enrich/embeddings.index.abc123def456.json',
                'enrich/evidence_profile.abc123def456.jsonl', 'enrich/vocabulary_model.abc123def456.jsonl')
            foreach ($f in @($script:Archival) + @('canonical.txt', 'enrich/relations.abc123def456.jsonl', 'enrich/embeddings.index.abc123def456.json', 'enrich/evidence_profile.abc123def456.jsonl', 'enrich/vocabulary_model.abc123def456.jsonl')) {
                script:Put (Join-Path $script:Store "$rd/$f") "x $f`n"
            }
        }
        It 'copies the readers files and every enrich result file, leaves out the archival kinds, and lists them in Excluded' {
            $r = script:Run ($script:Ig + @{ Apply = $true })
            $run = Join-Path $script:Data 'claims/v2/doc-a/runs/r2'
            foreach ($f in $script:Kept) { Test-Path (Join-Path $run $f) | Should -BeTrue -Because "$f is a reader or result file" }
            foreach ($f in $script:Archival) { Test-Path (Join-Path $run $f) | Should -BeFalse -Because "$f is archival" }
            @($r.Excluded | Sort-Object) | Should -Be @(@($script:Archival) + 'canonical.txt' | ForEach-Object { "claims/v2/doc-a/runs/r2/$_" } | Sort-Object)
            foreach ($t in @($r.Targets)) { $t | Should -Not -Match '\.npy$|calls\.jsonl$|windows\.jsonl$|dropped' }
            Test-Path (Join-Path $script:Data 'claims/v2/doc-a/current.json') | Should -BeTrue
        }
        It 'the default (All) copies every archival file but never canonical.txt (t/2679)' {
            $r = script:Run @{ Apply = $true }
            @($r.Excluded) | Should -Be @('claims/v2/doc-a/runs/r2/canonical.txt')
            Test-Path -LiteralPath (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/canonical.txt') | Should -BeFalse
            foreach ($f in $script:Archival) { Test-Path (Join-Path $script:Data "claims/v2/doc-a/runs/r2/$f") | Should -BeTrue }
        }
        It 'a dry run lists the same Excluded and writes nothing' {
            $r = script:Run $script:Ig
            @($r.Excluded).Count | Should -Be ($script:Archival.Count + 1)
            Test-Path (Join-Path $script:Data 'claims') | Should -BeFalse
        }
        It 'an archival file already in the data worktree under the same run is a removal and is deleted' {
            script:Put (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/enrich/embeddings.abc123def456.npy') 'old'
            $r = script:Run ($script:Ig + @{ Apply = $true })
            @($r.Removals) | Should -Contain 'claims/v2/doc-a/runs/r2/enrich/embeddings.abc123def456.npy'
            Test-Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/enrich/embeddings.abc123def456.npy') | Should -BeFalse
        }
        It 'a name that only looks archival is kept (a result file with calls or dropped in a different place)' {
            script:Put (Join-Path $script:Store 'doc-a/runs/r2/enrich/calls_summary.abc123def456.jsonl') "x`n"
            script:Put (Join-Path $script:Store 'doc-a/runs/r2/enrich/relations.abc123def456.npy.json') "x`n"
            $r = script:Run ($script:Ig + @{ Apply = $true })
            Test-Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/enrich/calls_summary.abc123def456.jsonl') | Should -BeTrue
            Test-Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/enrich/relations.abc123def456.npy.json') | Should -BeTrue
        }
        It 'archived.json lists exactly the Excluded files of the run (run-relative, sorted, bytes, sha256) and names the archive' {
            $null = script:Run ($script:Ig + @{ Apply = $true })
            $f = Join-Path $script:Data 'claims/v2/doc-a/runs/r2/archived.json'
            Test-Path $f | Should -BeTrue
            $j = Get-Content -Raw $f | ConvertFrom-Json
            $j.archive | Should -Be 'claims-v2-r5/batch3.tar.gz'
            $j.archiveSha256 | Should -Be ('ab' * 32)
            $paths = @($j.files | ForEach-Object path)
            $paths | Should -Be @(@($script:Archival) + 'canonical.txt' | Sort-Object { $_ } -CaseSensitive)   # sorted, run-relative; canonical is sources-only (t/2679)
            foreach ($e in $j.files) {
                $b = [System.IO.File]::ReadAllBytes((Join-Path $script:Store "doc-a/runs/r2/$($e.path)"))
                $e.bytes | Should -Be $b.Length
                $e.sha256 | Should -Be ([System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData($b)).Replace('-', '').ToLower())
            }
            (Get-Content -Raw $f) | Should -Not -Match "`r"
            (Get-Content -Raw $f) | Should -Match "`n$"
        }
        It 'archived.json is a freeze target with its own sha256 in FileSha256 and in the record' {
            $rec = Join-Path $script:Root 'rec/frozen.json'
            $r = script:Run ($script:Ig + @{ Apply = $true; FreezeRecordPath = $rec; Ticket = 't/9'; Go = 't/9#2' })
            $rel = 'claims/v2/doc-a/runs/r2/archived.json'
            @($r.Targets) | Should -Contain $rel
            $disk = [System.IO.File]::ReadAllBytes((Join-Path $script:Data $rel))
            $r.FileSha256[$rel] | Should -Be ([System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData($disk)).Replace('-', '').ToLower())
            (Get-Content -Raw $rec | ConvertFrom-Json).file_sha256.PSObject.Properties.Name | Should -Contain $rel
        }
        It 'an EMPTY file gets the sha256 of the empty input, in the freeze targets and in archived.json, and raises no error (211 files of the r5 store are empty)' {
            $empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
            script:Put (Join-Path $script:Store 'doc-a/runs/r2/enrich/entities.abc123def456.jsonl') ''
            script:Put (Join-Path $script:Store 'doc-a/runs/r2/dropped.jsonl') ''
            $out = @(script:Run ($script:Ig + @{ Apply = $true }) 2>&1)
            $errs = @($out | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] })
            $errs.Count | Should -Be 0 -Because "no error is raised: $($errs | Out-String)"
            $r = @($out | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] })[-1]
            $key ='claims/v2/doc-a/runs/r2/enrich/entities.abc123def456.jsonl'
            $r.FileSha256[$key] | Should -Be $empty
            @($r.FileSha256.Values | Where-Object { [string]::IsNullOrEmpty([string]$_) }).Count | Should -Be 0
            (Get-Item (Join-Path $script:Data $key)).Length | Should -Be 0
            $j = Get-Content -Raw (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/archived.json') | ConvertFrom-Json
            @($j.files | Where-Object { $_.path -eq 'dropped.jsonl' })[0].sha256 | Should -Be $empty
            # a second publish sees the empty file as unchanged
            @((script:Run ($script:Ig + @{ Apply = $true })).Targets).Count | Should -Be 0
        }
        It 'a second publish rewrites nothing: archived.json is unchanged, so it is no target and no removal' {
            $null = script:Run ($script:Ig + @{ Apply = $true })
            $r = script:Run ($script:Ig + @{ Apply = $true })
            @($r.Targets).Count | Should -Be 0
            @($r.Removals).Count | Should -Be 0
            Test-Path (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/archived.json') | Should -BeTrue
        }
        It 'a dry run plans archived.json and writes nothing' {
            $r = script:Run $script:Ig
            @($r.Targets) | Should -Contain 'claims/v2/doc-a/runs/r2/archived.json'
            Test-Path (Join-Path $script:Data 'claims') | Should -BeFalse
        }
        It 'archived.json is written before current.json' {
            $null = script:Run ($script:Ig + @{ Apply = $true })
            $d = Join-Path $script:Data 'claims/v2/doc-a'
            (Get-Item (Join-Path $d 'runs/r2/archived.json')).LastWriteTimeUtc | Should -BeLessOrEqual (Get-Item (Join-Path $d 'current.json')).LastWriteTimeUtc
        }
        It 'a run with nothing left out gets no archived.json' {
            script:Doc $script:Store 'doc-b' 'r1'
            $r = script:Run ($script:Ig + @{ Apply = $true; DocId = @('doc-b') })
            Test-Path (Join-Path $script:Data 'claims/v2/doc-b/runs/r1/archived.json') | Should -BeFalse
            @($r.Excluded).Count | Should -Be 0
        }
        It 'a changed archive sha256 rewrites archived.json (a changed target), nothing else' {
            $null = script:Run ($script:Ig + @{ Apply = $true })
            $r = script:Run (@{ Include = 'InGit'; ArchiveRef = 'claims-v2-r5/batch3.tar.gz'; ArchiveSha256 = ('cd' * 32); Apply = $true })
            @($r.Targets) | Should -Be @('claims/v2/doc-a/runs/r2/archived.json')
            (Get-Content -Raw (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/archived.json') | ConvertFrom-Json).archiveSha256 | Should -Be ('cd' * 32)
        }
        It '<Why> is refused with -Include InGit, and nothing is written' -ForEach @(
            @{ Why = 'no -ArchiveRef'; A = @{ Include = 'InGit'; ArchiveSha256 = ('ab' * 32) } }
            @{ Why = 'no -ArchiveSha256'; A = @{ Include = 'InGit'; ArchiveRef = 'x.tar.gz' } }
            @{ Why = 'an uppercase sha256'; A = @{ Include = 'InGit'; ArchiveRef = 'x.tar.gz'; ArchiveSha256 = ('AB' * 32) } }
            @{ Why = 'a short sha256'; A = @{ Include = 'InGit'; ArchiveRef = 'x.tar.gz'; ArchiveSha256 = 'abc' } }
            @{ Why = 'a 63-character sha256'; A = @{ Include = 'InGit'; ArchiveRef = 'x.tar.gz'; ArchiveSha256 = ('a' * 63) } }
            @{ Why = 'a 65-character sha256'; A = @{ Include = 'InGit'; ArchiveRef = 'x.tar.gz'; ArchiveSha256 = ('a' * 65) } }
            @{ Why = 'a 64-character string that is not hex'; A = @{ Include = 'InGit'; ArchiveRef = 'x.tar.gz'; ArchiveSha256 = (('ab' * 31) + 'zz') } }
            @{ Why = 'a sha256 with a trailing newline'; A = @{ Include = 'InGit'; ArchiveRef = 'x.tar.gz'; ArchiveSha256 = (('ab' * 32) + "`n") } }
        ) {
            { script:Run ($A + @{ Apply = $true }) } | Should -Throw '*-ArchiveRef*'
            Test-Path (Join-Path $script:Data 'claims') | Should -BeFalse
        }
        It 'two runs in one document that both leave files out each get their own archived.json, listing only their own files' {
            script:Put (Join-Path $script:Store 'doc-a/runs/r1/manifest.json') '{"run_id":"r1","checks":{"passed":true}}'
            script:Put (Join-Path $script:Store 'doc-a/runs/r1/claims.jsonl') "{}`n"
            script:Put (Join-Path $script:Store 'doc-a/runs/r1/calls.jsonl') "old calls`n"
            script:Put (Join-Path $script:Store 'doc-a/runs/r1/enrich/embeddings.zzz999zzz999.npy') 'old npy'
            $r = script:Run ($script:Ig + @{ Apply = $true })
            $d = Join-Path $script:Data 'claims/v2/doc-a/runs'
            Test-Path (Join-Path $d 'r1/archived.json') | Should -BeTrue
            Test-Path (Join-Path $d 'r2/archived.json') | Should -BeTrue
            @((Get-Content -Raw (Join-Path $d 'r1/archived.json') | ConvertFrom-Json).files | ForEach-Object path) | Should -Be @('calls.jsonl', 'enrich/embeddings.zzz999zzz999.npy')
            @((Get-Content -Raw (Join-Path $d 'r2/archived.json') | ConvertFrom-Json).files | ForEach-Object path) | Should -Not -Contain 'enrich/embeddings.zzz999zzz999.npy'
            @($r.Targets) | Should -Contain 'claims/v2/doc-a/runs/r1/archived.json'
            @($r.Targets) | Should -Contain 'claims/v2/doc-a/runs/r2/archived.json'
        }
        It 'archived.json lists files in ORDINAL path order (it feeds the freeze hash): Z before _ before a, not the culture order' {
            foreach ($f in 'enrich/a.calls.x.jsonl', 'enrich/Z.calls.x.jsonl', 'enrich/_.calls.x.jsonl', 'enrich/B.calls.x.jsonl') { script:Put (Join-Path $script:Store "doc-a/runs/r2/$f") "x`n" }
            $null = script:Run ($script:Ig + @{ Apply = $true })
            $paths = @((Get-Content -Raw (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/archived.json') | ConvertFrom-Json).files | ForEach-Object path)
            $calls = @($paths | Where-Object { $_ -like 'enrich/?.calls.x.jsonl' })
            $calls | Should -Be @('enrich/B.calls.x.jsonl', 'enrich/Z.calls.x.jsonl', 'enrich/_.calls.x.jsonl', 'enrich/a.calls.x.jsonl')
            $sorted = [string[]]@($paths); [System.Array]::Sort($sorted, [System.StringComparer]::Ordinal)
            $paths | Should -Be @($sorted)
        }
        It '-ArchiveRef or -ArchiveSha256 with -Include All is refused' {
            { script:Run @{ ArchiveRef = 'x.tar.gz' } } | Should -Throw '*only apply with -Include InGit*'
            { script:Run @{ ArchiveSha256 = ('ab' * 32) } } | Should -Throw '*only apply with -Include InGit*'
        }
        It 'a manifest-named archival file is answered: every Excluded path of the run appears in archived.json' {
            $r = script:Run ($script:Ig + @{ Apply = $true })
            $j = Get-Content -Raw (Join-Path $script:Data 'claims/v2/doc-a/runs/r2/archived.json') | ConvertFrom-Json
            $listed = @($j.files | ForEach-Object { "claims/v2/doc-a/runs/r2/$($_.path)" } | Sort-Object)
            $listed | Should -Be @($r.Excluded | Sort-Object)
        }
        It 'rejects an unknown -Include value' {
            { script:Run @{ Include = 'Some' } } | Should -Throw
        }
    }
}

Describe 'Get-ClaimFreezeRecordHash' -Tag 'ingestion' {
    It 'equals record_hash() of freeze_record_check.py (a vector computed with the Python)' {
        $h = & (Get-Module AITriad) { Get-ClaimFreezeRecordHash -Targets @('claims/v2/b/x.json', 'claims/v2/a/y_z.jsonl') -Removals @('claims/v2/c/z.json') }
        $h | Should -Be '227f2083e1fdcd9b3db38d2fb6ae7b67f70eab23e0ac851d83c8e8d4e85040c9'
    }
}
