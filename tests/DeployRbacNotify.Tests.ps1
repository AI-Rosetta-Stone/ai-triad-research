# t/3312: the weekly deploy-permission check, run WHOLE as a task would run it (a child pwsh), with a stand-in `az` and a real HTTP listener
# in place of the chat daemon. Nothing here reaches Azure or a collaborator.
# Invoke-Pester ./tests/DeployRbacNotify.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData
    $script:Devops = Join-Path $PSScriptRoot '..' 'operations' 'devops'
    $script:Notify = Join-Path $script:Devops 'deploy-rbac-notify.ps1'
    $script:Pwsh = (Get-Process -Id $PID).Path
    $script:Azure = '1423f0fa-651e-4aab-b2bd-63f45591f67c'
    $script:Lead = 'cad2074a-520d-414b-a665-d505a9d24de5'
    $script:RgScope = '/subscriptions/00000000-1111-2222-3333-444444444444/resourceGroups/ai-triad'
    $script:Manifest = Get-Content -Raw (Join-Path $script:Devops 'deploy-identity-rbac-manifest.json') | ConvertFrom-Json

    # The stand-in az: az.json is what it prints; az.exit makes it fail with az's kind of stderr.
    $script:FakeAz = Join-Path $TestDrive 'fake-az.ps1'
    Set-Content -LiteralPath $script:FakeAz -Value @'
Add-Content -LiteralPath (Join-Path $env:T3312_DIR 'az.args') -Value ($args -join ' ')
$code = Join-Path $env:T3312_DIR 'az.exit'
if (Test-Path -LiteralPath $code) { Write-Error 'Please run az login' -ErrorAction Continue; exit [int](Get-Content -Raw -LiteralPath $code) }
Get-Content -Raw -LiteralPath (Join-Path $env:T3312_DIR 'az.json')
exit 0
'@

    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $probe.Start(); $port = $probe.LocalEndpoint.Port; $probe.Stop()
    $script:ChatUri = "http://127.0.0.1:$port/api/mcp/"
    $script:Listener = [Net.HttpListener]::new()
    $script:Listener.Prefixes.Add($script:ChatUri); $script:Listener.Start()
    $script:Calls = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
    $script:Mode = [System.Collections.Concurrent.ConcurrentDictionary[string, string]]::new()
    $script:Server = Start-ThreadJob -ArgumentList $script:Listener, $script:Calls, $script:Mode -ScriptBlock {
        param($listener, $calls, $mode)
        $pings = @{}
        while ($listener.IsListening) {
            try { $c = $listener.GetContext() } catch { break }
            $call = ([IO.StreamReader]::new($c.Request.InputStream).ReadToEnd() | ConvertFrom-Json).params.arguments
            $in = $call.args[0] | ConvertFrom-Json
            if ($call.command -eq 'redeliver') { $ref = $in.ping; $to = $pings[$ref]; $body = '' }
            else { $ref = "p/1#$($pings.Count + 1)"; $to = $in.to; $body = $in.body; $pings[$ref] = $to }
            $calls.Enqueue((@{ command = $call.command; to = $to; body = $body; ping = $ref } | ConvertTo-Json -Compress))
            $delivery = if ($mode['all'] -eq 'failed') { @{ failed = @{ code = 'DaemonUnreachable' } } } else { @{ accepted = $true } }
            $answer = @{ ping = $ref; delivery = $delivery } | ConvertTo-Json -Depth 5 -Compress
            $bytes = [Text.Encoding]::UTF8.GetBytes((@{ result = @{ structuredContent = @{ result = @{ stdout = $answer } } } } | ConvertTo-Json -Depth 6 -Compress))
            $c.Response.ContentType = 'application/json'
            $c.Response.OutputStream.Write($bytes, 0, $bytes.Length); $c.Response.Close()
        }
    }

    # The live list matching the manifest, less any dropped by role, plus any extra ones.
    function Set-Az([string[]]$Drop = @(), [object[]]$Extra = @()) {
        $live = @($script:Manifest.expectedAssignments | Where-Object { $_.roleDefinitionName -notin $Drop } |
                ForEach-Object { @{ roleDefinitionName = $_.roleDefinitionName; scope = "$($script:RgScope)$($_.roleScopeSuffix)" } }) + $Extra
        Set-Content -LiteralPath (Join-Path $script:Dir 'az.json') -Value (ConvertTo-Json -InputObject @($live) -Depth 4)
    }
    function Invoke-Notify([string[]]$With = @('-Live')) {
        $env:T3312_DIR = $script:Dir
        $script:Output = @(& $script:Pwsh -NoProfile -File $script:Notify -RgScope $script:RgScope -Dir $script:Dir -ChatUri $script:ChatUri -AzPath $script:FakeAz @With 2>&1) -join "`n"
        $LASTEXITCODE
    }
    function Get-Call { @($script:Calls.ToArray() | ForEach-Object { $_ | ConvertFrom-Json }) }
    function Set-SendTime([double]$HoursAgo) {
        $path = Join-Path $script:Dir 'deploy-rbac-notify-state.json'
        $s = Get-Content -Raw $path | ConvertFrom-Json -AsHashtable -DateKind String
        $s.owners[$script:Azure].sentAt = (Get-Date).ToUniversalTime().AddHours(-$HoursAgo).ToString('o')
        Set-Content $path ($s | ConvertTo-Json -Depth 6 -Compress)
    }
}

AfterAll {
    $script:Listener.Stop(); $script:Listener.Close()
    $script:Server | Stop-Job -PassThru | Remove-Job -Force
    Remove-Item Env:T3312_DIR -ErrorAction SilentlyContinue
    Exit-IsolatedLocalAppData
}

Describe 'deploy-rbac-notify.ps1' {
    BeforeEach {
        $script:Dir = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null = New-Item -ItemType Directory -Path $script:Dir
        $script:Mode.Clear()
        $x = $null
        while ($script:Calls.TryDequeue([ref]$x)) { }
        Set-Az
    }

    It 'sends nothing when the live grants match, and asks az for the scope''s subscription' {
        Invoke-Notify | Should -Be 0 -Because $script:Output
        Get-Call | Should -BeNullOrEmpty
        Get-Content (Join-Path $script:Dir 'az.args') | Should -Be "role assignment list --assignee $($script:Manifest.principalAppId) --subscription 00000000-1111-2222-3333-444444444444 --all -o json"
        (Get-Content -Raw (Join-Path $script:Dir 'deploy-rbac-notify-last-success.json') | ConvertFrom-Json).drifted | Should -Be 0
    }

    It 'sends Azure one message naming a missing and an extra grant, without the subscription id' {
        Set-Az -Drop 'User Access Administrator' -Extra @{ roleDefinitionName = 'Owner'; scope = $script:RgScope }
        Invoke-Notify | Should -Be 0 -Because $script:Output
        $call = @(Get-Call)
        $call.Count | Should -Be 1
        $call[0].to | Should -Be $script:Azure
        $call[0].body | Should -BeLike '*2 open, 2 new.*'
        $call[0].body | Should -Match ([regex]::Escape('missing: `User Access Administrator` at `/resourceGroups/ai-triad`'))
        $call[0].body | Should -Match ([regex]::Escape('extra: `Owner` at `/resourceGroups/ai-triad`'))
        $call[0].body | Should -Not -BeLike '*00000000-1111*'
    }

    It 'repeats an unchanged drift after a week, not before' {
        Set-Az -Drop 'Contributor'
        Invoke-Notify | Should -Be 0 -Because $script:Output
        Set-SendTime 155
        Invoke-Notify | Should -Be 0 -Because $script:Output
        @(Get-Call).Count | Should -Be 1
        Set-SendTime 167.9
        Invoke-Notify | Should -Be 0 -Because $script:Output
        @(Get-Call).Count | Should -Be 2
    }

    It 'writes the planner''s warning about an unreadable send time to the log' {
        Set-Az -Drop 'Contributor'
        Invoke-Notify | Should -Be 0 -Because $script:Output
        $path = Join-Path $script:Dir 'deploy-rbac-notify-state.json'
        $s = Get-Content -Raw $path | ConvertFrom-Json -AsHashtable -DateKind String
        $s.owners[$script:Azure].sentAt = 'garbage'
        Set-Content $path ($s | ConvertTo-Json -Depth 6 -Compress)
        Invoke-Notify | Should -Be 0 -Because $script:Output
        Get-Content -Raw (Join-Path $script:Dir 'deploy-rbac-notify.log') | Should -BeLike '*WARN: alert summary: unreadable send time*'
    }

    It 'reports new drift at once' {
        Set-Az -Drop 'Contributor'
        Invoke-Notify | Should -Be 0 -Because $script:Output
        Set-Az -Drop 'Contributor', 'User Access Administrator'
        Invoke-Notify | Should -Be 0 -Because $script:Output
        @(Get-Call).Count | Should -Be 2
        (Get-Call)[1].body | Should -BeLike '*2 open, 1 new.*'
    }

    It 'does nothing, successfully, while another run holds the lock' {
        $held = [IO.File]::Open((Join-Path $script:Dir 'deploy-rbac-notify.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
        try { Invoke-Notify | Should -Be 0 -Because $script:Output }
        finally { $held.Dispose() }
        Test-Path (Join-Path $script:Dir 'az.args') | Should -BeFalse
        Get-Content -Raw (Join-Path $script:Dir 'deploy-rbac-notify.log') | Should -BeLike '*WARN: another run holds the lock*'
    }

    It 'fails, with what to do, when the lock cannot be opened for any other reason' {
        $null = New-Item -ItemType Directory -Path (Join-Path $script:Dir 'deploy-rbac-notify.lock')
        Invoke-Notify | Should -Be 1
        Test-Path (Join-Path $script:Dir 'az.args') | Should -BeFalse
        Get-Content -Raw (Join-Path $script:Dir 'deploy-rbac-notify.log') | Should -BeLike '*ERROR*nothing was checked*Next steps:*'
    }

    It 'counts only a held file as contention, not other I/O errors' {
        . (Join-Path $script:Devops 'scheduled' 'AlertSummary.ps1')
        Test-LockContention ([IO.IOException]::new('held', -2147024864)) | Should -BeTrue
        Test-LockContention ([IO.IOException]::new('held', 11)) | Should -BeTrue
        Test-LockContention ([IO.IOException]::new('disk full', -2147024784)) | Should -BeFalse
        Test-LockContention ([IO.DirectoryNotFoundException]::new('gone')) | Should -BeFalse
        Test-LockContention ([UnauthorizedAccessException]::new('denied')) | Should -BeFalse
    }

    It 'redelivers a message chat did not deliver, and reports the failed run' {
        Set-Az -Drop 'Contributor'
        $script:Mode['all'] = 'failed'
        Invoke-Notify | Should -Be 1
        $script:Mode.Clear()
        Invoke-Notify | Should -Be 0 -Because $script:Output
        (Get-Call).command | Should -Be 'send', 'redeliver'
    }

    It 'tells Azure once a day that the check could not run, never that there is no drift: <Name>' -ForEach @(
        @{ Name = 'az fails'; File = 'az.exit'; Value = '1'; Says = 'az login' }
        @{ Name = 'az prints something that is not a list'; File = 'az.json'; Value = 'no subscription'; Says = 'gave no list' }
    ) {
        Set-Content -LiteralPath (Join-Path $script:Dir $File) -Value $Value
        Invoke-Notify | Should -Be 1
        Invoke-Notify | Should -Be 1
        $call = @(Get-Call)
        $call.Count | Should -Be 1
        $call[0].to | Should -Be $script:Azure
        $call[0].body | Should -BeLike "*could NOT run*$Says*"
        Test-Path (Join-Path $script:Dir 'deploy-rbac-notify-last-success.json') | Should -BeFalse
    }

    It 'prints the result and sends and saves nothing on a dry run' {
        Set-Az -Drop 'Contributor'
        Invoke-Notify -With @() | Should -Be 0 -Because $script:Output
        $script:Output | Should -Match ([regex]::Escape('missing: `Contributor`'))
        Get-Call | Should -BeNullOrEmpty
        @(Get-ChildItem $script:Dir -Filter 'deploy-rbac-notify*') | Should -BeNullOrEmpty
    }

    It 'fails a dry run when the check could not run' {
        Set-Content -LiteralPath (Join-Path $script:Dir 'az.exit') -Value '1'
        Invoke-Notify -With @() | Should -Not -Be 0
        Get-Call | Should -BeNullOrEmpty
    }

    It 'rehearses to one collaborator and saves nothing: <Name>' -ForEach @(
        @{ Name = 'drift'; Drop = @('Contributor'); Says = 'missing: `Contributor`' }
        @{ Name = 'no drift'; Drop = @(); Says = 'found no drift' }
    ) {
        Set-Az -Drop $Drop
        Invoke-Notify -With '-RehearseTo', $script:Lead | Should -Be 0 -Because $script:Output
        $call = @(Get-Call)
        $call.Count | Should -Be 1
        $call[0].to | Should -Be $script:Lead
        $call[0].body | Should -Match "^REHEARSAL:[\s\S]*$([regex]::Escape($Says))"
        @(Get-ChildItem $script:Dir -Filter 'deploy-rbac-notify*') | Should -BeNullOrEmpty
    }
}
