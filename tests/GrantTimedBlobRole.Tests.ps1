# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# deploy/azure/Grant-TimedBlobRole.ps1 (t/2244#28, t/2291#58, TL p/45#1376): the removal is verified (a failed delete is retried until
# the read-back is KNOWN zero), and 'live' is reported only after a capability probe passes. Every az call goes through one
# function, Invoke-GrantAz, which these tests replace; nothing here touches Azure.
Describe 'Grant-TimedBlobRole.ps1' {
    BeforeAll {
        $root = Split-Path $PSScriptRoot -Parent
        $script:ScriptPath = Join-Path $root 'deploy' 'azure' 'Grant-TimedBlobRole.ps1'
        . $script:ScriptPath -Container community -Role 'Storage Blob Data Reader'
        $script:Scope = '/subscriptions/s/resourceGroups/ai-triad/providers/Microsoft.Storage/storageAccounts/a/blobServices/default/containers/community'
        $script:NoSleep = { param($s) }
    }

    Context 'removal is verified, never assumed' {
        It 'retries a FAILED delete until the read-back shows zero rows (the 2026-12-16 overrun)' {
            $script:calls = 0
            function Invoke-GrantAz {
                param([string[]] $AzArgs)
                if ($AzArgs[2] -eq 'delete') { $script:calls++; return [pscustomobject]@{ ExitCode = $(if ($script:calls -lt 3) { 1 } else { 0 }); Out = @() } }
                # the list read-back: the assignment is still there until the third delete worked
                return [pscustomobject]@{ ExitCode = 0; Out = $(if ($script:calls -lt 3) { @("Storage Blob Data Reader`t$($script:Scope)") } else { @() }) }
            }
            $attempts = Remove-GrantUntilGone -Scope $script:Scope -UserId u -RoleName 'Storage Blob Data Reader' -ContainerName community -Sleep $script:NoSleep -MaxAttempts 10 6>$null
            $attempts | Should -Be 3
        }

        It 'treats an UNREADABLE read-back as not zero and keeps trying' {
            $script:reads = 0
            function Invoke-GrantAz {
                param([string[]] $AzArgs)
                if ($AzArgs[2] -eq 'delete') { return [pscustomobject]@{ ExitCode = 0; Out = @() } }
                $script:reads++
                if ($script:reads -lt 3) { return [pscustomobject]@{ ExitCode = 1; Out = @() } }   # network error: unknown
                return [pscustomobject]@{ ExitCode = 0; Out = @() }
            }
            (Remove-GrantUntilGone -Scope $script:Scope -UserId u -RoleName 'Storage Blob Data Reader' -ContainerName community -Sleep $script:NoSleep -MaxAttempts 10 6>$null) | Should -Be 3
        }

        It 'a STANDING assignment of another role at the same scope does not keep the loop spinning (staging rehearsal, 2026-12-17)' {
            function Invoke-GrantAz {
                param([string[]] $AzArgs)
                if ($AzArgs[2] -eq 'delete') { return [pscustomobject]@{ ExitCode = 0; Out = @() } }
                # the Contributor is gone; the sign-in's standing Reader on the same container is still listed
                return [pscustomobject]@{ ExitCode = 0; Out = @("Storage Blob Data Reader`t$($script:Scope)") }
            }
            (Remove-GrantUntilGone -Scope $script:Scope -UserId u -RoleName 'Storage Blob Data Contributor' -ContainerName community -Sleep $script:NoSleep -MaxAttempts 3 6>$null) | Should -Be 1
        }

        It 'never reports success while the assignment stays: it throws after MaxAttempts' {
            function Invoke-GrantAz {
                param([string[]] $AzArgs)
                if ($AzArgs[2] -eq 'delete') { return [pscustomobject]@{ ExitCode = 1; Out = @() } }
                return [pscustomobject]@{ ExitCode = 0; Out = @("Storage Blob Data Reader`t$($script:Scope)") }
            }
            { Remove-GrantUntilGone -Scope $script:Scope -UserId u -RoleName 'Storage Blob Data Reader' -ContainerName community -Sleep $script:NoSleep -MaxAttempts 3 6>$null } | Should -Throw '*still present or unreadable*'
        }
    }

    Context 'standing roles are never touched (Second Opinion, #7766)' {
        It 'refuses to start when the sign-in already holds this role at this scope, or when the read-back is unknown' {
            { Assert-NoStandingGrant -RowsBefore 1 -RoleName 'Storage Blob Data Reader' -ContainerName staging-community } | Should -Throw '*standing assignment*'
            { Assert-NoStandingGrant -RowsBefore $null -RoleName 'Storage Blob Data Reader' -ContainerName staging-community } | Should -Throw '*cannot read*'
            { Assert-NoStandingGrant -RowsBefore 0 -RoleName 'Storage Blob Data Reader' -ContainerName staging-community } | Should -Not -Throw
        }

        It 'the main block calls the guard BEFORE it creates anything, and GRANTED names the container and prints the by-hand removal command' {
            $t = Get-Content -LiteralPath $script:ScriptPath -Raw
            $guardAt = $t.IndexOf('Assert-NoStandingGrant -RowsBefore $rowsBefore')
            $createAt = $t.IndexOf("'role', 'assignment', 'create'")
            $guardAt | Should -BeGreaterThan -1 -Because 'the guard call must exist in the main block (IndexOf is -1 when it is removed, which is also less than the create index)'
            $createAt | Should -BeGreaterThan -1
            $guardAt | Should -BeLessThan $createAt
            $t | Should -Match 'GRANTED \{0\} on container \{1\}'
            $t | Should -Match 'remove it by hand: az role assignment delete'
        }
    }

    Context 'live only after a capability probe' {
        It 'a Reader probe is a list of the container, and its failure means not live' {
            function Invoke-GrantAz { param([string[]] $AzArgs) [pscustomobject]@{ ExitCode = 1; Out = @() } }
            Test-GrantCapability -RoleName 'Storage Blob Data Reader' -AccountName a -ContainerName community | Should -BeFalse
            function Invoke-GrantAz { param([string[]] $AzArgs) [pscustomobject]@{ ExitCode = 0; Out = @() } }
            Test-GrantCapability -RoleName 'Storage Blob Data Reader' -AccountName a -ContainerName community | Should -BeTrue
        }

        It 'a Contributor probe is NOT passed by a successful LIST (Quality p/49#34): list answers 0, the token call fails, result false' {
            function Invoke-GrantAz {
                param([string[]] $AzArgs)
                if ($AzArgs[0] -eq 'storage') { return [pscustomobject]@{ ExitCode = 0; Out = @() } }   # a list would pass here
                return [pscustomobject]@{ ExitCode = 1; Out = @() }                                      # get-access-token fails
            }
            Test-GrantCapability -RoleName 'Storage Blob Data Contributor' -AccountName a -ContainerName community | Should -BeFalse
        }

        It 'the Contributor probe needs PUT 201 and DELETE 202: a refused write (403), a failed delete (500) or any other status is not live' {
            function Invoke-GrantAz { param([string[]] $AzArgs) [pscustomobject]@{ ExitCode = 0; Out = @('tok') } }
            $script:codes = @(201, 202)
            function Invoke-GrantHttp { param([string] $Uri, [string] $Method, [hashtable] $Headers, [string] $Body) $c = $script:codes[0]; $script:codes = @($script:codes | Select-Object -Skip 1); [pscustomobject]@{ StatusCode = $c } }
            Test-GrantCapability -RoleName 'Storage Blob Data Contributor' -AccountName a -ContainerName community | Should -BeTrue
            $script:codes = @(403, 202)
            Test-GrantCapability -RoleName 'Storage Blob Data Contributor' -AccountName a -ContainerName community | Should -BeFalse
            $script:codes = @(201, 500)
            Test-GrantCapability -RoleName 'Storage Blob Data Contributor' -AccountName a -ContainerName community | Should -BeFalse
            $script:codes = @(200, 202)
            Test-GrantCapability -RoleName 'Storage Blob Data Contributor' -AccountName a -ContainerName community | Should -BeFalse
        }

        It 'a Contributor probe with no token fails (stub fails every az call)' {
            function Invoke-GrantAz { param([string[]] $AzArgs) [pscustomobject]@{ ExitCode = 1; Out = @() } }
            Test-GrantCapability -RoleName 'Storage Blob Data Contributor' -AccountName a -ContainerName community | Should -BeFalse
        }

        It 'Wait-GrantLive retries until a probe passes, and returns false (not live) when the wait runs out' {
            $script:n = 0
            Mock Test-GrantCapability { $script:n++; return ($script:n -ge 3) }
            Wait-GrantLive -RoleName 'Storage Blob Data Reader' -AccountName a -ContainerName community -WaitMinutes 5 -Sleep $script:NoSleep | Should -BeTrue
            $script:n | Should -Be 3
            Mock Test-GrantCapability { return $false }
            Wait-GrantLive -RoleName 'Storage Blob Data Reader' -AccountName a -ContainerName community -WaitMinutes 0 -Sleep $script:NoSleep | Should -BeFalse
        }
    }

    Context 'the guards in the script text' {
        BeforeAll { $script:Text = Get-Content -LiteralPath $script:ScriptPath -Raw }

        It 'puts the probe blob at the container ROOT, never under the community/ prefix that listings, backfill tools and the public list use (TL p/45#1379)' {
            $script:Text | Should -Match '/\$ContainerName/_grantwin-probe/'
            $script:Text | Should -Not -Match '/\$ContainerName/community/'
            $script:Text | Should -Not -Match '_grantwin-probe/\.\./'
        }

        It 'refuses a write role on any container but community or staging-community, and marks the grant made BEFORE the create' {
            $script:Text | Should -Match "Role -eq 'Storage Blob Data Contributor' -and \`$Container -notin @\('community', 'staging-community'\)"
            $script:Text | Should -Match '(?s)\$made = \$true[^\n]*\n\s*\$c = Invoke-GrantAz @\(''role'', ''assignment'', ''create'''
        }

        It 'reads no blob except the Contributor probe, and never uses az storage blob download or a JMESPath length() call' {
            $script:Text | Should -Not -Match 'blob download'
            $script:Text | Should -Not -Match "--query', 'length"
        }
    }
}
