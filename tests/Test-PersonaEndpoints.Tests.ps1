# Tag: health (t/1186)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

BeforeAll {
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
}

Describe 'Test-PersonaEndpoints' -Tag 'health' {

    It 'Is exported from the module' {
        Get-Command Test-PersonaEndpoints -Module AITriad -ErrorAction Stop | Should -Not -BeNullOrEmpty
    }

    It 'Has the documented parameters' {
        $cmd = Get-Command Test-PersonaEndpoints -Module AITriad -ErrorAction Stop
        foreach ($p in 'BaseUrl','Persona','Category','PersonaSecret','Detailed','TimeoutSec') {
            ($cmd.Parameters.Keys -contains $p) | Should -Be $true
        }
    }

    It 'Skips authenticated/admin rows when -PersonaSecret is empty (forward-compatibility)' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck {
                [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null }
            }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -PersonaSecret '' 6>$null
            $authed = @($r | Where-Object { $_.Persona -eq 'authenticated' })
            $admin  = @($r | Where-Object { $_.Persona -eq 'admin' })
            $authed.Count | Should -BeGreaterThan 0
            $admin.Count  | Should -BeGreaterThan 0
            ($authed | ForEach-Object { $_.Note }) -join '|' | Should -Match 'PersonaSecret'
            ($admin  | ForEach-Object { $_.Note }) -join '|' | Should -Match 'PersonaSecret'
        }
    }

    It 'Always tests the anonymous row regardless of -PersonaSecret' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck {
                [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null }
            }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -PersonaSecret '' 6>$null
            $anon = @($r | Where-Object { $_.Persona -eq 'anonymous' })
            $anon.Count | Should -BeGreaterThan 0
            @($anon | Where-Object { $_.Note }).Count | Should -Be 0
        }
    }

    It 'Pass=true when admin-gated endpoint returns 403 for anonymous (gate works)' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck {
                # Simulate the auth gate: admin endpoints 403 for non-admin callers
                $isAdminEndpoint = $Path -match '/api/(admin(?!/review/stats)|flight-recorder)'
                if ($isAdminEndpoint) {
                    [PSCustomObject]@{ Success = $false; StatusCode = 403; ResponseMs = 1; Body = $null; Error = 'Forbidden' }
                } elseif ($Path -in '/api/ai/generate', '/api/embeddings/compute') {
                    # t/1630: the AI probes are refused by the handler (a 2xx there is a FAIL)
                    [PSCustomObject]@{ Success = $false; StatusCode = 400; ResponseMs = 1; Body = $null; Error = 'HTTP 400'; AuthReason = '' }
                } elseif ($Path -eq '/api/taxonomy/accelerationist' -and -not $Session) {
                    # t/1613: a cookie-less session-gated call answers 401 no_session
                    [PSCustomObject]@{ Success = $false; StatusCode = 401; ResponseMs = 1; Body = $null; Error = 'HTTP 401'; AuthReason = 'no_session' }
                } else {
                    [PSCustomObject]@{ Success = $true;  StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null }
                }
            }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous 6>$null
            # Every anonymous cell should pass: 2xx where expected, 403 where gated
            @($r | Where-Object { -not $_.Pass }).Count | Should -Be 0
        }
    }

    It 'Pass=false when an admin-only endpoint returns 200 for anonymous (gate broken open)' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck {
                # Simulate regression: every endpoint returns 200 even when it should be gated
                [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null }
            }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous 6>$null
            $regressions = @($r | Where-Object { -not $_.Pass })
            $regressions.Count | Should -BeGreaterThan 0
            # The admin/debug-category endpoints should be the ones flagged
            ($regressions | Where-Object { $_.Category -in @('Admin','Debug') }).Count | Should -BeGreaterThan 0
        }
    }

    It 'Sends X-Test-Persona + X-Test-Persona-Secret headers when -PersonaSecret is provided' {
        InModuleScope AITriad {
            $script:capturedHeaders = [System.Collections.Generic.List[object]]::new()
            Mock Invoke-RemoteCheck {
                $script:capturedHeaders.Add($ExtraHeaders)
                [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null }
            }
            Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona authenticated -PersonaSecret 'shh' 6>$null | Out-Null
            $sample = $script:capturedHeaders | Where-Object { $_ } | Select-Object -First 1
            $sample | Should -Not -BeNullOrEmpty
            $sample['X-Test-Persona'] | Should -Be 'authenticated'
            $sample['X-Test-Persona-Secret'] | Should -Be 'shh'
        }
    }

    It '-Category filter limits the endpoints tested' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck {
                if ($Path -in '/api/auth/anonymous', '/api/admin/review/stats') { return [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null } }
                [PSCustomObject]@{ Success = $false; StatusCode = 403; ResponseMs = 1; Body = $null; Error = 'Forbidden'; AuthReason = 'forbidden' }
            }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category Admin 6>$null
            @($r | Where-Object { $_.Category -ne 'Admin' }).Count | Should -Be 0
            @($r).Count | Should -BeGreaterThan 0
        }
    }

    It 'Returns PersonaEndpointTestResult objects' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck {
                [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null }
            }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous 6>$null
            $r[0].GetType().Name | Should -Be 'PersonaEndpointTestResult'
        }
    }
}

Describe 'Test-PersonaEndpoints classifier lattice (t/1355)' -Tag 'health' {

    It 'Cell 1: 200 + text/html SPA shell + ExpectedAccess=false → soft-PASS with Note (no data leak)' {
        InModuleScope AITriad {
            # Production-shape SPA sign-in page inlined here (rather than a $using: var
            # from BeforeAll) — InModuleScope is not a remoting scope, so $using: fails.
            $shellBody = "<!DOCTYPE html>`n<html lang=`"en`">`n<head><title>Sign In — Taxonomy Editor</title></head>`n<body><div id=`"root`"></div></body>`n</html>"
            Mock Invoke-RemoteCheck {
                [PSCustomObject]@{
                    Success     = $true
                    StatusCode  = 200
                    ResponseMs  = 42
                    Body        = $null
                    ContentType = 'text/html; charset=utf-8'
                    RawBody     = $shellBody
                    Error       = $null
                }
            }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category Debug 6>$null |
                Where-Object { $_.Endpoint -eq '/api/flight-recorder/server-dump' } |
                Select-Object -First 1
            $r                | Should -Not -BeNullOrEmpty
            $r.StatusCode     | Should -Be 200
            $r.ExpectedAccess | Should -Be $false
            $r.ActualAccess   | Should -Be $false        # reclassified: shell != real access
            $r.Pass           | Should -Be $true         # soft-pass
            $r.BodyKind       | Should -Be 'html'
            $r.ContentType    | Should -Match '^text/html'
            $r.Note           | Should -Match 'SPA-shell'
        }
    }

    It 'Cell 2 (CRITICAL): 200 + real JSON + ExpectedAccess=false → HARD-FAIL (real bypass, must NOT be masked)' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck {
                # Simulates a REAL auth bypass — an admin endpoint returns real admin
                # data to an anonymous caller with proper JSON. This MUST fail;
                # the shell-detection refinement is designed to preserve this signal.
                [PSCustomObject]@{
                    Success     = $true
                    StatusCode  = 200
                    ResponseMs  = 55
                    Body        = [PSCustomObject]@{ pendingCount = 42; approvedToday = 7 }
                    ContentType = 'application/json; charset=utf-8'
                    RawBody     = '{"pendingCount":42,"approvedToday":7}'
                    Error       = $null
                }
            }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category Debug 6>$null |
                Where-Object { $_.Endpoint -eq '/api/flight-recorder/server-dump' } |
                Select-Object -First 1
            $r                | Should -Not -BeNullOrEmpty
            $r.StatusCode     | Should -Be 200
            $r.ExpectedAccess | Should -Be $false
            $r.ActualAccess   | Should -Be $true         # real grant (not reclassified)
            $r.Pass           | Should -Be $false        # ← the guarded property
            $r.BodyKind       | Should -Be 'json'
            $r.Note           | Should -BeNullOrEmpty    # no soft-pass Note applied
        }
    }

    It 'Cell 3: 200 + real JSON + ExpectedAccess=true → PASS (normal grant)' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck {
                [PSCustomObject]@{
                    Success     = $true
                    StatusCode  = 200
                    ResponseMs  = 30
                    Body        = [PSCustomObject]@{ nodes = @(); edges = @() }
                    ContentType = 'application/json; charset=utf-8'
                    RawBody     = '{"nodes":[],"edges":[]}'
                    Error       = $null
                }
            }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category Data 6>$null |
                Where-Object { $_.Endpoint -eq '/api/taxonomy/accelerationist' } |
                Select-Object -First 1
            $r                | Should -Not -BeNullOrEmpty
            $r.StatusCode     | Should -Be 200
            $r.ExpectedAccess | Should -Be $true
            $r.ActualAccess   | Should -Be $true
            $r.Pass           | Should -Be $true
            $r.BodyKind       | Should -Be 'json'
        }
    }

    It 'Cell 4: 401 + ExpectedAccess=false → PASS (proper gate)' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck {
                if ($Path -eq '/api/auth/anonymous') { return [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null; AuthReason = '' } }
                [PSCustomObject]@{
                    Success     = $false
                    StatusCode  = 401
                    ResponseMs  = 25
                    Body        = $null
                    ContentType = 'application/json; charset=utf-8'
                    RawBody     = '{"error":"unauthorized"}'
                    Error       = 'HTTP 401'
                }
            }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category Debug 6>$null |
                Where-Object { $_.Endpoint -eq '/api/flight-recorder/server-dump' } |
                Select-Object -First 1
            $r                | Should -Not -BeNullOrEmpty
            $r.StatusCode     | Should -Be 401
            $r.ExpectedAccess | Should -Be $false
            $r.ActualAccess   | Should -Be $false
            $r.Pass           | Should -Be $true
            $r.Note           | Should -BeNullOrEmpty    # no shell note for a real 401
        }
    }

    It 'PersonaEndpointTestResult exposes ContentType and BodyKind fields (t/1355 shape check)' {
        InModuleScope AITriad {
            $r = [PersonaEndpointTestResult]::new()
            $r.PSObject.Properties['ContentType'] | Should -Not -BeNullOrEmpty
            $r.PSObject.Properties['BodyKind']    | Should -Not -BeNullOrEmpty
        }
    }

    It '-Detailed renders the matrix without throwing "Format item ends prematurely" (DevOps p/169#4 hotfix regression guard)' {
        # This bug blocked the t/1375 deploy gate: `'  {0,-' + $PathWidth + '}' -f 'Endpoint'`
        # was parsed as `'  {0,-' + $PathWidth + ('}' -f 'Endpoint')` because -f binds
        # tighter than +. The fix is `"  {0,-$PathWidth}" -f 'Endpoint'` — one literal
        # format string via interpolation.
        InModuleScope AITriad {
            Mock -CommandName Invoke-RemoteCheck -MockWith {
                [PSCustomObject]@{
                    Success = $true; StatusCode = 200; ResponseMs = 1
                    Body = $null; ContentType = 'application/json'; RawBody = '{}'; Error = $null
                }
            } -ModuleName AITriad
            { Test-PersonaEndpoints -BaseUrl 'https://stub' -Persona anonymous -Detailed 6>$null } |
                Should -Not -Throw
        }
    }
}

Describe 'Test-PersonaEndpoints anonymous session (t/1613)' -Tag 'health' {

    # A stub of the server since #6209: the mint answers 200; a session-gated /api call with the session
    # answers 200, without it 401 no_session. $Session is the -Session parameter Invoke-RemoteCheck received
    # (the stub is a global scriptblock called from an inline mock: a mock block built elsewhere does not see the mocked parameters).
    BeforeAll {
        $global:PE_Stub = {
            param($Path, $Session)
            if ($Path -eq '/api/auth/anonymous') {
                [PSCustomObject]@{ Success = $true; StatusCode = $global:PE_MintStatus; ResponseMs = 1; Body = $null; Error = $(if ($global:PE_MintStatus -eq 200) { $null } else { 'mint failed' }); AuthReason = '' }
            }
            elseif ($Path -eq '/api/taxonomy/accelerationist' -and -not $Session) {
                [PSCustomObject]@{ Success = $false; StatusCode = $global:PE_CookielessStatus; ResponseMs = 1; Body = $null; Error = 'HTTP'; AuthReason = $global:PE_CookielessReason }
            }
            elseif ($Path -match '/api/(admin(?!/review/stats)|flight-recorder)') {
                [PSCustomObject]@{ Success = $false; StatusCode = 403; ResponseMs = 1; Body = $null; Error = 'Forbidden'; AuthReason = 'forbidden' }
            }
            elseif ($Path -in '/api/ai/generate', '/api/embeddings/compute') {
                [PSCustomObject]@{ Success = $false; StatusCode = 400; ResponseMs = 1; Body = $null; Error = 'HTTP 400'; AuthReason = '' }
            }
            else {
                [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null; AuthReason = '' }
            }
        }
    }

    It 'mints once, carries the session on the anonymous rows, and the cookie-less row passes on 401 no_session: every row passes' {
        InModuleScope AITriad {
            $global:PE_MintStatus = 200; $global:PE_CookielessStatus = 401; $global:PE_CookielessReason = 'no_session'
            Mock Invoke-RemoteCheck { & $global:PE_Stub $Path $Session }
            $r = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous 6>$null
            @($r | Where-Object { -not $_.Pass }).Count | Should -Be 0
            @($r | Where-Object { $_.Endpoint -eq '/api/auth/anonymous' }).Count | Should -Be 1
            @($r | Where-Object { $_.Endpoint -like '*(no cookie)' }).Count | Should -Be 1
            Should -Invoke Invoke-RemoteCheck -Times 1 -Exactly -ParameterFilter { $Path -eq '/api/auth/anonymous' -and $Method -eq 'POST' }
            # every anonymous matrix row carried the session; only the cookie-less probe did not
            Should -Invoke Invoke-RemoteCheck -Times 0 -ParameterFilter { $Path -ne '/api/auth/anonymous' -and -not $Session -and $Path -ne '/api/taxonomy/accelerationist' }
            Should -Invoke Invoke-RemoteCheck -Times 1 -Exactly -ParameterFilter { $Path -eq '/api/taxonomy/accelerationist' -and -not $Session }
            Should -Invoke Invoke-RemoteCheck -Times 1 -Exactly -ParameterFilter { $Path -eq '/api/taxonomy/accelerationist' -and $Session }
        }
    }

    It 'a failed mint FAILS the matrix: the mint row and every anonymous row fail, none is skipped' {
        InModuleScope AITriad {
            $global:PE_MintStatus = 500; $global:PE_CookielessStatus = 401; $global:PE_CookielessReason = 'no_session'
            Mock Invoke-RemoteCheck { & $global:PE_Stub $Path $Session }
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous 6>$null)
            $mint = @($r | Where-Object { $_.Endpoint -eq '/api/auth/anonymous' })
            $mint.Count | Should -Be 1
            $mint[0].Pass | Should -Be $false
            $mint[0].Error | Should -Match 'mint failed'
            $rows = @($r | Where-Object { $_.Category -ne 'Auth' })
            $rows.Count | Should -BeGreaterThan 0
            @($rows | Where-Object { $_.Pass }).Count | Should -Be 0
            @($rows | Where-Object { $_.Note }).Count | Should -Be 0     # a FAIL, never a skip
            @($rows | ForEach-Object { $_.Error } | Select-Object -Unique) | Should -Match 'mint failed'
        }
    }

    It 'the cookie-less row fails when the gate opens (200) or the reason is not no_session' {
        InModuleScope AITriad {
            $global:PE_MintStatus = 200
            Mock Invoke-RemoteCheck { & $global:PE_Stub $Path $Session }
            foreach ($case in @(@{ S = 200; R = '' }, @{ S = 401; R = 'anon_route_blocked' }, @{ S = 401; R = '' })) {
                $global:PE_CookielessStatus = $case.S; $global:PE_CookielessReason = $case.R
                $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous 6>$null)
                $row = @($r | Where-Object { $_.Endpoint -like '*(no cookie)' })[0]
                $row.Pass | Should -Be $false
                $row.Error | Should -Match 'no_session'
            }
        }
    }

    It '-Category Data does not run the mint row or the cookie-less row, but the session is still carried' {
        InModuleScope AITriad {
            $global:PE_MintStatus = 200; $global:PE_CookielessStatus = 401; $global:PE_CookielessReason = 'no_session'
            Mock Invoke-RemoteCheck { & $global:PE_Stub $Path $Session }
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category Data 6>$null)
            @($r | Where-Object { $_.Category -eq 'Auth' }).Count | Should -Be 0
            @($r | Where-Object { -not $_.Pass }).Count | Should -Be 0
        }
    }
}

Describe 'Test-PersonaHandlerReached (t/1630)' -Tag 'health' {
    It 'reached: 2xx, 400, 404, 413, 422, 429, and a 403 with NO X-Auth-Reason (the handler refused)' {
        InModuleScope AITriad {
            foreach ($sc in 200, 204, 400, 404, 413, 422, 429) { Test-PersonaHandlerReached -StatusCode $sc | Should -Be $true }
            Test-PersonaHandlerReached -StatusCode 403 -AuthReason '' | Should -Be $true
        }
    }
    It 'not reached: 401, a 403 that carries an auth reason (the gate refused), and status 0 (timeout or transport error)' {
        InModuleScope AITriad {
            Test-PersonaHandlerReached -StatusCode 401 | Should -Be $false
            Test-PersonaHandlerReached -StatusCode 401 -AuthReason 'no_session' | Should -Be $false
            Test-PersonaHandlerReached -StatusCode 403 -AuthReason 'anon_route_blocked' | Should -Be $false
            Test-PersonaHandlerReached -StatusCode 403 -AuthReason 'no_session' | Should -Be $false
            Test-PersonaHandlerReached -StatusCode 0 | Should -Be $false
            Test-PersonaHandlerReached -StatusCode 0 -AuthReason '' | Should -Be $false
        }
    }
    It 'a 5xx is not reached (the server failed, the gate was not proven)' {
        InModuleScope AITriad {
            Test-PersonaHandlerReached -StatusCode 500 | Should -Be $false
            Test-PersonaHandlerReached -StatusCode 504 | Should -Be $false
        }
    }
}

Describe 'Test-PersonaEndpoints AI rows prove the gate without generating (t/1630)' -Tag 'health' {
    BeforeAll {
        # The AI rows answer what the test sets; every other path answers 200 (and the cookie-less probe 401 no_session).
        $global:PE_AiStatus = 400; $global:PE_AiReason = ''
        $global:PE_AiStub = {
            param($Path, $Session, $Body)
            if ($Path -in '/api/ai/generate', '/api/embeddings/compute') {
                [PSCustomObject]@{ Success = $false; StatusCode = $global:PE_AiStatus; ResponseMs = 1; Body = $null; Error = 'HTTP'; AuthReason = $global:PE_AiReason }
            }
            elseif ($Path -eq '/api/taxonomy/accelerationist' -and -not $Session) {
                [PSCustomObject]@{ Success = $false; StatusCode = 401; ResponseMs = 1; Body = $null; Error = 'HTTP'; AuthReason = 'no_session' }
            }
            elseif ($Path -match '/api/(admin(?!/review/stats)|flight-recorder)') {
                [PSCustomObject]@{ Success = $false; StatusCode = 403; ResponseMs = 1; Body = $null; Error = 'Forbidden'; AuthReason = 'forbidden' }
            }
            else { [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null; AuthReason = '' } }
        }
    }

    It 'sends bodies the handlers refuse (search+debateId; texts:[1]), never a prompt that would generate' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck { & $global:PE_AiStub $Path $Session $Body }
            $null = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category AI 6>$null
            Should -Invoke Invoke-RemoteCheck -Times 1 -Exactly -ParameterFilter { $Path -eq '/api/ai/generate' -and $Body.search -eq $true -and $Body.debateId -eq 'persona-matrix' }
            Should -Invoke Invoke-RemoteCheck -Times 1 -Exactly -ParameterFilter { $Path -eq '/api/embeddings/compute' -and @($Body.texts).Count -eq 1 -and $Body.texts[0] -isnot [string] }
        }
    }

    It 'a 400 (embeddings) and a handler 403 with no auth reason (generate) PASS the expected-true AI rows' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck { & $global:PE_AiStub $Path $Session $Body }
            $global:PE_AiStatus = 403; $global:PE_AiReason = ''
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category AI 6>$null)
            @($r | Where-Object { $_.Category -eq 'AI' -and -not $_.Pass }).Count | Should -Be 0
            $global:PE_AiStatus = 400
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category AI 6>$null)
            @($r | Where-Object { $_.Category -eq 'AI' -and -not $_.Pass }).Count | Should -Be 0
        }
    }

    It 'a 401, a 403 carrying an auth reason, and status 0 FAIL the AI rows' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck { & $global:PE_AiStub $Path $Session $Body }
            foreach ($case in @(@{ S = 401; R = 'no_session' }, @{ S = 403; R = 'anon_route_blocked' }, @{ S = 403; R = 'no_session' }, @{ S = 0; R = '' })) {
                $global:PE_AiStatus = $case.S; $global:PE_AiReason = $case.R
                $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category AI 6>$null)
                $ai = @($r | Where-Object { $_.Category -eq 'AI' })
                $ai.Count | Should -Be 2
                @($ai | Where-Object { $_.Pass }).Count | Should -Be 0
            }
        }
    }
}

Describe 'Test-PersonaEndpoints mint tolerates a cold start (t/1630, TL p/37#891)' -Tag 'health' {
    BeforeAll {
        # Mint answers come from $global:PE_MintSeq, one per call; everything else answers like a healthy server.
        $global:PE_MintStub = {
            param($Path, $Session, $TimeoutSec)
            if ($Path -eq '/api/auth/anonymous') {
                $global:PE_MintCalls += 1
                $global:PE_MintTimeouts += $TimeoutSec
                $st = if ($global:PE_MintCalls -le @($global:PE_MintSeq).Count) { @($global:PE_MintSeq)[$global:PE_MintCalls - 1] } else { @($global:PE_MintSeq)[-1] }
                [PSCustomObject]@{ Success = ($st -eq 200); StatusCode = $st; ResponseMs = 1; Body = $null; Error = $(if ($st -eq 200) { $null } else { 'mint failed' }); AuthReason = '' }
            }
            elseif ($Path -eq '/api/taxonomy/accelerationist' -and -not $Session) { [PSCustomObject]@{ Success = $false; StatusCode = 401; ResponseMs = 1; Body = $null; Error = 'HTTP'; AuthReason = 'no_session' } }
            elseif ($Path -match '/api/(admin(?!/review/stats)|flight-recorder)') { [PSCustomObject]@{ Success = $false; StatusCode = 403; ResponseMs = 1; Body = $null; Error = 'Forbidden'; AuthReason = 'forbidden' } }
            elseif ($Path -in '/api/ai/generate', '/api/embeddings/compute') { [PSCustomObject]@{ Success = $false; StatusCode = 400; ResponseMs = 1; Body = $null; Error = 'HTTP 400'; AuthReason = '' } }
            else { [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null; AuthReason = '' } }
        }
    }

    It 'first mint 0, second 200: the matrix passes, one WARN names the attempt, the mint uses a 45 s timeout' {
        InModuleScope AITriad {
            $global:PE_MintSeq = @(0, 200); $global:PE_MintCalls = 0; $global:PE_MintTimeouts = @()
            Mock Invoke-RemoteCheck { & $global:PE_MintStub $Path $Session $TimeoutSec }
            $w = @()
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -WarningVariable w -WarningAction SilentlyContinue 6>$null)
            @($r | Where-Object { -not $_.Pass }).Count | Should -Be 0
            $global:PE_MintCalls | Should -Be 2
            @($w | Where-Object { $_ -match 'mint attempt 1 of 2' }).Count | Should -Be 1
            @($global:PE_MintTimeouts | Where-Object { $_ -ne 45 }).Count | Should -Be 0
            @($global:PE_MintTimeouts).Count | Should -Be 2   # exactly one retry
        }
    }

    It 'logs the measured mint time on every run (mint answered in N s)' {
        InModuleScope AITriad {
            $global:PE_MintSeq = @(200); $global:PE_MintCalls = 0; $global:PE_MintTimeouts = @()
            Mock Invoke-RemoteCheck { & $global:PE_MintStub $Path $Session $TimeoutSec }
            $out = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous 6>&1 | Where-Object { $_ -is [System.Management.Automation.InformationRecord] } | ForEach-Object { [string]$_.MessageData })
            @($out | Where-Object { $_ -match '^mint answered in \d+\.\d s \(status 200, attempt 1\)$' }).Count | Should -Be 1
        }
    }

    It 'a 5xx first mint is retried too' {
        InModuleScope AITriad {
            $global:PE_MintSeq = @(503, 200); $global:PE_MintCalls = 0; $global:PE_MintTimeouts = @()
            Mock Invoke-RemoteCheck { & $global:PE_MintStub $Path $Session $TimeoutSec }
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -WarningAction SilentlyContinue 6>$null)
            @($r | Where-Object { -not $_.Pass }).Count | Should -Be 0
            $global:PE_MintCalls | Should -Be 2
        }
    }

    It 'both mints fail: still the FAIL of every anonymous cell, after exactly 2 attempts' {
        InModuleScope AITriad {
            $global:PE_MintSeq = @(0, 0); $global:PE_MintCalls = 0; $global:PE_MintTimeouts = @()
            Mock Invoke-RemoteCheck { & $global:PE_MintStub $Path $Session $TimeoutSec }
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -WarningAction SilentlyContinue 6>$null)
            $global:PE_MintCalls | Should -Be 2
            $rows = @($r | Where-Object { $_.Category -ne 'Auth' })
            $rows.Count | Should -BeGreaterThan 0
            @($rows | Where-Object { $_.Pass }).Count | Should -Be 0
            @($rows | ForEach-Object { $_.Error } | Select-Object -Unique) | Should -Match '2 attempt'
        }
    }

    It 'a 4xx mint (401, 429) is an answer: no retry, FAIL' {
        InModuleScope AITriad {
            foreach ($st in 401, 429) {
                $global:PE_MintSeq = @($st, 200); $global:PE_MintCalls = 0; $global:PE_MintTimeouts = @()
                Mock Invoke-RemoteCheck { & $global:PE_MintStub $Path $Session $TimeoutSec }
                $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -WarningAction SilentlyContinue 6>$null)
                $global:PE_MintCalls | Should -Be 1
                @($r | Where-Object { $_.Endpoint -eq '/api/auth/anonymous' })[0].Pass | Should -Be $false
            }
        }
    }

    It 'the matrix rows get no retries: a row answering 0 fails after one call' {
        InModuleScope AITriad {
            $global:PE_MintSeq = @(200); $global:PE_MintCalls = 0; $global:PE_MintTimeouts = @()
            Mock Invoke-RemoteCheck {
                if ($Path -eq '/api/embeddings/compute') { [PSCustomObject]@{ Success = $false; StatusCode = 0; ResponseMs = 1; Body = $null; Error = 'timeout'; AuthReason = '' } }
                else { & $global:PE_MintStub $Path $Session $TimeoutSec }
            }
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category AI -WarningAction SilentlyContinue 6>$null)
            Should -Invoke Invoke-RemoteCheck -Times 1 -Exactly -ParameterFilter { $Path -eq '/api/embeddings/compute' }
            @($r | Where-Object { $_.Endpoint -eq '/api/embeddings/compute' })[0].Pass | Should -Be $false
        }
    }
}

Describe 'Test-PersonaEndpoints follow-up: -Session on the mint, 2xx probe = FAIL, anonymous-only generate probe, empty-matrix guard (t/1630, t/1638)' -Tag 'health' {

    It 'the mint call passes -Session, and the SAME session object is carried by the matrix rows (a mint without it gets no cookie)' {
        InModuleScope AITriad {
            $global:PE_MintStatus = 200; $global:PE_CookielessStatus = 401; $global:PE_CookielessReason = 'no_session'
            $global:PE_Sessions = [System.Collections.Generic.List[object]]::new()
            Mock Invoke-RemoteCheck { if ($Session) { $global:PE_Sessions.Add(@{ Path = $Path; S = $Session }) }; & $global:PE_Stub $Path $Session }
            $null = Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous 6>$null
            Should -Invoke Invoke-RemoteCheck -Times 1 -Exactly -ParameterFilter { $Path -eq '/api/auth/anonymous' -and $null -ne $Session -and $Session -is [Microsoft.PowerShell.Commands.WebRequestSession] }
            $mint = @($global:PE_Sessions | Where-Object { $_.Path -eq '/api/auth/anonymous' })[0].S
            $rows = @($global:PE_Sessions | Where-Object { $_.Path -ne '/api/auth/anonymous' })
            $rows.Count | Should -BeGreaterThan 0
            @($rows | Where-Object { -not [object]::ReferenceEquals($_.S, $mint) }).Count | Should -Be 0
        }
    }

    It 'a 2xx on a handler probe FAILS the row (probe reached the provider), for generate and for embeddings' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck {
                if ($Path -in '/api/ai/generate', '/api/embeddings/compute') { [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null; AuthReason = '' } }
                else { & $global:PE_Stub $Path $Session }
            }
            $global:PE_MintStatus = 200; $global:PE_CookielessStatus = 401; $global:PE_CookielessReason = 'no_session'
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category AI 6>$null)
            $ai = @($r | Where-Object { $_.Category -eq 'AI' })
            $ai.Count | Should -Be 2
            @($ai | Where-Object { $_.Pass }).Count | Should -Be 0
            @($ai | ForEach-Object { $_.Error }) | Should -Match 'probe reached the provider'
        }
    }

    It 'the generate probe (search:true) runs for the anonymous persona only: authenticated and admin rows are skipped with a note and never call it' {
        InModuleScope AITriad {
            $global:PE_MintStatus = 200; $global:PE_CookielessStatus = 401; $global:PE_CookielessReason = 'no_session'
            Mock Invoke-RemoteCheck { & $global:PE_Stub $Path $Session }
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -PersonaSecret 'x' -Category AI 6>$null)
            foreach ($pers in 'authenticated', 'admin') {
                $g = @($r | Where-Object { $_.Persona -eq $pers -and $_.Endpoint -eq '/api/ai/generate' })
                $g.Count | Should -Be 1
                $g[0].Note | Should -Match 'search:true'
                @($r | Where-Object { $_.Persona -eq $pers -and $_.Endpoint -eq '/api/embeddings/compute' -and $_.Note }).Count | Should -Be 0
            }
            Should -Invoke Invoke-RemoteCheck -Times 1 -Exactly -ParameterFilter { $Path -eq '/api/ai/generate' }
        }
    }

    It 'empty-matrix guard: with the anonymous persona requested and no passed anonymous row, one FAIL row says so' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck { [PSCustomObject]@{ Success = $false; StatusCode = 401; ResponseMs = 1; Body = $null; Error = 'HTTP 401'; AuthReason = 'no_session' } }
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous 6>$null)
            @($r | Where-Object { $_.Pass -and $_.ExpectedAccess }).Count | Should -Be 0   # the cookie-less 401 row passes, but expects no access
            $g = @($r | Where-Object { $_.Endpoint -like '*matrix guard*' })
            $g.Count | Should -Be 1
            $g[0].Pass | Should -Be $false
            $g[0].Error | Should -Match 'no anonymous row passed'
        }
    }

    It 'an all-gated -Category run (no row expects access) is not an empty matrix: no guard row' {
        InModuleScope AITriad {
            Mock Invoke-RemoteCheck { if ($Path -eq '/api/auth/anonymous') { [PSCustomObject]@{ Success = $true; StatusCode = 200; ResponseMs = 1; Body = $null; Error = $null } } else { [PSCustomObject]@{ Success = $false; StatusCode = 403; ResponseMs = 1; Body = $null; Error = 'Forbidden'; AuthReason = 'forbidden' } } }
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous -Category Debug 6>$null)
            @($r | Where-Object { $_.Endpoint -like '*matrix guard*' }).Count | Should -Be 0
            @($r | Where-Object { $_.Pass }).Count | Should -BeGreaterThan 0
        }
    }

    It 'no guard row on a healthy matrix, and none when the anonymous persona was not requested' {
        InModuleScope AITriad {
            $global:PE_MintStatus = 200; $global:PE_CookielessStatus = 401; $global:PE_CookielessReason = 'no_session'
            Mock Invoke-RemoteCheck { & $global:PE_Stub $Path $Session }
            $r = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona anonymous 6>$null)
            @($r | Where-Object { $_.Endpoint -like '*matrix guard*' }).Count | Should -Be 0
            $r2 = @(Test-PersonaEndpoints -BaseUrl 'https://stub.example.com' -Persona admin -PersonaSecret '' 6>$null)
            @($r2 | Where-Object { $_.Endpoint -like '*matrix guard*' }).Count | Should -Be 0
        }
    }
}

Describe 'Test-PersonaEndpoints - manifest' -Tag 'health' {
    It 'FunctionsToExport includes Test-PersonaEndpoints' {
        $manifestPath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1'
        $manifest = Test-ModuleManifest -Path $manifestPath
        $manifest.ExportedFunctions.Keys | Should -Contain 'Test-PersonaEndpoints'
    }
}
