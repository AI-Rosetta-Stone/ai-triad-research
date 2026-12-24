# Tag: unit (t/2220, platform separation phase 7)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Resolve-RSPackPath and Write-RSPackTextFile (Security t/2130#7 finding 2 and #10): reads resolve links and stay inside the real pack root, refuse a .git segment;
    writes refuse any link or reparse point below the pack root and go through a temporary file and a rename.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: never the real data root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force -WarningAction SilentlyContinue
    $script:Base = Join-Path ([System.IO.Path]::GetTempPath()) "rspp-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    New-Item -ItemType Directory -Path $script:Base -Force | Out-Null
    # A pack with taxonomy/Origin/a.json, plus a folder OUTSIDE the pack to point links at.
    $script:Pack = Join-Path $script:Base 'pack'
    $script:Out = Join-Path $script:Base 'outside'
    New-Item -ItemType Directory -Path (Join-Path $script:Pack 'taxonomy' 'Origin') -Force | Out-Null
    New-Item -ItemType Directory -Path $script:Out -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $script:Pack 'taxonomy' 'Origin' 'a.json') -Value '{}'
    Set-Content -LiteralPath (Join-Path $script:Out 'secret.txt') -Value 'secret'
    # A directory link out of the pack (a junction on Windows needs no privilege), and one inside it.
    function script:New-DirLink([string]$Link, [string]$Target) {
        try { New-Item -ItemType SymbolicLink -Path $Link -Target $Target -ErrorAction Stop | Out-Null; return $true } catch {
            if ($IsWindows) { try { New-Item -ItemType Junction -Path $Link -Target $Target -ErrorAction Stop | Out-Null; return $true } catch { return $false } }
            return $false
        }
    }
    $script:LinkOut = script:New-DirLink (Join-Path $script:Pack 'taxonomy' 'leak') $script:Out
    # DANGLING links: a link whose target is gone (Test-Path says False for a symlink like this on Linux and macOS). Made as a symlink to a path that never existed; where
    # symlinks are not allowed (Windows without the privilege) a junction whose target is then removed, which Test-Path still reports True: the code path is the same, the hole is only reproducible with a symlink.
    function script:New-DanglingLink([string]$Link, [string]$Name) {
        try { New-Item -ItemType SymbolicLink -Path $Link -Target (Join-Path $script:Base "never-$Name") -ErrorAction Stop | Out-Null; return $true } catch { }
        $t = Join-Path $script:Base "gone-$Name"
        New-Item -ItemType Directory -Path $t -Force | Out-Null
        $ok = script:New-DirLink $Link $t
        Remove-Item -LiteralPath $t -Recurse -Force
        $ok
    }
    $script:DangMid = script:New-DanglingLink (Join-Path $script:Pack 'taxonomy' 'dangmid') 'mid'
    $script:DangLast = script:New-DanglingLink (Join-Path $script:Pack 'taxonomy' 'danglast') 'last'
    # A sibling folder that shares the pack root's NAME as a prefix, and a link inside the pack that leads to it; and the pack folder itself reached through a link.
    $script:Sib = Join-Path $script:Base 'pack-evil'
    New-Item -ItemType Directory -Path $script:Sib -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $script:Sib 'file.txt') -Value 'evil'
    $script:LinkSib = script:New-DirLink (Join-Path $script:Pack 'taxonomy' 'sib') $script:Sib
    $script:PackLink = Join-Path $script:Base 'packlink'
    $script:LinkRoot = script:New-DirLink $script:PackLink $script:Pack
    $script:LinkIn = script:New-DirLink (Join-Path $script:Pack 'taxonomy' 'alias') (Join-Path $script:Pack 'taxonomy' 'Origin')
    function script:Resolve([string]$Rel, [string]$Intent) {
        InModuleScope RosettaStone -Parameters @{ P = $script:Pack; R = $Rel; I = $Intent } { param($P, $R, $I) Resolve-RSPackPath -PackRoot $P -RelativePath $R -Intent $I -Label 'taxonomyFile' -Location 'test' }
    }
}

AfterAll {
    Exit-IsolatedDataRoot
    if ($script:Base -and (Test-Path -LiteralPath $script:Base)) {
        foreach ($l in 'leak', 'alias', 'dangmid', 'danglast', 'sib') { $p = Join-Path $script:Pack 'taxonomy' $l; if (Test-Path -LiteralPath $p) { (Get-Item -LiteralPath $p -Force).Delete() } }
        if (Test-Path -LiteralPath $script:PackLink) { (Get-Item -LiteralPath $script:PackLink -Force).Delete() }
        Remove-Item -LiteralPath $script:Base -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Describe 'Resolve-RSPackPath (t/2220)' -Tag 'unit' {
    It 'a plain file resolves to its place under the pack root, for a read and a write' {
        foreach ($i in 'Read', 'Write') {
            (script:Resolve 'taxonomy/Origin/a.json' $i) | Should -Be (Join-Path $script:Pack 'taxonomy' 'Origin' 'a.json')
        }
    }
    It 'a file that does not exist yet resolves under the root' {
        (script:Resolve 'taxonomy/Origin/new.json' 'Write') | Should -Be (Join-Path $script:Pack 'taxonomy' 'Origin' 'new.json')
    }
    It 'refuses <Name> with the label in the message, for a read and a write' -ForEach @(
        @{ Name = 'a .git segment'; Rel = 'taxonomy/.git/config' }
        @{ Name = 'a .gitmodules file'; Rel = 'taxonomy/.gitmodules' }
        @{ Name = 'a .. segment'; Rel = 'taxonomy/../x.json' }
        @{ Name = 'a backslash'; Rel = 'taxonomy\a.json' }
        @{ Name = 'a drive letter'; Rel = 'C:/x.json' }
        @{ Name = 'a leading slash'; Rel = '/etc/passwd' }
        @{ Name = 'a device name'; Rel = 'taxonomy/con.json' }
        @{ Name = 'an empty path'; Rel = '' }
        @{ Name = 'a trailing newline'; Rel = "taxonomy/a.json`n" }
    ) {
        foreach ($i in 'Read', 'Write') {
            { script:Resolve $Rel $i } | Should -Throw -ExpectedMessage "*taxonomyFile*"
        }
    }
    It 'refuses a pack root that is not a folder' {
        { InModuleScope RosettaStone -Parameters @{ P = $script:Base } { param($P) Resolve-RSPackPath -PackRoot (Join-Path $P 'nope') -RelativePath 'a.json' -Intent Read -Label 'x' -Location 'test' } } | Should -Throw -ExpectedMessage '*not a folder*'
    }

    It 'a READ through a link that leads OUT of the pack is refused' {
        if (-not $script:LinkOut) { Set-ItResult -Skipped -Because 'this machine cannot create the link'; return }
        { script:Resolve 'taxonomy/leak/secret.txt' 'Read' } | Should -Throw -ExpectedMessage '*outside the pack*'
    }
    It 'a READ through a link that stays INSIDE the pack resolves to the real file' {
        if (-not $script:LinkIn) { Set-ItResult -Skipped -Because 'this machine cannot create the link'; return }
        (script:Resolve 'taxonomy/alias/a.json' 'Read') | Should -Be (Join-Path ((InModuleScope RosettaStone -Parameters @{ P = $script:Pack } { param($P) Get-RSRealPath -Path $P })) 'taxonomy' 'Origin' 'a.json')
    }
    It 'a WRITE through ANY link is refused, even one that stays inside the pack' {
        if (-not $script:LinkIn) { Set-ItResult -Skipped -Because 'this machine cannot create the link'; return }
        { script:Resolve 'taxonomy/alias/a.json' 'Write' } | Should -Throw -ExpectedMessage '*passes through a link*'
        { script:Resolve 'taxonomy/leak/new.txt' 'Write' } | Should -Throw -ExpectedMessage '*passes through a link*'
    }
    It 'a DANGLING link as a middle or last segment is refused for a write and root-checked (refused) for a read' -ForEach @(
        @{ Rel = 'taxonomy/dangmid/new.json'; Var = 'DangMid' }, @{ Rel = 'taxonomy/danglast'; Var = 'DangLast' }
    ) {
        if (-not (Get-Variable -Scope Script -Name $Var -ValueOnly)) { Set-ItResult -Skipped -Because 'this machine cannot create the link'; return }
        { script:Resolve $Rel 'Write' } | Should -Throw -ExpectedMessage '*passes through a link*'
        { script:Resolve $Rel 'Read' } | Should -Throw -ExpectedMessage '*outside the pack*'
    }
    It 'does not depend on Test-Path to see a link (it says False for a dangling symlink): with Test-Path blind to the link, a write is still refused and a read is still root-checked' {
        if (-not $script:LinkOut) { Set-ItResult -Skipped -Because 'this machine cannot create the link'; return }
        $r = InModuleScope RosettaStone -Parameters @{ P = $script:Pack } { param($P)
            Mock Test-Path { $false } -ParameterFilter { $LiteralPath -like '*leak*' }
            @{
                Write = $(try { Resolve-RSPackPath -PackRoot $P -RelativePath 'taxonomy/leak/new.txt' -Intent Write -Label 'x' -Location 'test'; 'allowed' } catch { $_.Exception.Message })
                Read = $(try { Resolve-RSPackPath -PackRoot $P -RelativePath 'taxonomy/leak/secret.txt' -Intent Read -Label 'x' -Location 'test'; 'allowed' } catch { $_.Exception.Message })
            }
        }
        $r.Write | Should -BeLike '*passes through a link*'
        $r.Read | Should -BeLike '*outside the pack*'
    }
    It 'a READ through a link to a SIBLING folder whose name starts with the pack root name is refused (the containment test is on a whole segment)' {
        if (-not $script:LinkSib) { Set-ItResult -Skipped -Because 'this machine cannot create the link'; return }
        { script:Resolve 'taxonomy/sib/file.txt' 'Read' } | Should -Throw -ExpectedMessage '*outside the pack*'
    }
    It 'a pack folder reached through a link is resolved to its real root first: an inside read works, and a link that leaves the REAL root is refused' {
        if (-not ($script:LinkRoot -and $script:LinkOut)) { Set-ItResult -Skipped -Because 'this machine cannot create the link'; return }
        $r = InModuleScope RosettaStone -Parameters @{ P = $script:PackLink } { param($P)
            @{
                Inside = Resolve-RSPackPath -PackRoot $P -RelativePath 'taxonomy/Origin/a.json' -Intent Read -Label 'x' -Location 'test'
                Out = $(try { Resolve-RSPackPath -PackRoot $P -RelativePath 'taxonomy/leak/secret.txt' -Intent Read -Label 'x' -Location 'test'; 'allowed' } catch { $_.Exception.Message })
                WriteOut = $(try { Resolve-RSPackPath -PackRoot $P -RelativePath 'taxonomy/leak/new.txt' -Intent Write -Label 'x' -Location 'test'; 'allowed' } catch { $_.Exception.Message })
            }
        }
        $real = InModuleScope RosettaStone -Parameters @{ P = $script:Pack } { param($P) Get-RSRealPath -Path $P }
        $r.Inside | Should -Be (Join-Path $real 'taxonomy' 'Origin' 'a.json')
        $r.Out | Should -BeLike '*outside the pack*'
        $r.WriteOut | Should -BeLike '*passes through a link*'
    }
    It 'a .git segment is refused with a message that names .git' {
        { script:Resolve '.git/config' 'Read' } | Should -Throw -ExpectedMessage '*.git segment*'
        { script:Resolve 'taxonomy/.git/x' 'Write' } | Should -Throw -ExpectedMessage '*.git segment*'
    }
    # What a refusal SAYS (the error's own Goal, Problem, Location and NextSteps): a person fixes the pack from this text, so it is pinned, not only that something was refused.
    It 'a refusal carries its goal, location and the next steps: <Name>' -ForEach @(
        @{ Name = 'a .git segment, read'; Rel = '.git/config'; Intent = 'Read'; Goal = 'Read a pack file'; Problem = '*has a .git segment*'; Next = @('Name a file outside .git') }
        @{ Name = 'a .gitmodules file, write'; Rel = 'taxonomy/.gitmodules'; Intent = 'Write'; Goal = 'Write a pack file'; Problem = '*has a .git segment*'; Next = @('Name a file outside .git') }
        @{ Name = 'a bad shape, read'; Rel = 'taxonomy/a b.json'; Intent = 'Read'; Goal = 'Read a pack file'; Problem = '*is not a relative file path inside the pack*'; Next = @('Name the file relative to the pack root, for example taxonomy/Origin/accelerationist.json') }
        @{ Name = 'a device name, write'; Rel = 'taxonomy/nul.json'; Intent = 'Write'; Goal = 'Write a pack file'; Problem = '*Windows device name*'; Next = @('Rename the file') }
    ) {
        $e = try { script:Resolve $Rel $Intent; $null } catch { $_.TargetObject }
        $e.Goal | Should -Be $Goal
        $e.Location | Should -Be 'test'
        $e.Problem | Should -BeLike $Problem
        $e.Problem | Should -BeLike '*taxonomyFile*'
        @($e.NextSteps) | Should -Be $Next
    }
    It 'a missing pack root is refused with its next step' {
        $e = try { InModuleScope RosettaStone -Parameters @{ P = $script:Base } { param($P) Resolve-RSPackPath -PackRoot (Join-Path $P 'nope') -RelativePath 'a.json' -Intent Write -Label 'x' -Location 'test' }; $null } catch { $_.TargetObject }
        $e.Goal | Should -Be 'Write a pack file'
        $e.Problem | Should -BeLike "The pack root '*nope' is not a folder that exists."
        @($e.NextSteps) | Should -Be @('Check the pack folder the context was built from')
    }
    It 'a link refusal names the path and gives the next steps, for a write and a read' {
        if (-not $script:LinkOut) { Set-ItResult -Skipped -Because 'this machine cannot create the link'; return }
        $w = try { script:Resolve 'taxonomy/leak/new.txt' 'Write'; $null } catch { $_.TargetObject }
        $w.Goal | Should -Be 'Write a pack file'
        $w.Problem | Should -BeLike "taxonomyFile 'taxonomy/leak/new.txt' passes through a link ('*leak*' is a symbolic link, junction or reparse point), and a save would write through it."
        @($w.NextSteps) | Should -Be @('Replace the link with a real folder or file inside the pack', 'Or name a path that has no link on it')
        $r = try { script:Resolve 'taxonomy/leak/secret.txt' 'Read'; $null } catch { $_.TargetObject }
        $r.Goal | Should -Be 'Read a pack file'
        $r.Problem | Should -BeLike "taxonomyFile 'taxonomy/leak/secret.txt' resolves to '*', which is outside the pack ('*'): a link on the path leads out of it."
        @($r.NextSteps) | Should -Be @('Replace the link with a real file inside the pack')
    }
}

Describe 'Write-RSPackTextFile (t/2220)' -Tag 'unit' {
    It 'writes UTF-8 without a BOM through a temp file, replaces an existing file and leaves no temp file behind' {
        $r = @(InModuleScope RosettaStone -Parameters @{ P = $script:Pack } { param($P)
            Write-RSPackTextFile -PackRoot $P -RelativePath 'taxonomy/Origin/b.json' -Text '{"a":1}' -Label 'x' -Location 'test'
            Write-RSPackTextFile -PackRoot $P -RelativePath 'taxonomy/Origin/b.json' -Text '{"a":2}' -Label 'x' -Location 'test'
        })[-1]
        $bytes = [System.IO.File]::ReadAllBytes($r)
        [System.Text.Encoding]::UTF8.GetString($bytes) | Should -Be '{"a":2}'
        $bytes[0] | Should -Be ([byte][char]'{')
        @(Get-ChildItem -LiteralPath (Split-Path $r) -Force -Filter '*.tmp').Count | Should -Be 0
    }
    It 'creates missing folders' {
        $r = InModuleScope RosettaStone -Parameters @{ P = $script:Pack } { param($P) Write-RSPackTextFile -PackRoot $P -RelativePath 'personas/x/p.json' -Text '{}' -Label 'x' -Location 'test' }
        Test-Path -LiteralPath $r | Should -BeTrue
    }
    It 'a write through a link creates nothing outside the pack' {
        if (-not $script:LinkOut) { Set-ItResult -Skipped -Because 'this machine cannot create the link'; return }
        { InModuleScope RosettaStone -Parameters @{ P = $script:Pack } { param($P) Write-RSPackTextFile -PackRoot $P -RelativePath 'taxonomy/leak/pwned.txt' -Text 'x' -Label 'x' -Location 'test' } } | Should -Throw -ExpectedMessage '*passes through a link*'
        Test-Path -LiteralPath (Join-Path $script:Out 'pwned.txt') | Should -BeFalse
    }
    It 'a failed write leaves the target as it was and no temp file' {
        $target = Join-Path $script:Pack 'taxonomy' 'Origin' 'a.json'
        $before = Get-Content -Raw -LiteralPath $target
        $dir = Join-Path $script:Pack 'taxonomy' 'Origin' 'blockdir.json'
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        { InModuleScope RosettaStone -Parameters @{ P = $script:Pack } { param($P) Write-RSPackTextFile -PackRoot $P -RelativePath 'taxonomy/Origin/blockdir.json' -Text 'x' -Label 'x' -Location 'test' } } | Should -Throw
        (Get-Content -Raw -LiteralPath $target) | Should -Be $before
        @(Get-ChildItem -LiteralPath (Join-Path $script:Pack 'taxonomy' 'Origin') -Force -Filter '*.tmp').Count | Should -Be 0
    }
}
