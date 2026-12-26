# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Removing a lock file (t/3441)' -Tag 'unit', 'topic' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force
    }

    It 'can be removed while a waiting run reads it' {
        $lock = Join-Path $TestDrive 'read.lock'
        [System.IO.File]::WriteAllText($lock, "$PID 1")
        # The share mode Test-RSLockStale opens with.
        $reader = [System.IO.FileStream]::new($lock, 'Open', 'Read', [System.IO.FileShare]'ReadWrite, Delete')
        try { & (Get-Module RosettaStone) { param($F) Remove-RSFileLock -File $F } $lock 3>&1 | Should -BeNullOrEmpty }
        finally { $reader.Dispose() }
        Test-Path -LiteralPath $lock | Should -BeFalse
    }

    It 'reports the lock as held, and says why, when access to it is refused' -Skip:(-not $IsWindows) {
        # A folder where the lock file goes refuses the create with UnauthorizedAccessException, as a file being deleted can.
        $lock = Join-Path $TestDrive 'denied.lock'
        $null = New-Item -ItemType Directory -Path $lock
        $said = @(& (Get-Module RosettaStone) { param($F) Lock-RSFile -File $F } $lock 3>&1)
        $said[-1] | Should -BeFalse
        @($said | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }).Count | Should -Be 1
    }

    It 'warns and does not throw when the file stays held' -Skip:(-not $IsWindows) {
        $lock = Join-Path $TestDrive 'held.lock'
        [System.IO.File]::WriteAllText($lock, "$PID 1")
        $holder = [System.IO.FileStream]::new($lock, 'Open', 'Read', [System.IO.FileShare]::Read)
        try { $said = @(& (Get-Module RosettaStone) { param($F) Remove-RSFileLock -File $F } $lock 3>&1) }
        finally { $holder.Dispose() }
        $said.Count | Should -Be 1
        $said[0].Message | Should -BeLike "*'$lock' could not be removed*"
    }
}

Describe 'The key check leaves a stored key alone (t/3436)' -Tag 'health' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    }

    It 'writes and deletes nothing when <Case>' -ForEach @(
        @{ Case = 'a gemini key is stored'; Success = $true; Has = $true; Pass = $true }
        @{ Case = 'the key state cannot be read'; Success = $false; Has = $false; Pass = $false }
    ) {
        Mock Invoke-RemoteCheck -ModuleName AITriad -MockWith { [pscustomobject]@{ Success = $Success; Body = [pscustomobject]@{ has = $Has }; Error = 'no'; ResponseMs = 1 } }
        Mock Invoke-WebRequest -ModuleName AITriad -MockWith { [pscustomobject]@{ StatusCode = 200 } }
        $r = InModuleScope AITriad { Test-CuiAi001 -BaseUrl 'http://localhost:1' }
        Should -Invoke Invoke-WebRequest -ModuleName AITriad -Times 0 -Exactly
        $r.Pass | Should -Be $Pass
    }

    It 'writes and deletes nothing when a successful reply has no has field' {
        Mock Invoke-RemoteCheck -ModuleName AITriad -MockWith { [pscustomobject]@{ Success = $true; Body = '<html>'; Error = ''; ResponseMs = 1 } }
        Mock Invoke-WebRequest -ModuleName AITriad -MockWith { [pscustomobject]@{ StatusCode = 200 } }
        $r = InModuleScope AITriad { Test-CuiAi001 -BaseUrl 'http://localhost:1' }
        Should -Invoke Invoke-WebRequest -ModuleName AITriad -Times 0 -Exactly
        $r.Pass | Should -BeFalse
    }

    It 'stores and deletes its own key when none is stored' {
        Mock Invoke-RemoteCheck -ModuleName AITriad -MockWith { [pscustomobject]@{ Success = $true; Body = [pscustomobject]@{ has = $false }; Error = ''; ResponseMs = 1 } }
        Mock Invoke-WebRequest -ModuleName AITriad -MockWith { [pscustomobject]@{ StatusCode = 200 } }
        $null = InModuleScope AITriad { Test-CuiAi001 -BaseUrl 'http://localhost:1' }
        Should -Invoke Invoke-WebRequest -ModuleName AITriad -Times 2 -Exactly
    }
}
