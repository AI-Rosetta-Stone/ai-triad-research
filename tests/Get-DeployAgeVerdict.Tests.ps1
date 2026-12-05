# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/4194, SO condition C3 (p/682#16): a git ERROR exit code (128+) must never be read as "not an
# ancestor" (exit 1) — those are different things and conflating them refuses a deploy on a git
# hiccup, not a real older-commit case.

BeforeAll {
    . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'Get-DeployAgeVerdict.ps1')
}

Describe 'Get-DeployAgeVerdict' {
    It 'no active prod revision (first deploy) -> proceed' {
        $v = Get-DeployAgeVerdict -ProdRevisionName '' -MergeBaseExitCode $null
        $v.Action | Should -Be 'proceed'
        $v.Reason | Should -Be 'no-active-prod-revision'
    }

    It 'exit 0 (is-ancestor) -> proceed' {
        $v = Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7eb71fb-87472' -MergeBaseExitCode 0
        $v.Action | Should -Be 'proceed'
        $v.Reason | Should -Be 'is-ancestor'
    }

    It 'FIRE ARM: exit 1 (confirmed NOT an ancestor) -> refuse' {
        $v = Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7eb71fb-87472' -MergeBaseExitCode 1
        $v.Action | Should -Be 'refuse'
        $v.Reason | Should -Be 'not-ancestor-older-deploy'
        $v.RunningShort | Should -Be '7eb71fb'
    }

    # t/1004: the three inconclusive cases below used to warn-proceed (fail OPEN, SO C3). They now REFUSE by default; see the
    # 'inconclusive read (t/1004)' Describe for the override arms. SO C3's point survives: exit 128 is still NOT read as a
    # confirmed older commit (its Reason is inconclusive-read-fail-closed, not not-ancestor-older-deploy, and Inconclusive is set).
    It 'SO C3: exit 128 (a real git ERROR, e.g. a bad ref) is INCONCLUSIVE: refuse by default, never the older-commit verdict' {
        $v = Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7eb71fb-87472' -MergeBaseExitCode 128
        $v.Action | Should -Be 'refuse'
        $v.Reason | Should -Be 'inconclusive-read-fail-closed'
        $v.Reason | Should -Not -Be 'not-ancestor-older-deploy'
        $v.Detail | Should -Be 'git-error-exit-128'
        $v.Inconclusive | Should -BeTrue
    }

    It 'an unparseable revision name -> refuse by default (t/1004), regardless of exit code' {
        $v = Get-DeployAgeVerdict -ProdRevisionName 'some-hand-created-revision' -MergeBaseExitCode 1
        $v.Action | Should -Be 'refuse'
        $v.Reason | Should -Be 'inconclusive-read-fail-closed'
        $v.Detail | Should -Be 'unparseable-revision-name'
        $v.Inconclusive | Should -BeTrue
    }

    It 'a parseable name but an unresolvable SHA (merge-base never ran) -> refuse by default (t/1004)' {
        $v = Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7eb71fb-87472' -MergeBaseExitCode $null
        $v.Action | Should -Be 'refuse'
        $v.Reason | Should -Be 'inconclusive-read-fail-closed'
        $v.Detail | Should -Be 'unresolvable-sha'
        $v.Inconclusive | Should -BeTrue
    }
}

# t/1004 (TL p/9#1068, #1073): a fail-open branch plus an older SHA could downgrade prod, so an inconclusive read refuses unless
# a RECORDED override (skip_age_guard=true plus a go_ref naming the full sha) was accepted. The override never relaxes a definite
# refuse. Every case is two-armed: refuse without the override, warn-proceed with it.
Describe 'Get-DeployAgeVerdict: inconclusive read (t/1004)' {
    It 'REFUSES by default, with the original reason in Detail and Inconclusive set (<Name>)' -ForEach @(
        @{ Name = 'unparseable-revision-name'; Rev = 'some-hand-created-revision'; Exit = 1 }
        @{ Name = 'unresolvable-sha';          Rev = 'taxonomy-editor--deploy-7eb71fb-87472'; Exit = $null }
        @{ Name = 'git-error-exit-128';        Rev = 'taxonomy-editor--deploy-7eb71fb-87472'; Exit = 128 }
        @{ Name = 'git-error-exit-2';          Rev = 'taxonomy-editor--deploy-7eb71fb-87472'; Exit = 2 }
    ) {
        $v = Get-DeployAgeVerdict -ProdRevisionName $Rev -MergeBaseExitCode $Exit
        $v.Action | Should -Be 'refuse'
        $v.Reason | Should -Be 'inconclusive-read-fail-closed'
        $v.Detail | Should -Be $Name
        $v.Inconclusive | Should -BeTrue
    }
    It 'PROCEEDS WITH A WARNING only when a recorded override was accepted, and says it was overridden (<Name>)' -ForEach @(
        @{ Name = 'unparseable-revision-name'; Rev = 'some-hand-created-revision'; Exit = 1 }
        @{ Name = 'unresolvable-sha';          Rev = 'taxonomy-editor--deploy-7eb71fb-87472'; Exit = $null }
        @{ Name = 'git-error-exit-128';        Rev = 'taxonomy-editor--deploy-7eb71fb-87472'; Exit = 128 }
        @{ Name = 'git-error-exit-2';          Rev = 'taxonomy-editor--deploy-7eb71fb-87472'; Exit = 2 }
    ) {
        $v = Get-DeployAgeVerdict -ProdRevisionName $Rev -MergeBaseExitCode $Exit -OverrideAccepted $true
        $v.Action | Should -Be 'warn-proceed'
        $v.Reason | Should -Be $Name
        $v.Overridden | Should -BeTrue
        $v.Inconclusive | Should -BeNullOrEmpty
    }
    It 'an override NOT accepted ($false) is the default: still refuses' {
        (Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7eb71fb-87472' -MergeBaseExitCode 128 -OverrideAccepted $false).Action | Should -Be 'refuse'
    }
    It 'a DEFINITE older-commit refuse (exit 1) stays a refuse WITH the override, with no Inconclusive flag' {
        foreach ($c in @($null, [pscustomobject]@{ Contained = $false; Error = $null; Files = @('x.ts') }, [pscustomobject]@{ Contained = $false; Error = 'no merge-base'; Files = @() })) {
            $v = Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7eb71fb-87472' -MergeBaseExitCode 1 -Containment $c -OverrideAccepted $true
            $v.Action | Should -Be 'refuse'
            $v.Reason | Should -Be 'not-ancestor-older-deploy'
            $v.Inconclusive | Should -BeNullOrEmpty
        }
    }
    It 'the override changes nothing for exit 0, a contained change, or a first deploy' {
        (Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7eb71fb-87472' -MergeBaseExitCode 0 -OverrideAccepted $true).Reason | Should -Be 'is-ancestor'
        (Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7eb71fb-87472' -MergeBaseExitCode 1 -Containment ([pscustomobject]@{ Contained = $true; Error = $null; Files = @() }) -OverrideAccepted $true).Reason | Should -Be 'not-ancestor-but-changes-contained'
        # A genuine first deploy (no active prod revision) proceeds with or without the override: it is not an inconclusive read.
        foreach ($o in @($false, $true)) {
            $v = Get-DeployAgeVerdict -ProdRevisionName '' -MergeBaseExitCode $null -OverrideAccepted $o
            $v.Action | Should -Be 'proceed'
            $v.Reason | Should -Be 'no-active-prod-revision'
        }
    }
}

Describe 'Test-DeployGoRef (t/949): the one go_ref rule' {
    BeforeAll { $script:G = '0123456789abcdef0123456789abcdef01234567'; $script:H = 'fedcba9876543210fedcba9876543210fedcba98' }
    It 'accepts a go that starts with t/N#M and contains the full sha (anything between and after)' {
        (Test-DeployGoRef -GoRef "t/949#6 go sha $($script:G)" -RequestedSha $script:G).Valid | Should -BeTrue
        (Test-DeployGoRef -GoRef "t/9#1$($script:G)" -RequestedSha $script:G).Valid | Should -BeTrue
        (Test-DeployGoRef -GoRef "t/9#1 for $($script:H) and $($script:G)" -RequestedSha $script:G).Valid | Should -BeTrue -Because 'it contains the deployed sha'
    }
    It 'refuses empty, no t/N#M prefix, another sha, an abbreviated sha, a non-full requested sha' {
        foreach ($bad in @($null, '', "go sha $($script:G)", "ping p/9#1 $($script:G)", 't/949#6', "t/949 $($script:G)", "t/949#6 go sha $($script:H)", "t/949#6 go sha $($script:G.Substring(0, 12))", "t/949#6 $($script:G.ToUpper())")) {
            (Test-DeployGoRef -GoRef $bad -RequestedSha $script:G).Valid | Should -BeFalse -Because "[$bad]"
        }
        (Test-DeployGoRef -GoRef "t/949#6 $($script:G.Substring(0, 12))" -RequestedSha $script:G.Substring(0, 12)).Valid | Should -BeFalse -Because 'an abbreviated requested sha fails closed'
        (Test-DeployGoRef -GoRef "t/949#6 $($script:G)" -RequestedSha $null).Valid | Should -BeFalse
    }
    It 'gives the reason that names what is wrong' {
        (Test-DeployGoRef -GoRef 'x' -RequestedSha $script:G).Reason | Should -Match 't/N#M'
        (Test-DeployGoRef -GoRef "t/1#1 $($script:H)" -RequestedSha $script:G).Reason | Should -Match 'full sha being deployed'
        (Test-DeployGoRef -GoRef "t/1#1 $($script:G)" -RequestedSha 'abc').Reason | Should -Match 'full 40-hex sha'
    }
    It 'Test-DeployAgeOverride uses it: the same go_ref refusals, with its own prefix checks first' {
        (Test-DeployAgeOverride -SkipAgeGuard 'true' -GoRef "go $($script:G)" -RequestedSha $script:G).Valid | Should -BeFalse
        (Test-DeployAgeOverride -SkipAgeGuard 'true' -GoRef "t/1#1 $($script:G)" -RequestedSha $script:G).Valid | Should -BeTrue
        (Test-DeployAgeOverride -SkipAgeGuard 'false' -GoRef "t/1#1 $($script:G)" -RequestedSha $script:G).Valid | Should -BeFalse
    }
}

Describe 'Test-DeployAgeOverride (t/1004)' {
    BeforeAll {
        $script:Sha = '0123456789abcdef0123456789abcdef01234567'
        $script:Other = 'fedcba9876543210fedcba9876543210fedcba98'
    }
    It 'valid: skip_age_guard true, t/N#M and the full sha in go_ref' {
        $o = Test-DeployAgeOverride -SkipAgeGuard 'true' -GoRef "t/1004#3 go for $script:Sha" -RequestedSha $script:Sha
        $o.Valid | Should -BeTrue
        $o.Requested | Should -BeTrue
    }
    It 'not requested: skip_age_guard false, empty, absent or any other spelling is never valid and not Requested' {
        foreach ($s in @('false', '', $null, 'True', 'TRUE', 'yes')) {
            $o = Test-DeployAgeOverride -SkipAgeGuard $s -GoRef "t/1004#3 $script:Sha" -RequestedSha $script:Sha
            $o.Valid | Should -BeFalse -Because "skip_age_guard '$s'"
            $o.Requested | Should -BeFalse
        }
    }
    It 'a missing, empty or malformed go_ref is not valid (requested but refused)' {
        foreach ($g in @($null, '', "  t/1004#3 $script:Sha", "1004#3 $script:Sha", "t/1004 $script:Sha", "t/x#3 $script:Sha", "see ticket $script:Sha", $script:Sha)) {
            $o = Test-DeployAgeOverride -SkipAgeGuard 'true' -GoRef $g -RequestedSha $script:Sha
            $o.Valid | Should -BeFalse -Because "go_ref '$g'"
            $o.Requested | Should -BeTrue
        }
    }
    It "another commit's sha in go_ref is not valid, nor a short sha, nor an upper-case one" {
        (Test-DeployAgeOverride -SkipAgeGuard 'true' -GoRef "t/1004#3 $script:Other" -RequestedSha $script:Sha).Valid | Should -BeFalse
        (Test-DeployAgeOverride -SkipAgeGuard 'true' -GoRef "t/1004#3 $($script:Sha.Substring(0, 12))" -RequestedSha $script:Sha).Valid | Should -BeFalse
        (Test-DeployAgeOverride -SkipAgeGuard 'true' -GoRef "t/1004#3 $($script:Sha.ToUpper())" -RequestedSha $script:Sha).Valid | Should -BeFalse
    }
    It 'a requested sha that is not a full lower-case 40-hex sha fails closed, even when go_ref contains it' {
        foreach ($r in @($null, '', 'abc1234', $script:Sha.ToUpper(), ($script:Sha + 'a'))) {
            $o = Test-DeployAgeOverride -SkipAgeGuard 'true' -GoRef "t/1004#3 $r" -RequestedSha $r
            $o.Valid | Should -BeFalse -Because "requested sha '$r'"
        }
    }
    It 'composes with the verdict: a go for ANOTHER commit leaves an inconclusive read refused' {
        $o = Test-DeployAgeOverride -SkipAgeGuard 'true' -GoRef "t/1004#3 $script:Other" -RequestedSha $script:Sha
        (Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7eb71fb-87472' -MergeBaseExitCode 128 -OverrideAccepted $o.Valid).Action | Should -Be 'refuse'
        $ok = Test-DeployAgeOverride -SkipAgeGuard 'true' -GoRef "t/1004#3 $script:Sha" -RequestedSha $script:Sha
        (Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7eb71fb-87472' -MergeBaseExitCode 128 -OverrideAccepted $ok.Valid).Action | Should -Be 'warn-proceed'
    }
}

# t/670 (t/579; TL p/9#660, DeployAzure p/227#27): a hotfix built off a side branch whose changes
# reached main as separately SQUASHED PRs is never an ancestor of main. When the requested SHA is
# not a descendant, the deploy proceeds only if `git diff <merge-base> <running>` reverse-applies
# onto the requested tree. Every other case refuses, naming the files.
Describe 'Get-DeployAgeVerdict: containment when not a descendant (t/670)' {
    It 'exit 1 + contained -> proceed' {
        $v = Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7e6241b-1' -MergeBaseExitCode 1 -Containment ([pscustomobject]@{ Contained = $true; Error = $null; Files = @('a') })
        $v.Action | Should -Be 'proceed'
        $v.Reason | Should -Be 'not-ancestor-but-changes-contained'
    }
    It 'exit 1 + not contained, + an unverifiable check, + no check at all -> refuse (fail closed)' {
        foreach ($c in @([pscustomobject]@{ Contained = $false; Error = $null; Files = @('x.ts') }, [pscustomobject]@{ Contained = $false; Error = 'no merge-base'; Files = @() }, $null)) {
            $v = Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7e6241b-1' -MergeBaseExitCode 1 -Containment $c
            $v.Action | Should -Be 'refuse'
            $v.Reason | Should -Be 'not-ancestor-older-deploy'
        }
    }
    It 'containment is never consulted for exit 0 or a git error' {
        $c = [pscustomobject]@{ Contained = $false; Error = 'x'; Files = @() }
        (Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7e6241b-1' -MergeBaseExitCode 0 -Containment $c).Action | Should -Be 'proceed'
        (Get-DeployAgeVerdict -ProdRevisionName 'taxonomy-editor--deploy-7e6241b-1' -MergeBaseExitCode 128 -Containment $c).Reason | Should -Be 'inconclusive-read-fail-closed'
    }
}

Describe 'Test-DeployChangesContained against a real scratch repo (t/670)' {
    BeforeAll {
        $script:repo = Join-Path ([System.IO.Path]::GetTempPath()) ("t670-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $script:repo | Out-Null
        function script:G { & git -C $script:repo @args 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { throw "git $($args -join ' ') failed" } }
        function script:Head { (& git -C $script:repo rev-parse HEAD).Trim() }
        function script:Put([string]$path, [string]$text) { Set-Content -LiteralPath (Join-Path $script:repo $path) -Value $text -NoNewline }
        G init -q -b main
        G config user.email 't@t'; G config user.name 't'; G config core.autocrlf false
        Put 'a.txt' "a1`na2`na3`na4`na5`na6`na7`na8`n"; Put 'b.txt' "b1`nb2`nb3`n"; Put 'c.txt' "c1`nc2`n"
        G add -A; G commit -q -m base
        $script:base = Head
        # The hotfix side branch: two commits, changing a.txt and b.txt.
        G checkout -q -b hotfix
        Put 'a.txt' "a1`nA2`na3`na4`na5`na6`na7`na8`n"; G commit -q -am 'hotfix 1'
        Put 'b.txt' "b1`nB2`nb3`n"; G commit -q -am 'hotfix 2'
        $script:running = Head
        # main: an unrelated change, then BOTH hotfix changes as ONE squashed commit, then later work.
        G checkout -q main
        Put 'c.txt' "c1`nC2`n"; G commit -q -am 'unrelated'
        $script:mainWithout = Head
        Put 'a.txt' "a1`nA2`na3`na4`na5`na6`na7`na8`n"; Put 'b.txt' "b1`nB2`nb3`n"; G commit -q -am 'squash of hotfix 1+2'
        Put 'c.txt' "c1`nC2`nc3`n"; G commit -q -am 'later, unrelated'
        $script:mainContained = Head
        # One hunk of the hotfix reverted on top of the contained main.
        G checkout -q -b reverted
        Put 'b.txt' "b1`nb2`nb3`n"; G commit -q -am 'revert the b.txt hunk'
        $script:reverted = Head
        # A later change to the SAME lines the hotfix touched (overlapping), on top of the contained main.
        G checkout -q main; G checkout -q -b overlap
        Put 'a.txt' "a1`nA2-edited`na3`na4`na5`na6`na7`na8`n"; G commit -q -am 'later edit to the hotfix line'
        $script:overlap = Head
        # A plain descendant of the running commit.
        G checkout -q hotfix; G checkout -q -b descendant
        Put 'c.txt' "c1`nc2`nc3`n"; G commit -q -am 'on top of the hotfix'
        $script:descendant = Head
    }
    AfterAll { Remove-Item -LiteralPath $script:repo -Recurse -Force -ErrorAction SilentlyContinue }

    It "today's real shape: the hotfix squashed into main, plus later work -> contained" {
        $r = Test-DeployChangesContained -Running $script:running -Requested $script:mainContained -RepoPath $script:repo
        $r.Contained | Should -BeTrue
        $r.Error | Should -BeNullOrEmpty
        $r.MergeBase | Should -Be $script:base
        @($r.UniqueCommits).Count | Should -Be 2
    }
    It 'an older main without the squash -> not contained, naming the files' {
        $r = Test-DeployChangesContained -Running $script:running -Requested $script:mainWithout -RepoPath $script:repo
        $r.Contained | Should -BeFalse
        $r.Files | Should -Contain 'a.txt'
        $r.Files | Should -Contain 'b.txt'
    }
    It 'one hunk of the hotfix reverted -> not contained, naming that file' {
        $r = Test-DeployChangesContained -Running $script:running -Requested $script:reverted -RepoPath $script:repo
        $r.Contained | Should -BeFalse
        $r.Files | Should -Contain 'b.txt'
        $r.Files | Should -Not -Contain 'a.txt'
    }
    It 'a later change to the same lines the hotfix touched -> not contained (fail closed, a human decides)' {
        $r = Test-DeployChangesContained -Running $script:running -Requested $script:overlap -RepoPath $script:repo
        $r.Contained | Should -BeFalse
        $r.Files | Should -Contain 'a.txt'
    }
    It 'a plain descendant -> contained (the workflow also accepts it on ancestry alone)' {
        $r = Test-DeployChangesContained -Running $script:running -Requested $script:descendant -RepoPath $script:repo
        $r.Contained | Should -BeTrue
    }
    It 'an unresolvable commit -> not contained, with an error (never throws)' {
        $r = Test-DeployChangesContained -Running $script:running -Requested ('f' * 40) -RepoPath $script:repo
        $r.Contained | Should -BeFalse
        $r.Error | Should -Match 'no merge-base'
    }
    It 't/674 item 1: a RUNNING commit that is not in the clone -> "not fetchable", not "no merge-base"' {
        $gone = 'e' * 40
        $r = Test-DeployChangesContained -Running $gone -Requested $script:mainContained -RepoPath $script:repo
        $r.Contained | Should -BeFalse
        $r.Error | Should -Be "running commit $gone not fetchable (its branch may have been deleted while prod still runs it)"
        $r.Error | Should -Not -Match 'no merge-base'
        # The verdict reads 'unverifiable', and refuses.
        $v = Get-DeployAgeVerdict -ProdRevisionName 'app--deploy-eeeeeee-1' -MergeBaseExitCode 1 -Containment $r
        $v.Action | Should -Be 'refuse'
        $v.Detail | Should -Match '^containment unverifiable: running commit e+ not fetchable'
    }
}

Describe 'Get-DeployApplyFailure: reading a failed git apply (t/674 item 2)' {
    It 'a fatal: line -> Error set, so the refusal reads unverifiable, not changes missing' {
        $out = @(
            'error: unable to read sha1 file of a.txt (1234abcd)',
            "fatal: unable to fetch blob 1234abcd from promisor remote 'origin'"
        )
        $f = Get-DeployApplyFailure -Output $out
        $f.Error | Should -Be "git apply could not run the check (fatal: unable to fetch blob 1234abcd from promisor remote 'origin')"
        @($f.Files).Count | Should -Be 0
        $c = [pscustomobject]@{ Contained = $false; MergeBase = 'm'; UniqueCommits = @(); Files = @('a.txt'); Error = $f.Error }
        $v = Get-DeployAgeVerdict -ProdRevisionName 'app--deploy-abc1234-1' -MergeBaseExitCode 1 -Containment $c
        $v.Action | Should -Be 'refuse'
        $v.Detail | Should -Match '^containment unverifiable: git apply could not run the check'
    }
    It 'ordinary patch failures -> no Error, the files named once each' {
        $out = @(
            'error: patch failed: a.txt:1',
            'error: a.txt: patch does not apply',
            'error: while searching for: b.txt',
            'error: b.txt: patch does not apply'
        )
        $f = Get-DeployApplyFailure -Output $out
        $f.Error | Should -BeNullOrEmpty
        @($f.Files) | Should -Be @('a.txt', 'b.txt')
    }
    It 'ErrorRecord objects from 2>&1 and an empty output are both read without throwing' {
        $rec = [System.Management.Automation.ErrorRecord]::new([System.Exception]::new('fatal: bad object deadbeef'), 'NativeCommandError', 'NotSpecified', $null)
        (Get-DeployApplyFailure -Output @($rec)).Error | Should -Match 'fatal: bad object deadbeef'
        $empty = Get-DeployApplyFailure -Output $null
        $empty.Error | Should -BeNullOrEmpty
        @($empty.Files).Count | Should -Be 0
    }
}
