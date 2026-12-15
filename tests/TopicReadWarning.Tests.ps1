# Tag: unit (t/1973 slice 7)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Write-TopicReadWarning and Send-TopicPendingWarning: a quiet read (a camp-parameter generator, which runs while PowerShell binds a parameter) parks its fallback WARN, and the next
    ordinary read writes it once. Without this the generator's read spent the once-per-process WARN and a fallback went unlogged (Finalize-Summary golden, #7321).
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:Reset { InModuleScope AITriad { $script:TopicReadQuiet = $false; $script:TopicReadPending.Clear(); $script:TopicManifestReadWarned = [System.Collections.Generic.HashSet[string]]::new() } }
}

Describe 'Write-TopicReadWarning (t/1973 slice 7)' -Tag 'unit' {
    BeforeEach { script:Reset }
    AfterAll { script:Reset }

    It 'an ordinary read writes the warning once and marks the key warned' {
        $r = InModuleScope AITriad {
            $a = @(Write-TopicReadWarning -Key 'k1' -Message 'm1' 3>&1)
            $b = @(Write-TopicReadWarning -Key 'k1' -Message 'm1' 3>&1)
            @{ First = $a.Count; Text = "$($a[0])"; Second = $b.Count; Warned = $script:TopicManifestReadWarned.Contains('k1'); Pending = $script:TopicReadPending.Count }
        }
        $r.First | Should -Be 1
        $r.Text | Should -Be 'm1'
        $r.Second | Should -Be 0
        $r.Warned | Should -BeTrue
        $r.Pending | Should -Be 0
    }
    It 'a quiet read writes nothing, does NOT mark the key warned, and parks the message once per key' {
        $r = InModuleScope AITriad {
            $script:TopicReadQuiet = $true
            $a = @(Write-TopicReadWarning -Key 'k2' -Message 'm2' 3>&1)
            $b = @(Write-TopicReadWarning -Key 'k2' -Message 'm2' 3>&1)
            $c = @(Write-TopicReadWarning -Key 'k3' -Message 'm3' 3>&1)
            @{ Out = $a.Count + $b.Count + $c.Count; Warned = $script:TopicManifestReadWarned.Contains('k2'); Pending = $script:TopicReadPending.Count; Keys = @($script:TopicReadPending | ForEach-Object { $_.Key }); Msg = $script:TopicReadPending[0].Message }
        }
        $r.Out | Should -Be 0
        $r.Warned | Should -BeFalse
        $r.Pending | Should -Be 2
        $r.Keys | Should -Be @('k2', 'k3')
        $r.Msg | Should -Be 'm2'
    }
    It 'a key already warned is neither written nor parked, quiet or not' {
        $r = InModuleScope AITriad {
            [void]$script:TopicManifestReadWarned.Add('k4')
            $a = @(Write-TopicReadWarning -Key 'k4' -Message 'm4' 3>&1)
            $script:TopicReadQuiet = $true
            $b = @(Write-TopicReadWarning -Key 'k4' -Message 'm4' 3>&1)
            @{ Out = $a.Count + $b.Count; Pending = $script:TopicReadPending.Count }
        }
        $r.Out | Should -Be 0
        $r.Pending | Should -Be 0
    }
}

Describe 'Send-TopicPendingWarning (t/1973 slice 7)' -Tag 'unit' {
    BeforeEach { script:Reset }
    AfterAll { script:Reset }

    It 'writes every parked warning once at the first ordinary read, in order, and empties the list' {
        $r = InModuleScope AITriad {
            $script:TopicReadQuiet = $true
            Write-TopicReadWarning -Key 'a' -Message 'first'
            Write-TopicReadWarning -Key 'b' -Message 'second'
            $script:TopicReadQuiet = $false
            $out = @(Send-TopicPendingWarning 3>&1 | ForEach-Object { "$_" })
            $again = @(Send-TopicPendingWarning 3>&1)
            @{ Out = $out; Again = $again.Count; Pending = $script:TopicReadPending.Count; WarnedA = $script:TopicManifestReadWarned.Contains('a'); WarnedB = $script:TopicManifestReadWarned.Contains('b') }
        }
        $r.Out | Should -Be @('first', 'second')
        $r.Again | Should -Be 0
        $r.Pending | Should -Be 0
        $r.WarnedA | Should -BeTrue
        $r.WarnedB | Should -BeTrue
    }
    It 'writes nothing and keeps the parked warnings while a quiet read is running' {
        $r = InModuleScope AITriad {
            $script:TopicReadQuiet = $true
            Write-TopicReadWarning -Key 'q' -Message 'parked'
            $out = @(Send-TopicPendingWarning 3>&1)
            @{ Out = $out.Count; Pending = $script:TopicReadPending.Count }
        }
        $r.Out | Should -Be 0
        $r.Pending | Should -Be 1
    }
    It 'does not write a parked warning whose key was warned meanwhile' {
        $r = InModuleScope AITriad {
            $script:TopicReadQuiet = $true
            Write-TopicReadWarning -Key 'w' -Message 'parked'
            $script:TopicReadQuiet = $false
            [void]$script:TopicManifestReadWarned.Add('w')
            @{ Out = @(Send-TopicPendingWarning 3>&1).Count; Pending = $script:TopicReadPending.Count }
        }
        $r.Out | Should -Be 0
        $r.Pending | Should -Be 0
    }
    It 'the first ordinary read after a quiet one can be a cache HIT in Get-TopicNodePrefixMap, which must flush the parked warning itself' {
        $d = Join-Path ([System.IO.Path]::GetTempPath()) "trw-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Path $d -Force | Out-Null
        try {
            $r = InModuleScope AITriad -Parameters @{ D = $d } { param($D)
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                $script:TopicReadQuiet = $true
                $null = Get-TopicNodePrefixMap -DataRoot $D 3>&1
                $script:TopicReadQuiet = $false
                $first = @(Get-TopicNodePrefixMap -DataRoot $D 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
                $second = @(Get-TopicNodePrefixMap -DataRoot $D 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })
                @{ First = $first.Count; Text = "$($first[0])"; Second = $second.Count }
            }
            $r.First | Should -Be 1
            $r.Text | Should -BeLike '*topic.json not found*'
            $r.Second | Should -Be 0
        } finally { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'Get-AITriadTopicManifestForRead flushes a parked warning too, when it is the first ordinary read' {
        $d = Join-Path ([System.IO.Path]::GetTempPath()) "trw2-$([guid]::NewGuid().ToString('N').Substring(0,8))"
        New-Item -ItemType Directory -Path $d -Force | Out-Null
        try {
            $r = InModuleScope AITriad -Parameters @{ D = $d } { param($D)
                $script:TopicManifestReadCache = @{}; $script:TopicNodePrefixCache = @{}
                $script:TopicReadQuiet = $true
                Write-TopicReadWarning -Key 'parked-key' -Message 'a parked message'
                $script:TopicReadQuiet = $false
                $out = @(Get-AITriadTopicManifestForRead -DataRoot $D 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { "$_" })
                @{ Out = $out; Pending = $script:TopicReadPending.Count }
            }
            $r.Out | Should -Contain 'a parked message'
            $r.Pending | Should -Be 0
        } finally { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'does nothing when nothing is parked' {
        (InModuleScope AITriad { @(Send-TopicPendingWarning 3>&1).Count }) | Should -Be 0
    }
}
