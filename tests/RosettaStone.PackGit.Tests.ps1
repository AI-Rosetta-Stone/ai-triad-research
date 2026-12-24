#Requires -Version 7.0
# Tag: unit (t/3174): the PowerShell reader of lib/topic/pack-git-policy.json runs every shared case.

BeforeDiscovery {
    $Data = Get-Content -Raw (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'pack-git-policy-cases.json') | ConvertFrom-Json -AsHashtable -Depth 20
    $script:PolicyCases = @($Data.cases | ForEach-Object { @{ Id = $_.id; Case = $_ } })
}

BeforeAll {
    $script:Repo = Split-Path $PSScriptRoot -Parent
    Import-Module (Join-Path $script:Repo 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force
    $script:Saved = @{ HOME = $env:HOME; XDG_CONFIG_HOME = $env:XDG_CONFIG_HOME; USERPROFILE = $env:USERPROFILE }
}

AfterAll {
    foreach ($Name in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($Name, $script:Saved[$Name]) }
}

Describe 'the pack git policy, shared cases' {
    It '<Id>' -ForEach $script:PolicyCases {
        $Pack = Join-Path $TestDrive "pack-$Id"
        $User = Join-Path $TestDrive "home-$Id"
        $null = New-Item -ItemType Directory -Path $Pack, $User -Force
        # The case's global git config is the only one the test user has (GIT_* variables are cleared by the reader, so HOME carries it).
        $env:HOME = $User; $env:USERPROFILE = $User; $env:XDG_CONFIG_HOME = $User
        if ($Case.ContainsKey('global')) { [System.IO.File]::WriteAllText((Join-Path $User '.gitconfig'), $Case.global) }
        if ($Case.ContainsKey('setup')) {
            $env:GIT_CONFIG_GLOBAL = Join-Path $User 'none'; $env:GIT_CONFIG_NOSYSTEM = '1'
            try {
                foreach ($Arguments in $Case.setup) {
                    $null = & git -C $Pack -c user.name=test -c user.email=test@example.invalid @Arguments 2>&1
                    $LASTEXITCODE | Should -Be 0 -Because "setup: git $($Arguments -join ' ')"
                }
            }
            finally { Remove-Item Env:GIT_CONFIG_GLOBAL, Env:GIT_CONFIG_NOSYSTEM }
        }
        if ($Case.ContainsKey('files')) {
            foreach ($Relative in $Case.files.Keys) {
                $File = Join-Path $Pack $Relative
                $null = New-Item -ItemType Directory -Path (Split-Path $File -Parent) -Force
                [System.IO.File]::WriteAllText($File, $Case.files[$Relative])
            }
        }
        if ($Case.ContainsKey('links')) {
            foreach ($Link in $Case.links) {
                $At = Join-Path $Pack $Link.path
                $Target = Join-Path $Pack $Link.target
                $null = New-Item -ItemType Directory -Path (Split-Path $At -Parent) -Force
                $Type = if ($Link.kind -eq 'dir' -and $IsWindows) { 'Junction' } else { 'SymbolicLink' }
                try { $null = New-Item -ItemType $Type -Path $At -Target $Target -ErrorAction Stop }
                catch { Set-ItResult -Skipped -Because "this machine cannot create the link: $($_.Exception.Message)"; return }
            }
        }

        $Result = & (Get-Module RosettaStone) { param($P) Test-RSPackGit -Path $P } $Pack

        $Result.Verdict | Should -Be $Case.expect.verdict -Because "reason '$($Result.Reason)' key '$($Result.Key)' path '$($Result.Path)'"
        if ($Case.expect.verdict -eq 'refuse') {
            $Result.Reason | Should -Be $Case.expect.reason
            if ($Case.expect.ContainsKey('key')) { $Result.Key | Should -BeExactly $Case.expect.key }
        }
    }
}
