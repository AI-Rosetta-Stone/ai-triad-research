# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'ConvertFrom-TopicCliOutput (t/3405)' -Tag 'topic','debate' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    }

    It 'accepts a result with stats and ignores a JSON log line after it' {
        $text = @'
{
  "success": true,
  "stats": {
    "apiCalls": 2,
    "usage": []
  }
}
{"level":"info","message":"debate finished"}
'@
        $r = & (Get-Module AITriad) { param($T) ConvertFrom-TopicCliOutput -Text $T } $text
        $r.success | Should -BeTrue
        $r.stats.apiCalls | Should -Be 2
        $r.stats.usage.Count | Should -Be 0
        $r.PSObject.Properties['level'] | Should -BeNullOrEmpty
    }

    It 'accepts stats without a success field and skips a later JSON log line' {
        $text = @'
{"stats":{"usage":[]}}
{"level":"info","message":"debate finished","notTheResult":true}
'@
        $r = & (Get-Module AITriad) { param($T) ConvertFrom-TopicCliOutput -Text $T } $text
        $r.stats.usage.Count | Should -Be 0
        $r.PSObject.Properties['notTheResult'] | Should -BeNullOrEmpty
    }

    It 'returns null when no candidate is a result' {
        $text = '{"level":"info","message":"debate finished"}'
        $r = & (Get-Module AITriad) { param($T) ConvertFrom-TopicCliOutput -Text $T } $text
        $r | Should -BeNullOrEmpty
    }
}
